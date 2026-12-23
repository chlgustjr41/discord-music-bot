import {
  useEffect, useLayoutEffect, useRef, useState,
  type CSSProperties, type InputHTMLAttributes, type KeyboardEvent, type ReactNode,
} from "react";
import { Check, ChevronDown, Ellipsis, type LucideIcon } from "lucide-react";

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

// ── menus ──────────────────────────────────────────────────────────────

export type MenuItem =
  | "-"
  | false
  | null
  | undefined
  | {
      icon?: LucideIcon;
      /** A dot in an area's colour instead of an icon. */
      dot?: number;
      text: string;
      run: () => void;
      /** Cannot be chosen now. */
      off?: boolean;
      /** Destroys something: set apart in colour. */
      apart?: boolean;
      /** A choice that is on (a tick) or off. */
      on?: boolean;
      count?: number | string;
    };

interface MenuProps {
  label: string;
  icon?: LucideIcon;
  text?: string;
  cls?: string;
  /** A menu of things to do; or give children for a free panel. */
  items?: MenuItem[];
  children?: (close: (back?: boolean) => void) => ReactNode;
  open?: boolean;
  setOpen?: (open: boolean) => void;
  disabled?: boolean;
  tabIndex?: number;
  /** Where the focus goes back to, when not to the button. */
  back?: () => HTMLElement | null;
  /** Show a dot of this area colour and a chevron in place of the icon. */
  dot?: number;
  width?: number;
}

/**
 * A button with a panel in the top layer, so that nothing can cut it off.
 * Give `items` for a menu, or children (a function of close) for a panel.
 */
export function Menu({
  label, icon: Icon = Ellipsis, text, cls = "ico", items, children, open: held, setOpen: hold,
  disabled, tabIndex, back, dot, width,
}: MenuProps) {
  const [own, setOwn] = useState(false);
  const open = held ?? own;
  const set = hold ?? setOwn;
  const wrap = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const close = (toButton?: boolean) => {
    set(false);
    if (toButton) (back ? back() : button.current)?.focus();
  };
  const closing = useRef(close);
  useEffect(() => {
    closing.current = close;
  });

  useLayoutEffect(() => {
    const panel = pop.current;
    const from = button.current;
    if (!open || !panel || !from) return;
    try {
      panel.showPopover?.();
    } catch {
      // Already shown, or a browser without popovers: it is laid out below anyway.
    }
    const put = () => {
      const r = from.getBoundingClientRect();
      const w = panel.offsetWidth;
      const h = panel.offsetHeight;
      const below = r.bottom + 6 + h <= window.innerHeight - 8;
      const left = r.width > 100 ? r.left : r.right - w;
      panel.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, left))}px`;
      panel.style.top = `${Math.max(8, below ? r.bottom + 6 : r.top - h - 6)}px`;
    };
    put();
    const watch = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(put);
    watch?.observe(panel);
    window.addEventListener("resize", put);
    (panel.querySelector<HTMLElement>("[aria-checked=true]") ??
      panel.querySelector<HTMLElement>("button, select, input"))?.focus();
    const outside = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) closing.current();
    };
    const escape = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      closing.current(true);
    };
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("keydown", escape, true);
    return () => {
      watch?.disconnect();
      window.removeEventListener("resize", put);
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("keydown", escape, true);
    };
  }, [open]);

  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!items) return;
    if (e.key === "Tab") return close(true);
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (!step || !pop.current) return;
    e.preventDefault();
    const all = [...pop.current.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
    all[(all.indexOf(document.activeElement as HTMLButtonElement) + step + all.length) % all.length]?.focus();
  };

  return (
    <span className="menuwrap" ref={wrap} onClick={(e) => e.stopPropagation()}>
      <button ref={button} type="button" className={cls} aria-label={label} title={label}
        aria-haspopup={items ? "menu" : "dialog"} aria-expanded={open} disabled={disabled}
        tabIndex={tabIndex} onClick={() => (open ? close() : set(true))}>
        {dot === undefined ? <Icon aria-hidden="true" size={20} /> : <span className={`dot r${dot < 0 ? "x" : dot}`} />}
        {text && <span className="txt">{text}</span>}
        {dot !== undefined && <ChevronDown aria-hidden="true" size={18} />}
      </button>
      {open && (
        <div className="pop" popover="manual" ref={pop} role={items ? "menu" : "dialog"} aria-label={label}
          style={width ? { width } : undefined} onKeyDown={keys}>
          {items
            ? items.map((item, i) => {
                if (!item) return null;
                if (item === "-") return <hr key={i} />;
                const ItemIcon = item.icon;
                return (
                  <button key={i} type="button" className={"item" + (item.apart ? " apart" : "")}
                    role={item.on === undefined ? "menuitem" : "menuitemcheckbox"} aria-checked={item.on}
                    disabled={item.off}
                    onClick={() => {
                      close(true);
                      item.run();
                    }}>
                    {ItemIcon ? <ItemIcon aria-hidden="true" size={20} /> : <span className={`dot r${item.dot === undefined || item.dot < 0 ? "x" : item.dot}`} />}
                    <span>{item.text}</span>
                    {(item.on || item.count !== undefined) && (
                      <span className="end">{item.on ? <Check aria-hidden="true" size={18} /> : item.count}</span>
                    )}
                  </button>
                );
              })
            : children?.(close)}
        </div>
      )}
    </span>
  );
}

// ── small controls ─────────────────────────────────────────────────────

type RangeProps = Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "min" | "max" | "value"> & {
  value: number;
  max: number;
};

export function Range({ value, max, style, ...rest }: RangeProps) {
  const share = max > 0 ? Math.max(0, Math.min(100, (value / max) * 100)) : 0;
  return (
    <input type="range" min={0} max={max} value={value}
      style={{ ...style, "--p": `${share}%` } as CSSProperties} {...rest} />
  );
}

export function Switch({ on, set, label, disabled }: {
  on: boolean;
  set: () => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button type="button" className="switch" role="switch" aria-checked={on} aria-label={label}
      title={label} disabled={disabled} onClick={set} />
  );
}

/**
 * A real modal dialog: Escape, focus and the page behind are the browser's
 * job; a press on the backdrop closes it. `className` styles it.
 */
export function Dialog({ open, onClose, label, className, children }: {
  open: boolean;
  onClose: () => void;
  label: string;
  className?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      if (typeof d.showModal === "function") d.showModal();
      else d.setAttribute("open", "");
    }
    if (!open && d.open) {
      if (typeof d.close === "function") d.close();
      else d.removeAttribute("open");
    }
  }, [open]);
  return (
    <dialog ref={ref} className={className} aria-label={label} onClose={onClose}
      onPointerDown={(e) => {
        const d = ref.current;
        if (!d || e.target !== d) return;
        const r = d.getBoundingClientRect();
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) onClose();
      }}>
      {open && children}
    </dialog>
  );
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
