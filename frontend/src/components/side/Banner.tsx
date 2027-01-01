import { useEffect, useState, useSyncExternalStore, type CSSProperties, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { Bookmark, ChevronDown, Copy, Info, LogOut, User } from "lucide-react";
import { useAuth } from "../../hooks/useAuth";
import { ANONYMOUS_NAME, getIdentityName, setNickname, useIdentity } from "../../lib/identity";
import { many } from "../../lib/jukebox";
import { PROBLEMS, signOutMember, useMemberLogin } from "../../lib/memberAccess";
import { isAllowedPhotoUrl, isAnonymousId, type Participant } from "../../lib/presence";
import { REMEMBERED_LIMIT_MS, describeIdleLimit, useRememberLogin } from "../../lib/rememberLogin";
import { emsOf, HOUSE, titleNames } from "../jukebox/parts";
import { NameMark } from "../NameMark";
import { useMost, type MemberStat } from "../jukebox/RoomStats";
import { useJukebox } from "../jukebox/session";
import { useSide } from "./context";
import { Button } from "./kit";
import { guestsNow, watchGuests } from "./live";
import { DiscordSignIn } from "./Members";
import { closeMenu, openMenu } from "./menus";
import { hue } from "./names";
import { pointersNow, watchPointers } from "./pointers";
import { deck, search } from "./together";
import { cx } from "./tools";

const TURN_MS = 7000;

/** The banner at the top: the page's name, who is here, the session, and the account. */
export function Banner({ onTurn, onNearTurn, onEnd }: {
  onTurn: () => void;
  onNearTurn: () => void;
  onEnd: () => void;
}) {
  const { sessionCode, say } = useJukebox();
  const { people, selfId } = useSide();
  const identity = useIdentity();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(sessionCode);
      say(`Session code ${sessionCode} copied`);
    } catch {
      say(`The code could not be copied. It is ${sessionCode}`);
    }
  };
  const self = people.find((p) => p.uid === selfId);
  return (
    <header className="banner">
      <Link to="/" className="home" aria-label="Jacky Music home page" data-tip="To the home page">
        <img className="logo" src="/favicon.svg" alt="" width={46} height={46} />
      </Link>
      <Sign onTurn={onTurn} onNearTurn={onNearTurn} />
      <span className="gap" />
      <People />
      {sessionCode && (
        <button type="button" className="btn code" aria-label={`Copy the session code ${sessionCode}`}
          data-tip="Copy the session code. Friends open the dashboard with it" onClick={() => void copy()}>
          <span>Code</span><b>{sessionCode}</b><Copy aria-hidden="true" size={22} />
        </button>
      )}
      <button type="button" className="btn end" aria-label="End session" data-tip="Stops the music for everyone" onClick={onEnd}>
        <LogOut aria-hidden="true" size={22} /><span>End<em> session</em></span>
      </button>
      <button type="button" className="you" aria-label={`Your account, ${identity.named ? identity.name : "no name yet"}`} aria-haspopup="dialog"
        onClick={(e) => openMenu(e.currentTarget, { label: "Your account", kind: "account", view: () => <Account /> })}>
        {identity.named || self ? <Face person={self ?? { uid: "", name: identity.name, photoURL: null }} />
          : <span className="face"><User aria-hidden="true" size={22} /></span>}
        <span className="who-name">{identity.named ? identity.name : "Sign in"}</span>
        <ChevronDown aria-hidden="true" size={20} />
      </button>
    </header>
  );
}

/** "‹server› Radio", turning to "‹voice channel› Radio" and back, each with its
 *  mark; pointing at it holds it still and shows both. A press goes to the next design. */
