import { useEffect, useState } from "react";

/** Is motion to be kept still for this reader? */
export const still = () =>
  typeof window.matchMedia === "function" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Is the reader typing somewhere? Then single keys are theirs, not shortcuts. */
export const typing = (event: { target: EventTarget | null }) =>
  event.target instanceof Element &&
  !!event.target.closest("input, select, textarea, [contenteditable]");

export function useMedia(query: string): boolean {
  const [matches, setMatches] = useState(
    () => typeof window.matchMedia === "function" && window.matchMedia(query).matches,
  );
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const list = window.matchMedia(query);
    const changed = () => setMatches(list.matches);
    list.addEventListener("change", changed);
    return () => list.removeEventListener("change", changed);
  }, [query]);
  return matches;
}

// ── the record that flies to the queue ─────────────────────────────────

const SVG = "http://www.w3.org/2000/svg";

/**
 * A small record leaves the thing that was pressed and drops into the
 * queue (or, on a phone, into the player's bar): the answer to "where did
 * my song go?". Skipped for readers who asked for less motion.
 */
export function drop(from: Element | null | undefined, colour = "#b6b4dc"): void {
  if (!from || still()) return;
  const a = from.getBoundingClientRect();
  const to = document.querySelector("[data-drop]")?.getBoundingClientRect();
  const home = document.querySelector(".jb");
  if (!a.width || !to || !home || typeof document.body.animate !== "function") return;
  const el = document.createElement("div");
  el.className = "fly";
  const svg = document.createElementNS(SVG, "svg");
  for (const [k, v] of [["width", "44"], ["height", "44"], ["viewBox", "0 0 200 200"], ["aria-hidden", "true"]]) {
    svg.setAttribute(k, v);
  }
  for (const [r, fill] of [["100", "#07080b"], ["74", colour], ["13", "#13151c"]]) {
    const circle = document.createElementNS(SVG, "circle");
    for (const [k, v] of [["cx", "100"], ["cy", "100"], ["r", r], ["fill", fill]]) circle.setAttribute(k, v);
    svg.append(circle);
  }
  el.append(svg);
  home.append(el);
  const x0 = a.left + 4;
  const y0 = a.top + a.height / 2 - 22;
  const x1 = to.left + 12;
  const y1 = Math.min(to.bottom, window.innerHeight) - 56;
  const run = el.animate(
    [
      { transform: `translate(${x0}px,${y0}px) scale(.6)` },
      { transform: `translate(${x0 - 20}px,${y0 - 30}px) scale(1.15) rotate(-60deg)`, offset: 0.25, easing: "cubic-bezier(.5,0,.8,.6)" },
      { transform: `translate(${x1}px,${y1}px) scale(.85) rotate(-420deg)` },
    ],
    { duration: 520 },
  );
  const end = () => el.remove();
  run.onfinish = end;
  run.oncancel = end;
}
