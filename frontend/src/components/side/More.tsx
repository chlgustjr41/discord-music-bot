import type { ReactNode } from "react";
import { ChevronRight, Globe, History, Moon, RefreshCw, Settings as Gear, Sun, type LucideIcon } from "lucide-react";
import { useAuth } from "../../hooks/useAuth";
import { useSaved } from "../jukebox/saved";
import { useJukebox } from "../jukebox/session";
import { useSide, type Page } from "./context";
import { Button } from "./kit";

const MORE: [Page, LucideIcon, string, string][] = [
  ["happened", History, "What happened", "Songs, commands and notes, newest first"],
  ["finding", Globe, "Finding new songs", "What the bot looks for on its own"],
  ["settings", Gear, "Settings", "Text size, colours, and restarting the bot"],
];

export function More() {
  const { go } = useSide();
  return (
    <ul className="rows">
      {MORE.map(([to, Icon, name, about]) => (
        <li key={to}>
          <button type="button" onClick={() => go(to)}>
            <Icon aria-hidden="true" size={32} />
            <span><b>{name}</b><span>{about}</span></span>
            <ChevronRight aria-hidden="true" size={28} />
          </button>
        </li>
      ))}
    </ul>
  );
}

const Choice = ({ name, about, children }: { name: string; about?: string; children: ReactNode }) => (
  <fieldset className="choice"><legend><b>{name}</b>{about && <span>{about}</span>}</legend><div>{children}</div></fieldset>
);

/** Two or three buttons, of which one holds. */
function One<Value extends string | number | boolean>({ options, value, set, off }: {
  options: [Value, string, LucideIcon?][];
  value: Value;
  set: (value: Value) => void;
  off?: boolean;
}) {
  return options.map(([v, text, icon]) => (
    <Button key={String(v)} icon={icon} on={v === value} aria-pressed={v === value} disabled={off}
      onClick={() => v !== value && set(v)}>
      {text}
    </Button>
  ));
}

export function Settings({ onReset }: { onReset: () => void }) {
  const jb = useJukebox();
  const { choices, choose } = useSide();
  const { signInWithGoogle } = useAuth();
  const { signedIn, known, on: saved, flip } = useSaved();
  return (
    <>
      <Choice name="Picture on the record" about="Where the song's own picture shows">
        <One value={choices.disc} set={(disc) => choose({ disc })} options={[["label", "On the label"], ["whole", "Whole record"]]} />
      </Choice>
      <Choice name="Text size">
        <One value={choices.size} set={(size) => choose({ size })} options={[[1, "Normal"], [1.12, "Large"], [1.25, "Largest"]]} />
      </Choice>
      <Choice name="Colours">
        <One value={choices.look} set={(look) => choose({ look })} options={[["dark", "Dark", Moon], ["light", "Light", Sun]]} />
      </Choice>
      <Choice name="Announce songs in Discord" about="Posts each new song in the text channel">
        <One value={jb.state.discordNotify !== false} set={jb.announce} options={[[true, "On"], [false, "Off"]]} />
      </Choice>
      <Choice name="Save this server" about={signedIn ? "Call the bot back later without a code" : "Sign in with Google to call the bot back later without a code"}>
        {signedIn
          ? <One value={saved} set={() => void flip()} off={!known} options={[[true, "Saved"], [false, "Not saved"]]} />
          : <Button onClick={() => void signInWithGoogle()}>Sign in</Button>}
      </Choice>
      <Choice name="Restart the bot's voice" about="For when the sound breaks up. The queue stays.">
        <Button icon={RefreshCw} disabled={jb.resetting || !jb.connected} onClick={onReset}>{jb.resetting ? "Restarting" : "Restart"}</Button>
      </Choice>
    </>
  );
}
