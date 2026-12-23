import { useCallback, useEffect, useRef, useState } from "react";
import { BrowserVoiceRecorder, MAX_RECORD_MS, MicError, type VoiceRecorder } from "../lib/voiceRecorder";
import { sendVoice, type VoiceOutcome, type VoiceSettings } from "../lib/webVoice";

// idle -> opening (microphone being granted and opened; nothing recorded)
//      -> cue      (the "listening" tone is playing; still nothing recorded)
//      -> listening (recording — entered only when the tone has ENDED)
//      -> sending  -> idle
export type VoicePhase = "idle" | "opening" | "cue" | "listening" | "sending";

// A WAV header plus under a fifth of a second of 16 kHz audio: a slip of the
// finger, not a command. Not worth a paid transcription to be told so.
const MIN_CLIP_BYTES = 44 + 6400;

const MIC_MESSAGES: Record<string, string> = {
  denied:
    "Microphone access is blocked. Allow it for this site in your browser, then use “Ask for microphone access” in Settings.",
  "no-device": "No microphone was found. Connect one, or choose another in Settings.",
  busy: "The microphone could not be started. Another app may be using it — close that app, or choose another microphone in Settings.",
  unsupported: "This browser cannot record audio here.",
  failed: "The microphone could not be opened. Choose another microphone in Settings.",
};

export interface VoiceSeams {
  /** Test seams: a fake microphone and a fake bot. */
  createRecorder?: (deviceId: string) => VoiceRecorder;
  send?: typeof sendVoice;
}

const realRecorder = (deviceId: string): VoiceRecorder => new BrowserVoiceRecorder(deviceId);

/**
 * Press, wait for the tone, speak a command, press again: the Stream Deck's
 * voice key, in the browser. It records from THIS device's microphone and
 * sends the clip to the bot; the bot does not listen to the voice channel.
 *
 * The timing problem it is built around: opening a microphone takes a moment
 * (longer with a permission prompt), and anything said in that moment is
 * lost. So it never claims to be listening until it is: a rising two-note
 * tone plays once the microphone is live, recording begins as the tone ends,
 * and only then does the phase become "listening". The tone is the starting
 * gun, and it is never part of the recording.
 */
export function useVoiceListen(
  url: string,
  sessionCode: string,
  /** The choices of this moment; the microphone is read at the press, the rest at sending. */
  choices: () => VoiceSettings & { device: string },
  { createRecorder = realRecorder, send = sendVoice }: VoiceSeams = {},
) {
  const [phase, setPhase] = useState<VoicePhase>("idle");
  const [outcome, setOutcome] = useState<VoiceOutcome | null>(null);
  const [level, setLevel] = useState(0);
  const [secondsLeft, setSecondsLeft] = useState(MAX_RECORD_MS / 1000);

  const recorder = useRef<VoiceRecorder | null>(null);
  // Bumped by every start and every cancel: an awaited step that wakes up to
  // find the number changed knows its press was abandoned.
  const run = useRef(0);
  const phaseRef = useRef<VoicePhase>("idle");
  const limit = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const ticker = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  const lastLevelAt = useRef(0);
  const chosen = useRef(choices);
  useEffect(() => {
    chosen.current = choices;
  });

  const enter = useCallback((next: VoicePhase) => {
    phaseRef.current = next;
    setPhase(next);
  }, []);
  const clearTimers = useCallback(() => {
    clearTimeout(limit.current);
    clearInterval(ticker.current);
  }, []);
  const finishWith = useCallback(
    (result: VoiceOutcome | null) => {
      clearTimers();
      setLevel(0);
      setOutcome(result);
      enter("idle");
    },
    [clearTimers, enter],
  );
  const cancel = useCallback(() => {
    run.current += 1;
    recorder.current?.cancel();
    recorder.current = null;
    finishWith(null);
  }, [finishWith]);

  const stopAndSend = useCallback(async () => {
    if (phaseRef.current !== "listening" || !recorder.current) return;
    const mine = run.current;
    clearTimers();
    const wav = recorder.current.finish();
    recorder.current = null;
    setLevel(0);
    if (wav.length < MIN_CLIP_BYTES) {
      finishWith({ ok: false, message: "That was too short to hear. Hold on a little longer." });
      return;
    }
    enter("sending");
    const { language, effort, model } = chosen.current();
    const result = await send(url, sessionCode, wav, { language, effort, model });
    if (mine === run.current) finishWith(result);
  }, [clearTimers, enter, finishWith, send, sessionCode, url]);

  const start = useCallback(async () => {
    const mine = ++run.current;
    clearTimers();
    setOutcome(null);
    enter("opening");
    const rec = createRecorder(chosen.current().device);
    recorder.current = rec;
    try {
      await rec.open();
    } catch (err) {
      if (mine !== run.current) return;
      recorder.current = null;
      const reason = err instanceof MicError ? err.reason : "failed";
      finishWith({ ok: false, message: MIC_MESSAGES[reason] ?? MIC_MESSAGES.failed });
      return;
    }
    if (mine !== run.current) return rec.cancel();
    enter("cue");
    await rec.cue("start");
    if (mine !== run.current) return rec.cancel();

    // The tone has ended: from this line on, what is said is recorded.
    rec.begin((value) => {
      const now = Date.now();
      if (now - lastLevelAt.current < 80) return;
      lastLevelAt.current = now;
      setLevel(Math.min(1, value * 6));
    });
    const startedAt = Date.now();
    setSecondsLeft(MAX_RECORD_MS / 1000);
    enter("listening");
    ticker.current = setInterval(() => {
      setSecondsLeft(Math.max(0, Math.ceil((MAX_RECORD_MS - (Date.now() - startedAt)) / 1000)));
    }, 250);
    limit.current = setTimeout(() => void stopAndSend(), MAX_RECORD_MS);
  }, [clearTimers, createRecorder, enter, finishWith, stopAndSend]);

  // Leaving the page mid-press must not leave the microphone open.
  useEffect(
    () => () => {
      run.current += 1;
      recorder.current?.cancel();
      clearTimeout(limit.current);
      clearInterval(ticker.current);
    },
    [],
  );

  const press = () => {
    if (phase === "idle") void start();
    else if (phase === "listening") void stopAndSend();
    else if (phase === "opening" || phase === "cue") cancel();
  };
  return { phase, outcome, level, secondsLeft, press, cancel };
}
