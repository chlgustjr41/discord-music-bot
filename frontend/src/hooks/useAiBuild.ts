import { useEffect, useState } from "react";
import { doc, onSnapshot } from "firebase/firestore";
import { db } from "../firebase";
import type { AiBuild } from "../types";
import { still } from "../components/jukebox/feel";
import { REVEAL_STEP_MS, updatedAtMs, visibleUntil } from "../lib/aiBuild";

interface Seen {
  build: AiBuild;
  // When this state of the build became current, on THIS machine's clock.
  seenAt: number;
}

/**
 * The AI playlist build in flight for this server, or null.
 *
 * Reads servers/{id}/aiBuilds/current — one document the bot rewrites as the
 * build advances. Null when there is none, when it finished a while ago, or
 * when it went quiet for so long that it cannot still be running.
 *
 * `keep` holds on to the last build past that point: someone has it open in
 * front of them and is reading it.
 */
export function useAiBuild(serverId: string, keep = false): AiBuild | null {
  const [seen, setSeen] = useState<Seen | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    let first = true;
    const unsub = onSnapshot(
      doc(db, "servers", serverId, "aiBuilds", "current"),
      (snap) => {
        const arrived = Date.now();
        if (!snap.exists()) {
          setSeen(null);
          first = false;
          return;
        }
        const build = snap.data() as AiBuild;
        // The first snapshot is whatever was left in the document, possibly
        // from yesterday, so it is aged by the bot's own timestamp. Every
        // later one is a change that just happened in front of us and is
        // timed locally — immune to the two clocks disagreeing.
        const seenAt = first ? (updatedAtMs(build) ?? arrived) : arrived;
        first = false;
        setSeen({ build, seenAt });
        setNow(arrived);
      },
      (e) => console.warn("useAiBuild: listen failed", e),
    );
    return () => unsub();
  }, [serverId]);

  // Wake up once, exactly when the current build should disappear.
  const until = seen ? visibleUntil(seen.build, seen.seenAt) : null;
  useEffect(() => {
    if (until === null) return;
    const wait = until - Date.now();
    if (wait <= 0) return;
    const timer = setTimeout(() => setNow(Date.now()), wait + 50);
    return () => clearTimeout(timer);
  }, [until]);

  if (!seen) return null;
  if (!keep && (until === null || now >= until)) return null;
  return seen.build;
}

/** The bot may bring many songs at once; they are shown one by one. */
export function useRevealed(count: number): number {
  const [shown, setShown] = useState(count);
  useEffect(() => {
    if (shown >= count) return;
    const timer = setTimeout(() => setShown((n) => (still() ? count : n + 1)), still() ? 0 : REVEAL_STEP_MS);
    return () => clearTimeout(timer);
  }, [shown, count]);
  return Math.min(shown, count);
}
