import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { deleteDoc, doc, onSnapshot, serverTimestamp, setDoc } from "firebase/firestore";
import { Copy } from "lucide-react";
import { Link } from "react-router-dom";
import { db } from "../../firebase";
import { useAuth } from "../../hooks/useAuth";
import { safeArtworkUrl } from "../../lib/artwork";
import { ANONYMOUS_NAME, getIdentityName, setNickname, useIdentity } from "../../lib/identity";
import { many } from "../../lib/jukebox";
import { PROBLEMS, signOutMember, useMemberLogin } from "../../lib/memberAccess";
import { isAllowedPhotoUrl, isAnonymousId, type Participant } from "../../lib/presence";
import {
  IDLE_LIMIT_MS, REMEMBERED_LIMIT_MS, describeIdleLimit, useRememberLogin,
} from "../../lib/rememberLogin";
import { Switch } from "./kit";
import { DiscordSignIn } from "./Members";
import { useMost, type MemberStat } from "./RoomStats";
import { useJukebox } from "./session";

const KEEP = `Keep me signed in for ${describeIdleLimit(REMEMBERED_LIMIT_MS)}`;
const QUIET = `Otherwise you are signed out after ${Math.round(IDLE_LIMIT_MS / 60_000)} quiet minutes.`;

interface HereProps {
  people: Participant[];
  selfId: string | null;
  onReset: () => void;
  onEnd: () => void;
}

/** Who is here, who you are, and what there is to set about the session. */
export function RoomHere({ people, selfId, onReset, onEnd }: HereProps) {
  return (
    <div className="two">
      <section>
        <h2>In the room</h2>
        <People people={people} selfId={selfId} />
        <Accounts />
      </section>
      <section>
        <h2>This session</h2>
        <Session onReset={onReset} />
        <div className="apartrow">
          <button type="button" className="btn end" onClick={onEnd}>End the session</button>
          <Link className="btn plain" to="/me">My servers</Link>
          <Link className="btn plain" to="/guide">Guide</Link>
          <Link className="btn plain" to="/">Home</Link>
        </div>
      </section>
    </div>
  );
}

// ── people ─────────────────────────────────────────────────────────────

function Face({ person: { uid, name, photoURL: photo, focused } }: { person: Participant }) {
  const [broken, setBroken] = useState(false);
  const shown = !broken && isAllowedPhotoUrl(photo) ? photo : null;
  return (
    <span className={"disc big" + (focused ? "" : " away")} aria-hidden="true">
      {shown
        ? <img src={shown} alt="" referrerPolicy="no-referrer" onError={() => setBroken(true)} />
        // "Anonymous 2" goes by its number, as in the row of people at the top.
        : (isAnonymousId(uid) && /^Anonymous (\d+)$/.exec(name)?.[1]) || (name.trim()[0] ?? "?").toUpperCase()}
    </span>
  );
}

function People({ people, selfId }: Pick<HereProps, "people" | "selfId">) {
  const { serverId, say } = useJukebox();
  const identity = useIdentity();
  const members = useMost<MemberStat>(serverId, "memberStats", "total", 50);
  const [renaming, setRenaming] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const wasRenaming = useRef(false);

  // The name field is gone after saving: the focus goes back to its button.
  useEffect(() => {
    if (wasRenaming.current && !renaming) button.current?.focus();
    wasRenaming.current = renaming;
  }, [renaming]);

  const self = people.find((p) => p.uid === selfId);
  // Without a presence row (offline, or not written yet) you are still here.
  const you = self ?? { uid: "", name: identity.name, photoURL: null, color: "", focused: true, updatedAt: 0 };
  // Both are kept under the account's id, or else this browser's.
  const added = (p: Participant) =>
    members.find((m) => m.id === p.uid.replace(/^anon_/, ""))?.queueAdds ?? 0;

  return (
    <>
      {[you, ...people.filter((p) => p !== self)].map((p) => {
        const isYou = p === you;
        return (
          <div className="fact" key={isYou ? "you" : p.uid}>
            <Face key={p.photoURL} person={p} />
            {isYou && renaming ? (
              <Rename done={(name) => {
                setRenaming(false);
                if (name === null || name === identity.nickname || (!identity.nickname && name === identity.name)) return;
                setNickname(name);
                say(`You are ${getIdentityName()} now`);
              }} />
            ) : (
              <>
                <div>
                  <strong className="cut">{p.name}{isYou ? " (you)" : ""}</strong>
                  <p>
                    {!p.focused ? "Away, not looking right now"
                      : added(p) ? `Added ${many(added(p), "song")}` : "Here now"}
                  </p>
                </div>
                {isYou && (
                  <button type="button" ref={button} className="btn" onClick={() => setRenaming(true)}>Change name</button>
                )}
              </>
            )}
          </div>
        );
      })}
    </>
  );
}

/** `done` gets the new name, or null when it was given up. Empty goes back to the account's name. */
function Rename({ done }: { done: (name: string | null) => void }) {
  const { nickname, name: shown, named, accountName } = useIdentity();
  const [name, setName] = useState(nickname || (named ? shown : ""));
  const field = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);
  const save = (e: FormEvent) => {
    e.preventDefault();
    done(name.trim());
  };
  return (
    <form className="renaming" onSubmit={save}>
      <div className="field">
        <input ref={field} aria-label="Your name" maxLength={32} autoComplete="off"
          placeholder={accountName || ANONYMOUS_NAME} value={name} onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            e.stopPropagation();
            done(null);
          }} />
      </div>
      <button className="btn">Save</button>
    </form>
  );
}

