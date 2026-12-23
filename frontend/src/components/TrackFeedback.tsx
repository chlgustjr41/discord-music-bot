import { useState } from "react";
import { doc, updateDoc } from "firebase/firestore";
import { db } from "../firebase";
import { getMemberKey } from "../lib/identity";
import { forgetVote, rememberVote, votesFor } from "../lib/catalog";
import type { TrackFeedback as Feedback, TrackVerdict } from "../types";
import { Button } from "@/components/ui/button";
import { Ban, ThumbsDown, ThumbsUp } from "lucide-react";

interface Props {
  serverId: string;
  trackUrl: string;
  feedback: Feedback | null | undefined;
}

/**
 * Like / Dislike for the playing track — the same three answers as the
 * buttons under "Now Playing" in Discord, and they count the same: a like
 * says this video is the song, a dislike that it is the wrong version of it,
 * and the third (only on a track an AI playlist chose) that the song does
 * not belong in that playlist.
 *
 * A press writes `trackVote` on the server document; the bot places the vote
 * and answers in `trackFeedback`. Nothing is shown until the bot has
 * published `trackFeedback` for THIS track: that is how the dashboard knows
 * the bot has a catalog at all, and it keeps a vote from landing on the
 * track that just ended.
 *
 * Render it with `key={trackUrl}`: what this browser already pressed is
 * read once, when the track's buttons first appear.
 */
export function TrackFeedback({ serverId, trackUrl, feedback }: Props) {
  const [mine, setMine] = useState<TrackVerdict[]>(() => votesFor(trackUrl));
  const [failed, setFailed] = useState(false);

  if (!feedback || feedback.url !== trackUrl) return null;

  const vote = async (verdict: TrackVerdict) => {
    if (mine.includes(verdict)) return;
    rememberVote(trackUrl, verdict);
    setMine((placed) => [...placed, verdict]);
    setFailed(false);
    try {
      await updateDoc(doc(db, "servers", serverId), {
        trackVote: {
          url: trackUrl,
          verdict,
          voter: getMemberKey(),
          at: new Date().toISOString(),
        },
      });
    } catch (e) {
      console.warn("TrackFeedback: vote not sent", e);
      forgetVote(trackUrl, verdict);
      setMine((placed) => placed.filter((v) => v !== verdict));
      setFailed(true);
    }
  };

  // The bot's answer to a vote from this browser, about this track.
  const reply =
    feedback.last && feedback.last.voter === getMemberKey() ? feedback.last.text : "";
  const message = failed
    ? "That vote could not be sent. Check your connection and try again."
    : reply ||
      (feedback.rejected
        ? "Marked as the wrong version — this video won't be picked for the song again."
        : "");

  // Icon buttons. The name is the button's label for assistive technology
  // and a small tip on hover and on keyboard focus for everyone else — the
  // tip is the same words, so it is hidden from the former. aria-disabled,
  // not disabled: a pressed button stays focusable, so the keyboard focus is
  // not thrown away by the press itself.
  const button = (
    verdict: TrackVerdict,
    name: string,
    tip: string,
    Icon: typeof ThumbsUp,
    count?: number,
  ) => {
    const pressed = mine.includes(verdict);
    const votes = count ? `, ${count} ${count === 1 ? "vote" : "votes"}` : "";
    return (
      <span className="group relative inline-flex">
        <Button
          type="button"
          variant={pressed ? "secondary" : "outline"}
          aria-label={`${name}${votes}`}
          aria-pressed={pressed}
          aria-disabled={pressed}
          onClick={() => void vote(verdict)}
          className="h-11 min-w-11 gap-1.5 px-3 aria-disabled:cursor-default"
        >
          <Icon aria-hidden="true" className={pressed ? "fill-current" : undefined} />
          {count ? (
            <span aria-hidden="true" className="tabular-nums text-muted-foreground">
              {count}
            </span>
          ) : null}
        </Button>
        <span
          aria-hidden="true"
          className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1.5 w-max max-w-[14rem] -translate-x-1/2 rounded-md bg-foreground px-2 py-1 text-xs text-background opacity-0 shadow transition-opacity group-focus-within:opacity-100 group-hover:opacity-100"
        >
          {tip}
        </span>
      </span>
    );
  };

  const unfit = feedback.label ? `Doesn't fit “${feedback.label}”` : "Doesn't fit the playlist";

  return (
    <div className="mt-2 space-y-1">
      <div role="group" aria-label="Rate this track" className="flex flex-wrap gap-1.5">
        {button("good", "Like", "Like", ThumbsUp, feedback.up)}
        {/* What a dislike DOES is reject this video for the song, for every
            server — so the tip says what it is for. */}
        {button("wrong", "Dislike, wrong version", "Dislike · wrong version", ThumbsDown, feedback.down)}
        {feedback.canUnfit &&
          button("unfit", unfit, unfit, Ban)}
      </div>
      <p role="status" className="min-h-4 text-xs text-muted-foreground">
        {message}
      </p>
    </div>
  );
}
