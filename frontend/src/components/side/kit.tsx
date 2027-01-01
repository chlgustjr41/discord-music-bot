import { useEffect, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type RefObject } from "react";
import { Music, Search, Undo2, X, type LucideIcon } from "lucide-react";
import { useJukebox } from "../jukebox/session";
import { Flag } from "./Flag";
import { cx, isTouch, pictureOf, useLine } from "./tools";
import { useTurn } from "./useTurn";

type Press = ButtonHTMLAttributes<HTMLButtonElement> & { "data-spot"?: string };

/** A song's picture, or a note on a plain ground when it has none. */
export function Picture({ song, big }: { song: { url?: string; thumbnail?: string }; big?: boolean }) {
  const src = pictureOf(song, big);
  const [broken, setBroken] = useState<string | null>(null);
  if (!src || broken === src) {
    return <span className="pic none" aria-hidden="true"><Music size={24} /></span>;
  }
  return (
    <img className="pic" src={src} alt="" draggable={false} loading="lazy" decoding="async" referrerPolicy="no-referrer"
      onError={() => setBroken(src)} />
  );
}

/** A button that says in words what it does. */
export function Button({ icon: Icon, kind, on, children, className, ...rest }: Press & {
  icon?: LucideIcon;
  kind?: "strong" | "danger" | "quiet" | "back";
  on?: boolean;
}) {
  return (
    <button type="button" className={cx("btn", kind, on && "on", className)} {...rest}>
      {Icon && <Icon aria-hidden="true" size={24} />}
      <span>{children}</span>
    </button>
  );
}

/** A button that is a picture; its words show when it is pointed at. */
export function IconButton({ icon: Icon, tip, kind, on, size = 26, ...rest }: Omit<Press, "children"> & {
  icon: LucideIcon;
  tip: string;
  kind?: string;
  on?: boolean;
  size?: number;
}) {
  return (
    <button type="button" className={cx("icon", kind, on && "on")} aria-label={tip} data-tip={tip} {...rest}>
      <Icon aria-hidden="true" size={size} />
    </button>
  );
}

/** Where one types what to look for. As soon as there is something in it, a
 *  cross at its end empties it. */
export function SearchField({ value, set, label, box, over, spot, ...rest }: Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "type"> & {
  value: string;
  set: (value: string) => void;
  label: string;
  box?: RefObject<HTMLInputElement | null>;
  /** Laid over the text, as the place where somebody else is typing. */
  over?: ReactNode;
  /** Its name, when it is the same field for everybody. */
  spot?: string;
}) {
  const turn = useTurn(spot);
  const own = useRef<HTMLInputElement>(null);
  const input = box ?? own;
  return (
    <label className={cx("field", turn.by && "taken")}>
      <Search aria-hidden="true" size={28} />
      <span className="typed">
        <input ref={input} type="search" enterKeyHint="search" autoComplete="off" value={value} aria-label={label}
          onChange={(e) => set(e.target.value)} {...rest} {...turn.field} />
        {over || (turn.by && <Flag id={turn.by} does="is typing" />)}
      </span>
      {value && !turn.by && (
        <IconButton icon={X} tip="Clear the search"
          // The field keeps the focus, and a phone its keyboard as it is.
          onPointerDown={(e) => e.preventDefault()}
          onClick={() => {
            set("");
            if (!isTouch()) input.current?.focus({ preventScroll: true });
          }} />
      )}
    </label>
  );
}

/**
 * A search that stays in sight above what it finds, however far one scrolls.
 * With other words that list is another one, so it is shown from its start.
 */
export function Seek({ words, className, children }: { words: string; className?: string; children: ReactNode }) {
  const start = useRef<HTMLSpanElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const was = useRef(words);
  useLayoutEffect(() => {
    if (was.current === words) return;
    was.current = words;
    const [from, to] = [start.current, bar.current];
    // Apart from its place, it is held at the top: the start is out of sight.
    if (from && to && to.getBoundingClientRect().top - from.getBoundingClientRect().top > 1) {
      from.scrollIntoView({ block: "start" });
    }
  }, [words]);
  return (
    <>
      <span className="seek-start" ref={start} />
      <div className={cx("seek", className)} ref={bar}>{children}</div>
    </>
  );
}

/** Something that is so, shown where a button would stand. */
export const Mark = ({ icon: Icon, tip }: { icon: LucideIcon; tip: string }) => (
  <span className="icon in" role="img" aria-label={tip} data-tip={tip}><Icon aria-hidden="true" size={28} /></span>
);

