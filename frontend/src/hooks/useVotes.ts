import { useEffect, useRef, useState } from "react";
import { NO_OPINION, fetchRatings, rateTrack } from "../lib/memberAccess";
import type { TrackOpinion, TrackVerdict } from "../types";
import { useRating, type Rating } from "./useRating";

export interface Votes {
  rating: Rating;
  /** What this person said of the song. */
  mine: TrackOpinion;
  give: (verdict: TrackVerdict, on: boolean) => void;
}

/**
 * What one person thinks of the playing song, kept by the bot. Use it in a
 * component that has the song's link as its key. `say` gets what came of a
 * press; without it that is the rating's `message`.
 */
export function useVotes(membersUrl: string, serverId: string, url: string, say?: (text: string) => void): Votes {
  const rating = useRating(membersUrl, serverId);
  const { token, press } = rating;
  // Whose answers these are, too: another sign-in starts from nothing.
  const [held, setHeld] = useState<{ token: string; mine: TrackOpinion } | null>(null);
  const pressed = useRef(false);
  useEffect(() => {
    if (!token) return;
    const abort = new AbortController();
    pressed.current = false;
    void fetchRatings({ url: membersUrl, serverId, token }, url, abort.signal).then((said) => {
      // Older than a press made meanwhile: that press has its own answer.
      if (abort.signal.aborted || pressed.current || "problem" in said) return;
      setHeld({ token, mine: said.track });
    });
    return () => abort.abort();
  }, [token, membersUrl, serverId, url]);
  return {
    rating,
    mine: held && held.token === token ? held.mine : NO_OPINION,
    give: (verdict, on) =>
      press(async (access) => {
        pressed.current = true;
        const said = await rateTrack(access, url, verdict, on);
        if (said.track) setHeld({ token: access.token, mine: said.track });
        if (!say) return said.text;
        say(said.text);
        return "";
      }),
  };
}
