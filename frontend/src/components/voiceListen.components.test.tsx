/**
 * The dashboard's Listen button, driven with a fake microphone and a fake
 * bot. What matters here is ORDER: the button must not say it is listening,
 * and must not record, until the microphone is open and the tone has ended.
 */

import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VoiceListen } from "./VoiceListen";
import { MAX_RECORD_MS, MicError, type VoiceRecorder } from "../lib/voiceRecorder";
import { safeVoiceUrl, sendVoice, type VoiceOutcome } from "../lib/webVoice";

const URL_ = "https://control.test/control/web-voice";

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

class FakeRecorder implements VoiceRecorder {
  events: string[] = [];
  opened = deferred();
  cued = deferred();
  wav = new Uint8Array(44 + 32_000); // one second
  level: (v: number) => void = () => {};
  open() {
    this.events.push("open");
    return this.opened.promise;
  }
  cue(kind: "start" | "stop") {
    this.events.push(`cue:${kind}`);
    return this.cued.promise;
  }
  begin(onLevel: (v: number) => void) {
    this.events.push("begin");
    this.level = onLevel;
  }
  finish() {
    this.events.push("finish");
    return this.wav;
  }
  cancel() {
    this.events.push("cancel");
  }
}

const flush = () => act(async () => {});

function setup(outcome: VoiceOutcome = { ok: true, message: "Skipped", transcript: "skip" }) {
  const recorder = new FakeRecorder();
  const sent = deferred<VoiceOutcome>();
  const send = vi.fn(() => sent.promise) as unknown as typeof sendVoice;
  render(
    <VoiceListen url={URL_} sessionCode="ABC123" createRecorder={() => recorder} send={send} />,
  );
  const button = () => screen.getByRole("button");
  const status = () => screen.getByRole("status").textContent;
  /** Press, grant the microphone, let the tone finish: now recording. */
  async function listen() {
    fireEvent.click(button());
    await act(async () => recorder.opened.resolve());
    await act(async () => recorder.cued.resolve());
  }
  return { recorder, send: send as unknown as ReturnType<typeof vi.fn>, sent, outcome, button, status, listen };
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
});
afterEach(() => vi.useRealTimers());

