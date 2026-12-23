/**
 * The dashboard's Listen button, driven with a fake microphone and a fake
 * bot. What matters here is ORDER: the button must not say it is listening,
 * and must not record, until the microphone is open and the tone has ended.
 */

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// The button takes everything it needs as props; only its wrapper reads the
// session, which would otherwise start the real Firebase here.
vi.mock("./session", () => ({ useJukebox: vi.fn() }));

import { ListenButton } from "./Listen";
import { VoiceSettings } from "./VoiceSettings";
import { MAX_RECORD_MS, MicError, type VoiceRecorder } from "../../lib/voiceRecorder";
import { safeVoiceUrl, sendVoice, type VoiceOutcome } from "../../lib/webVoice";
import type { MicAccess, MicDevice, MicSource } from "../../lib/micDevices";
import type { MicFailure } from "../../lib/voiceRecorder";
import type { AiBuild } from "../../types";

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

const flush = () => act(async () => vi.advanceTimersByTime(1));

const ALL_MODELS = ["luna", "terra", "sol", "astra"];
/** The one button in the bar; the panel under it repeats some of its names. */
const listenButton = () => document.querySelector<HTMLButtonElement>("button.ai")!;
const panel = () => screen.queryByRole("dialog", { name: "AI Listen" });
const settingsOf = () => within(screen.getByRole("group", { name: "AI Listen settings" }));
const common = { url: URL_, sessionCode: "ABC123", disabled: false, build: null, onWatch: () => {} };

