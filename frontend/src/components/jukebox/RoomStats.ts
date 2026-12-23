import { useEffect, useState } from "react";
import { collection, limit, onSnapshot, orderBy, query } from "firebase/firestore";
import { db } from "../../firebase";

/** What one person did in this server: a row of memberStats. */
export interface MemberStat {
  id: string;
  name: string;
  queueAdds?: number;
  drags?: number;
  searches?: number;
  total?: number;
}

/** How often a song was moved in the queue: a row of dragStats. */
export interface DragStat {
  id: string;
  title: string;
  artist?: string;
  thumbnail?: string;
  url?: string;
  count: number;
}

/** The rows of a server's collection with the highest `by`, kept up to date. */
export function useMost<Row extends { id: string }>(
  serverId: string, name: "memberStats" | "dragStats", by: string, most: number,
): Row[] {
  const [rows, setRows] = useState<Row[]>([]);
  useEffect(
    () =>
      onSnapshot(
        query(collection(db, "servers", serverId, name), orderBy(by, "desc"), limit(most)),
        (snap) => setRows(snap.docs.map((d) => ({ ...d.data(), id: d.id }) as Row)),
        (e) => console.warn(`useMost: ${name} listen failed`, e),
      ),
    [serverId, name, by, most],
  );
  return rows;
}
