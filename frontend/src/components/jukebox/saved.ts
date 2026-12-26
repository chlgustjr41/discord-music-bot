import { useEffect, useState } from "react";
import { deleteDoc, doc, onSnapshot, serverTimestamp, setDoc } from "firebase/firestore";
import { db } from "../../firebase";
import { useAuth } from "../../hooks/useAuth";
import { useJukebox } from "./session";

/**
 * Whether this server is in the account's "My servers", and the way to change
 * it. Who activated the server does not change: anyone in the session may
 * save it, to call the bot later.
 */
export function useSaved() {
  const { serverId, state, say } = useJukebox();
  const { user } = useAuth();
  const uid = user?.uid;
  // Whose answer it is goes with it, so that none outlives its account.
  const [answer, setAnswer] = useState<{ uid: string; on: boolean } | null>(null);
  useEffect(() => {
    if (!uid) return;
    return onSnapshot(
      doc(db, "users", uid, "pinnedServers", serverId),
      (snap) => setAnswer({ uid, on: snap.exists() }),
      () => setAnswer(null),
    );
  }, [uid, serverId]);
  const known = !!uid && answer?.uid === uid;
  const on = known && answer.on;

  const flip = async () => {
    if (!uid) return;
    const ref = doc(db, "users", uid, "pinnedServers", serverId);
    try {
      if (on) await deleteDoc(ref);
      else await setDoc(ref, { serverName: state.serverName || serverId, pinnedAt: serverTimestamp() });
      say(on ? "Taken off My servers" : "Saved to My servers");
    } catch {
      say("That could not be saved. Check your connection and try again.");
    }
  };
  return { signedIn: !!uid, known, on, flip };
}
