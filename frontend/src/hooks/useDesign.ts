import { useCallback, useEffect, useRef, useState, type ComponentType } from "react";
import { flushSync } from "react-dom";
import { still } from "../components/jukebox/feel";
import type { OriginalDashboardProps } from "../components/OriginalDashboard";
import "../components/turn.css";

const KEY = "jacky:design";
type Original = ComponentType<OriginalDashboardProps>;

// Loaded only for those who turn to it; kept, so that the next turn is instant.
let loaded: Original | null = null;
const load = async () => (loaded ??= (await import("../components/OriginalDashboard")).OriginalDashboard);

function prefersOriginal(): boolean {
  try {
    return localStorage.getItem(KEY) === "original";
  } catch {
    return false;
  }
}

function remember(original: boolean) {
  try {
    if (original) localStorage.setItem(KEY, "original");
    else localStorage.removeItem(KEY);
  } catch {
    // Storage unavailable: the choice lasts as long as the page does.
  }
}

/**
 * Turn the page over like a record: `swap` puts the other side in place while
 * the browser holds a picture of this one, and turn.css turns the pictures.
 * At once for readers who asked for less motion, or whose browser cannot.
 */
async function turnOver(to: "original" | "new", swap: () => void) {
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
  // Rejects when the browser skips the turning, as in a hidden tab; the side
  // is changed all the same.
  turning.ready.catch(() => {});
  try {
    await turning.finished;
  } finally {
    delete root.dataset.turn;
  }
}

/** Which side of the dashboard is up: the new design, or the original one. */
export function useDesign() {
  // `undefined` while the original, chosen on an earlier visit, is on its way.
  const [shown, setShown] = useState<{ side: Original | null | undefined }>(() => ({
    side: prefersOriginal() ? (loaded ?? undefined) : null,
  }));
  const waiting = shown.side === undefined;
  useEffect(() => {
    if (!waiting) return;
    let gone = false;
    load().then(
      (side) => !gone && setShown({ side }),
      () => !gone && setShown({ side: null }),
    );
    return () => {
      gone = true;
    };
  }, [waiting]);

  const turning = useRef(false);
  const original = !!shown.side;
  /** Rejects when the other side could not be loaded; this one stays up. */
  const turn = useCallback(async () => {
    if (turning.current) return;
    turning.current = true;
    try {
      const side = original ? null : await load();
      remember(!!side);
      await turnOver(side ? "original" : "new", () => setShown({ side }));
    } finally {
      turning.current = false;
    }
  }, [original]);
  /** Called when a turn seems near, so that the press need not wait for it. */
  const warm = useCallback(() => void load().catch(() => {}), []);

  return { Original: shown.side, turn, warm };
}
