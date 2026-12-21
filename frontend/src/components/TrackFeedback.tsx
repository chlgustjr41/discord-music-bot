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
 * 👍 / 👎 for the playing track — the same three answers as the buttons under
 * "Now Playing" in Discord, and they count the same.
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

  // aria-disabled, not disabled: a pressed button stays focusable, so the
  // keyboard focus is not thrown away by the press itself.
  const button = (
    verdict: TrackVerdict,
    label: string,
    Icon: typeof ThumbsUp,
    count?: number,
  ) => {
    const pressed = mine.includes(verdict);
    return (
      <Button
        type="button"
        variant={pressed ? "secondary" : "outline"}
        size="sm"
        aria-pressed={pressed}
        aria-disabled={pressed}
        onClick={() => void vote(verdict)}
        className="min-h-11 max-w-full px-3 aria-disabled:cursor-default"
      >
        <Icon aria-hidden="true" />
        <span className="truncate">{label}</span>
        {count ? (
          <span className="tabular-nums text-muted-foreground">
            <span aria-hidden="true">{count}</span>
            <span className="sr-only">
              , {count} {count === 1 ? "vote" : "votes"}
            </span>
          </span>
        ) : null}
      </Button>
    );
  };

  return (
    <div className="mt-2 space-y-1">
      <div role="group" aria-label="Is this the right track?" className="flex flex-wrap gap-1.5">
        {button("good", "Right track", ThumbsUp, feedback.up)}
        {button("wrong", "Wrong version", ThumbsDown, feedback.down)}
        {feedback.canUnfit &&
          button(
            "unfit",
            feedback.label ? `Doesn't fit “${feedback.label}”` : "Doesn't fit the playlist",
            Ban,
          )}
      </div>
      <p role="status" className="min-h-4 text-xs text-muted-foreground">
        {message}
      </p>
    </div>
  );
}