// ── the two sign-ins ───────────────────────────────────────────────────

function Accounts() {
  const { membersUrl, problem } = useJukebox();
  const { user, error, signInWithGoogle, logout } = useAuth();
  const { login, notice } = useMemberLogin();
  const [remembered, setRemembered] = useRememberLogin();
  return (
    <>
      <div className="fact">
        <div>
          <strong>{user ? "Signed in with Google" : "Signed out"}</strong>
          <p>{user ? "Your name goes on the songs you add." : "Sign in to save this server and keep your name."}</p>
          {error && <p role="alert" className="wrong">{error}</p>}
        </div>
        <button type="button" className="btn" aria-label={user ? "Sign out of Google" : "Sign in with Google"}
          onClick={() => void (user ? logout() : signInWithGoogle())}>
          {user ? "Sign out" : "Sign in"}
        </button>
      </div>
      <div className="fact">
        <div>
          <strong>{KEEP}</strong>
          <p>{QUIET}</p>
        </div>
        <Switch label={KEEP} on={remembered} set={() => setRemembered(!remembered)} />
      </div>
      {membersUrl && (
        <div className="fact members">
          <div>
            <strong>{login ? `Signed in with Discord as ${login.name}` : "Discord member"}</strong>
            <p>
              {!login ? "Members of the server also see its songs, the map, commands and notes."
                : problem === "not-a-member" ? PROBLEMS[problem]
                  : "Songs, commands and notes are open to you."}
            </p>
          </div>
          {login ? (
            <button type="button" className="btn" aria-label="Sign out of Discord" onClick={() => signOutMember(membersUrl)}>
              Sign out
            </button>
          ) : (
            <div className="signin"><DiscordSignIn url={membersUrl} notice={notice} main={false} /></div>
          )}
        </div>
      )}
    </>
  );
}

// ── the session ────────────────────────────────────────────────────────

function Session({ onReset }: Pick<HereProps, "onReset">) {
  const { state, sessionCode, connected, resetting, announce, say } = useJukebox();
  const icon = safeArtworkUrl(state.serverIcon);
  const [bare, setBare] = useState(false);
  const server = state.serverName || "Discord server";

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(sessionCode);
      say(`Session code ${sessionCode} copied`);
    } catch {
      say(`The code could not be copied. It is ${sessionCode}`);
    }
  };

  return (
    <>
      <div className="fact code">
        <div>
          <strong>Session code</strong>
          <p>Friends open the dashboard with it.</p>
        </div>
        <button type="button" className="codekey" aria-label={`Copy session code ${sessionCode}`} title="Copy"
          onClick={() => void copy()}>
          {sessionCode}
          <Copy aria-hidden="true" size={20} />
        </button>
      </div>
      <div className="fact">
        <span className="disc big" aria-hidden="true">
          {icon && !bare ? <img src={icon} alt="" onError={() => setBare(true)} /> : server[0].toUpperCase()}
        </span>
        <div>
          <strong className="cut">{server}</strong>
          <p>
            {state.voiceChannelName ? `${state.voiceChannelName}, the` : "The"} bot is{" "}
            {connected ? "connected" : "not connected"}
          </p>
        </div>
      </div>
      <div className="fact">
        <div>
          <strong>Announce songs in Discord</strong>
          <p>Posts each new song in the text channel.</p>
        </div>
        <Switch label="Announce songs in Discord" on={state.discordNotify !== false} set={announce} />
      </div>
      <Saved />
      <div className="fact">
        <div>
          <strong>Restart the bot's voice</strong>
          <p>For when the sound breaks up. The queue stays.</p>
        </div>
        <button type="button" className="btn" aria-label="Restart the bot's voice" disabled={resetting || !connected}
          onClick={onReset}>
          {resetting ? "Restarting" : "Restart"}
        </button>
      </div>
    </>
  );
}

/**
 * Keeps this server in the account's "My servers". Who activated the server
 * does not change: anyone in the session may save it, to call the bot later.
 */
function Saved() {
  const { serverId, state, say } = useJukebox();
  const { user } = useAuth();
  const uid = user?.uid;
  // Whose answer it is goes with it, so that none outlives its account.
  const [answer, setAnswer] = useState<{ uid: string; on: boolean } | null>(null);
  useEffect(() => {
    if (!uid) return;
    return onSnapshot(
      doc(db, "users", uid, "pinnedServers", serverId),
      (snap) => setAnswer({ uid, on: snap.exists() }),
      () => setAnswer(null),
    );
  }, [uid, serverId]);
  const known = !!uid && answer?.uid === uid;
  const on = known && answer.on;

  const flip = async () => {
    if (!uid) return;
    const ref = doc(db, "users", uid, "pinnedServers", serverId);
    try {
      if (on) await deleteDoc(ref);
      else await setDoc(ref, { serverName: state.serverName || serverId, pinnedAt: serverTimestamp() });
      say(on ? "Taken off My servers" : "Saved to My servers");
    } catch {
      say("That could not be saved. Check your connection and try again.");
    }
  };

  return (
    <div className="fact">
      <div>
        <strong>Save to My servers</strong>
        <p>{uid ? "Bring the bot back later without a code." : "Sign in with Google to bring the bot back later."}</p>
      </div>
      <Switch label="Save to My servers" on={on} disabled={!known} set={() => void flip()} />
    </div>
  );
}
