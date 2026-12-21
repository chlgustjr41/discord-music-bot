import { useEffect, useState } from "react";
import { collection, doc, onSnapshot } from "firebase/firestore";
import { db } from "../firebase";
import type { CatalogStatus, GrowKeyword } from "../types";

/**
 * catalogStatus/global — what the bot's song catalog holds and how its web
 * searches are rationed. `undefined` while loading; `null` when the bot has
 * never written it (no catalog on this bot).
 */
export function useCatalogStatus(enabled: boolean): CatalogStatus | null | undefined {
  const [status, setStatus] = useState<CatalogStatus | null | undefined>(undefined);

  useEffect(() => {
    if (!enabled) return;
    return onSnapshot(
      doc(db, "catalogStatus", "global"),
      (snap) => setStatus(snap.exists() ? (snap.data() as CatalogStatus) : null),
      (e) => {
        console.warn("useCatalogStatus: listen failed", e);
        setStatus(null);
      },
    );
  }, [enabled]);

  return status;
}

function seconds(value: unknown): number {
  // `addedAt` is a server timestamp: null in the instant between this
  // browser's write and the server's answer. Such a row is the newest.
  const at = value as { toMillis?: () => number } | null | undefined;
  return typeof at?.toMillis === "function" ? at.toMillis() / 1000 : Number.MAX_SAFE_INTEGER;
}

/** This server's keywords, oldest first. */
export function useGrowKeywords(serverId: string, enabled: boolean): GrowKeyword[] {
  const [keywords, setKeywords] = useState<GrowKeyword[]>([]);

  useEffect(() => {
    if (!enabled) return;
    return onSnapshot(
      collection(db, "servers", serverId, "growKeywords"),
      (snap) => {
        const rows = snap.docs.map((d) => {
          const data = d.data({ serverTimestamps: "estimate" });
          return { row: { ...data, id: d.id } as GrowKeyword, at: seconds(data.addedAt) };
        });
        rows.sort((a, b) => a.at - b.at || a.row.id.localeCompare(b.row.id));
        // Anyone can write these documents: show only rows that are text.
        setKeywords(rows.map((r) => r.row).filter((k) => typeof k.keyword === "string"));
      },
      (e) => console.warn("useGrowKeywords: listen failed", e),
    );
  }, [serverId, enabled]);

  return keywords;
}
