import type { Participant } from "../../lib/presence";
import { RoomCatalog } from "./RoomCatalog";
import { RoomHappened } from "./RoomHappened";
import { RoomHere } from "./RoomHere";
import { RoomTaste } from "./RoomTaste";
import type { RoomTab } from "./session";

export interface RoomProps {
  tab: RoomTab;
  setTab: (tab: RoomTab) => void;
  people: Participant[];
  selfId: string | null;
  onReset: () => void;
  /** Ask to end the session (the shell confirms). */
  onEnd: () => void;
}

const TABS: [RoomTab, string][] = [
  ["here", "Here now"],
  ["taste", "Our taste"],
  ["happened", "What happened"],
  ["catalog", "Catalog"],
];

/** The fourth place: who is here, what they like, what they did, and what the bot knows. */
export function Room({ tab, setTab, people, selfId, onReset, onEnd }: RoomProps) {
  return (
    <div className="panel">
      <div className="racks">
        {TABS.map(([id, text]) => (
          <button key={id} type="button" className="rack" data-tab={id} aria-pressed={tab === id}
            onClick={() => setTab(id)}>
            {text}
          </button>
        ))}
      </div>
      <div className="room" data-scroll key={tab}>
        {tab === "here" && <RoomHere people={people} selfId={selfId} onReset={onReset} onEnd={onEnd} />}
        {tab === "taste" && <RoomTaste />}
        {tab === "happened" && <RoomHappened />}
        {tab === "catalog" && <RoomCatalog />}
      </div>
    </div>
  );
}
