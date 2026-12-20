import { afterEach, describe, expect, it, vi } from "vitest";
import { browserMics, rememberMicDevice, savedMicDevice } from "./micDevices";
import { micFailure } from "./voiceRecorder";

const input = (deviceId: string, label: string) => ({ kind: "audioinput", deviceId, label });

function stubMedia(media: Record<string, unknown>) {
  vi.stubGlobal("navigator", { mediaDevices: media, permissions: undefined });
}

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("browserMics.list", () => {
  it("names real microphones and leaves out aliases, outputs and nameless ids", async () => {
    stubMedia({
      enumerateDevices: async () => [
        input("default", "Default - Built-in"),
        input("communications", "Communications - Built-in"),
        input("abc", "Built-in Microphone"),
        input("", ""),
        { kind: "audiooutput", deviceId: "spk", label: "Speakers" },
        input("def", ""),
      ],
    });
    expect(await browserMics.list()).toEqual([
      { id: "abc", label: "Built-in Microphone" },
      { id: "def", label: "Microphone 2" },
    ]);
  });

  it("is an empty list where the browser has no media devices", async () => {
    vi.stubGlobal("navigator", {});
    expect(await browserMics.list()).toEqual([]);
  });
});

describe("browserMics.request", () => {
  it("lets go of the microphone as soon as access is granted", async () => {
    const stop = vi.fn();
    stubMedia({ getUserMedia: async () => ({ getTracks: () => [{ stop }, { stop }] }) });
    expect(await browserMics.request()).toBeNull();
    expect(stop).toHaveBeenCalledTimes(2);
  });

  it("says why access was not given", async () => {
    stubMedia({
      getUserMedia: async () => {
        throw new DOMException("no", "NotAllowedError");
      },
    });
    expect(await browserMics.request()).toBe("denied");
  });

  it("reports a browser that cannot record", async () => {
    vi.stubGlobal("navigator", {});
    expect(await browserMics.request()).toBe("unsupported");
  });
});

describe("browserMics.access", () => {
  it("is unknown in a browser that will not say", async () => {
    stubMedia({});
    expect(await browserMics.access()).toBe("unknown");
  });

  it("passes on what the browser reports", async () => {
    vi.stubGlobal("navigator", { permissions: { query: async () => ({ state: "denied" }) } });
    expect(await browserMics.access()).toBe("denied");
  });
});

describe("micFailure", () => {
  it.each([
    ["NotAllowedError", "denied"],
    ["SecurityError", "denied"],
    ["NotFoundError", "no-device"],
    ["OverconstrainedError", "no-device"],
    ["NotReadableError", "busy"],
    ["AbortError", "busy"],
    ["TypeError", "failed"],
  ])("%s is %s", (name, reason) => {
    expect(micFailure(new DOMException("x", name))).toBe(reason);
  });

  it("treats anything that is not a browser error as a plain failure", () => {
    expect(micFailure(new Error("x"))).toBe("failed");
  });
});

describe("the saved microphone", () => {
  it("is the system default until one is chosen, and again once it is cleared", () => {
    expect(savedMicDevice()).toBe("");
    rememberMicDevice("usb-1");
    expect(savedMicDevice()).toBe("usb-1");
    rememberMicDevice("");
    expect(savedMicDevice()).toBe("");
  });
});
