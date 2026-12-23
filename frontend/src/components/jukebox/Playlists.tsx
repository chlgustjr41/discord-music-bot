import type { AiBuild } from "../../types";

export interface PlaylistsProps {
  phone: boolean;
  cols: number;
  /** Which is open: `saved:<name>`, `ai:<name>`, `build` (the one being made), or none. */
  open: string | null;
  setOpen: (open: string | null) => void;
  /** The AI playlist being made now, if any. */
  build: AiBuild | null;
}

/** Place 2: the playlists. */
export function Playlists(_: PlaylistsProps) {
  return <div className="panel" />;
}
