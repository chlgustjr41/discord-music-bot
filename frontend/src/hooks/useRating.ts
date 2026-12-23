import { useState } from "react";
import { useMemberLogin, type MemberAccess } from "../lib/memberAccess";

/** Sends one rating and says what came of it. */
export type SendRating = (access: MemberAccess) => Promise<string>;

export interface Rating {
  url: string;
  /** Who is signed in, "" for nobody. */
  token: string;
  press: (rating: SendRating) => void;
  message: string;
  needsSignIn: boolean;
  signedIn: (token: string) => void;
  /** Gives up the press that waits for a sign-in. */
  cancel: () => void;
}

/**
 * Ratings are kept per person, so they need one: whoever is not signed in to
 * Discord is asked to when they first press (components/RatingNote.tsx), and
 * that press is then sent.
 */
export function useRating(membersUrl: string, serverId: string): Rating {
  const { login } = useMemberLogin();
  const [message, setMessage] = useState("");
  const [waiting, setWaiting] = useState<SendRating | null>(null);

  const send = async (rating: SendRating, token: string) => {
    setWaiting(null);
    setMessage(await rating({ url: membersUrl, serverId, token }));
  };
  return {
    url: membersUrl,
    token: login?.token ?? "",
    press: (rating) => {
      if (login) void send(rating, login.token);
      // Wrapped: a function given to a state setter is called by it.
      else setWaiting(() => rating);
    },
    message,
    needsSignIn: waiting !== null && !login,
    signedIn: (token) => {
      if (waiting) void send(waiting, token);
    },
    cancel: () => setWaiting(null),
  };
}
