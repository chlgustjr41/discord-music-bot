import type { Participant } from "../../lib/presence";
import type { RoomTab } from "./session";

export interface RoomProps {
  tab: RoomTab;
  setTab: (tab: RoomTab) => void;
  people: Participant[];
  selfId: string | null;
  /** Restart the bot's voice. */
  onReset: () => void;
  /** Ask to end the session (the shell confirms). */
  onEnd: () => void;
}

/** Place 4: the room. */
export function Room(_: RoomProps) {
  return <div className="panel" />;
}