function Sign({ onTurn, onNearTurn }: { onTurn: () => void; onNearTurn: () => void }) {
  const { state } = useJukebox();
  const names = titleNames(state);
  const [server, channel] = (["server", "channel"] as const).map((kind) => names.find((n) => n.kind === kind)?.name);
  const [turns, setTurns] = useState(0);
  const [held, setHeld] = useState(false);
  const several = names.length > 1;
  useEffect(() => {
    if (!several || held) return;
    const timer = setInterval(() => setTurns((n) => n + 1), TURN_MS);
    return () => clearInterval(timer);
  }, [several, held]);
  const hold = (on: boolean) => () => {
    setHeld(on);
    if (on) onNearTurn();
  };
  const up = names[turns % (names.length || 1)];
  const ems = Math.max(...names.map((n) => emsOf(n.name, 0.53)), 2.7);
  const said = [server && `Server: ${server}`, channel && `Voice channel: ${channel}`].filter(Boolean);
  // The heading says it whole, whichever name is up.
  const whole = `${server || HOUSE} Radio${channel ? `, voice channel ${channel}` : ""}`;
  return (
    // On smaller screens it is laid out for the longer name, so it stays as it is when it turns.
    <h1 className={cx("sign", ems > 5.5 && "long")} aria-label={whole} style={{ "--ems": ems } as CSSProperties}>
      <button type="button" data-turn-over data-tip={[...said, "Press to change the design"].join("\n")}
        aria-label={`${whole}. Change the design`}
        onClick={onTurn} onPointerEnter={hold(true)} onPointerLeave={hold(false)} onFocus={hold(true)} onBlur={hold(false)}>
        <span className={cx("title-name", turns > 0 && "turned")} key={turns}>
          {up && <NameMark of={up} state={state} />}<span>{up?.name ?? HOUSE}</span>
        </span>
        <b>Radio</b>
      </button>
    </h1>
  );
}

/** A person's letter; for one without a name, the number they go by, since a
 *  row of "Anonymous" would otherwise be the same letter over and over. */
const letterOf = (p: Pick<Participant, "uid" | "name">) =>
  (isAnonymousId(p.uid) && /^Anonymous (\d+)$/.exec(p.name)?.[1]) || (p.name.trim()[0] ?? "?").toUpperCase();

/** Their picture or letter; the dot tells whether they are looking at the page. */
function Face({ person: p, here, place, acts }: {
  person: Pick<Participant, "uid" | "name" | "photoURL">;
  here?: boolean;
  place?: number;
  /** They are doing something on the page at this moment. */
  acts?: boolean;
}) {
  const [broken, setBroken] = useState<string | null>(null);
  const photo = isAllowedPhotoUrl(p.photoURL) && p.photoURL !== broken ? p.photoURL : null;
  return (
    <span className={cx("face hued", here === false && "away", acts && "at-it")} data-by={p.uid}
      style={{ ...hue(p.uid), zIndex: acts ? 20 : place }}>
      {photo ? <img src={photo} alt="" referrerPolicy="no-referrer" onError={() => setBroken(photo)} /> : letterOf(p)}
      {here !== undefined && <i />}
    </span>
  );
}

const FACES = 5;

/** Who of the others is doing something here right now. */
function useActing(): Set<string> {
  const guests = useSyncExternalStore(watchGuests, guestsNow);
  const words = useSyncExternalStore(search.watch, search.now);
  const player = useSyncExternalStore(deck.watch, deck.now);
  const pointers = useSyncExternalStore(watchPointers, pointersNow);
  return new Set([...guests.filter((g) => !g.gone).map((g) => g.id), ...[...pointers].filter(([, p]) => p.holds).map(([id]) => id), ...[words, player].filter((x) => x.live).map((x) => x.by)]);
}

/** Who has the page open. */
function People() {
  const { people, selfId } = useSide();
  const acting = useActing();
  if (!people.length) return null;
  // "+1" would take the room of the one person it stands for.
  const shown = people.length > FACES + 1 ? FACES : people.length;
  const said = people.map((p) => p.name + (p.uid === selfId ? " (you)" : "") + (p.focused ? "" : ", away")).join("; ");
  return (
    <button type="button" className="people" aria-label={`Who is here: ${said}`} data-tip="Who is here" aria-haspopup="dialog"
      onClick={(e) => openMenu(e.currentTarget, { label: "Who is here", view: () => <Here /> })}>
      {people.slice(0, shown).map((p, i) => <Face key={p.uid} person={p} here={p.focused} place={shown - i} acts={acting.has(p.uid)} />)}
      {/* A phone has room for three of them. */}
      {people.length > 3 && <span className={cx("others", people.length > shown && "always")}>
        <span className="few">+{people.length - 3}</span>{people.length > shown && <span className="lots">+{people.length - shown}</span>}
      </span>}
    </button>
  );
}

