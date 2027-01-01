import { useEffect, type InputEvent, type KeyboardEvent, type PointerEvent } from "react";
import { hold, holderOf, letGo, refuse, useHolder } from "./pointers";
import { placeOf } from "./spots";

type Field = HTMLInputElement;

/**
 * One at a time in a field that everybody shares. Typing takes it, for as long
 * as one types; the others see whose it is, and are told so when they try.
 * Without a `spot` it is the reader's own field.
 */
export function useTurn(spot = "") {
  const by = useHolder(spot);
  useEffect(() => () => {
    if (spot) letGo();
  }, [spot]);
  if (!spot) return { by: "", field: {} };
  const taken = (e: { currentTarget: Field; preventDefault: () => void }) => {
    const other = holderOf(spot);
    if (!other) return false;
    e.preventDefault();
    e.currentTarget.blur();
    refuse(e.currentTarget.closest(".field") ?? e.currentTarget, other);
    return true;
  };
  return {
    by,
    field: {
      "data-spot": spot, readOnly: !!by, "aria-disabled": !!by || undefined,
      onPointerDown: (e: PointerEvent<Field>) => void taken(e),
      onKeyDownCapture: (e: KeyboardEvent<Field>) => {
        if (e.key !== "Tab" && e.key !== "Escape") taken(e);
      },
      onInput: (e: InputEvent<Field>) => hold(placeOf(e.currentTarget)?.spot ?? `page/${spot}`),
      onBlur: () => letGo(),
    },
  };
}
