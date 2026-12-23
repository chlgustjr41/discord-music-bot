import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { LoaderCircle, Mic, SlidersHorizontal, Square, X } from "lucide-react";
import { useVoiceListen, type VoicePhase, type VoiceSeams } from "../../hooks/useVoiceListen";
import { isFinished } from "../../lib/aiBuild";
import { many } from "../../lib/jukebox";
import type { MicSource } from "../../lib/micDevices";
import { safeVoiceUrl } from "../../lib/webVoice";
import type { AiBuild } from "../../types";
import { useJukebox } from "./session";
import { voiceChoices } from "./voiceChoices";
import { VoiceSettings } from "./VoiceSettings";

const TEXT: Record<VoicePhase, string> = {
  idle: "AI Listen", opening: "Cancel", cue: "Cancel", listening: "Stop and send", sending: "Working…",
};
const ICON = { idle: Mic, opening: X, cue: X, listening: Square, sending: LoaderCircle };
/** How long what the bot did stays on show; what went wrong stays until it is dismissed. */
const SHOWN_MS = 7000;
const BARS = Array.from({ length: 24 }, (_, i) => 0.35 + ((i * 7) % 10) / 15);

interface ListenProps extends VoiceSeams {
  url: string;
  sessionCode: string;
  offered: unknown;
  disabled: boolean;
  /** The AI playlist being made, and the way to it. */
  build: AiBuild | null;
  onWatch: () => void;
  mics?: MicSource;
}

/** Asking the bot out loud. Nothing is shown when this bot has no voice. */
export function Listen({ build }: { build: AiBuild | null }) {
  const jb = useJukebox();
  const url = safeVoiceUrl(jb.state.webVoiceUrl);
  if (!url || !jb.sessionCode) return null;
  return (
    <ListenButton url={url} sessionCode={jb.sessionCode} offered={jb.state.webVoiceModels} disabled={!jb.connected}
      build={build} onWatch={() => jb.go("playlists", { list: "build" })} />
  );
}

/** The button, and the panel under it that says what is happening. */
export function ListenButton({ url, sessionCode, offered, disabled, build, onWatch, mics, ...seams }: ListenProps) {
  const { phase, outcome, level, secondsLeft, press, cancel } = useVoiceListen(
    url, sessionCode, () => voiceChoices(offered), seams,
  );
  const busy = phase !== "idle";
  const live = phase === "listening";
  const [shown, setShown] = useState(false);
  const [settings, setSettings] = useState(false);
  const open = busy || shown;
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const now = useRef({ busy, cancel });
  useEffect(() => {
    now.current = { busy, cancel };
  });

  useLayoutEffect(() => {
    const pop = panel.current;
    if (!open || !pop) return;
    try {
      pop.showPopover?.();
    } catch {
      // Already shown, or a browser without popovers.
    }
    const put = () => {
      const r = button.current?.getBoundingClientRect();
      if (!r) return;
      pop.style.top = `${r.bottom + 8}px`;
      pop.style.left = `${Math.max(8, Math.min(window.innerWidth - pop.offsetWidth - 8, r.right - pop.offsetWidth))}px`;
      pop.style.maxHeight = `${window.innerHeight - r.bottom - 16}px`;
    };
    put();
    // Escape abandons a press at any point before the clip is sent.
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (now.current.busy) now.current.cancel();
      setShown(false);
      button.current?.focus();
    };
    const outside = (e: PointerEvent) => {
      const at = e.target as Node;
      if (!now.current.busy && !pop.contains(at) && !button.current?.contains(at)) setShown(false);
    };
    window.addEventListener("resize", put);
    window.addEventListener("keydown", escape);
    window.addEventListener("pointerdown", outside, true);
    return () => {
      window.removeEventListener("resize", put);
      window.removeEventListener("keydown", escape);
      window.removeEventListener("pointerdown", outside, true);
    };
  }, [open]);

  // What the bot did leaves by itself, unless one is busy in the panel.
  useEffect(() => {
    if (!outcome?.ok || !shown || settings) return;
    const timer = setTimeout(() => {
      if (!panel.current?.contains(document.activeElement)) setShown(false);
    }, SHOWN_MS);
    return () => clearTimeout(timer);
  }, [outcome, shown, settings]);

  const talk = () => {
    setSettings(false);
    // Cancelled before anything was heard: there is nothing to say about it.
    setShown(phase !== "opening" && phase !== "cue");
    press();
  };
  const stop = () => {
    cancel();
    setShown(false);
  };
  const Icon = ICON[phase];
  const status =
    phase === "opening" ? "Opening the microphone…"
    : phase === "cue" ? "Get ready…"
    : live ? "Listening… speak now"
    : phase === "sending" ? "Working on it…"
    : (outcome?.message ?? "Press, wait for the tone, then say a command.");

  return (
    <>
      <button ref={button} type="button" className={"btn ai" + (live ? " on" : "")} disabled={disabled || phase === "sending"}
        aria-label={TEXT[phase]} title={phase === "idle" ? "AI Listen: press, then say what you want to hear" : TEXT[phase]}
        onClick={talk}>
        <Icon aria-hidden="true" size={20} fill={live ? "currentColor" : "none"}
          className={phase === "sending" ? "motion-safe:animate-spin" : undefined} />
        <span className="txt">{live ? "Send" : TEXT[phase]}</span>
      </button>
      {open && (
        <div className="pop" popover="manual" ref={panel} role="dialog" aria-label="AI Listen" style={{ width: 330, overflowY: "auto" }}>
          <div className="inside">
            <div role="status">{busy ? <h3>{status}</h3> : <p style={{ color: "inherit", fontWeight: 600 }}>{status}</p>}</div>
            {phase === "opening" && <p>Wait for the tone, then say what you want.</p>}
            {phase === "sending" && <p>The bot is reading what you said.</p>}
            {busy && phase !== "sending" && (
              // How loud the microphone hears you: proof that it really does.
              <div className="meter" aria-hidden="true">
                {BARS.map((h, i) => (
                  <i key={i} style={live
                    ? { background: "var(--teal)", scale: `1 ${Math.max(0.12, Math.min(1, h * level * 1.4)).toFixed(2)}`, transition: "scale .1s" }
                    : undefined} />
                ))}
              </div>
            )}
            {live && <p><b>{secondsLeft} s left.</b> Try “upbeat songs for cooking” or “skip this one”.</p>}
            {busy && phase !== "sending" && (
              <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                {live && <button type="button" className="btn main" onClick={talk}>Stop and send</button>}
                <button type="button" className="btn" onClick={stop}>Cancel</button>
              </div>
            )}
            {!busy && (
              <>
                {outcome?.transcript && <p>Heard: “{outcome.transcript}”</p>}
                {outcome?.ok && build && (
                  <>
                    <p>
                      {isFinished(build)
                        ? build.status === "done" ? `The playlist is ready, with ${many(build.picked.length, "song")}.` : "The playlist could not be made."
                        : `Making “${build.title || build.label}”. You can carry on with something else.`}
                    </p>
                    <button type="button" className="btn" style={{ marginTop: 12 }}
                      onClick={() => {
                        setShown(false);
                        onWatch();
                      }}>
                      {isFinished(build) ? "See the playlist" : "Watch it being made"}
                    </button>
                  </>
                )}
                <div />
                <button type="button" className="btn plain" style={{ margin: "8px 0 0 -14px" }} aria-expanded={settings}
                  onClick={() => setSettings(!settings)}>
                  <SlidersHorizontal aria-hidden="true" size={18} /> Settings
                </button>
                {settings && <VoiceSettings offered={offered} mics={mics} />}
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
}
