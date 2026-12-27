import { useLayoutEffect } from "react";
import { recall } from "./tools";
import type { Choices, DiscFace, Look } from "./context";

/** What the reader chose on an earlier visit. */
export const recallChoices = (): Choices => ({
  look: recall<Look>("look", "dark"), size: recall("size", 1), disc: recall<DiscFace>("disc", "label"),
});

/** Gives the page around the design its colours and its text size. */
export function usePage({ look, size }: Pick<Choices, "look" | "size">) {
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.classList.add("sd-open");
    root.dataset.look = look;
    root.dataset.big = String(size > 1);
    root.style.fontSize = `${size * 100}%`;
  }, [look, size]);
  // The other designs have their own page: leave nothing of this one behind.
  useLayoutEffect(() => () => {
    const root = document.documentElement;
    root.classList.remove("sd-open", "sd-grabbing", "sd-carrying", "sd-over", "sd-filing");
    for (const name of ["look", "big", "move"]) delete root.dataset[name];
    root.style.removeProperty("font-size");
  }, []);
}
