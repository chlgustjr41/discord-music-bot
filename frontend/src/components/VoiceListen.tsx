import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Loader2, Mic, RefreshCw, SlidersHorizontal, Square } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import {
  BrowserVoiceRecorder,
  MAX_RECORD_MS,
  MicError,
  type VoiceRecorder,
} from "../lib/voiceRecorder";
import {
  browserMics,
  rememberMicDevice,
  savedMicDevice,
  type MicAccess,
  type MicDevice,
  type MicSource,
} from "../lib/micDevices";
import {
  VOICE_EFFORTS,
  VOICE_LANGUAGES,
  initialVoiceEffort,
  initialVoiceLanguage,
  initialVoiceModel,
  offeredModels,
  rememberVoiceEffort,
  rememberVoiceLanguage,
  rememberVoiceModel,
  sendVoice,
  type VoiceOutcome,
} from "../lib/webVoice";

// idle -> opening (microphone being granted and opened; nothing recorded)
//      -> cue      (the "listening" tone is playing; still nothing recorded)
//      -> listening (recording — entered only when the tone has ENDED)
//      -> sending  -> idle
type Phase = "idle" | "opening" | "cue" | "listening" | "sending";

const SHOW_RESULT_MS = 7000;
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

// What pressing "Ask for microphone access" came to. A browser that has been
// told "never" does not ask again, so the blocked case says where to undo it.
const ACCESS_MESSAGES: Record<string, string> = {
  granted: "Microphone access is allowed.",
  denied:
    "This browser is blocking the microphone for this site and will not ask again. Open the site settings from the icon beside the address bar, set Microphone to Allow, then press the button again.",
  "no-device": "No microphone was found. Connect one, then press the button again.",
  busy: "The microphone is allowed but could not be started. Another app may be using it, or the system’s privacy settings are blocking this browser.",
  unsupported: "This browser cannot record audio here.",
  failed: "The microphone could not be opened.",
};

const ACCESS_HINTS: Record<MicAccess, string> = {
  granted: "The microphone AI Listen records from.",
  prompt: "Access has not been given yet. Press the button below and your browser will ask.",
  denied:
    "Microphone access is blocked for this site. In the site settings (the icon beside the address bar), set Microphone to Allow, then press the button below.",
  unknown: "The microphone AI Listen records from.",
};

const sentence = (text = "") => text.charAt(0).toUpperCase() + text.slice(1);

const FIELD =
  "min-h-11 w-full rounded-md border border-[#767676] bg-card px-2 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

/** One labelled dropdown with a line under it saying what the choice means. */
function Setting({
  label,
  value,
  options,
  hint,
  onChange,
}: {
  label: string;
  value: string;
  options: { code: string; label: string }[];
  hint: string;
  onChange: (value: string) => void;
}) {
  const id = useId();
  const hintId = useId();
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-xs font-medium text-foreground">
        {label}
      </label>
      <select
        id={id}
        value={value}
        aria-describedby={hintId}
        onChange={(event) => onChange(event.target.value)}
        className={FIELD}
      >
        {options.map((o) => (
          <option key={o.code} value={o.code}>
            {o.label}
          </option>
        ))}
      </select>
      <p id={hintId} className="text-xs text-muted-foreground">
        {hint}
      </p>
    </div>
  );
}

/**
 * The settings button and the panel it opens. A plain disclosure — a button
 * that says whether its panel is open, and a panel that follows it in the
 * tab order — rather than a modal: nothing here needs to hold focus, and the
 * page stays usable behind it. Escape or a click anywhere else closes it;
 * Escape hands focus back to the button.
 */
