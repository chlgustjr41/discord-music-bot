import { useState } from "react";
import { useAiBuild } from "../../hooks/useAiBuild";
import { isFinished } from "../../lib/aiBuild";
import type { AiBuild } from "../../types";
import { morph } from "./tools";

export type MakerSize = "pill" | "card" | "full";

export interface Maker {
  build: AiBuild | null;
  size: MakerSize;
  resize: (size: MakerSize) => void;
  /** Puts away a playlist that is done. */
  hide: () => void;
}

/** The AI playlist being made, and how much of the page it takes. One that
 *  was finished before the reader's eyes stays until it is put away. */
export function useMaker(serverId: string): Maker {
  const [size, setSize] = useState<MakerSize>("card");
  const [stays, setStays] = useState("");
  const [hidden, setHidden] = useState("");
  const [last, setLast] = useState("");
  const got = useAiBuild(serverId, size === "full" || !!stays);
  const build = got && got.id !== hidden ? got : null;
  const over = build && isFinished(build) ? build.id : "";
  if (got && stays !== over) setStays(over);
  if (build && build.id !== last) {
    setLast(build.id);
    setSize("card");
  }
  return {
    build, size,
    resize: (next) => morph("maker", () => setSize(next)),
    hide: () => morph("maker", () => {
      setHidden(got?.id ?? "");
      setStays("");
      setSize("card");
    }),
  };
}
