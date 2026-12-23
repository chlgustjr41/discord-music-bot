import { still } from "./feel";
import { MAP_FONT, SHINE_MS, layOut, mostZoom, paint, placer, styleOf, type Scene, type View } from "./mapView";

export interface MapHooks {
  /** A song is pointed at, at this spot of the canvas; -1 for none. */
  onPoint: (index: number, x: number, y: number) => void;
  /** A song is pressed; -1 when the press hit none. */
  onPick: (index: number) => void;
  /** How far in one is now, and whether there is further to go. */
  onZoom: (k: number, most: number) => void;
  /** An area's name is pressed; without this it is like any empty spot. */
  onSign?: (area: number) => void;
}

/** How long the map takes to glide to another view. */
const GLIDE_MS = 420;

/** Whether two scenes look alike. Their lists are made anew only when they change. */
const same = (a: Scene, b: Scene) =>
  a.tones.join() === b.tones.join() &&
  (Object.keys(a) as (keyof Scene)[]).every((k) => k === "tones" || a[k] === b[k]);

/**
 * The map on its canvas: what one sees of it, and the hands on it. It lives
 * outside of React because it answers every move of a pointer; React gives it
 * a scene and hears what was pointed at and pressed.
 */
export class MapEngine {
  private canvas: HTMLCanvasElement;
  private hooks: MapHooks;
  private scene: Scene | null = null;
  private view: View = { k: 1, x: 0, y: 0 };
  private laid: ReturnType<typeof layOut> | null = null;
  private since = 0;
  private frame = 0;
  private gliding = 0;
  private hands = new Map<number, [number, number]>();
  private moved = 0;
  private watch: ResizeObserver | null = null;

  constructor(canvas: HTMLCanvasElement, hooks: MapHooks) {
    this.canvas = canvas;
    this.hooks = hooks;
    // Not React handlers: the wheel must be stopped from scrolling the page.
    canvas.addEventListener("wheel", this.wheel, { passive: false });
    canvas.addEventListener("pointerdown", this.down);
    canvas.addEventListener("pointermove", this.move);
    canvas.addEventListener("pointerup", this.up);
    canvas.addEventListener("pointercancel", this.up);
    canvas.addEventListener("pointerleave", this.leave);
    canvas.addEventListener("blur", this.leave);
    canvas.addEventListener("keydown", this.keys);
    if (typeof ResizeObserver !== "undefined") {
      this.watch = new ResizeObserver(() => {
        this.keepIn();
        this.redraw();
      });
      this.watch.observe(canvas);
    }
    document.fonts?.load(MAP_FONT).then(() => this.redraw(), () => {});
  }

  destroy(): void {
    cancelAnimationFrame(this.frame);
    cancelAnimationFrame(this.gliding);
    this.watch?.disconnect();
    const c = this.canvas;
    c.removeEventListener("wheel", this.wheel);
    c.removeEventListener("pointerdown", this.down);
    c.removeEventListener("pointermove", this.move);
    c.removeEventListener("pointerup", this.up);
    c.removeEventListener("pointercancel", this.up);
    c.removeEventListener("pointerleave", this.leave);
    c.removeEventListener("blur", this.leave);
    c.removeEventListener("keydown", this.keys);
  }

  show(scene: Scene): void {
    const was = this.scene;
    if (was && same(was, scene)) return;
    this.scene = scene;
    if (scene.style && scene.style !== was?.style) {
      document.fonts?.load(scene.style.signFont).then(() => this.redraw(), () => {});
    }
    if (was?.shine?.key !== scene.shine?.key) this.since = performance.now();
    if (was && scene.chosen >= 0 && scene.chosen !== was.chosen) this.reveal(scene.chosen);
    this.redraw();
  }

  /** Go to a song: close enough to tell it from its neighbours. */
  visit(index: number): void {
    const [x, y] = this.spot(index, { k: 1, x: 0, y: 0 });
    const [W, H] = this.size();
    const k = Math.max(this.view.k, Math.max(2, this.most() * 0.4));
    this.view = { k, x: W / 2 - x * k, y: H / 2 - y * k };
    this.keepIn();
    this.zoomed();
  }

  /** Closer (above 1) or further away, around a spot: by itself, the chosen song or the middle. */
  zoom(factor: number, at?: [number, number]): void {
    if (!this.scene) return;
    const [W, H] = this.size();
    const v = this.view;
    const was = v.k;
    const [cx, cy] = at ?? (this.scene.chosen >= 0 ? this.spot(this.scene.chosen) : [W / 2, H / 2]);
    v.k = Math.max(1, Math.min(this.most(), v.k * factor));
    const r = v.k / was;
    v.x = cx - (cx - v.x) * r;
    v.y = cy - (cy - v.y) * r;
    this.keepIn();
    this.zoomed();
  }