function SettingsPopover({
  summary,
  disabled,
  onOpen,
  children,
}: {
  summary: string;
  disabled: boolean;
  /** Called each time the panel becomes visible. */
  onOpen?: () => void;
  children: ReactNode;
}) {
  const [wantOpen, setOpen] = useState(false);
  // Closed for the length of a press: the settings are fixed while recording.
  const open = wantOpen && !disabled;
  const opened = useRef(onOpen);
  useEffect(() => {
    opened.current = onOpen;
  }, [onOpen]);
  useEffect(() => {
    if (open) opened.current?.();
  }, [open]);
  const panelId = useId();
  const titleId = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: MouseEvent) => {
      if (root.current && !root.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={root} className="relative">
      <button
        ref={trigger}
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        disabled={disabled}
        onClick={() => setOpen((was) => !was)}
        className="inline-flex min-h-11 max-w-full items-center gap-2 rounded-md border border-[#767676] bg-card px-3 text-sm text-foreground transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-60"
      >
        <SlidersHorizontal aria-hidden="true" className="h-4 w-4 shrink-0" />
        <span>Settings</span>
        {summary && <span className="truncate text-xs text-muted-foreground">{summary}</span>}
      </button>
      <div
        id={panelId}
        hidden={!open}
        role="group"
        aria-labelledby={titleId}
        className="absolute right-0 top-full z-30 mt-2 w-[min(20rem,calc(100vw-3rem))] space-y-3 rounded-xl border border-border bg-popover p-4 shadow-[0_12px_40px_rgba(0,0,0,0.55)]"
      >
        <p id={titleId} className="font-heading text-sm font-semibold">
          AI Listen settings
        </p>
        {children}
      </div>
    </div>
  );
}

interface Props {
  url: string;
  sessionCode: string;
  disabled?: boolean;
  /** Model tiers this bot offers ("luna" … "astra"); none hides the choice. */
  offered?: string[];
  /** Test seams: a fake microphone, a fake bot, and a fake list of devices. */
  createRecorder?: (deviceId: string) => VoiceRecorder;
  send?: typeof sendVoice;
  mics?: MicSource;
}

/**
 * The dashboard's Listen button — the Stream Deck voice key, in the browser.
 * Press it, wait for the tone, speak a command, press again.
 *
 * It records from THIS device's microphone and sends the clip to the bot;
 * the bot does not listen to the Discord voice channel.
 *
 * The timing problem it is built around: opening a microphone takes a moment
 * (longer with a permission prompt), and anything said in that moment is
 * lost. So the button never claims to be listening until it is: a rising
 * two-note tone plays once the microphone is live, recording begins as the
 * tone ends, and only then does the label change to "Listening…". The tone
 * is the starting gun, and it is never part of the recording.
 */
