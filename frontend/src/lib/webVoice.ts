/** Languages the bot's transcriber accepts (services/bot .../transcribe.py). */
export const VOICE_LANGUAGES: { code: string; label: string }[] = [
  { code: "en", label: "English" },
  { code: "ko", label: "한국어" },
  { code: "ja", label: "日本語" },
  { code: "es", label: "Español" },
  { code: "fr", label: "Français" },
  { code: "de", label: "Deutsch" },
  { code: "zh", label: "中文" },
];

const LANGUAGE_KEY = "jacky:voiceLanguage";
const EFFORT_KEY = "jacky:voiceEffort";

/**
 * How hard the AI should work when a spoken request creates a playlist. It
 * changes nothing for other commands (skip, pause, play a song…). Mirrors
 * EFFORT in services/bot/src/jacky/api/playlist_curator.py: the number of
 * web searches allowed, and how strictly each song is checked against what
 * was asked for.
 */
export const VOICE_EFFORTS: { code: string; label: string; hint: string }[] = [
  { code: "quick", label: "Quick", hint: "1 web search, light checks" },
  { code: "balanced", label: "Balanced", hint: "up to 2 searches, each song checked" },
  {
    code: "thorough",
    label: "Thorough",
    hint: "up to 4 searches, every song verified against your request",
  },
];
export const DEFAULT_VOICE_EFFORT = "balanced";

const MODEL_KEY = "jacky:voiceModel";

/**
 * The model tiers a playlist search can be run on, cheapest first. The bot
 * decides which of these it offers and which exact model each one means
 * (always the latest of its family — LATEST_MODELS in
 * services/bot/src/jacky/api/playlist_curator.py); this is how they are
 * described. Prices are relative token prices from the provider's list, so
 * they stay true whichever version a tier points at... until they do not:
 * revisit them when the table over there changes.
 */
export const VOICE_MODELS: { code: string; label: string; hint: string }[] = [
  { code: "luna", label: "Luna", hint: "most efficient — the lowest cost" },
  { code: "terra", label: "Terra", hint: "fast — about 10× Luna’s price per token" },
  {
    code: "sol",
    label: "Sol",
    hint: "balanced, stronger reasoning — about 20× Luna’s price per token",
  },
  {
    code: "astra",
    label: "Astra",
    hint: "most capable — about 80× Luna’s price per token",
  },
];

/** The tiers this bot offers, in display order, ignoring any it does not know. */
export function offeredModels(offered: unknown): typeof VOICE_MODELS {
  const allowed = new Set(Array.isArray(offered) ? offered : []);
  return VOICE_MODELS.filter((m) => allowed.has(m.code));
}

/** The saved tier if it is still offered, else the cheapest one offered. */
export function initialVoiceModel(offered: typeof VOICE_MODELS): string {
  try {
    const saved = localStorage.getItem(MODEL_KEY);
    if (saved && offered.some((m) => m.code === saved)) return saved;
  } catch {
    // Storage blocked: use the cheapest.
  }
  return offered[0]?.code ?? "";
}

export function rememberVoiceModel(code: string): void {
  try {
    localStorage.setItem(MODEL_KEY, code);
  } catch {
    // Not worth interrupting anyone over.
  }
}

export function initialVoiceEffort(): string {
  try {
    const saved = localStorage.getItem(EFFORT_KEY);
    if (saved && VOICE_EFFORTS.some((e) => e.code === saved)) return saved;
  } catch {
    // Storage blocked: use the default.
  }
  return DEFAULT_VOICE_EFFORT;
}

export function rememberVoiceEffort(code: string): void {
  try {
    localStorage.setItem(EFFORT_KEY, code);
  } catch {
    // Not worth interrupting anyone over.
  }
}

/** The saved choice, else the browser's language if the bot speaks it. */
export function initialVoiceLanguage(): string {
  const known = new Set(VOICE_LANGUAGES.map((l) => l.code));
  try {
    const saved = localStorage.getItem(LANGUAGE_KEY);
    if (saved && known.has(saved)) return saved;
  } catch {
    // Storage blocked: fall through to the browser's language.
  }
  const browser = (typeof navigator !== "undefined" ? navigator.language : "").slice(0, 2);
  return known.has(browser) ? browser : "en";
}

export function rememberVoiceLanguage(code: string): void {
  try {
    localStorage.setItem(LANGUAGE_KEY, code);
  } catch {
    // Not worth interrupting anyone over.
  }
}

/** What rides along with a clip: how to hear it, and — when the request
 *  creates a playlist — how hard to search and on which model tier. */
export interface VoiceSettings {
  language: string;
  effort?: string;
  model?: string;
}

export interface VoiceOutcome {
  ok: boolean;
  /** What to show: what the bot did, or why nothing happened. */
  message: string;
  /** What the bot heard, when it heard anything. */
  transcript?: string;
}

const REFUSALS: Record<string, string> = {
  "no-speech": "Didn’t catch a command — try again.",
  "no-audio": "No sound was recorded. Check the microphone.",
  "too-large": "That was too long. Keep it under 15 seconds.",
  unauthorized: "This session has ended. Reload the page.",
  "rate-limited": "Too many requests. Wait a moment.",
  "daily-limit": "Today’s voice limit has been reached.",
  "voice-disabled": "Voice commands are switched off.",
  "stt-failed": "The speech service did not answer. Try again.",
  "dispatch-failed": "The bot could not run that. Try again.",
};

/**
 * Send one recorded clip to the bot and say what came of it. Never throws:
 * every failure is an outcome with a sentence the button can show.
 */
export async function sendVoice(
  url: string,
  sessionCode: string,
  wav: Uint8Array,
  settings: VoiceSettings,
  fetchFn: typeof fetch = fetch,
): Promise<VoiceOutcome> {
  let response: Response;
  const params = new URLSearchParams({
    language: settings.language,
    effort: settings.effort ?? DEFAULT_VOICE_EFFORT,
  });
  // No tier chosen (or none offered): the bot uses its own default model.
  if (settings.model) params.set("model", settings.model);
  const query = params.toString();
  try {
    response = await fetchFn(`${url}?${query}`, {
      method: "POST",
      headers: { "Content-Type": "audio/wav", "X-Session-Code": sessionCode },
      body: new Blob([wav.buffer as ArrayBuffer], { type: "audio/wav" }),
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    return { ok: false, message: "Couldn’t reach the bot. Check your connection." };
  }
  let body: Record<string, unknown> = {};
  try {
    body = (await response.json()) as Record<string, unknown>;
  } catch {
    // A non-JSON answer is handled as a bare status below.
  }
  if (!response.ok) {
    const code = typeof body.error === "string" ? body.error : "";
    return { ok: false, message: REFUSALS[code] ?? `The bot refused (${response.status}).` };
  }
  const detail = typeof body.detail === "string" && body.detail ? body.detail : "Done";
  return {
    ok: body.ok !== false,
    message: detail,
    transcript: typeof body.transcript === "string" ? body.transcript : undefined,
  };
}

/**
 * The bot's address for voice clips, as published in the session document —
 * accepted only if it is what the bot would publish. The field is bot-owned
 * (clients cannot write it), so this is a second lock, not the first: the
 * microphone is never sent anywhere that is not an https control endpoint.
 */
export function safeVoiceUrl(url: unknown): string | null {
  if (typeof url !== "string") return null;
  try {
    const parsed = new URL(url);
    const local = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
    if (parsed.protocol !== "https:" && !(local && parsed.protocol === "http:")) return null;
    if (parsed.pathname !== "/control/web-voice" || parsed.search || parsed.hash) return null;
    if (parsed.username || parsed.password) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}