function Here() {
  const { people, selfId } = useSide();
  const { serverId } = useJukebox();
  const members = useMost<MemberStat>(serverId, "memberStats", "total", 50);
  // Both are kept under the account's id, or else this browser's.
  const added = (p: Participant) => members.find((m) => m.id === p.uid.replace(/^anon_/, ""))?.queueAdds ?? 0;
  return (
    <>
      <h3>Who is here</h3>
      <ul className="who">
        {people.map((p) => (
          <li key={p.uid}>
            <Face person={p} here={p.focused} />
            <span>
              <b>{p.name}{p.uid === selfId ? " (you)" : ""}</b>
              <span>{p.focused ? "Here now" : "Away"}{added(p) > 0 && `, added ${many(added(p), "song")}`}</span>
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}

function Account() {
  const { membersUrl, problem, say } = useJukebox();
  const { nickname, name: shown, named, accountName } = useIdentity();
  const { user, error, signInWithGoogle, logout } = useAuth();
  const { login, notice } = useMemberLogin();
  const [remembered, setRemembered] = useRememberLogin();
  const [name, setName] = useState(nickname || (named ? shown : ""));
  const save = (e: FormEvent) => {
    e.preventDefault();
    closeMenu();
    const next = name.trim();
    if (next === nickname || (!nickname && next === shown)) return;
    // Empty goes back to the account's own name.
    setNickname(next);
    say(`You are ${getIdentityName()} now`);
  };
  return (
    <>
      <h3>Your name</h3>
      <form className="find" onSubmit={save}>
        <label className="field">
          <input value={name} maxLength={32} autoComplete="off" aria-label="Your name" placeholder={accountName || ANONYMOUS_NAME}
            onChange={(e) => setName(e.target.value)} />
        </label>
        <button className="btn"><span>Save</span></button>
      </form>
      <div className="fact">
        <span>
          <b>Google</b>
          <span>{user ? "Signed in. Your name goes on the songs you add." : "Sign in to keep your name and save this server."}</span>
          {error && <span role="alert" className="wrong">{error}</span>}
        </span>
        <Button aria-label={user ? "Sign out of Google" : "Sign in with Google"} onClick={() => void (user ? logout() : signInWithGoogle())}>
          {user ? "Sign out" : "Sign in"}
        </Button>
      </div>
      {user && (
        <label className="fact">
          <span><b>Keep me signed in</b><span>For {describeIdleLimit(REMEMBERED_LIMIT_MS)} on this device</span></span>
          <input type="checkbox" className="switch" role="switch" checked={remembered} onChange={(e) => setRemembered(e.target.checked)} />
        </label>
      )}
      {membersUrl && (
        <div className="fact">
          <span>
            <b>{login ? `Discord, as ${login.name}` : "Discord member"}</b>
            <span>
              {!login ? "Opens all songs, the map and what happened."
                : problem === "not-a-member" ? PROBLEMS[problem] : "You can see all songs, the map and what happened."}
            </span>
          </span>
          {login ? <Button aria-label="Sign out of Discord" onClick={() => signOutMember(membersUrl)}>Sign out</Button>
            : <DiscordSignIn url={membersUrl} notice={notice} quiet />}
        </div>
      )}
      <div className="line-up">
        <Link className="btn" to="/me"><Bookmark aria-hidden="true" size={24} /><span>My servers</span></Link>
        <Link className="btn" to="/guide"><Info aria-hidden="true" size={24} /><span>Guide</span></Link>
      </div>
    </>
  );
}