  /** The same, gliding there; a factor below a tenth shows the whole map. */
  glide(factor: number): void {
    const [W, H] = this.size();
    const { k, x, y } = this.view;
    const to = Math.max(1, Math.min(this.most(), k * factor));
    const [cx, cy] = this.scene && this.scene.chosen >= 0 ? this.spot(this.scene.chosen) : [W / 2, H / 2];
    this.glideTo({ k: to, x: cx - ((cx - x) / k) * to, y: cy - ((cy - y) / k) * to });
  }

  /** Go so close to an area that it fills the frame. Its few songs that lie far off do not count. */
  enter(area: number): void {
    if (!this.scene) return;
    const [W, H] = this.size();
    const whole = { k: 1, x: 0, y: 0 };
    const spots = this.scene.songs.flatMap((s, i) => (s.region === area ? [this.spot(i, whole)] : []));
    if (!spots.length) return;
    const span = (axis: 0 | 1) => {
      const all = spots.map((p) => p[axis]).sort((a, b) => a - b);
      const cut = Math.floor(all.length * 0.06);
      return [all[cut], all[all.length - 1 - cut]];
    };
    const [l, r] = span(0);
    const [t, b] = span(1);
    const k = Math.max(1.5, Math.min(this.most(), 3.2, 0.8 * Math.min(W / (r - l + 60), H / (b - t + 60))));
    this.glideTo({ k, x: W / 2 - ((l + r) / 2) * k, y: H / 2 - ((t + b) / 2) * k });
  }

  /** The song at a spot of the page, or -1. */
  at(e: { clientX: number; clientY: number }): number {
    return this.hit(e, 24);
  }

  private glideTo(to: View): void {
    cancelAnimationFrame(this.gliding);
    const from = { ...this.view };
    const since = performance.now();
    const step = (now: number) => {
      const p = still() ? 1 : Math.min(1, Math.max(0, (now - since) / GLIDE_MS));
      const e = 1 - (1 - p) ** 3;
      this.view = {
        k: from.k + (to.k - from.k) * e, x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e,
      };
      this.keepIn();
      this.zoomed();
      if (p < 1) this.gliding = requestAnimationFrame(step);
    };
    this.gliding = requestAnimationFrame(step);
  }

  private most = () => mostZoom(this.scene?.songs.length ?? 1);
  private size = (): [number, number] => [this.canvas.clientWidth, this.canvas.clientHeight];

  private zoomed(): void {
    this.hooks.onZoom(this.view.k, this.most());
    this.hooks.onPoint(-1, 0, 0);
    this.redraw();
  }

  /** The map always fills its frame. */
  private keepIn(): void {
    const v = this.view;
    const [W, H] = this.size();
    v.x = Math.min(0, Math.max(W * (1 - v.k), v.x));
    v.y = Math.min(0, Math.max(H * (1 - v.k), v.y));
  }

  private spot(index: number, view = this.view): [number, number] {
    const { songs } = this.scene!;
    const [W, H] = this.size();
    return placer(view, W, H, styleOf(this.scene!))(songs[index].x, songs[index].y);
  }

  /** Bring a song into sight if it is out of it. */
  private reveal(index: number): void {
    const [x, y] = this.spot(index);
    const [W, H] = this.size();
    if (x > 20 && y > 20 && x < W - 20 && y < H - 20) return;
    this.view.x += W / 2 - x;
    this.view.y += H / 2 - y;
    this.keepIn();
  }

  private redraw(): void {
    this.laid = null;
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(this.draw);
  }

  private draw = (): void => {
    const { canvas, scene } = this;
    const [W, H] = this.size();
    const g = canvas.getContext("2d");
    if (!g || !scene || !W || !H) return;
    const sharp = window.devicePixelRatio || 1;
    const [w, h] = [Math.round(W * sharp), Math.round(H * sharp)];
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    g.setTransform(sharp, 0, 0, sharp, 0, 0);
    this.laid ??= layOut(g, scene, this.view, W, H);
    const t = still() || !scene.shine || !styleOf(scene).light ? Infinity : performance.now() - this.since;
    paint(g, scene, this.laid, this.view, W, H, t);
    if (t < SHINE_MS) this.frame = requestAnimationFrame(this.draw);
  };

  // ── hands ──────────────────────────────────────────────────────────

  private inside(e: { clientX: number; clientY: number }): [number, number] {
    const b = this.canvas.getBoundingClientRect();
    return [e.clientX - b.left, e.clientY - b.top];
  }

