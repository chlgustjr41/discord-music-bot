import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import { Check, ChevronLeft, ChevronRight, Circle } from "lucide-react";
import { Picture } from "./kit";
import { closeMenu, menuNow, watchMenu, type Choice, type Opened } from "./menus";
import { cx, isPhone } from "./tools";

/** Where the open menu is drawn: one place, on top of everything. */
export function MenuHost() {
  const menu = useSyncExternalStore(watchMenu, menuNow);
  const [count, setCount] = useState(0);
  const [shown, setShown] = useState(menu);
  // Another menu starts at its own top, not in the last one's submenu.
  if (shown !== menu) {
    setShown(menu);
    setCount(count + 1);
  }
  useEffect(() => () => closeMenu(false), []);
  return menu && <Pop key={count} menu={menu} />;
}

function Pop({ menu }: { menu: Opened }) {
  const [sub, setSub] = useState<Choice | null>(null);
  const box = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    try {
      el.showPopover?.();
    } catch {
      // Shown already.
    }
    const place = () => {
      // On a phone a menu is a sheet at the bottom: side.css puts it there.
      if (isPhone() && menu.items) return el.removeAttribute("style");
      el.style.maxHeight = "none";
      const [w, h] = [el.offsetWidth, el.offsetHeight];
      const r = menu.under?.getBoundingClientRect();
      const x = r ? (r.left + w > window.innerWidth - 12 ? r.right - w : r.left) : menu.x;
      let y = r ? r.bottom + 8 : menu.y;
      if (y + h > window.innerHeight - 12) {
        y = r && r.top - h - 8 > 8 ? r.top - h - 8 : Math.max(12, window.innerHeight - h - 12);
      }
      el.style.maxHeight = `${window.innerHeight - 24}px`;
      el.style.left = `${Math.max(12, Math.min(window.innerWidth - w - 12, x))}px`;
      el.style.top = `${y}px`;
    };
    place();
    (el.querySelector<HTMLElement>("[data-first]") ??
      (menu.items && el.querySelector<HTMLElement>("[role^=menuitem]:not(:disabled)")) ?? el).focus({ preventScroll: true });
    const outside = (e: PointerEvent) => {
      if (!el.contains(e.target as Node) && !menu.under?.contains(e.target as Node)) closeMenu(false);
    };
    const escape = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      menu.onEscape?.();
      closeMenu();
    };
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("keydown", escape, true);
    window.addEventListener("resize", place);
    const watch = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    watch?.observe(el);
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("resize", place);
      watch?.disconnect();
    };
  }, [menu]);

  // Into a submenu: on its first line, after "Back".
  useLayoutEffect(() => {
    const lines = box.current?.querySelectorAll<HTMLElement>("[role^=menuitem]");
    if (sub) (lines?.[1] ?? lines?.[0])?.focus();
  }, [sub]);

  const walk = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!menu.items || !box.current) return;
    const all = [...box.current.querySelectorAll<HTMLElement>("[role^=menuitem]:not(:disabled)")];
    const i = all.indexOf(document.activeElement as HTMLElement);
    const to = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: all.length - 1 }[e.key];
    if (to !== undefined && all.length) {
      e.preventDefault();
      all[(to + all.length) % all.length].focus();
    }
    if (e.key === "ArrowLeft" && sub) setSub(null);
    if (e.key === "ArrowRight" && all[i]?.dataset.sub) all[i].click();
    if (e.key === "Tab") {
      e.preventDefault();
      closeMenu();
    }
  };
  const row = (x: Choice, key: number) => {
    const Icon = x.on ? Check : (x.icon ?? Circle);
    return (
      <button type="button" key={key} role={x.on === undefined ? "menuitem" : "menuitemradio"} aria-checked={x.on}
        className={cx("item", x.kind)} disabled={x.off} data-sub={x.items ? "1" : undefined}
        aria-haspopup={x.items ? "menu" : undefined}
        onClick={() => {
          if (x.items) return setSub(x);
          closeMenu();
          x.run?.();
        }}>
        {x.dot === undefined
          ? <Icon aria-hidden="true" size={24} style={x.on || x.icon ? undefined : { opacity: 0 }} />
          : <i className={`spot t${x.dot < 0 ? "x" : x.dot}`} />}
        <span>{x.text}</span>
        {x.note !== undefined && <small>{x.note}</small>}
        {x.items && <ChevronRight aria-hidden="true" size={22} />}
      </button>
    );
  };
  const items = sub?.items ?? menu.items;
  return (
    <div className={cx("pop", menu.items ? "menu" : "panel", menu.kind)} popover="manual" ref={box} tabIndex={-1}
      role={menu.items ? "menu" : "dialog"} aria-label={menu.label} onKeyDown={walk}
      onContextMenu={(e) => {
        // A right-click on the menu itself is not one on what lies under it.
        e.stopPropagation();
        if (menu.items) e.preventDefault();
      }}>
      {menu.head && !sub && (
        <div className="menu-head">
          {menu.head.song && <Picture song={menu.head.song} />}
          <div><b>{menu.head.title}</b><span>{menu.head.note}</span></div>
        </div>
      )}
      {items ? (
        <div className={cx("items", sub && "deeper")} key={sub ? "sub" : "top"}>
          {sub && (
            <button type="button" role="menuitem" className="item" onClick={() => setSub(null)}>
              <ChevronLeft aria-hidden="true" size={24} /><span>Back</span>
            </button>
          )}
          {sub && <p className="menu-name">{sub.text}</p>}
          {items.map((x, i) => (!x ? null : x === "-" ? <hr key={i} /> : row(x, i)))}
        </div>
      ) : menu.view?.()}
    </div>
  );
}
