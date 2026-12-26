import { useEffect, useSyncExternalStore } from "react";
import { sleeveOf, type Sleeve } from "../../lib/sleeve";
import { pictureOf } from "./tools";

/** The colours of the songs' sleeves, each read once from its smallest picture. */
const known = new Map<string, Sleeve | null>();
const watchers = new Set<() => void>();
const watch = (tell: () => void) => {
  watchers.add(tell);
  return () => void watchers.delete(tell);
};

type Pictured = { url?: string; thumbnail?: string };
/** YouTube's small picture has black bars above and below; 3 KB, though. */
const smallOf = (song: Pictured) => pictureOf(song)?.replace(/(i\.ytimg\.com\/vi\/[\w-]+\/)mqdefault\.jpg$/, "$1default.jpg") ?? null;
const [WIDE, HIGH] = [24, 14];

function read(src: string): void {
  if (known.has(src) || typeof Image === "undefined") return;
  known.set(src, null);
  const img = new Image();
  // The picture hosts let any page read their pictures' colours when asked like this.
  img.crossOrigin = "anonymous";
  img.referrerPolicy = "no-referrer";
  img.onload = () => {
    try {
      const canvas = document.createElement("canvas");
      [canvas.width, canvas.height] = [WIDE, HIGH];
      const paper = canvas.getContext("2d", { willReadFrequently: true });
      if (!paper) return;
      // The middle of it, as wide as a video: without the bars.
      const high = Math.min(img.naturalHeight, img.naturalWidth * (9 / 16) - 2);
      paper.drawImage(img, 0, (img.naturalHeight - high) / 2, img.naturalWidth, high, 0, 0, WIDE, HIGH);
      known.set(src, sleeveOf(paper.getImageData(0, 0, WIDE, HIGH).data));
      watchers.forEach((tell) => tell());
    } catch {
      // Not to be read: it keeps the colour it has without a picture.
    }
  };
  img.src = src;
}

/** Reads some ahead, so that they are there once the line rolls out. */
export const warm = (songs: Pictured[]) => songs.forEach((song) => {
  const src = smallOf(song);
  if (src) read(src);
});

export function useSleeve(song: Pictured): Sleeve | null {
  const src = smallOf(song);
  useEffect(() => {
    if (src) read(src);
  }, [src]);
  return useSyncExternalStore(watch, () => (src ? known.get(src) ?? null : null));
}
