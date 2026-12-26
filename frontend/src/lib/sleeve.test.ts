import { describe, expect, it } from "vitest";
import { sleeveOf } from "./sleeve";

const fill = (parts: [count: number, rgb: [number, number, number]][]) =>
  parts.flatMap(([count, rgb]) => Array.from({ length: count }, () => [...rgb, 255])).flat();
const numbers = (css: string) => css.match(/\d+/g)!.map(Number);

describe("the colours of a sleeve", () => {
  it("is the colour of a picture in one colour", () => {
    const [main] = sleeveOf(fill([[50, [200, 60, 50]]]))!;
    const [r, g, b] = numbers(main);
    expect(Math.abs(r - 200) + Math.abs(g - 60) + Math.abs(b - 50)).toBeLessThan(6);
  });

  it("takes the colour that stands out, not the mud between all of them", () => {
    const [main, ...bands] = sleeveOf(fill([[60, [20, 20, 22]], [40, [230, 40, 60]], [20, [240, 240, 240]]]))!;
    const [r, g, b] = numbers(main);
    expect(r).toBeGreaterThan(200);
    expect(Math.max(g, b)).toBeLessThan(90);
    expect(bands).toHaveLength(2);
  });

  it.each([[[0, 0, 0]], [[255, 255, 255]]] as [number, number, number][][])("can be seen when the picture is only %j", (rgb) => {
    const [main] = sleeveOf(fill([[30, rgb]]))!;
    const light = numbers(main)[0];
    expect(light).toBeGreaterThan(70);
    expect(light).toBeLessThan(215);
  });

  it("says when there is nothing to go by", () => {
    expect(sleeveOf([])).toBeNull();
    expect(sleeveOf([1, 2, 3, 0])).toBeNull();
  });
});
