// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { groupOf } from "./pointers";
import { findAgain, findSpot, placeOf } from "./spots";

vi.mock("../../firebase", () => ({ db: {} }));
vi.mock("../../lib/identity", () => ({ ANONYMOUS_NAME: "Web User" }));

/** A page that may show what only members see: its songs go by their place. */
const list = (...songs: string[]) => songs.map((song) => `<li data-key="${song}"><b>${song}</b><button>Add ${song}</button></li>`).join("");
const pane = () => document.querySelector("ol")!;
const row = (i: number) => pane().children[i];

beforeEach(() => {
  // The test environment draws nothing: everything there counts as seen.
  vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
  document.body.innerHTML = `<div class="sd"><div class="right"><div class="pane" data-page="add"><button>Renew</button><ol>${list("a", "b", "c")}</ol></div></div></div>`;
});
afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("a place in a list", () => {
  it("is that of the same song only", () => {
    const el = row(1);
    const spot = placeOf(el)!;
    expect(spot).not.toMatch(/b$/);
    expect(findAgain(spot, el, groupOf(el))).toBe(el);
    // Made anew and as long: the place is there, but with another song.
    pane().innerHTML = list("x", "y", "z");
    expect(findSpot(spot)).toBe(row(1));
    expect(findAgain(spot, el, el)).toBeNull();
    // Who comes now has nothing to compare it with, as after another press.
    expect(findAgain(spot, null, null)).toBe(row(1));
  });
  it("is gone when its song goes to another one", () => {
    const el = row(1);
    const spot = placeOf(el)!;
    pane().append(el);
    expect(findAgain(spot, el, el)).toBeNull();
  });
  it("stays when its button turns into something else", () => {
    const button = row(1).querySelector("button")!;
    const spot = placeOf(button)!;
    const group = groupOf(button);
    button.outerHTML = "<button>Added</button>";
    expect(findAgain(spot, button, group)).toBe(row(1).querySelector("button"));
    row(1).querySelector("button")!.outerHTML = "<i>In the queue</i>";
    expect(findAgain(spot, button, group)).toBe(row(1));
  });
  it("is that of a thing outside of the songs, whatever becomes of them", () => {
    const button = document.querySelector(".pane > button")!;
    const spot = placeOf(button)!;
    pane().innerHTML = list("x");
    expect(findAgain(spot, button, null)).toBe(button);
  });
});
