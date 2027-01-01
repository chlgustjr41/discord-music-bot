import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  ChartColumn, ChevronLeft, Ellipsis, Library, ListMusic, LogOut, Map as MapIcon, Plus, WifiOff, type LucideIcon,
} from "lucide-react";
import type { DesignProps } from "../design";
import type { ServerState } from "../../types";
import { useHands } from "../../hooks/useHands";
import { usePointers } from "../../hooks/usePointers";
import { useTogether } from "../../hooks/useTogether";
import { typing } from "../jukebox/feel";
import { Dialog } from "../jukebox/kit";
import { usePlaylists } from "../jukebox/playlistData";
import { JukeboxContext, useSession, type Draft, type Jukebox, type Song } from "../jukebox/session";
import { Add } from "./Add";
import { Banner } from "./Banner";
import { CarryView } from "./CarryView";
import { SideContext, type Page, type Side as Shared } from "./context";
import { Editor } from "./Editor";
import { Find } from "./Find";
import { Finding } from "./Finding";
import { Guests } from "./Guests";
import { Happened } from "./Happened";
import { How } from "./How";
import { Button, Line, Tips, Toast } from "./kit";
import { Listen, VoiceProvider } from "./Listen";
import { MakerPanel } from "./MakerPanel";
import { MenuHost } from "./MenuHost";
import { closeMenu, menuNow } from "./menus";
import { More, Settings } from "./More";
import { Player, type Shape } from "./Player";
import { Playlist, Playlists } from "./Playlists";
import { Queue } from "./Queue";
import { SongMap } from "./SongMap";
import { Taste } from "./Taste";
import { Pointers, Refused } from "./PointerView";
import { holding } from "./pointers";
import { boxes, deck, search } from "./together";
import { cx, isPhone, keep, keepFor, morph, recall, remember, still, useLine } from "./tools";
import { useMaker } from "./useMaker";
import { recallChoices, usePage } from "./usePage";
import "./side.css";

/** The tabs: the page, its picture (on phones), its name and a shorter one. */
const TABS: [Page, LucideIcon, string, string][] = [
  ["queue", ListMusic, "Up next", "Up next"],
  ["add", Plus, "Add songs", "Add"],
  ["playlists", Library, "Playlists", "Playlists"],
  ["map", MapIcon, "Song map", "Map"],
  ["taste", ChartColumn, "Our taste", "Taste"],
  ["more", Ellipsis, "More", "More"],
];
const UNDER_MORE: Partial<Record<Page, string>> = {
  happened: "What happened", finding: "Finding new songs", settings: "Settings",
};
const parentOf = (page: Page): Page | null => (page.startsWith("list:") ? "playlists" : UNDER_MORE[page] ? "more" : null);
/** Every song there is open to all who have the code. Of the other pages only
 *  members see some, and nothing of them may be told: see side/spots.ts. */
const isOpen = (page: Page) => page === "queue" || page === "playlists" || page.startsWith("list:");
/** What the others say may be anything. */
const pageOf = (name: string): Page | null =>
  TABS.some(([to]) => to === name) || Object.hasOwn(UNDER_MORE, name) || /^list:[^/]{1,200}$/.test(name) ? (name as Page) : null;
/** The reader is in the middle of something: nothing may change under it. */
const inHand = () => {
  const { classList } = document.documentElement;
  return !!menuNow() || holding() || classList.contains("sd-grabbing") || classList.contains("sd-carrying") || !!document.querySelector(".sd dialog[open]");
};
/** Where a page is: its tab, and how deep under it. */
const placeOf = (page: Page) => {
  const parent = parentOf(page);
  return [TABS.findIndex(([to]) => to === (parent ?? page)), parent ? 1 : 0];
};

/** Tells one playing of a song from another; "" for none. */
const signOf = (track: ServerState["currentTrack"]) => (track ? `${track.url}\u0000${track.startedAt}` : "");

/** How long the bot is given to begin a song before the page stops waiting. */
const COMING_MS = 8000;
interface Coming {
  song: Song;
  by: string | undefined;
  /** What was playing when it was asked for. */
  over: string;
}

