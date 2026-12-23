import { useSyncExternalStore } from "react";
import { handNow, holdDisc, holdWord, watchHand } from "./carry";
import { useSide } from "./context";
import { Picture } from "./kit";
import { cx } from "./tools";
import { Face } from "./Turntable";

/** The song in the reader's hand, as a record. */
export function CarryView() {
  const { held } = useSyncExternalStore(watchHand, handNow);
  const { choices } = useSide();
  if (!held) return null;
  const { id, what, size, over, slot, done } = held;
  const half = -size / 2;
  return (
    <>
      {slot && <div className={cx("drop-slot", over && "on")}><i /><b>Drop it here to play</b></div>}
      <div key={id} className="carried" ref={holdDisc} style={{ width: size, height: size, left: half, top: half }}>
        <div className="carried-disc"><Face song={what.song} face={choices.disc} calm /></div>
        <Picture song={what.song} />
      </div>
      {!done && (
        <div className="carry-word" ref={holdWord}>
          {!what.can ? what.why : over ? "Let go to play it now" : "Drop it on the record player"}
        </div>
      )}
    </>
  );
}
