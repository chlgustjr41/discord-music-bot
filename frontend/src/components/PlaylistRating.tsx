import { ThumbsDown, ThumbsUp } from "lucide-react";
import { ratePlaylist } from "../lib/memberAccess";
import type { AiPlaylist } from "../types";
import { useRating } from "../hooks/useRating";
import { RatingButton } from "./RatingButton";
import { RatingNote } from "./RatingNote";

/**
 * 👍 / 👎 on an AI playlist as an answer to its request — not on its songs,
 * which have their own (TrackFeedback). `value` is what this person said;
 * the list holds it, because the row and the full-screen record show the
 * same one.
 */
export function PlaylistRating({
  playlist,
  serverId,
  membersUrl,
  value,
  onRated,
}: {
  playlist: AiPlaylist;
  serverId: string;
  membersUrl: string;
  value: number;
  onRated: (token: string, key: string, value: number) => void;
}) {
  const rating = useRating(membersUrl, serverId);
  const give = (wanted: 1 | -1) =>
    rating.press(async (access) => {
      const said = await ratePlaylist(access, playlist.name, value === wanted ? 0 : wanted);
      if (said.playlist) onRated(access.token, said.playlist.key, said.playlist.value);
      return said.text;
    });
  return (
    <div className="space-y-1">
      <div
        role="group"
        aria-label={`Does ${playlist.name} match what was asked for?`}
        className="flex flex-wrap items-center gap-1.5"
      >
        <span aria-hidden="true" className="mr-1 text-xs text-muted-foreground">
          Matches the request?
        </span>
        <RatingButton
          name="Matches the request"
          icon={ThumbsUp}
          pressed={value === 1}
          count={playlist.rating?.up}
          onPress={() => give(1)}
        />
        <RatingButton
          name="Misses the request"
          icon={ThumbsDown}
          pressed={value === -1}
          count={playlist.rating?.down}
          onPress={() => give(-1)}
        />
      </div>
      <RatingNote rating={rating} />
    </div>
  );
}