describe("VoiceListen", () => {
  it("does not claim to listen, or record, until the mic is open and the tone has ended", async () => {
    const t = setup();
    expect(t.button()).toHaveAccessibleName("AI Listen");

    fireEvent.click(t.button());
    await flush();
    // Waiting on the permission prompt / the device: nothing recorded.
    expect(t.status()).toBe("Opening the microphone…");
    expect(t.recorder.events).toEqual(["open"]);

    await act(async () => t.recorder.opened.resolve());
    // Microphone live, tone playing: STILL not recording, still not "Listening".
    expect(t.status()).toBe("Get ready…");
    expect(t.recorder.events).toEqual(["open", "cue:start"]);

    await act(async () => t.recorder.cued.resolve());
    expect(t.status()).toBe("Listening… speak now");
    expect(t.recorder.events).toEqual(["open", "cue:start", "begin"]);
    expect(t.button()).toHaveAccessibleName("Stop and send");
  });

  it("sends the clip with the session code and language, then shows what happened", async () => {
    const t = setup();
    await t.listen();
    fireEvent.click(t.button());
    await flush();
    expect(t.recorder.events.at(-1)).toBe("finish");
    expect(t.status()).toBe("Working on it…");
    expect(t.button()).toBeDisabled();
    expect(t.send).toHaveBeenCalledWith(URL_, "ABC123", t.recorder.wav, "en", "balanced");

    await act(async () => t.sent.resolve(t.outcome));
    expect(t.status()).toBe("Skipped");
    expect(screen.getByText("Heard: “skip”")).toBeInTheDocument();
    expect(t.button()).toHaveAccessibleName("AI Listen");
    expect(t.button()).toBeEnabled();
  });

  it("uses and remembers the chosen language", async () => {
    const t = setup();
    fireEvent.change(screen.getByLabelText("Language"), { target: { value: "ko" } });
    expect(localStorage.getItem("jacky:voiceLanguage")).toBe("ko");
    await t.listen();
    fireEvent.click(t.button());
    await flush();
    expect(t.send).toHaveBeenCalledWith(URL_, "ABC123", t.recorder.wav, "ko", "balanced");
  });

  it("sends and remembers the chosen search effort, and explains it", async () => {
    const t = setup();
    const effort = screen.getByLabelText("Search effort");
    expect(effort).toHaveValue("balanced");
    expect(effort).toHaveAccessibleDescription(/up to 2 searches, each song checked/);

    fireEvent.change(effort, { target: { value: "thorough" } });
    expect(localStorage.getItem("jacky:voiceEffort")).toBe("thorough");
    expect(effort).toHaveAccessibleDescription(
      /up to 4 searches, every song verified against your request/,
    );

    await t.listen();
    // Fixed for the length of a press, like the language.
    expect(effort).toBeDisabled();
    fireEvent.click(t.button());
    await flush();
    expect(t.send).toHaveBeenCalledWith(URL_, "ABC123", t.recorder.wav, "en", "thorough");
  });

  it("restores the saved effort and ignores a value it does not know", () => {
    localStorage.setItem("jacky:voiceEffort", "quick");
    const first = render(<VoiceListen url={URL_} sessionCode="ABC123" send={vi.fn()} />);
    expect(screen.getByLabelText("Search effort")).toHaveValue("quick");
    first.unmount();
    localStorage.setItem("jacky:voiceEffort", "ludicrous");
    render(<VoiceListen url={URL_} sessionCode="ABC123" send={vi.fn()} />);
    expect(screen.getByLabelText("Search effort")).toHaveValue("balanced");
  });

  it("stops by itself at the length limit", async () => {
    const t = setup();
    await t.listen();
    expect(screen.getByText("15 s left")).toBeInTheDocument();
    await act(async () => vi.advanceTimersByTime(MAX_RECORD_MS));
    expect(t.recorder.events.at(-1)).toBe("finish");
    expect(t.send).toHaveBeenCalledOnce();
  });

  it("shows the microphone's input level while listening", async () => {
    const t = setup();
    await t.listen();
    const bar = () => document.querySelector<HTMLElement>("[style*='width']")!;
    expect(bar().style.width).toBe("0%");
    act(() => t.recorder.level(0.1));
    expect(bar().style.width).toBe("60%");
  });

  it("Escape abandons the press and sends nothing", async () => {
    const t = setup();
    await t.listen();
    fireEvent.keyDown(window, { key: "Escape" });
    await flush();
    expect(t.recorder.events.at(-1)).toBe("cancel");
    expect(t.send).not.toHaveBeenCalled();
    expect(t.button()).toHaveAccessibleName("AI Listen");
  });

  it("pressing again while the microphone is still opening cancels cleanly", async () => {
    const t = setup();
    fireEvent.click(t.button());
    await flush();
    expect(t.button()).toHaveAccessibleName("Cancel");
    fireEvent.click(t.button());
    await flush();
    // The microphone arrives late, for a press that no longer exists.
    await act(async () => t.recorder.opened.resolve());
    expect(t.recorder.events).not.toContain("begin");
    expect(t.recorder.events).not.toContain("cue:start");
    expect(t.status()).toBe("Press, wait for the tone, then say a command.");
  });

  it("explains a blocked microphone instead of pretending to listen", async () => {
    const t = setup();
    fireEvent.click(t.button());
    await act(async () => t.recorder.opened.reject(new MicError("denied")));
    expect(t.status()).toMatch(/Microphone access is blocked/);
    expect(t.recorder.events).toEqual(["open"]);
    expect(t.send).not.toHaveBeenCalled();
  });

  it("does not pay to transcribe a slip of the finger", async () => {
    const t = setup();
    t.recorder.wav = new Uint8Array(44 + 800);
    await t.listen();
    fireEvent.click(t.button());
    await flush();
    expect(t.send).not.toHaveBeenCalled();
    expect(t.status()).toMatch(/too short/);
  });

  it("shows the bot's refusal and clears it after a while", async () => {
    const t = setup();
    await t.listen();
    fireEvent.click(t.button());
    await act(async () => t.sent.resolve({ ok: false, message: "Didn’t catch a command — try again." }));
    expect(t.status()).toBe("Didn’t catch a command — try again.");
    await act(async () => vi.advanceTimersByTime(8000));
    expect(t.status()).toBe("Press, wait for the tone, then say a command.");
  });

  it("releases the microphone if the page goes away mid-press", async () => {
    const recorder = new FakeRecorder();
    const { unmount } = render(
      <VoiceListen url={URL_} sessionCode="ABC123" createRecorder={() => recorder} send={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole("button"));
    await act(async () => recorder.opened.resolve());
    await act(async () => recorder.cued.resolve());
    unmount();
    expect(recorder.events.at(-1)).toBe("cancel");
  });

  it("is disabled while the bot is away", () => {
    render(<VoiceListen url={URL_} sessionCode="ABC123" disabled send={vi.fn()} />);
    expect(screen.getByRole("button")).toBeDisabled();
  });
});

describe("safeVoiceUrl", () => {
  it("accepts only an https control endpoint", () => {
    expect(safeVoiceUrl(URL_)).toBe(URL_);
    expect(safeVoiceUrl("http://localhost:8080/control/web-voice")).toBe(
      "http://localhost:8080/control/web-voice",
    );
    for (const bad of [
      null,
      undefined,
      42,
      "",
      "http://control.test/control/web-voice",
      "https://control.test/somewhere/else",
      "https://control.test/control/web-voice?to=evil",
      "https://user:pw@control.test/control/web-voice",
      "javascript:alert(1)",
      "not a url",
    ]) {
      expect(safeVoiceUrl(bad)).toBeNull();
    }
  });
});

describe("sendVoice", () => {
  const wav = new Uint8Array(100);
  const answer = (status: number, body: unknown) =>
    vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

  beforeEach(() => vi.useRealTimers());

  it("posts the clip with the session code and reads the result", async () => {
    const fetchFn = answer(200, { ok: true, detail: "Creating kpop playlist…", transcript: "create a kpop playlist" });
    const out = await sendVoice(URL_, "ABC123", wav, "ko", "thorough", fetchFn);
    expect(out).toEqual({ ok: true, message: "Creating kpop playlist…", transcript: "create a kpop playlist" });
    const [url, init] = (fetchFn as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toBe(`${URL_}?language=ko&effort=thorough`);
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({ "Content-Type": "audio/wav", "X-Session-Code": "ABC123" });
  });

  it.each([
    [422, "no-speech", /Didn’t catch a command/],
    [401, "unauthorized", /session has ended/],
    [429, "daily-limit", /voice limit/],
    [429, "rate-limited", /Too many requests/],
    [503, "voice-disabled", /switched off/],
    [500, "who-knows", /refused \(500\)/],
  ])("turns %i %s into a sentence", async (status, error, expected) => {
    const out = await sendVoice(URL_, "ABC123", wav, "en", "balanced", answer(status, { error }));
    expect(out.ok).toBe(false);
    expect(out.message).toMatch(expected);
  });

  it("reports an unreachable bot without throwing", async () => {
    const fetchFn = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;
    const out = await sendVoice(URL_, "ABC123", wav, "en", "balanced", fetchFn);
    expect(out).toEqual({ ok: false, message: "Couldn’t reach the bot. Check your connection." });
  });
});
