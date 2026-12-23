import { useEffect, useRef, useState } from "react";
import { fetchRatings, NO_OPINION, rateTrack } from "../lib/memberAccess";
import type { TrackFeedback as Feedback, TrackOpinion, TrackVerdict } from "../types";
import { useRating } from "../hooks/useRating";
import { RatingButton } from "./RatingButton";
import { RatingNote } from "./RatingNote";
import { Ban, ThumbsDown, ThumbsUp, VideoOff } from "lucide-react";

interface Props {
  serverId: string;
  trackUrl: string;
  feedback: Feedback | null | undefined;
  /** The bot's members-only address; null when it has no Discord sign-in. */
  membersUrl: string | null;
}

/**
 * The playing track: 👍 / 👎 for whether YOU like the song, kept per person,
 * and — apart from those — two corrections of what the bot picked: this
 * video is the wrong version of the song, or (only on a track an AI playlist
 * chose) the song does not belong in that playlist. The same answers as the
 * buttons under "Now Playing" in Discord.
 *
 * Shown once the bot has published `trackFeedback` for THIS track: that is
 * how the dashboard knows the bot keeps ratings at all, and it keeps a press
 * from landing on the track that just ended. The numbers count people.
 *
 * Render it with `key={trackUrl}`.
 */
export function TrackFeedback(props: Props) {
  const { feedback, trackUrl, membersUrl } = props;
  if (!membersUrl || !feedback || feedback.url !== trackUrl) return null;
  return <Buttons {...props} feedback={feedback} membersUrl={membersUrl} />;
}

function Buttons({
  serverId,
  trackUrl,
  feedback,
  membersUrl,
}: Props & { feedback: Feedback; membersUrl: string }) {
  const rating = useRating(membersUrl, serverId);
  const { token, press } = rating;
  // Whose answers these are, too: another sign-in starts from nothing.
  const [held, setHeld] = useState<{ token: string; mine: TrackOpinion } | null>(null);
  const mine = held && held.token === token ? held.mine : NO_OPINION;
  const pressed = useRef(false);

  useEffect(() => {
    if (!token) return;
    const abort = new AbortController();
    pressed.current = false;
    void fetchRatings({ url: membersUrl, serverId, token }, trackUrl, abort.signal).then((said) => {
      // Older than a press made meanwhile: that press has its own answer.
      if (abort.signal.aborted || pressed.current || "problem" in said) return;
      setHeld({ token, mine: said.track });
    });
    return () => abort.abort();
  }, [token, membersUrl, serverId, trackUrl]);

  const give = (verdict: TrackVerdict, on: boolean) =>
    press(async (access) => {
      pressed.current = true;
      const said = await rateTrack(access, trackUrl, verdict, on);
      if (said.track) setHeld({ token: access.token, mine: said.track });
      return said.text;
    });

  const unfit = feedback.label ? `Doesn't fit “${feedback.label}”` : "Doesn't fit the playlist";
  const button = (
    verdict: TrackVerdict,
    name: string,
    icon: typeof ThumbsUp,
    given: boolean,
    count?: number,
  ) => (
    <RatingButton
      name={name}
      icon={icon}
      pressed={given}
      count={count}
      onPress={() => give(verdict, !given)}
    />
  );

  return (
    <div className="mt-2 space-y-1">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
        <div role="group" aria-label="Do you like this song?" className="flex gap-1.5">
          {button("like", "Like", ThumbsUp, mine.value === 1, feedback.up)}
          {button("dislike", "Dislike", ThumbsDown, mine.value === -1, feedback.down)}
        </div>
        <div role="group" aria-label="Correct the bot’s pick" className="flex gap-1.5">
          {button("wrong", "Wrong version of the song", VideoOff, mine.wrong)}
          {feedback.canUnfit && button("unfit", unfit, Ban, mine.unfit)}
        </div>
      </div>
      <RatingNote rating={rating} />
      {feedback.rejected && (
        <p className="text-xs text-muted-foreground">
          Marked as the wrong version — this video won't be picked for the song again.
        </p>
      )}
    </div>
  );
}