export function VoiceListen({
  url,
  sessionCode,
  disabled = false,
  offered,
  createRecorder = (deviceId) => new BrowserVoiceRecorder(deviceId),
  send = sendVoice,
  mics = browserMics,
}: Props) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [outcome, setOutcome] = useState<VoiceOutcome | null>(null);
  const [language, setLanguage] = useState(initialVoiceLanguage);
  const [effort, setEffort] = useState(initialVoiceEffort);
  const models = useMemo(() => offeredModels(offered), [offered]);
  const [chosenModel, setModel] = useState(() => initialVoiceModel(offeredModels(offered)));
  // A saved choice the bot has since stopped offering falls back to its
  // cheapest tier rather than being sent anyway.
  const model = models.some((m) => m.code === chosenModel)
    ? chosenModel
    : (models[0]?.code ?? "");
  const [level, setLevel] = useState(0);
  const [secondsLeft, setSecondsLeft] = useState(MAX_RECORD_MS / 1000);
  // Which microphone to record from ("" = the system's default), what the
  // browser will list, and whether this site may use one at all.
  const [device, setDevice] = useState(savedMicDevice);
  const [devices, setDevices] = useState<MicDevice[]>([]);
  const [access, setAccess] = useState<MicAccess>("unknown");
  const [asking, setAsking] = useState(false);
  const deviceRef = useRef(device);
  const alive = useRef(true);

  const recorder = useRef<VoiceRecorder | null>(null);
  // Bumped by every start and every cancel: an awaited step that wakes up to
  // find the number changed knows its press was abandoned.
  const run = useRef(0);
  const phaseRef = useRef<Phase>("idle");
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const ticker = useRef<ReturnType<typeof setInterval> | null>(null);
  const lastLevelAt = useRef(0);
  const languageRef = useRef(language);
  const effortRef = useRef(effort);
  const modelRef = useRef(model);
  useEffect(() => {
    modelRef.current = model;
  }, [model]);

  const enter = useCallback((next: Phase) => {
    phaseRef.current = next;
    setPhase(next);
  }, []);

  /** Re-read the microphones and the permission. Names only appear once
   *  access has been granted, so this runs again after every grant. */
  const refreshMics = useCallback(async () => {
    const [list, state] = await Promise.all([mics.list(), mics.access()]);
    if (!alive.current) return;
    // Keep the same list object when nothing changed, so opening the panel
    // on an unchanged set of microphones redraws nothing.
    setDevices((was) =>
      was.length === list.length &&
      was.every((d, i) => d.id === list[i].id && d.label === list[i].label)
        ? was
        : list,
    );
    setAccess(state);
  }, [mics]);

  // A microphone plugged in or pulled out while the page is open.
  useEffect(() => {
    alive.current = true;
    const stop = mics.watch(() => void refreshMics());
    return () => {
      alive.current = false;
      stop();
    };
  }, [mics, refreshMics]);

  const clearTimers = useCallback(() => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
    if (ticker.current) clearInterval(ticker.current);
    ticker.current = null;
  }, []);

  const finishWith = useCallback(
    (result: VoiceOutcome | null) => {
      clearTimers();
      setLevel(0);
      setOutcome(result);
      enter("idle");
      if (result) timers.current.push(setTimeout(() => setOutcome(null), SHOW_RESULT_MS));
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
    const result = await send(url, sessionCode, wav, {
      language: languageRef.current,
      effort: effortRef.current,
      model: modelRef.current,
    });
    if (mine === run.current) finishWith(result);
  }, [clearTimers, enter, finishWith, send, sessionCode, url]);

  const start = useCallback(async () => {
    const mine = ++run.current;
    clearTimers();
    setOutcome(null);
    enter("opening");
    const rec = createRecorder(deviceRef.current);
    recorder.current = rec;
    try {
      await rec.open();
    } catch (err) {
      if (mine !== run.current) return;
      recorder.current = null;
      const reason = err instanceof MicError ? err.reason : "failed";
      finishWith({ ok: false, message: MIC_MESSAGES[reason] ?? MIC_MESSAGES.failed });
      void refreshMics();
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
    timers.current.push(setTimeout(() => void stopAndSend(), MAX_RECORD_MS));
  }, [clearTimers, createRecorder, enter, finishWith, refreshMics, stopAndSend]);

  /** The "ask again" button: have the browser ask for the microphone now,
   *  outside a recording, and say plainly what came of it. */
  const askForAccess = useCallback(async () => {
    setAsking(true);
    const failure = await mics.request();
    if (!alive.current) return;
    await refreshMics();
    if (!alive.current) return;
    setAsking(false);
    // Said in the button's own status line, which is where results are read
    // out; the panel's hint keeps showing the state afterwards.
    if (phaseRef.current === "idle") {
      finishWith({
        ok: failure === null,
        message: ACCESS_MESSAGES[failure ?? "granted"] ?? ACCESS_MESSAGES.failed,
      });
    }
  }, [finishWith, mics, refreshMics]);

  // Escape abandons a press at any point before the clip is sent.
  useEffect(() => {
    if (phase === "idle" || phase === "sending") return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") cancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [phase, cancel]);

  // Leaving the page mid-press must not leave the microphone open.
  useEffect(
    () => () => {
      run.current += 1;
      recorder.current?.cancel();
      timers.current.forEach(clearTimeout);
      if (ticker.current) clearInterval(ticker.current);
    },
    [],
  );

  function onPress() {
    if (phase === "idle") void start();
    else if (phase === "listening") void stopAndSend();
    else if (phase === "opening" || phase === "cue") cancel();
  }

  const busy = phase === "sending";
  const live = phase === "listening";
  const label =
    phase === "idle"
      ? "AI Listen"
      : live
        ? "Stop and send"
        : busy
          ? "Working…"
          : "Cancel";
  const status =
    phase === "opening"
      ? "Opening the microphone…"
      : phase === "cue"
        ? "Get ready…"
        : live
          ? "Listening… speak now"
          : busy
            ? "Working on it…"
            : (outcome?.message ?? "Press, wait for the tone, then say a command.");

  return (
    // overflow-visible + its own layer: the settings panel hangs below the
    // card, and must neither be clipped by it nor slide under the next one.
    <Card className="relative z-10 overflow-visible">
      <CardContent className="flex flex-wrap items-center gap-4 p-4">
        <button
          type="button"
          onClick={onPress}
          disabled={disabled || busy}
          className={`inline-flex min-h-11 items-center gap-2 rounded-full px-5 text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-60 ${
            live
              ? "voice-live bg-accent text-accent-foreground"
              : "bg-primary text-primary-foreground hover:bg-primary/90"
          }`}
        >
          {phase === "idle" && <Mic aria-hidden="true" className="h-4 w-4" />}
          {live && <Square aria-hidden="true" className="h-4 w-4 fill-current" />}
          {(phase === "opening" || phase === "cue" || busy) && (
            <Loader2 aria-hidden="true" className="h-4 w-4 motion-safe:animate-spin" />
          )}
          {label}
        </button>

        <div className="min-w-0 flex-1 basis-48">
          <p
            role="status"
            className={`text-sm ${
              live
                ? "font-semibold text-accent"
                : outcome && !outcome.ok && phase === "idle"
                  ? "text-chart-3"
                  : "text-foreground"
            }`}
          >
            {status}
          </p>
          {live && (
            <div className="mt-1 flex items-center gap-2">
              {/* Input level: shows the microphone is really hearing you. */}
              <div aria-hidden="true" className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-accent transition-[width] duration-100"
                  style={{ width: `${Math.round(level * 100)}%` }}
                />
              </div>
              <p className="shrink-0 font-mono text-xs text-muted-foreground">{secondsLeft} s left</p>
            </div>
          )}
          {phase === "idle" && outcome?.transcript && (
            <p className="truncate text-xs text-muted-foreground">Heard: “{outcome.transcript}”</p>
          )}
        </div>

        {/* Everything that tunes a request lives behind one button: which
            model, how hard to search, which language. The button itself says
            what is currently chosen, so nothing has to be opened to check. */}
        <SettingsPopover
          onOpen={() => void refreshMics()}
          summary={[
            models.find((m) => m.code === model)?.label,
            VOICE_EFFORTS.find((e) => e.code === effort)?.label,
            VOICE_LANGUAGES.find((l) => l.code === language)?.label,
          ]
            .filter(Boolean)
            .join(" · ")}
          disabled={phase !== "idle"}
        >
          {models.length > 0 && (
            <Setting
              label="Model"
              value={model}
              options={models}
              hint={`${sentence(models.find((m) => m.code === model)?.hint)}. Used when you ask for a new playlist; always the latest version of that model.`}
              onChange={(value) => {
                setModel(value);
                rememberVoiceModel(value);
              }}
            />
          )}
          <Setting
            label="Search effort"
            value={effort}
            options={VOICE_EFFORTS}
            hint={`${sentence(VOICE_EFFORTS.find((e) => e.code === effort)?.hint)}. Used when you ask for a new playlist.`}
            onChange={(value) => {
              setEffort(value);
              effortRef.current = value;
              rememberVoiceEffort(value);
            }}
          />
          <Setting
            label="Language"
            value={language}
            options={VOICE_LANGUAGES}
            hint="The language you will speak in."
            onChange={(value) => {
              setLanguage(value);
              languageRef.current = value;
              rememberVoiceLanguage(value);
            }}
          />
          <Setting
            label="Microphone"
            value={device}
            options={[
              { code: "", label: "System default" },
              ...devices.map((d) => ({ code: d.id, label: d.label })),
              // A saved microphone that is not plugged in right now stays
              // selectable, so the choice survives until it comes back.
              ...(device && !devices.some((d) => d.id === device)
                ? [{ code: device, label: "Saved microphone (not connected)" }]
                : []),
            ]}
            hint={
              device && !devices.some((d) => d.id === device) && access === "granted"
                ? "That microphone is not connected, so the system default is used."
                : ACCESS_HINTS[access]
            }
            onChange={(value) => {
              setDevice(value);
              deviceRef.current = value;
              rememberMicDevice(value);
            }}
          />
          <button
            type="button"
            onClick={() => void askForAccess()}
            disabled={asking}
            className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-md border border-[#767676] bg-card px-3 text-sm text-foreground transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-60"
          >
            <RefreshCw
              aria-hidden="true"
              className={`h-4 w-4 shrink-0 ${asking ? "motion-safe:animate-spin" : ""}`}
            />
            {asking ? "Asking…" : "Ask for microphone access"}
          </button>
        </SettingsPopover>
      </CardContent>
    </Card>
  );
}
