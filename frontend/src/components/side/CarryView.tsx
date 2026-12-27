import { useSyncExternalStore } from "react";
import { handNow, holdDisc, holdWord, watchHand } from "./carry";
import { useSide } from "./context";
import { Crate } from "./Crate";
import { Picture } from "./kit";
import { cx } from "./tools";
import { Face } from "./Turntable";

/** The song in the reader's hand, as a record. */
export function CarryView() {
  const { held } = useSyncExternalStore(watchHand, handNow);
  const { choices, stacked } = useSide();
  if (!held) return null;
  const { id, what, size, zone, slot, done } = held;
  const half = -size / 2;
  const word = zone === "crate" ? (what.keeps ? "" : "There is no link to this song yet")
    : zone === "out" ? (!stacked || slot ? "Drop it on the record player" : what.keeps ? "Drop it in the queue, or on the controls to play it" : "Drop it on the controls to play it")
      // The place in the player says the rest itself.
      : stacked && !slot ? "" : what.can ? "Let go to play it now" : what.why;
  return (
    <>
      {slot && (
        <div className={cx("drop-slot", zone === "record" && "on")}>
          <i /><b>Drop it here to play</b>
          <Crate place="slot" />
        </div>
      )}
      <div key={id} className={cx("carried", zone === "crate" && !done && "low", stacked && !slot && "flat")} ref={holdDisc} style={{ width: size, height: size, left: half, top: half }}>
        <div className="carried-disc"><Face song={what.song} face={choices.disc} calm /></div>
        <Picture song={what.song} />
      </div>
      {!done && word && <div className="carry-word" ref={holdWord}>{word}</div>}
    </>
  );
}