export interface ChipOption<Id extends string> {
  id: Id;
  text: string;
  count?: number;
}

/** A row of choices, of which one holds. */
export function Chips<Id extends string>({ options, value, set, label }: {
  options: ChipOption<Id>[];
  value: Id;
  set: (id: Id) => void;
  label: string;
}) {
  const [row, at] = useLine<HTMLDivElement>(value + options.length);
  return (
    <div className="chips" role="group" aria-label={label} ref={row}>
      {options.map(({ id, text, count }) => (
        <button type="button" key={id} aria-pressed={id === value} onClick={() => set(id)}>
          {text}{count !== undefined && <small>{count.toLocaleString("en-US")}</small>}
        </button>
      ))}
      {at && <Line {...at} />}
    </div>
  );
}

/** The line under the chosen one; it slides along to the next. */
export const Line = ({ left, width }: { left: number; width: number }) => (
  <i className="line" aria-hidden="true" style={{ transform: `translateX(${left}px)`, width }} />
);

/** What to say, and to do, where a list would be. */
export const Nothing = ({ title, children }: { title: ReactNode; children?: ReactNode }) => (
  <div className="nothing"><h3>{title}</h3>{children}</div>
);

/** What was just done, with a way back where there is one. */
export function Toast() {
  const { toast } = useJukebox();
  return (
    <div className="toast-place" role="status">
      {toast && (
        <div className="toast" key={toast.key}>
          <p>{toast.text}</p>
          {toast.undo && <Button icon={Undo2} onClick={toast.undo}>Undo</Button>}
        </div>
      )}
    </div>
  );
}

/** The words of whatever is pointed at, or reached with the keyboard: any
 *  element with `data-tip`. One for the whole dashboard. */
export function Tips() {
  const [tip, setTip] = useState<{ el: Element; text: string } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let shown: Element | null = null;
    // What was pressed says nothing more until the pointer has left it: its
    // menu may be open under it.
    let pressed: Element | null = null;
    const show = (el: Element | null | undefined, wait: number) => {
      const next = el ?? null;
      if (next === shown) return;
      shown = next;
      clearTimeout(timer);
      setTip(null);
      const text = next?.getAttribute("data-tip");
      if (next && text) timer = setTimeout(() => next.isConnected && setTip({ el: next, text }), wait);
    };
    const off = () => show(null, 0);
    const tipped = (e: Event) => (e.target as Element).closest?.("[data-tip]") ?? null;
    const press = (e: PointerEvent) => {
      off();
      pressed = tipped(e);
    };
    const over = (e: PointerEvent) => {
      // Nor is there a word on anything while something is dragged across it.
      if (e.pointerType !== "mouse" || e.buttons) return;
      const el = tipped(e);
      if (el && el === pressed) return;
      pressed = null;
      show(el, 280);
    };
    const focus = (e: FocusEvent) => {
      const el = tipped(e);
      if (el?.matches(":focus-visible")) show(el, 0);
    };
    const keys = (e: KeyboardEvent) => {
      if (e.key === "Escape") off();
    };
    window.addEventListener("pointerover", over, true);
    window.addEventListener("focusin", focus, true);
    window.addEventListener("focusout", off, true);
    window.addEventListener("pointerdown", press, true);
    window.addEventListener("scroll", off, true);
    window.addEventListener("keydown", keys, true);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pointerover", over, true);
      window.removeEventListener("focusin", focus, true);
      window.removeEventListener("focusout", off, true);
      window.removeEventListener("pointerdown", press, true);
      window.removeEventListener("scroll", off, true);
      window.removeEventListener("keydown", keys, true);
    };
  }, []);
  useLayoutEffect(() => {
    const el = box.current;
    if (!tip || !el) return;
    try {
      el.showPopover?.();
    } catch {
      // Shown already.
    }
    const r = tip.el.getBoundingClientRect();
    const [w, h] = [el.offsetWidth, el.offsetHeight];
    el.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, r.left + r.width / 2 - w / 2))}px`;
    el.style.top = `${r.bottom + h + 14 < window.innerHeight ? r.bottom + 8 : r.top - h - 8}px`;
  }, [tip]);
  return tip && <div className="tip" popover="manual" role="presentation" ref={box} key={tip.text}>{tip.text}</div>;
}
