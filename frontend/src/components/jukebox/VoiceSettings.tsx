import { useCallback, useEffect, useId, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { browserMics, type MicAccess, type MicDevice, type MicSource } from "../../lib/micDevices";
import { cap } from "../../lib/jukebox";
import { VOICE_EFFORTS, VOICE_LANGUAGES, offeredModels } from "../../lib/webVoice";
import { chooseVoice, useVoiceChoices } from "./voiceChoices";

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

function Setting({ label, value, options, hint, onChange }: {
  label: string;
  value: string;
  options: { code: string; label: string }[];
  hint: string;
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <div className="setting">
      <label htmlFor={id}>{label}</label>
      <select id={id} value={value} aria-describedby={`${id}-hint`} onChange={(e) => onChange(e.target.value)}>
        {options.map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}
      </select>
      <small id={`${id}-hint`}>{hint}</small>
    </div>
  );
}

/** Model, search effort, language and microphone: how AI Listen hears and
 *  looks. Shown under its button and on the playlists page. */
export function VoiceSettings({ offered, mics = browserMics }: {
  /** Model tiers this bot offers; none hides the choice. */
  offered: unknown;
  /** Test seam: a fake list of devices. */
  mics?: MicSource;
}) {
  const { language, effort, model, device } = useVoiceChoices(offered);
  const models = offeredModels(offered);
  const [devices, setDevices] = useState<MicDevice[]>([]);
  const [access, setAccess] = useState<MicAccess>("unknown");
  const [asking, setAsking] = useState(false);
  const [said, setSaid] = useState("");
  const alive = useRef(true);

  /** Re-read the microphones and the permission. Names only appear once
   *  access has been granted, so this runs again after every grant. */
  const refresh = useCallback(async () => {
    const [list, state] = await Promise.all([mics.list(), mics.access()]);
    if (!alive.current) return;
    setDevices(list);
    setAccess(state);
  }, [mics]);
  // Now, and whenever a microphone is plugged in or pulled out.
  useEffect(() => {
    alive.current = true;
    const first = setTimeout(() => void refresh(), 0);
    const stop = mics.watch(() => void refresh());
    return () => {
      alive.current = false;
      clearTimeout(first);
      stop();
    };
  }, [mics, refresh]);

  const ask = async () => {
    setAsking(true);
    setSaid("");
    const failure = await mics.request();
    if (!alive.current) return;
    await refresh();
    if (!alive.current) return;
    setAsking(false);
    setSaid(ACCESS_MESSAGES[failure ?? "granted"] ?? ACCESS_MESSAGES.failed);
  };

  const missing = !!device && !devices.some((d) => d.id === device);
  return (
    <div role="group" aria-label="AI Listen settings">
      {models.length > 0 && (
        <Setting label="Model" value={model} options={models} onChange={(v) => chooseVoice("model", v)}
          hint={`${cap(models.find((m) => m.code === model)?.hint ?? "")}. Used for new playlists; always the latest version of that model.`} />
      )}
      <Setting label="Search effort" value={effort} options={VOICE_EFFORTS} onChange={(v) => chooseVoice("effort", v)}
        hint={`${cap(VOICE_EFFORTS.find((e) => e.code === effort)?.hint ?? "")}. Used for new playlists.`} />
      <Setting label="Language you speak" value={language} options={VOICE_LANGUAGES}
        onChange={(v) => chooseVoice("language", v)} hint="The bot listens for this language." />
      <Setting label="Microphone" value={device} onChange={(v) => chooseVoice("device", v)}
        options={[
          { code: "", label: "System default" },
          ...devices.map((d) => ({ code: d.id, label: d.label })),
          // A saved microphone that is not plugged in stays selectable, so
          // the choice survives until it comes back.
          ...(missing ? [{ code: device, label: "Saved microphone (not connected)" }] : []),
        ]}
        hint={missing && access === "granted"
          ? "That microphone is not connected, so the system default is used."
          : ACCESS_HINTS[access]} />
      <button type="button" className="btn" style={{ width: "100%", marginTop: 12 }} disabled={asking} onClick={() => void ask()}>
        <RefreshCw aria-hidden="true" size={18} className={asking ? "motion-safe:animate-spin" : undefined} />
        {asking ? "Asking…" : "Ask for microphone access"}
      </button>
      <p role="status" style={{ marginTop: said ? 8 : 0 }}>{said}</p>
    </div>
  );
}