/** The third design: a record player beside one list at a time. */
export function Side({
  serverId, sessionCode, state, people, selfId, resetting, log, onReset, onEnd, onTurn, onNearTurn,
}: DesignProps) {
  useState(() => keepFor(sessionCode));
  const [page, setPage] = useState<Page>(() => pageOf(boxes.page.now().value) ?? "queue");
  const [led, setLed] = useState(false);
  const [spot, setSpot] = useState<Song | null>(null);
  const [folded, setFolded] = useState(() => deck.now().value.folded);
  const [stacked, setStacked] = useState(() => deck.now().value.stacked);
  const words = useSyncExternalStore(search.watch, search.now);
  const [together, setTogether] = useState(() => recall("together", true));
  const [draft, setDraft] = useState<Draft | null>(null);
  const [howId, setHowId] = useState<string | null>(null);
  const [ending, setEnding] = useState(false);
  const [choices, setChoices] = useState(recallChoices);
  const [coming, setComing] = useState<Coming | null>(null);
  const pane = useRef<HTMLDivElement>(null);
  const right = useRef<HTMLElement>(null);
  const head = useRef<HTMLDivElement>(null);
  const find = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const listen = useRef<HTMLButtonElement>(null);
  /** The editor's say on being closed: true when it wants to stay. */
  const guard = useRef<(() => boolean) | null>(null);

  /** `follow`: somebody else went there, and this page goes along. */
  const turnTo = (to: Page, { song, follow = false }: { song?: Song; follow?: boolean }) => {
    if (!follow && boxes.page.now().value !== to) boxes.page.say(to);
    if (to === page && !song) {
      // It is open already: glide to the start of its list.
      const behavior = still() ? "auto" : "smooth";
      if (isPhone()) right.current?.scrollIntoView?.({ behavior });
      else pane.current?.scrollTo?.({ top: 0, behavior });
      return;
    }
    const [tab, deep] = placeOf(page);
    const [toTab, toDeep] = placeOf(to);
    const forward = toTab === tab ? toDeep >= deep : toTab > tab;
    const hadFocus = document.activeElement;
    morph(forward ? "forward" : "back", () => {
      setSpot(song ?? null);
      setPage(to);
      setLed(follow);
      if (pane.current) pane.current.scrollTop = 0;
      // Whoever looks at the player goes on looking at it, while others go about.
      if (isPhone() && !(follow && (right.current?.getBoundingClientRect().top ?? 0) > 0)) right.current?.scrollIntoView?.();
      // The button that was pressed is gone with its page: go on from the top of the new one.
      requestAnimationFrame(() => {
        if (hadFocus && !hadFocus.isConnected) pane.current?.focus({ preventScroll: true });
      });
    });
  };
  const go: Shared["go"] = (to, more = {}) => turnTo(to, more);
  const jb = useSession({
    serverId, sessionCode, state, resetting, log, edit: setDraft,
    go: (place, { list, song, tab } = {}) =>
      go(place === "songs" ? "add" : place === "playlists" ? (list ? `list:${list}` : "playlists")
        : place === "map" ? "map" : tab === "taste" ? "taste" : tab === "happened" ? "happened" : tab === "catalog" ? "finding" : "more",
      { song }),
  });
  // What others do with the player: also here, but never under a hand or an open menu.
  const shown = useRef({ stacked, folded, disc: choices.disc });
  const stand = useRef<number | null>(null);
  useLayoutEffect(() => {
    const was = stand.current;
    stand.current = null;
    if (was !== null && right.current) window.scrollBy(0, right.current.getBoundingClientRect().top - was);
  }, [folded]);
  useLayoutEffect(() => {
    shown.current = { stacked, folded, disc: choices.disc };
  });
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const follow = () => {
      clearTimeout(timer);
      const { value, by } = deck.now();
      const was = shown.current;
      if (!by || (value.stacked === was.stacked && value.disc === was.disc && value.folded === was.folded)) return;
      if (inHand()) {
        timer = setTimeout(follow, 300);
        return;
      }
      const change = () => {
        setStacked(value.stacked);
        setFolded(value.folded);
        setChoices((all) => ({ ...all, disc: value.disc }));
      };
      if (value.folded !== was.folded) {
        // On a phone the lists are under the player: whoever reads there stays at their line.
        stand.current = isPhone() && window.scrollY > 0 ? right.current?.getBoundingClientRect().top ?? null : null;
        morph("fold", change);
      } else if (value.stacked !== was.stacked && !was.folded) morph(value.stacked ? "stack" : "unstack", change);
      else change();
    };
    const stop = deck.watch(follow);
    return () => {
      stop();
      clearTimeout(timer);
    };
  }, []);
  // The tab that somebody else opens is opened here.
  const follow = useRef({ page, turnTo });
  useLayoutEffect(() => {
    follow.current = { page, turnTo };
  });
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const along = () => {
      clearTimeout(timer);
      const { value, by } = boxes.page.now();
      const to = by ? pageOf(value) : null;
      if (!to || to === follow.current.page) return;
      if (inHand()) timer = setTimeout(along, 300);
      else follow.current.turnTo(to, { follow: true });
    };
    const stop = boxes.page.watch(along);
    return () => {
      stop();
      clearTimeout(timer);
    };
  }, []);
  useHands(sessionCode, selfId, together);
  usePointers(sessionCode, selfId, together);
  useTogether(sessionCode, selfId, together, people.some((p) => p.uid !== selfId));
  // The bot shows what it was asked for, and then the answer. It is kept, for
  // whoever comes to "Add songs" later: nobody has to ask it again.
  const asked = useRef("");
  const { searchQuery, searchResults, searchPlaylistName } = state;
  useEffect(() => {
    if (searchQuery) {
      asked.current = searchQuery;
      return;
    }
    if (!asked.current || !searchResults?.length) return;
    keep("found", { q: asked.current, online: { status: "done", results: searchResults, playlistName: searchPlaylistName ?? null } });
  }, [searchQuery, searchResults, searchPlaylistName]);
  const { lists, loaded, failed } = usePlaylists(serverId);
  const maker = useMaker(serverId);
  const latest = useRef<{ jb: Jukebox; lists: typeof lists }>({ jb, lists });
  useLayoutEffect(() => {
    latest.current = { jb, lists };
  });

  // ── the song on the player ───────────────────────────────────────────
  const track = state.currentTrack;
  const sign = signOf(track);
  // The bot takes a moment to begin a song: until then the one asked for is
  // on the record already.
  const waiting = !!coming && (!track || sign === coming.over);
  if (coming && !waiting) setComing(null);
  useEffect(() => {
    if (!coming) return;
    const timer = setTimeout(() => setComing(null), COMING_MS);
    return () => clearTimeout(timer);
  }, [coming]);
  /** Puts a song on the record ahead of the bot. What plays is looked up now:
   *  a menu may have been open since the song before. */
  const expect = (song: Song, by: string | undefined) =>
    setComing({ song, by, over: signOf(latest.current.jb.state.currentTrack) });
  // Somebody let another song play: the bot takes the first of the queue next.
  // So it is on the record here as soon as it is where they are.
  const [seen, setSeen] = useState(sign);
  if (seen !== sign) {
    setSeen(sign);
    const first = state.queue?.[0];
    if (!sign && !coming && state.isPlaying && jb.connected && first) {
      setComing({ song: jb.songOf(first), by: first.requestedBy, over: "" });
    }
  }
  const waits = new Set((state.queue ?? []).map((t) => t.url));
  const heard = new Set([...jb.recent, ...jb.top].map((t) => t.url));

  const side: Shared = {
    live: () => latest.current.jb,
    lists, liveLists: () => latest.current.lists, listsLoaded: loaded, listsFailed: failed,
    known: (song) => heard.has(song.url) || jb.find(song) >= 0,
    queued: (song) => !!song.url && waits.has(song.url),
    now: waiting ? { song: coming.song, by: coming.by, waiting: true }
      : track ? { song: jb.songOf(track), by: track.requestedBy, waiting: false } : null,
    expect,
    playSong: (song) => {
      if (!song.url) return;
      expect(song, latest.current.jb.me);
      latest.current.jb.add(song, "now");
    },
    playKey: (key) => {
      const session = latest.current.jb;
      const next = session.state.queue?.[session.keys.indexOf(key)];
      if (!next) return;
      expect(session.songOf(next), next.requestedBy);
      session.playNow(key);
    },
    next: () => {
      const session = latest.current.jb;
      const next = session.state.queue?.[0];
      if (next && session.state.loopMode === "off") expect(session.songOf(next), next.requestedBy);
      session.skip();
    },
    find: {
      ...words.value, by: words.by, live: words.live,
      set: (text, caret = text.length) => {
        const { way } = search.now().value;
        search.say({ text, caret, way: text.trim() ? way : "online" });
      },
      look: (way) => search.say({ ...search.now().value, way }),
      focus: () => field.current?.focus({ preventScroll: true }),
    },
    together: {
      on: together,
      flip: () => {
        setTogether(!together);
        remember("together", !together);
        jb.say(together ? "You look around on your own now. The music is still everybody's."
          : "Shared view is on: everyone here sees the same page, as it happens.");
      },
    },
    stacked: stacked && !folded, led,
    go, how: setHowId, people, selfId, choices,
    choose: (choice) => {
      const change = () => setChoices((was) => ({ ...was, ...choice }));
      if (choice.look) morph("fade", change);
      else change();
      for (const [name, value] of Object.entries(choice)) remember(name, value);
      if (choice.disc) deck.say({ folded, stacked, disc: choice.disc });
    },
  };

  // ── the page around it ───────────────────────────────────────────────
  usePage(choices);
  // How tall the search and the tabs are: the map keeps the rest, whatever else comes and goes.
  useLayoutEffect(() => {
    const [a, b] = [find.current, head.current];
    if (!a || !b || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(() => right.current?.style.setProperty("--head", `${a.offsetHeight + b.offsetHeight}px`));
    watch.observe(a);
    watch.observe(b);
    return () => watch.disconnect();
  }, []);
  /** What is found is on "Add songs", from its start. */
  const showFound = (mine: boolean) => {
    // Whoever looks for something opens "Add songs" for everybody: see `along`.
    if (page !== "add") return mine ? go("add") : undefined;
    if (!isPhone()) {
      if (pane.current) pane.current.scrollTop = 0;
      return;
    }
    // Apart from its place, the search is held at the top: the start is out of sight.
    const [from, to] = [right.current, find.current];
    if (from && to && to.getBoundingClientRect().top - from.getBoundingClientRect().top > 1) from.scrollIntoView?.();
  };
  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey || typing(e) || document.querySelector("dialog[open]")) return;
      e.preventDefault();
      field.current?.focus();
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, []);

  const turn = (to: Shape) => {
    closeMenu(false);
    const folds = to.folded !== folded;
    if (folds || to.stacked !== stacked) deck.say({ ...to, disc: choices.disc });
    morph(folds ? "fold" : to.stacked ? "stack" : "unstack", () => {
      setStacked(to.stacked);
      if (!folds) return;
      setFolded(to.folded);
      remember("folded", to.folded);
      if (isPhone()) window.scrollTo(0, 0);
    });
    // The counterpart of what was pressed takes the focus.
    const next = to.stacked !== stacked ? ".to-queue" : "[data-fold]";
    setTimeout(() => document.querySelector<HTMLElement>(`.sd ${next}`)?.focus({ preventScroll: true }), 60);
  };
  const closeDraft = () => {
    // A press on Escape has already shut the box; the editor may want it back.
    if (guard.current?.()) {
      const box = document.querySelector<HTMLDialogElement>(".sd dialog.editor");
      if (box && !box.open && typeof box.showModal === "function") box.showModal();
      return;
    }
    setDraft(null);
  };

  const parent = parentOf(page);
  const top = parent ?? page;
  const [tabs, line] = useLine<HTMLElement>(top + folded);
  const nameOf = (which: Page) =>
    which.startsWith("list:") ? lists.find((l) => l.id === which.slice(5))?.name ?? "Playlist"
      : UNDER_MORE[which] ?? TABS.find(([to]) => to === which)?.[2] ?? "";
  const view = (): ReactNode => {
    if (page.startsWith("list:")) return <Playlist id={page.slice(5)} />;
    switch (page) {
      case "add": return <Add />;
      case "playlists": return <Playlists />;
      case "map": return <SongMap start={spot} />;
      case "taste": return <Taste />;
      case "more": return <More />;
      case "happened": return <Happened />;
      case "finding": return <Finding />;
      case "settings": return <Settings onReset={onReset} />;
      default: return <Queue />;
    }
  };
  const made = howId ? lists.find((l) => l.id === howId)?.ai : undefined;
  return (
    <JukeboxContext value={jb}>
      <SideContext value={side}>
        <VoiceProvider button={listen}>
          <div className="sd">
          <div className={cx("app", folded && "folded")}>
            <Banner onNearTurn={onNearTurn} onEnd={() => setEnding(true)}
              onTurn={() => void onTurn().catch(() => jb.say("The next design could not be loaded. Refresh the page and try again."))} />
            <Player folded={folded} stacked={stacked} turn={turn} />
            <main className="right" ref={right}>
              {!jb.connected && (
                <div className="tell away-note" role="alert">
                  <WifiOff aria-hidden="true" size={26} />
                  <p><b>The bot has left the voice channel.</b> Type j!play in Discord to call it back.</p>
                </div>
              )}
              <Find box={find} field={field} show={showFound} />
              <div className="top" ref={head}>
                <nav className="tabs" aria-label="Pages" ref={tabs}>
                  {TABS.map(([to, Icon, name, small]) => (
                    <button type="button" key={to} data-spot={to} aria-current={to === top ? "page" : undefined} aria-label={name}
                      onClick={() => go(to)}>
                      <Icon aria-hidden="true" size={26} /><span className="long">{name}</span><span className="short">{small}</span>
                    </button>
                  ))}
                  {line && <Line {...line} />}
                </nav>
                <h2 className="phone-name">{nameOf(top)}</h2>
                <Listen button={listen} />
              </div>
              <div className="stage">
                <div className={cx("pane", page === "map" && "for-map")} ref={pane} tabIndex={-1} data-scroll data-public={isOpen(page) || undefined} data-page={page} role="region" aria-label={nameOf(page)}>
                  <div className="inner" key={page + (spot ? `${spot.url}${spot.title}` : "")}>
                    {parent && (
                      <div className="head">
                        <Button icon={ChevronLeft} kind="back" onClick={() => go(parent)}>{nameOf(parent)}</Button>
                        <h2>{nameOf(page)}</h2>
                      </div>
                    )}
                    {view()}
                  </div>
                </div>
                <Toast />
              </div>
              <MakerPanel maker={maker} />
            </main>
          </div>
          <Dialog open={!!draft} onClose={closeDraft} label="Playlist" className="box wide editor">
            {draft && <Editor draft={draft} guard={guard} close={() => setDraft(null)} />}
          </Dialog>
          <Dialog open={!!made} onClose={() => setHowId(null)} label="How it was made" className="box">
            {made && <How playlist={made} close={() => setHowId(null)} />}
          </Dialog>
          <Dialog open={ending} onClose={() => setEnding(false)} label="End the session" className="box small">
            <h2>End the session for everyone?</h2>
            <p>The music stops and the bot leaves {state.voiceChannelName || "the voice channel"}. The queue is not kept.</p>
            <div className="line-up">
              <Button autoFocus onClick={() => setEnding(false)}>Keep playing</Button>
              <Button kind="danger" icon={LogOut} onClick={() => {
                setEnding(false);
                onEnd();
              }}>End session</Button>
            </div>
          </Dialog>
          <Guests />
          <Pointers />
          <Refused />
          <CarryView />
          <MenuHost />
          <Tips />
          </div>
        </VoiceProvider>
      </SideContext>
    </JukeboxContext>
  );
}
