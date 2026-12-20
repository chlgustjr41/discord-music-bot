import { encodeWav } from "./wav";

/** Same cap as the Stream Deck key: a command, not a monologue. */
export const MAX_RECORD_MS = 15_000;

export type MicFailure = "unsupported" | "denied" | "no-device" | "busy" | "failed";

export class MicError extends Error {
  readonly reason: MicFailure;
  constructor(reason: MicFailure) {
    super(reason);
    this.reason = reason;
  }
}

/** Why the browser would not hand over a microphone, from what it threw. */
export function micFailure(err: unknown): MicFailure {
  const name = err instanceof DOMException ? err.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") return "denied";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "no-device";
  // The device exists and is allowed, but could not be started: another
  // program holds it, or the operating system is refusing this browser.
  if (name === "NotReadableError" || name === "AbortError") return "busy";
  return "failed";
}

/**
 * What the Listen button needs from a microphone, in the order it uses it.
 * An interface so the button can be tested without a real one.
 *
 *   open()   ask for the microphone and build the audio graph. Slow — the
 *            permission prompt and the device both take time — and NOTHING
 *            is recorded yet.
 *   cue()    play the audible "listening" tone and resolve when it has ended.
 *   begin()  start keeping samples. Called only after the cue, so the tone is
 *            the exact moment recording starts and is never in the recording.
 *   finish() stop, release the microphone, return the clip as WAV. Plays the
 *            closing tone on its way out.
 *   cancel() stop and throw the clip away.
 */
export interface VoiceRecorder {
  open(): Promise<void>;
  cue(kind: "start" | "stop"): Promise<void>;
  begin(onLevel: (level: number) => void): void;
  finish(): Uint8Array;
  cancel(): void;
}

type Ctx = AudioContext;

const CUES: Record<"start" | "stop", [number, number]> = {
  start: [660, 880], // rising: "go ahead"
  stop: [880, 660], // falling: "got it"
};
const TONE_S = 0.11;

/** Two short tones through the page's own audio output. Quiet on purpose. */
function playCue(ctx: Ctx, kind: "start" | "stop"): Promise<void> {
  const gain = ctx.createGain();
  gain.connect(ctx.destination);
  const start = ctx.currentTime + 0.01;
  CUES[kind].forEach((frequency, i) => {
    const at = start + i * TONE_S;
    const osc = ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.value = frequency;
    osc.connect(gain);
    // A few ms of ramp at each end so the tone does not click.
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(0.18, at + 0.012);
    gain.gain.setValueAtTime(0.18, at + TONE_S - 0.02);
    gain.gain.linearRampToValueAtTime(0, at + TONE_S - 0.002);
    osc.start(at);
    osc.stop(at + TONE_S);
  });
  return new Promise((resolve) => setTimeout(resolve, (0.01 + TONE_S * 2) * 1000 + 30));
}

export class BrowserVoiceRecorder implements VoiceRecorder {
  private ctx: Ctx | null = null;
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private processor: ScriptProcessorNode | null = null;
  private chunks: Float32Array[] = [];
  private kept = 0;
  private recording = false;
  private onLevel: (level: number) => void = () => {};
  private readonly deviceId: string;

  /** `deviceId` is the microphone chosen in the settings; "" means whatever
   *  the system treats as its default. */
  constructor(deviceId = "") {
    this.deviceId = deviceId;
  }

  private capture(deviceId: string): Promise<MediaStream> {
    return navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
      },
    });
  }

  async open(): Promise<void> {
    const Ctor: typeof AudioContext | undefined =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor || !navigator.mediaDevices?.getUserMedia) throw new MicError("unsupported");
    // Created inside the click that started all this, which is what lets the
    // browser play the cue at all.
    this.ctx = new Ctor();
    try {
      try {
        this.stream = await this.capture(this.deviceId);
      } catch (err) {
        // A chosen microphone that has since been unplugged must not leave
        // the button dead: fall back to the system's default one.
        if (!this.deviceId || micFailure(err) !== "no-device") throw err;
        this.stream = await this.capture("");
      }
    } catch (err) {
      this.release();
      throw new MicError(micFailure(err));
    }
    if (this.ctx.state === "suspended") await this.ctx.resume();
    this.source = this.ctx.createMediaStreamSource(this.stream);
    // ScriptProcessorNode is the old API, kept because it needs no separately
    // served worklet file and every browser still runs it.
    this.processor = this.ctx.createScriptProcessor(4096, 1, 1);
    const limit = Math.ceil((MAX_RECORD_MS / 1000) * this.ctx.sampleRate);
    this.processor.onaudioprocess = (event) => {
      if (!this.recording) return;
      const data = event.inputBuffer.getChannelData(0);
      if (this.kept < limit) {
        this.chunks.push(new Float32Array(data));
        this.kept += data.length;
      }
      let sum = 0;
      for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
      this.onLevel(Math.sqrt(sum / data.length));
    };
    // The node only runs while connected to an output; a muted gain keeps the
    // microphone from being played back through the speakers.
    const mute = this.ctx.createGain();
    mute.gain.value = 0;
    this.source.connect(this.processor);
    this.processor.connect(mute);
    mute.connect(this.ctx.destination);
  }

  cue(kind: "start" | "stop"): Promise<void> {
    return this.ctx ? playCue(this.ctx, kind) : Promise.resolve();
  }

  begin(onLevel: (level: number) => void): void {
    this.chunks = [];
    this.kept = 0;
    this.onLevel = onLevel;
    this.recording = true;
  }

  finish(): Uint8Array {
    this.recording = false;
    const ctx = this.ctx;
    const wav = encodeWav(this.chunks, ctx?.sampleRate ?? 48_000);
    this.chunks = [];
    this.stopCapture();
    if (ctx) {
      // The closing tone needs the context a moment longer than the mic.
      void playCue(ctx, "stop").finally(() => void ctx.close().catch(() => {}));
      this.ctx = null;
    }
    return wav;
  }

  cancel(): void {
    this.recording = false;
    this.chunks = [];
    this.release();
  }

  private stopCapture(): void {
    this.processor?.disconnect();
    this.source?.disconnect();
    if (this.processor) this.processor.onaudioprocess = null;
    // Stopping the tracks is what turns the browser's "recording" light off.
    this.stream?.getTracks().forEach((t) => t.stop());
    this.processor = null;
    this.source = null;
    this.stream = null;
  }

  private release(): void {
    this.stopCapture();
    void this.ctx?.close().catch(() => {});
    this.ctx = null;
  }
}
