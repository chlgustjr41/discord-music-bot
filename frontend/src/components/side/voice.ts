import { createContext, useContext } from "react";
import type { VoicePhase } from "../../hooks/useVoiceListen";
import type { VoiceOutcome } from "../../lib/webVoice";

/** AI Listen, wherever it is started from. */
export interface Voice {
  phase: VoicePhase;
  outcome: VoiceOutcome | null;
  /** How loud the microphone hears the reader: 0 … 1. */
  level: number;
  secondsLeft: number;
  /** It cannot be used now: the bot is away. */
  off: boolean;
  /** Starts, or sends what was said. */
  talk: () => void;
  cancel: () => void;
}

/** Null when this bot has no ears. */
export const VoiceContext = createContext<Voice | null>(null);
export const useVoice = () => useContext(VoiceContext);
