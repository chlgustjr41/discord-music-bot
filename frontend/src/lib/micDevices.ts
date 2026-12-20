import { micFailure, type MicFailure } from "./voiceRecorder";

const DEVICE_KEY = "jacky:voiceDevice";

export interface MicDevice {
  id: string;
  label: string;
}

/** What the browser says about this site and the microphone. "unknown" is a
 *  browser that will not say (it can still be asked). */
export type MicAccess = "granted" | "denied" | "prompt" | "unknown";

/**
 * Everything the Listen settings need to know about microphones, behind one
 * interface so the panel can be tested without a browser's media stack.
 *
 *   list()    the microphones the browser will name. Before access is
 *             granted a browser lists them without names, or not at all.
 *   access()  whether this site may use a microphone.
 *   request() ask for access now. Shows the browser's prompt when the browser
 *             is willing to show one; null when access was granted.
 *   watch()   call back when a microphone is plugged in or removed. Returns
 *             the function that stops watching.
 */
export interface MicSource {
  list(): Promise<MicDevice[]>;
  access(): Promise<MicAccess>;
  request(): Promise<MicFailure | null>;
  watch(onChange: () => void): () => void;
}

/** The saved microphone, or "" for the system's default. */
export function savedMicDevice(): string {
  try {
    return localStorage.getItem(DEVICE_KEY) ?? "";
  } catch {
    return "";
  }
}

export function rememberMicDevice(id: string): void {
  try {
    if (id) localStorage.setItem(DEVICE_KEY, id);
    else localStorage.removeItem(DEVICE_KEY);
  } catch {
    // Not worth interrupting anyone over.
  }
}

// Chrome lists two aliases beside the real devices; "System default" in the
// panel already stands for them.
const ALIASES = new Set(["default", "communications"]);

export const browserMics: MicSource = {
  async list() {
    const media = typeof navigator !== "undefined" ? navigator.mediaDevices : undefined;
    if (!media?.enumerateDevices) return [];
    try {
      const inputs = (await media.enumerateDevices()).filter(
        (d) => d.kind === "audioinput" && d.deviceId && !ALIASES.has(d.deviceId),
      );
      return inputs.map((d, i) => ({
        id: d.deviceId,
        // No name until access is granted: number them rather than show blanks.
        label: d.label || `Microphone ${i + 1}`,
      }));
    } catch {
      return [];
    }
  },

  async access() {
    try {
      const status = await navigator.permissions.query({
        name: "microphone" as PermissionName,
      });
      return status.state;
    } catch {
      // Not every browser answers this question for the microphone.
      return "unknown";
    }
  },

  async request() {
    const media = typeof navigator !== "undefined" ? navigator.mediaDevices : undefined;
    if (!media?.getUserMedia) return "unsupported";
    try {
      const stream = await media.getUserMedia({ audio: true });
      // Only the permission was wanted: let go of the microphone at once.
      stream.getTracks().forEach((t) => t.stop());
      return null;
    } catch (err) {
      return micFailure(err);
    }
  },

  watch(onChange) {
    const media = typeof navigator !== "undefined" ? navigator.mediaDevices : undefined;
    if (!media?.addEventListener) return () => {};
    media.addEventListener("devicechange", onChange);
    return () => media.removeEventListener("devicechange", onChange);
  },
};
