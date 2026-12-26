/**
 * The colours of a record's sleeve, seen from its side: the average colour of
 * the song's picture, with two more of its colours as bands.
 *
 * A plain average of a whole picture is nearly always a muddy grey. So its
 * pixels are first put into three groups of like colours, and the average of
 * the group that stands out is what the sleeve gets. Everything is counted in
 * OKLab, where equal steps look equal.
 */

type Lab = [number, number, number];

const linear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const gamma = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);

function toLab(r: number, g: number, b: number): Lab {
  const [x, y, z] = [linear(r / 255), linear(g / 255), linear(b / 255)];
  const l = Math.cbrt(0.4122214708 * x + 0.5363325363 * y + 0.0514459929 * z);
  const m = Math.cbrt(0.2119034982 * x + 0.6806995451 * y + 0.1073969566 * z);
  const s = Math.cbrt(0.0883024619 * x + 0.2817188376 * y + 0.6299787005 * z);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function toCss([L, a, b]: Lab): string {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const rgb = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ].map((c) => Math.round(255 * Math.max(0, Math.min(1, gamma(Math.max(0, c))))));
  return `rgb(${rgb.join(" ")})`;
}

const chroma = ([, a, b]: Lab) => Math.hypot(a, b);
const apart = (p: Lab, q: Lab) => (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2;
/** Neither lost against a dark page nor against a light one. */
const seen = ([L, a, b]: Lab, low: number, high: number): Lab => [Math.max(low, Math.min(high, L)), a, b];

export type Sleeve = [main: string, band: string, line: string];

/** The colours of a picture's pixels (red, green, blue, opacity, …); null when there are none. */
export function sleeveOf(pixels: ArrayLike<number>): Sleeve | null {
  const all: Lab[] = [];
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    if (pixels[i + 3] > 127) all.push(toLab(pixels[i], pixels[i + 1], pixels[i + 2]));
  }
  if (!all.length) return null;
  // Begun from three that are far from each other: the same picture always gives the same colours.
  let middles = [all[0]];
  while (middles.length < 3) {
    const lone = (p: Lab) => Math.min(...middles.map((m) => apart(p, m)));
    middles.push(all.reduce((far, p) => (lone(p) > lone(far) ? p : far)));
  }
  let sizes = [0, 0, 0];
  for (let round = 0; round < 8; round++) {
    const sums = middles.map((): Lab => [0, 0, 0]);
    sizes = [0, 0, 0];
    for (const p of all) {
      let best = 0;
      for (let k = 1; k < 3; k++) if (apart(p, middles[k]) < apart(p, middles[best])) best = k;
      sizes[best]++;
      for (let c = 0; c < 3; c++) sums[best][c] += p[c];
    }
    middles = middles.map((m, k) => (sizes[k] ? (sums[k].map((v) => v / sizes[k]) as Lab) : m));
  }
  // A colour counts for more than a grey, and a large area for more than a small one.
  const [main, band, line] = middles
    .map((lab, k) => ({ lab, worth: (sizes[k] / all.length) * (0.03 + chroma(lab)) }))
    .sort((p, q) => q.worth - p.worth)
    .map(({ lab }) => lab);
  return [toCss(seen(main, 0.46, 0.8)), toCss(seen(band, 0.3, 0.92)), toCss(seen(line, 0.3, 0.92))];
}
