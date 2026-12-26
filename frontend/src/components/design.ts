import type { LogEntry } from "../hooks/useActivityToasts";
import type { Participant } from "../lib/presence";
import type { ServerState } from "../types";

/** The dashboard's designs, in the order the title turns through them. */
export const DESIGNS = ["side", "jukebox", "original"] as const;
export type Design = (typeof DESIGNS)[number];

/** What every design is given. The session is held outside of them, so that
 *  turning to another changes nothing but the looks. */
export interface DesignProps {
  serverId: string;
  sessionCode: string;
  state: ServerState;
  people: Participant[];
  /** Which of the people is this browser. */
  selfId: string | null;
  resetting: boolean;
  exiting: boolean;
  /** What happened on this page since it was opened. */
  log: LogEntry[];
  onReset: () => void;
  onEnd: () => void;
  /** Turn to the next design; rejects when it could not be loaded. */
  onTurn: () => Promise<void>;
  /** The pointer is on the way there: a moment to load it ahead of the press. */
  onNearTurn: () => void;
}
