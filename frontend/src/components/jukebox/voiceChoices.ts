import { useSyncExternalStore } from "react";
import { rememberMicDevice, savedMicDevice } from "../../lib/micDevices";
import {
  VOICE_MODELS, initialVoiceEffort, initialVoiceLanguage, initialVoiceModel, offeredModels,
  rememberVoiceEffort, rememberVoiceLanguage, rememberVoiceModel,
} from "../../lib/webVoice";

/**
 * How AI Listen is set up on this device. One place for it, because the
 * settings are shown both under the button and on the playlists page, and
 * what is chosen in one must be what the other sends.
 */
export interface VoiceChoices {
  language: string;
  effort: string;
  /** The model tier, "" when this bot offers none. */
  model: string;
  /** The microphone, "" for the system's default. */
  device: string;
}

const SAVE: Record<keyof VoiceChoices, (value: string) => void> = {
  language: rememberVoiceLanguage,
  effort: rememberVoiceEffort,
  model: rememberVoiceModel,
  device: rememberMicDevice,
};
const READ: Record<keyof VoiceChoices, () => string> = {
  language: initialVoiceLanguage,
  effort: initialVoiceEffort,
  model: () => initialVoiceModel(VOICE_MODELS),
  device: savedMicDevice,
};
// Where storage is blocked a choice still holds until the page is closed.
const kept: Partial<VoiceChoices> = {};
const watching = new Set<() => void>();
const read = (key: keyof VoiceChoices) => kept[key] ?? READ[key]();
const subscribe = (tell: () => void) => {
  watching.add(tell);
  return () => watching.delete(tell);
};

export function chooseVoice(key: keyof VoiceChoices, value: string): void {
  delete kept[key];
  SAVE[key](value);
  if (READ[key]() !== value) kept[key] = value;
  watching.forEach((tell) => tell());
}

/** The choices as they stand. A saved tier that the bot has stopped offering
 *  falls back to its cheapest one rather than being sent anyway. */
export function voiceChoices(offered: unknown): VoiceChoices {
  const models = offeredModels(offered);
  const model = read("model");
  return {
    language: read("language"), effort: read("effort"), device: read("device"),
    model: models.some((m) => m.code === model) ? model : (models[0]?.code ?? ""),
  };
}

export function useVoiceChoices(offered: unknown): VoiceChoices {
  // A line of text, so that an unchanged answer is the same answer.
  useSyncExternalStore(subscribe, () => [read("language"), read("effort"), read("model"), read("device")].join("|"));
  return voiceChoices(offered);
}
