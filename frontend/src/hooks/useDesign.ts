import { useCallback, useEffect, useRef, useState, type ComponentType } from "react";
import { flushSync } from "react-dom";
import { DESIGNS, type Design, type DesignProps } from "../components/design";
import { still } from "../components/jukebox/feel";
import { Side } from "../components/side/Side";
import "../components/turn.css";

const KEY = "jacky:design";
type View = ComponentType<DesignProps>;

// The first design comes with the page. The others are loaded only for those
// who turn to them, and kept, so that the next turn is instant.
const loaded: Partial<Record<Design, View>> = { side: Side };
const loaders: Record<Design, () => Promise<View>> = {
  side: async () => Side,
  jukebox: async () => (await import("../components/jukebox/Jukebox")).Jukebox,
  original: async () => (await import("../components/OriginalDashboard")).OriginalDashboard,
};
const load = async (design: Design) => (loaded[design] ??= await loaders[design]());

const after = (design: Design) => DESIGNS[(DESIGNS.indexOf(design) + 1) % DESIGNS.length];

function chosen(): Design {
  try {
    const kept = localStorage.getItem(KEY);
    return DESIGNS.find((d) => d === kept) ?? DESIGNS[0];
  } catch {
    return DESIGNS[0];
  }
}

function remember(design: Design) {
  try {
    if (design === DESIGNS[0]) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, design);
  } catch {
    // Storage unavailable: the choice lasts as long as the page does.
  }
}

/**
 * Turn the page over like a record: `swap` puts the next design in place while
 * the browser holds a picture of this one, and turn.css turns the pictures.
 * At once for readers who asked for less motion, or whose browser cannot.
 */
async function turnOver(to: Design, swap: () => void) {
  const root = document.documentElement;
  const change = () => {
    flushSync(swap);
    window.scrollTo(0, 0);
    // The button that was pressed is gone; its counterpart takes the focus.
    document.querySelector<HTMLElement>("[data-turn-over]")?.focus({ preventScroll: true });
  };
  if (still() || typeof document.startViewTransition !== "function") return change();
  root.dataset.turn = to;
  const turning = document.startViewTransition(change);
  // Rejects when the browser skips the turning, as in a hidden tab; the design
  // is changed all the same.
  turning.ready.catch(() => {});
  try {
    await turning.finished;
  } finally {
    delete root.dataset.turn;
  }
}

/** Which design of the dashboard is up, and the way to the next one. */
export function useDesign() {
  const [design, setDesign] = useState(chosen);
  // Undefined while a design chosen on an earlier visit is on its way.
  const [View, setView] = useState<View | undefined>(() => loaded[design]);
  useEffect(() => {
    if (View) return;
    let gone = false;
    load(design).then(
      (view) => !gone && setView(() => view),
      () => {
        if (gone) return;
        setDesign(DESIGNS[0]);
        setView(() => Side);
      },
    );
    return () => {
      gone = true;
    };
  }, [design, View]);

  const turning = useRef(false);
  /** Rejects when the next design could not be loaded; this one stays up. */
  const turn = useCallback(async () => {
    if (turning.current) return;
    turning.current = true;
    try {
      const next = after(design);
      const view = await load(next);
      remember(next);
      await turnOver(next, () => {
        setDesign(next);
        setView(() => view);
      });
    } finally {
      turning.current = false;
    }
  }, [design]);
  /** Called when a turn seems near, so that the press need not wait for it. */
  const warm = useCallback(() => void load(after(design)).catch(() => {}), [design]);

  return { design, View, turn, warm };
}
