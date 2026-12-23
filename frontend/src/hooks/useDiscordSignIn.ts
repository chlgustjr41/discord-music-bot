import { useEffect, useRef, useState } from "react";
import { setMemberLogin, signInMember, type MemberLogin } from "../lib/memberAccess";

/**
 * One "Sign in with Discord" button: whether it is waiting for Discord, what
 * to say, and starting and cancelling. Leaving the page part cancels.
 */
export function useDiscordSignIn(url: string, notice = "", onDone?: (login: MemberLogin) => void) {
  const [message, setMessage] = useState(notice);
  const [waiting, setWaiting] = useState(false);
  const attempt = useRef<AbortController | null>(null);
  useEffect(() => () => attempt.current?.abort(), []);

  const start = async () => {
    if (attempt.current) return;
    const abort = new AbortController();
    attempt.current = abort;
    setWaiting(true);
    setMessage("Finish signing in in the Discord window.");
    const result = await signInMember(url, abort.signal);
    // Cancelled, or the panel closed.
    if (abort.signal.aborted) return;
    attempt.current = null;
    setWaiting(false);
    if ("error" in result) {
      setMessage(result.error);
      return;
    }
    setMemberLogin(result);
    onDone?.(result);
  };

  const cancel = () => {
    attempt.current?.abort();
    attempt.current = null;
    setWaiting(false);
    setMessage("Sign-in cancelled.");
  };

  return { message, waiting, start, cancel };
}
