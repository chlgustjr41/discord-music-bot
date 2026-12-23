import type { RefObject } from "react";
import type { Draft } from "./session";

export interface PlaylistEditProps {
  draft: Draft;
  /**
   * Set this to a function the shell asks before closing: return true to
   * stay open (unsaved changes). `asked` is true when the reader pressed
   * outside, false when Escape already shut the dialog.
   */
  guard: RefObject<((asked: boolean) => boolean) | null>;
  close: () => void;
}

/** A playlist being made or changed, inside the wide dialog. */
export function PlaylistEdit(_: PlaylistEditProps) {
  return <div className="boxin" />;
}
