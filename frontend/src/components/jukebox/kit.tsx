import {
  useEffect, useLayoutEffect, useRef, useState,
  type CSSProperties, type InputHTMLAttributes, type KeyboardEvent, type ReactNode,
} from "react";
import { Check, ChevronDown, Ellipsis, type LucideIcon } from "lucide-react";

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
            : // `close` reads its refs when it is called, by a press; not now.
              // eslint-disable-next-line react-hooks/refs
              children?.(close)}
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
