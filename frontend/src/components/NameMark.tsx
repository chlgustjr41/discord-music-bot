import { useState } from "react";
import { Volume2 } from "lucide-react";
import { serverIconUrl } from "../lib/artwork";
import type { ServerState } from "../types";
import type { TitleName } from "./jukebox/parts";

/**
 * Stands before a name in the title, so that nobody takes the one for the
 * other: the server's own icon, or its first letter as Discord does without
 * one, and Discord's sign of a voice channel. The title says both in words to
 * a screen reader.
 */
export function NameMark({ of: { kind, name }, state }: { of: TitleName; state: ServerState }) {
  const [broken, setBroken] = useState<string | null>(null);
  if (kind === "channel") {
    return <span className="name-mark channel" aria-hidden="true"><Volume2 /></span>;
  }
  const src = serverIconUrl(state.serverIcon);
  return (
    <span className="name-mark server" aria-hidden="true">
      {src && src !== broken
        ? <img src={src} alt="" draggable={false} decoding="sync" referrerPolicy="no-referrer" onError={() => setBroken(src)} />
        : [...name][0].toUpperCase()}
    </span>
  );
}