function setup(
  outcome: VoiceOutcome = { ok: true, message: "Skipped", transcript: "skip" },
  offered: string[] | undefined = ALL_MODELS,
) {
  const recorder = new FakeRecorder();
  const sent = deferred<VoiceOutcome>();
  const send = vi.fn(() => sent.promise) as unknown as typeof sendVoice;
  render(
    <>
      <ListenButton {...common} offered={offered} createRecorder={() => recorder} send={send} />
      {/* The same settings, as the playlists page shows them. */}
      <VoiceSettings offered={offered} />
    </>,
  );
  const button = listenButton;
  const status = () => (panel() ? within(panel()!).getAllByRole("status")[0].textContent : null);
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

describe("AI Listen", () => {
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
    expect(t.send).toHaveBeenCalledWith(URL_, "ABC123", t.recorder.wav, {
      language: "en",
      effort: "balanced",
      model: "luna",
    });

    await act(async () => t.sent.resolve(t.outcome));
    expect(t.status()).toBe("Skipped");
    expect(screen.getByText("Heard: “skip”")).toBeInTheDocument();
    expect(t.button()).toHaveAccessibleName("AI Listen");
    expect(t.button()).toBeEnabled();
  });

  it("uses and remembers the chosen language", async () => {
    const t = setup();
    fireEvent.change(screen.getByLabelText("Language you speak"), { target: { value: "ko" } });
    expect(localStorage.getItem("jacky:voiceLanguage")).toBe("ko");
    await t.listen();
    fireEvent.click(t.button());
    await flush();
    expect(t.send.mock.calls[0][3]).toMatchObject({ language: "ko" });
  });

  it("sends and remembers the chosen search effort, and explains it", async () => {
    const t = setup();
    const effort = screen.getByLabelText("Search effort");
    expect(effort).toHaveValue("balanced");
    expect(effort).toHaveAccessibleDescription(/up to 2 searches, each song checked/i);

    fireEvent.change(effort, { target: { value: "thorough" } });
    expect(localStorage.getItem("jacky:voiceEffort")).toBe("thorough");
    expect(effort).toHaveAccessibleDescription(
      /up to 4 searches, every song verified against your request/i,
    );

    await t.listen();
    // While one speaks the panel shows the recording, not the settings.
    expect(within(panel()!).queryByRole("button", { name: "Settings" })).toBeNull();
    fireEvent.click(t.button());
    await flush();
    expect(t.send.mock.calls[0][3]).toMatchObject({ effort: "thorough" });
  });

  it("restores the saved effort and ignores a value it does not know", () => {
    localStorage.setItem("jacky:voiceEffort", "quick");
    const first = render(<VoiceSettings offered={[]} />);
    expect(screen.getByLabelText("Search effort")).toHaveValue("quick");
    first.unmount();
    localStorage.setItem("jacky:voiceEffort", "ludicrous");
    render(<VoiceSettings offered={[]} />);
    expect(screen.getByLabelText("Search effort")).toHaveValue("balanced");
  });

  // ── the panel ──────────────────────────────────────────────────────────

  it("opens its panel with a press, and offers the settings once it has answered", async () => {
    const t = setup();
    expect(panel()).toBeNull();
    await t.listen();
    fireEvent.click(t.button());
    await act(async () => t.sent.resolve({ ok: false, message: "Didn’t catch a command — try again." }));
    fireEvent.click(within(panel()!).getByRole("button", { name: "Settings" }));
    const inside = within(within(panel()!).getByRole("group", { name: "AI Listen settings" }));
    fireEvent.change(inside.getByLabelText("Model"), { target: { value: "astra" } });
    // One choice, wherever it is shown.
    for (const select of screen.getAllByLabelText("Model")) expect(select).toHaveValue("astra");
  });

  it("closes on Escape and hands focus back, and closes on a press elsewhere", async () => {
    const t = setup();
    const refuse = async () => {
      fireEvent.click(t.button());
      await act(async () => t.recorder.opened.reject(new MicError("denied")));
    };
    await refuse();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(panel()).toBeNull();
    expect(t.button()).toHaveFocus();

    await refuse();
    fireEvent.pointerDown(within(panel()!).getByRole("button", { name: "Settings" })); // inside: stays open
    expect(panel()).not.toBeNull();
    fireEvent.pointerDown(document.body);
    expect(panel()).toBeNull();
  });

  it("shows the way to the playlist that a request started", async () => {
    const onWatch = vi.fn();
    const recorder = new FakeRecorder();
    const build = { id: "b1", status: "searching", label: "kpop playlist", title: "K-pop now", picked: [] } as unknown as AiBuild;
    render(
      <ListenButton {...common} offered={[]} build={build} onWatch={onWatch} createRecorder={() => recorder}
        send={vi.fn(async () => ({ ok: true, message: "Making a playlist" }))} />,
    );
    fireEvent.click(listenButton());
    await act(async () => recorder.opened.resolve());
    await act(async () => recorder.cued.resolve());
    fireEvent.click(listenButton());
    await flush();
    expect(panel()).toHaveTextContent("Making “K-pop now”");
    fireEvent.click(screen.getByRole("button", { name: "Watch it being made" }));
    expect(onWatch).toHaveBeenCalledOnce();
    expect(panel()).toBeNull();
  });

  // ── the model tier ─────────────────────────────────────────────────────

  it("offers the tiers the bot publishes, cheapest first, and sends the choice", async () => {
    const t = setup(undefined, ["astra", "luna", "nonsense"]);
    const model = screen.getByLabelText("Model") as HTMLSelectElement;
    expect(Array.from(model.options).map((o) => o.textContent)).toEqual(["Luna", "Astra"]);
    expect(model).toHaveValue("luna");
    expect(model).toHaveAccessibleDescription(/^Most efficient.*always the latest version/);

    fireEvent.change(model, { target: { value: "astra" } });
    expect(localStorage.getItem("jacky:voiceModel")).toBe("astra");
    expect(model).toHaveAccessibleDescription(/^Most capable — about 80× Luna’s price per token/);

    await t.listen();
    fireEvent.click(t.button());
    await flush();
    expect(t.send.mock.calls[0][3]).toEqual({ language: "en", effort: "balanced", model: "astra" });
  });

  it("falls back to the cheapest tier when the saved one is no longer offered", async () => {
    localStorage.setItem("jacky:voiceModel", "astra");
    const t = setup(undefined, ["luna", "terra"]);
    expect(screen.getByLabelText("Model")).toHaveValue("luna");
    await t.listen();
    fireEvent.click(t.button());
    await flush();
    expect(t.send.mock.calls[0][3]).toMatchObject({ model: "luna" });
  });

  it("shows no model choice, and sends none, when the bot offers no tiers", async () => {
    const t = setup(undefined, []);
    expect(screen.queryByLabelText("Model")).not.toBeInTheDocument();
    await t.listen();
    fireEvent.click(t.button());
    await flush();
    expect(t.send.mock.calls[0][3]).toEqual({ language: "en", effort: "balanced", model: "" });
  });

  it("stops by itself at the length limit", async () => {
    const t = setup();
    await t.listen();
    expect(screen.getByText(/^15 s left/)).toBeInTheDocument();
    await act(async () => vi.advanceTimersByTime(MAX_RECORD_MS));
    expect(t.recorder.events.at(-1)).toBe("finish");
    expect(t.send).toHaveBeenCalledOnce();
  });

  it("shows the microphone's input level while listening", async () => {
    const t = setup();
    await t.listen();
    const bar = () => document.querySelector<HTMLElement>(".meter i")!.style.getPropertyValue("scale");
    const silent = bar();
    act(() => t.recorder.level(0.1));
    expect(bar()).not.toBe(silent);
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
    expect(panel()).toBeNull();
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

  it("keeps the bot's refusal on show until it is dismissed; what it did leaves by itself", async () => {
    const t = setup();
    await t.listen();
    fireEvent.click(t.button());
    await act(async () => t.sent.resolve({ ok: false, message: "Didn’t catch a command — try again." }));
    await act(async () => vi.advanceTimersByTime(20_000));
    expect(t.status()).toBe("Didn’t catch a command — try again.");
  });

  it("closes by itself a while after the bot did what was asked", async () => {
    const t = setup();
    await t.listen();
    fireEvent.click(t.button());
    await act(async () => t.sent.resolve(t.outcome));
    expect(t.status()).toBe("Skipped");
    await act(async () => vi.advanceTimersByTime(8000));
    expect(panel()).toBeNull();
  });

  it("releases the microphone if the page goes away mid-press", async () => {
    const recorder = new FakeRecorder();
    const { unmount } = render(
      <ListenButton {...common} offered={[]} createRecorder={() => recorder} send={vi.fn()} />,
    );
    fireEvent.click(listenButton());
    await act(async () => recorder.opened.resolve());
    await act(async () => recorder.cued.resolve());
    unmount();
    expect(recorder.events.at(-1)).toBe("cancel");
  });

  it("is disabled while the bot is away", () => {
    render(<ListenButton {...common} offered={[]} disabled send={vi.fn()} />);
    expect(listenButton()).toBeDisabled();
  });
});

/** A browser's microphones, as the settings panel sees them. */
class FakeMics implements MicSource {
  devices: MicDevice[] = [
    { id: "built-in", label: "Built-in Microphone" },
    { id: "usb-1", label: "USB Headset" },
  ];
  state: MicAccess = "granted";
  /** What asking for access comes to; null is "granted". */
  answer: MicFailure | null = null;
  asked = 0;
  changed: () => void = () => {};
  list = async () => this.devices;
  access = async () => this.state;
  request = async () => {
    this.asked += 1;
    if (this.answer === null) this.state = "granted";
    return this.answer;
  };
  watch = (onChange: () => void) => {
    this.changed = onChange;
    return () => {
      this.changed = () => {};
    };
  };
}

function setupMics(mics = new FakeMics()) {
  const made: string[] = [];
  const recorder = new FakeRecorder();
  render(
    <>
      <ListenButton {...common} offered={[]} send={vi.fn() as unknown as typeof sendVoice}
        createRecorder={(deviceId) => {
          made.push(deviceId);
          return recorder;
        }} />
      <VoiceSettings offered={[]} mics={mics} />
    </>,
  );
  const micSelect = () => screen.getByLabelText("Microphone") as HTMLSelectElement;
  const askButton = () => screen.getByRole("button", { name: /Ask for microphone access|Asking…/ });
  const status = () => settingsOf().getByRole("status").textContent;
  return { mics, made, recorder, micSelect, askButton, status };
}

describe("AI Listen microphone settings", () => {
  it("lists the browser's microphones beside the system default", async () => {
    const t = setupMics();
    await flush();
    expect([...t.micSelect().options].map((o) => o.textContent)).toEqual([
      "System default",
      "Built-in Microphone",
      "USB Headset",
    ]);
    expect(t.micSelect().value).toBe("");
  });

  it("records from the chosen microphone and remembers it", async () => {
    const t = setupMics();
    await flush();
    fireEvent.change(t.micSelect(), { target: { value: "usb-1" } });
    expect(localStorage.getItem("jacky:voiceDevice")).toBe("usb-1");

    fireEvent.click(listenButton());
    expect(t.made).toEqual(["usb-1"]);
  });

  it("goes back to the system default when that is chosen again", async () => {
    localStorage.setItem("jacky:voiceDevice", "usb-1");
    const t = setupMics();
    await flush();
    expect(t.micSelect().value).toBe("usb-1");
    fireEvent.change(t.micSelect(), { target: { value: "" } });
    expect(localStorage.getItem("jacky:voiceDevice")).toBeNull();

    fireEvent.click(listenButton());
    expect(t.made).toEqual([""]);
  });

  it("keeps a saved microphone that is unplugged, and says the default is used", async () => {
    localStorage.setItem("jacky:voiceDevice", "gone");
    const t = setupMics();
    await flush();
    expect(t.micSelect().value).toBe("gone");
    expect(screen.getByText("Saved microphone (not connected)")).toBeTruthy();
    expect(screen.getByText(/not connected, so the system default is used/)).toBeTruthy();
  });

  it("asks the browser for access again and reports that it was allowed", async () => {
    const mics = new FakeMics();
    mics.state = "prompt";
    mics.devices = [];
    const t = setupMics(mics);
    await flush();
    expect(screen.getByText(/Access has not been given yet/)).toBeTruthy();

    // Granting access is also what makes the browser name its microphones.
    mics.devices = [{ id: "built-in", label: "Built-in Microphone" }];
    fireEvent.click(t.askButton());
    await flush();
    expect(mics.asked).toBe(1);
    expect(t.status()).toBe("Microphone access is allowed.");
    expect([...t.micSelect().options].map((o) => o.textContent)).toContain("Built-in Microphone");
    expect(screen.queryByText(/Access has not been given yet/)).toBeNull();
  });

  it("says where to unblock a microphone the browser will not ask about again", async () => {
    const mics = new FakeMics();
    mics.state = "denied";
    mics.answer = "denied";
    const t = setupMics(mics);
    await flush();
    fireEvent.click(t.askButton());
    await flush();
    expect(t.status()).toMatch(/blocking the microphone for this site and will not ask again/);
    // The way out stays on screen after the status line has cleared.
    act(() => void vi.advanceTimersByTime(8000));
    expect(screen.getByText(/set Microphone to Allow, then press the button below/)).toBeTruthy();
  });

  it("notices a microphone being plugged in while the panel is open", async () => {
    const t = setupMics();
    await flush();
    t.mics.devices = [...t.mics.devices, { id: "new", label: "Desk Mic" }];
    await act(async () => t.mics.changed());
    expect([...t.micSelect().options].map((o) => o.textContent)).toContain("Desk Mic");
  });

  it("points at the settings when the microphone cannot be started", async () => {
    const t = setupMics();
    fireEvent.click(listenButton());
    await act(async () => t.recorder.opened.reject(new MicError("busy")));
    expect(panel()).toHaveTextContent(/Another app may be using it/);
    expect(within(panel()!).getByRole("button", { name: "Settings" })).toBeVisible();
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
    const out = await sendVoice(
      URL_, "ABC123", wav, { language: "ko", effort: "thorough", model: "astra" }, fetchFn,
    );
    expect(out).toEqual({ ok: true, message: "Creating kpop playlist…", transcript: "create a kpop playlist" });
    const [url, init] = (fetchFn as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toBe(`${URL_}?language=ko&effort=thorough&model=astra`);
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
    const out = await sendVoice(URL_, "ABC123", wav, { language: "en" }, answer(status, { error }));
    expect(out.ok).toBe(false);
    expect(out.message).toMatch(expected);
  });

  it("reports an unreachable bot without throwing", async () => {
    const fetchFn = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;
    const out = await sendVoice(URL_, "ABC123", wav, { language: "en" }, fetchFn);
    expect(out).toEqual({ ok: false, message: "Couldn’t reach the bot. Check your connection." });
    // No tier chosen: the parameter is left off and the bot uses its default.
    expect((fetchFn as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0]).toBe(
      `${URL_}?language=en&effort=balanced`,
    );
  });
});
