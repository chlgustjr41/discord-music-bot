import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { Check, LoaderCircle, Mic, SlidersHorizontal, Square, X } from "lucide-react";
import { useVoiceListen, type VoicePhase, type VoiceSeams } from "../../hooks/useVoiceListen";
import { safeVoiceUrl } from "../../lib/webVoice";
import { useJukebox } from "../jukebox/session";
import { voiceChoices } from "../jukebox/voiceChoices";
import { VoiceSettings } from "../jukebox/VoiceSettings";
import { Button, IconButton } from "./kit";
import { closeMenu, menuNow, openMenu } from "./menus";
import { cx } from "./tools";
import { VoiceContext, useVoice, type Voice } from "./voice";

/** What the bot did leaves by itself; what went wrong stays until it is read. */
const SHOWN_MS = 5000;

/** Gives the page AI Listen, when this bot has it. `button` is what its words open under. */
export function VoiceProvider({ button, children, ...seams }: VoiceSeams & {
  button: RefObject<HTMLButtonElement | null>;
  children: ReactNode;
}) {
  const { state, sessionCode, connected, say } = useJukebox();
  const url = safeVoiceUrl(state.webVoiceUrl);
  const { phase, outcome, level, secondsLeft, press, cancel } = useVoiceListen(
    url ?? "", sessionCode, () => voiceChoices(state.webVoiceModels), seams,
  );
  const latest = useRef({ cancel, say });
  useEffect(() => {
    latest.current = { cancel, say };
  });
  const isOpen = () => !!button.current && menuNow()?.under === button.current;
  useEffect(() => {
    if (!outcome) return;
    // Its panel was closed while the bot was working: say it in the page.
    if (!isOpen()) return latest.current.say(outcome.message);
    if (!outcome.ok) return;
    const timer = setTimeout(() => isOpen() && closeMenu(false), SHOWN_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [outcome]);

  const talk = () => {
    if (phase === "opening" || phase === "cue") closeMenu();
    else if (button.current && !isOpen()) {
      openMenu(button.current, {
        label: "AI Listen", kind: "listening", view: () => <Hearing />, onEscape: () => latest.current.cancel(),
      });
    }
    press();
  };
  const voice: Voice | null = url && sessionCode
    ? { phase, outcome, level, secondsLeft, off: !connected, talk, cancel } : null;
  return <VoiceContext value={voice}>{children}</VoiceContext>;
}

const FACE: Record<VoicePhase, [typeof Mic, string]> = {
  idle: [Mic, "AI Listen"], opening: [X, "Cancel"], cue: [X, "Cancel"], listening: [Square, "Send"],
  sending: [LoaderCircle, "Working"],
};

/** The button, always in sight, and its settings. */
export function Listen({ button }: { button: RefObject<HTMLButtonElement | null> }) {
  const { state } = useJukebox();
  const voice = useVoice();
  if (!voice) return null;
  const { phase, off, talk } = voice;
  const [Icon, word] = FACE[phase];
  return (
    <div className="listen">
      <button ref={button} type="button" className={cx("btn strong ai", phase)} disabled={off || phase === "sending"}
        aria-label={phase === "listening" ? "Stop and send" : word}
        data-tip={phase === "idle" ? "Press, then say what you want to hear" : undefined} onClick={talk}>
        <Icon aria-hidden="true" size={24} fill={phase === "listening" ? "currentColor" : "none"} /><span>{word}</span>
      </button>
      <IconButton icon={SlidersHorizontal} tip="AI settings"
        onClick={(e) => openMenu(e.currentTarget, {
          label: "AI settings", kind: "ai-settings",
          view: () => <><h3>AI settings</h3><VoiceSettings offered={state.webVoiceModels} /></>,
        })} />
    </div>
  );
}

const BARS = Array.from({ length: 22 }, (_, i) => 0.35 + ((i * 7) % 10) / 15);

/** Under the button: what is happening, and what was heard. */
function Hearing() {
  const voice = useVoice();
  if (!voice) return null;
  const { phase, outcome, level, secondsLeft, talk, cancel } = voice;
  const live = phase === "listening";
  const heard = phase === "idle" && outcome;
  const title = phase === "opening" ? "Opening the microphone" : phase === "cue" ? "Get ready" : live ? "Listening. Speak now"
    : phase === "sending" ? "One moment" : heard ? (outcome.ok ? "Done" : "That did not work") : "AI Listen";
  const text = phase === "opening" || phase === "cue" ? "Wait for the tone, then say what you want."
    : live ? "For example “upbeat songs for cooking” or “skip this one”."
    : phase === "sending" ? "The bot is reading what you said."
    : heard ? outcome.message : "Press the button and say what you want to hear.";
  return (
    <div className="hearing">
      <div role="status"><h3>{title}</h3></div>
      {live && (
        // How loud the microphone hears you: proof that it really does.
        <div className="meter" aria-hidden="true">
          {BARS.map((h, i) => <i key={i} style={{ transform: `scaleY(${Math.max(0.1, Math.min(1, h * level * 1.4)).toFixed(2)})` }} />)}
        </div>
      )}
      <p role={heard ? "status" : undefined}>{text}</p>
      {heard && outcome.transcript && <p className="hint">Heard: “{outcome.transcript}”</p>}
      {live && (
        <div className="line-up">
          <Button kind="strong" icon={Check} data-first onClick={talk}>Stop and send</Button>
          <Button onClick={() => {
            cancel();
            closeMenu();
          }}>Cancel</Button>
          <small>{secondsLeft} s left</small>
        </div>
      )}
      {heard && !outcome.ok && <div className="line-up"><Button kind="strong" icon={Mic} onClick={talk}>Try again</Button></div>}
    </div>
  );
}