  private hit(e: { clientX: number; clientY: number }, reach: number): number {
    if (!this.scene) return -1;
    const [x, y] = this.inside(e);
    const [W, H] = this.size();
    const place = placer(this.view, W, H, styleOf(this.scene));
    let best = -1;
    let d = reach;
    this.scene.songs.forEach((s, i) => {
      const [X, Y] = place(s.x, s.y);
      const n = Math.hypot(X - x, Y - y);
      if (n < d) {
        d = n;
        best = i;
      }
    });
    return best;
  }

  private signAt(e: { clientX: number; clientY: number }): number {
    if (!this.hooks.onSign) return -1;
    const [x, y] = this.inside(e);
    return this.laid?.signs.find((s) => Math.abs(s.x - x) < s.half && Math.abs(s.y - y) < s.tall + 6)?.area ?? -1;
  }

  private pointAt(index: number): void {
    if (index < 0) this.hooks.onPoint(-1, 0, 0);
    else this.hooks.onPoint(index, ...this.spot(index));
  }

  private wheel = (e: WheelEvent): void => {
    // The whole map is in sight and one goes on scrolling: that is for the page.
    if (this.view.k <= 1 && e.deltaY > 0 && !e.ctrlKey) return;
    e.preventDefault();
    cancelAnimationFrame(this.gliding);
    const by = Math.max(-120, Math.min(120, e.deltaY * (e.deltaMode ? 16 : 1)));
    this.zoom(Math.exp(-by / (e.ctrlKey ? 120 : 700)), this.inside(e));
  };

  private down = (e: PointerEvent): void => {
    if (e.button) return;
    cancelAnimationFrame(this.gliding);
    this.canvas.setPointerCapture?.(e.pointerId);
    this.hands.set(e.pointerId, [e.clientX, e.clientY]);
    // A second finger is a pinch, never a press.
    this.moved = this.hands.size > 1 ? 99 : 0;
  };

  private move = (e: PointerEvent): void => {
    const was = this.hands.get(e.pointerId);
    if (!was) {
      if (e.pointerType !== "mouse") return;
      const index = this.hit(e, 24);
      if (index !== this.scene?.point) this.pointAt(index);
      return;
    }
    const dx = e.clientX - was[0];
    const dy = e.clientY - was[1];
    this.moved += Math.hypot(dx, dy);
    this.hands.set(e.pointerId, [e.clientX, e.clientY]);
    const other = [...this.hands].find(([id]) => id !== e.pointerId)?.[1];
    if (other) {
      const apart = (x: number, y: number) => Math.max(1, Math.hypot(x - other[0], y - other[1]));
      this.zoom(apart(e.clientX, e.clientY) / apart(...was), this.inside({ clientX: other[0], clientY: other[1] }));
    } else if (this.moved > 4) {
      this.view.x += dx;
      this.view.y += dy;
      this.keepIn();
      if (this.scene && this.scene.point >= 0) this.pointAt(-1);
      this.redraw();
    }
  };

  private up = (e: PointerEvent): void => {
    if (!this.hands.delete(e.pointerId)) return;
    if (this.moved > 6 || e.type !== "pointerup") return;
    const index = this.hit(e, this.scene?.phone ? 32 : 24);
    const area = index < 0 ? this.signAt(e) : -1;
    if (area >= 0) this.hooks.onSign?.(area);
    else this.hooks.onPick(index);
    this.pointAt(-1);
  };

  private leave = (): void => {
    if (this.scene && this.scene.point >= 0) this.pointAt(-1);
  };

  private keys = (e: KeyboardEvent): void => {
    const { scene } = this;
    if (!scene || e.ctrlKey || e.metaKey || e.altKey) return;
    const step = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] }[e.key];
    if (step) {
      e.preventDefault();
      const from = [scene.point, scene.chosen, scene.now].find((i) => i >= 0) ?? 0;
      const [x, y] = this.spot(from);
      let best = -1;
      let low = Infinity;
      scene.songs.forEach((_, i) => {
        const [X, Y] = this.spot(i);
        const along = (X - x) * step[0] + (Y - y) * step[1];
        const off = Math.abs((X - x) * step[1]) + Math.abs((Y - y) * step[0]);
        if (i !== from && along > 1 && along + off * 2 < low) {
          low = along + off * 2;
          best = i;
        }
      });
      if (best < 0) return;
      this.reveal(best);
      this.pointAt(best);
    } else if ((e.key === "Enter" || e.key === " ") && scene.point >= 0) {
      e.preventDefault();
      this.hooks.onPick(scene.point);
      this.pointAt(-1);
    } else if (e.key === "+" || e.key === "=") this.zoom(1.6);
    else if (e.key === "-") this.zoom(1 / 1.6);
    else if (e.key === "Escape") {
      this.hooks.onPick(-1);
      this.pointAt(-1);
    }
  };
}
