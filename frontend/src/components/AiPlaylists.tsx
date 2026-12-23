import { useEffect, useId, useState, type ReactNode } from "react";
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  onSnapshot,
  updateDoc,
} from "firebase/firestore";
import { db } from "../firebase";
import { safeArtworkUrl } from "../lib/artwork";
import { getIdentityName } from "../lib/identity";
import type { AiPlaylist, Track } from "../types";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { ResizableList } from "./ResizableList";
import { AiBuildRecord } from "./AiBuildRecord";
import { PlaylistRating } from "./PlaylistRating";
import { fetchRatings, useMemberLogin } from "../lib/memberAccess";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertTriangle,
  Sparkles,
  Trash2,
  ChevronDown,
  ChevronRight,
  Music,
  ListPlus,
  Maximize2,
  Replace,
  ScrollText,
  X,
} from "lucide-react";

interface Props {
  serverId: string;
  /** The bot's members-only address; null when it has no Discord sign-in,
   *  and playlists then cannot be rated here. */
  membersUrl?: string | null;
}

// What the playlist was built from, as the row's subtitle. `topic` is the
// user's own words; the history sources have none.
function describeSource(p: AiPlaylist): string {
  switch (p.source) {
    case "history_top":
      return "most played";
    case "history_recent":
      return "recently played";
    case "taste":
      return p.topic ? `“${p.topic}” · based on your history` : "based on your history";
    default:
      return p.topic ? `“${p.topic}”` : "";
  }
}

function toMillis(ts: unknown): number {
  // Firestore Timestamp objects have toMillis(); a just-written document can
  // briefly carry null until the server timestamp resolves — sort it first.
  if (ts && typeof ts === "object" && "toMillis" in ts) {
    return (ts as { toMillis: () => number }).toMillis();
  }
  return Number.MAX_SAFE_INTEGER;
}

function formatCreated(ts: unknown): string {
  if (!ts || typeof ts !== "object" || !("toDate" in ts)) return "";
  try {
    return (ts as { toDate: () => Date }).toDate().toLocaleDateString([], {
      month: "short",
      day: "numeric",
    });
  } catch {
    return "";
  }
}

const formatDuration = (s: number) =>
  `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

interface RowProps {
  playlist: AiPlaylist;
  onLoad: (p: AiPlaylist, mode: "add" | "replace") => void;
  onDelete: (name: string) => void;
  /** Its 👍 / 👎; null when they cannot be given here. */
  rating: ReactNode;
}

// Icon-only actions get a 44px target and a visible focus ring.
const ACTION =
  "size-11 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

/**
 * One AI playlist: its name and two things that open beneath it — the
 * tracks, and the record of how it was made. Where the songs came from (web
 * search, play history…) is part of that record and is shown when it is
 * opened, not on the row.
 */
function AiPlaylistRow({ playlist: p, onLoad, onDelete, rating }: RowProps) {
  const [tracksOpen, setTracksOpen] = useState(false);
  const [recordOpen, setRecordOpen] = useState(false);
  const [fullScreen, setFullScreen] = useState(false);
  const tracksId = useId();
  const recordId = useId();
  const tracks = p.tracks ?? [];
  // Saved short on purpose: too few songs met the request. Said on the row,
  // not only in the record, so nobody takes it for the full list.
  const short = Boolean(p.shortfall) && tracks.length < (p.requestedCount ?? 0);
  const count = short ? `${tracks.length} of ${p.requestedCount} tracks` : `${tracks.length} tracks`;
  const meta = [count, describeSource(p), formatCreated(p.createdAt)].filter(
    Boolean,
  );

  return (
    <li>
      <div className="flex items-center gap-2 rounded-md p-2 transition-colors hover:bg-muted/50">
        <button
          type="button"
          className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-md text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          aria-expanded={tracksOpen}
          aria-controls={tracksId}
          onClick={() => setTracksOpen((open) => !open)}
        >
          {tracksOpen ? (
            <ChevronDown aria-hidden="true" className="h-4 w-4 shrink-0 text-muted-foreground" />
          ) : (
            <ChevronRight aria-hidden="true" className="h-4 w-4 shrink-0 text-muted-foreground" />
          )}
          <span className="min-w-0 flex-1">
            <span className="block truncate">
              <span className="text-sm font-medium">{p.name}</span>
              <span className="ml-2 text-xs text-muted-foreground">{meta.join(" · ")}</span>
            </span>
            {short && (
              <span className="flex items-start gap-1 text-xs text-foreground">
                <AlertTriangle
                  aria-hidden="true"
                  className="mt-0.5 h-3 w-3 shrink-0 text-chart-3"
                />
                <span>Came out short. {p.shortfall}</span>
              </span>
            )}
          </span>
        </button>
        <div className="flex gap-1">
          <Button
            size="sm"
            variant="ghost"
            className={ACTION}
            title="How it was made"
            aria-label={`How ${p.name} was made`}
            aria-expanded={recordOpen}
            aria-controls={recordId}
            onClick={() => setRecordOpen((open) => !open)}
          >
            <ScrollText aria-hidden="true" className="h-3.5 w-3.5" />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className={ACTION}
            title="Add to queue"
            aria-label={`Add ${p.name} to queue`}
            onClick={() => onLoad(p, "add")}
          >
            <ListPlus aria-hidden="true" className="h-3.5 w-3.5" />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className={ACTION}
            title="Replace queue"
            aria-label={`Replace queue with ${p.name}`}
            onClick={() => onLoad(p, "replace")}
          >
            <Replace aria-hidden="true" className="h-3.5 w-3.5" />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className={`${ACTION} text-destructive hover:text-destructive`}
            title="Delete playlist"
            aria-label={`Delete ${p.name}`}
            onClick={() => onDelete(p.name)}
          >
            <Trash2 aria-hidden="true" className="h-3 w-3" />
          </Button>
        </div>
      </div>

      {rating && <div className="mb-1 ml-8 mr-2">{rating}</div>}

      <div id={recordId} hidden={!recordOpen} className="ml-8 mr-2 mb-2">
        {recordOpen && (
          <div className="rounded-md border border-border bg-muted/30 p-3">
            <div className="mb-2 flex items-center justify-between gap-2">
              <p className="font-heading text-sm">How it was made</p>
              <Button
                size="sm"
                variant="outline"
                className="h-11 gap-1.5"
                aria-label={`Show how ${p.name} was made in full screen`}
                onClick={() => setFullScreen(true)}
              >
                <Maximize2 aria-hidden="true" className="h-3.5 w-3.5" />
                Full screen
              </Button>
            </div>
            <ResizableList defaultHeight={260} minHeight={100} maxHeight={520}>
              <AiBuildRecord playlist={p} />
            </ResizableList>
          </div>
        )}
      </div>

      <Dialog open={fullScreen} onOpenChange={setFullScreen}>
        <DialogContent
          showCloseButton={false}
          className="flex h-dvh w-screen max-w-none flex-col gap-0 rounded-none p-0 sm:max-w-none"
        >
          <DialogHeader className="shrink-0 flex-row items-start gap-3 border-b border-border px-4 py-3 sm:px-6">
            <div className="min-w-0 flex-1">
              <DialogTitle className="text-lg leading-snug [overflow-wrap:anywhere]">
                How “{p.name}” was made
              </DialogTitle>
              <DialogDescription className="[overflow-wrap:anywhere]">
                {meta.join(" · ")}
              </DialogDescription>
            </div>
            <DialogClose
              render={
                <Button variant="ghost" className="size-11 shrink-0" aria-label="Exit full screen" />
              }
            >
              <X aria-hidden="true" className="h-5 w-5" />
            </DialogClose>
          </DialogHeader>
          <div
            role="region"
            aria-label="The record"
            tabIndex={0}
            className="min-h-0 flex-1 overflow-y-auto px-4 py-4 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent sm:px-6"
          >
            <div className="mx-auto max-w-4xl space-y-5">
              {rating}
              <AiBuildRecord playlist={p} large />
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <div id={tracksId} hidden={!tracksOpen}>
        {tracksOpen && (
          <ResizableList defaultHeight={200} minHeight={80} maxHeight={400}>
            <ul className="ml-6 space-y-0.5">
              {tracks.map((t, i) => {
                const artwork = safeArtworkUrl(t.thumbnail);
                return (
                  <li key={`${t.url}-${i}`} className="flex items-center gap-2 rounded p-1.5">
                    <span className="w-5 text-right text-xs text-muted-foreground/60">
                      {i + 1}.
                    </span>
                    {artwork ? (
                      <img
                        src={artwork}
                        alt=""
                        className="h-7 w-7 shrink-0 rounded object-cover"
                      />
                    ) : (
                      <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded bg-muted">
                        <Music aria-hidden="true" className="h-3 w-3 text-muted-foreground" />
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm">{t.title}</p>
                      <p className="truncate text-xs text-muted-foreground">
                        {t.artist}
                        {t.duration > 0 && ` — ${formatDuration(t.duration)}`}
                      </p>
                    </div>
                  </li>
                );
              })}
            </ul>
          </ResizableList>
        )}
      </div>
    </li>
  );
}

/**
 * Playlists the bot built from a voice request ("create a new kpop playlist of
 * 30 songs"). The bot writes them; this section lists them live — one appears
 * here the moment its build finishes — and lets anyone in the session queue
 * one again or delete it. They are never edited here: Firestore rules let a
 * client read and delete an AI playlist, not write one.
 */
export function AiPlaylists({ serverId, membersUrl = null }: Props) {
  const [expanded, setExpanded] = useState(false);
  const [playlists, setPlaylists] = useState<AiPlaylist[]>([]);
  const [actionMsg, setActionMsg] = useState("");
  // What the person signed in here said about each, by `ratingKey`.
  const token = useMemberLogin().login?.token ?? "";
  const [held, setHeld] = useState<{ token: string; mine: Record<string, number> } | null>(null);
  const mine = held && held.token === token ? held.mine : {};

  useEffect(() => {
    if (!expanded || !membersUrl || !token) return;
    const abort = new AbortController();
    void fetchRatings({ url: membersUrl, serverId, token }, "", abort.signal).then((said) => {
      if (abort.signal.aborted || "problem" in said) return;
      // A press made meanwhile is newer than this answer.
      setHeld((was) => ({
        token,
        mine: { ...said.playlists, ...(was?.token === token ? was.mine : {}) },
      }));
    });
    return () => abort.abort();
  }, [expanded, membersUrl, serverId, token]);

  const rated = (by: string, key: string, value: number) =>
    setHeld((was) => ({
      token: by,
      mine: { ...(was?.token === by ? was.mine : {}), [key]: value },
    }));

  // Subscribed while collapsed too: the badge is how a user who just spoke
  // the command sees that the playlist arrived.
  useEffect(() => {
    const unsub = onSnapshot(
      collection(db, "servers", serverId, "aiPlaylists"),
      (snap) => {
        const docs = snap.docs.map(
          (d) => ({ ...d.data(), name: d.id }) as AiPlaylist,
        );
        docs.sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt));
        setPlaylists(docs);
      },
      (e) => console.warn("AiPlaylists: listen failed", e),
    );
    return () => unsub();
  }, [serverId]);

  function showMsg(msg: string) {
    setActionMsg(msg);
    setTimeout(() => setActionMsg(""), 3000);
  }

  async function loadPlaylist(p: AiPlaylist, mode: "add" | "replace") {
    const tracks: Track[] = (p.tracks ?? []).map((t) => ({
      title: t.title,
      artist: t.artist ?? "",
      url: t.url,
      thumbnail: t.thumbnail ?? "",
      duration: t.duration || 0,
      requestedBy: getIdentityName(),
    }));
    if (tracks.length === 0) return;
    if (mode === "replace") {
      await updateDoc(doc(db, "servers", serverId), { queue: tracks });
      showMsg(`Queue replaced with ${p.name}`);
      return;
    }
    // Read at click time rather than from props: the queue this is appended
    // to must be the current one, not the one from the last render.
    const snap = await getDoc(doc(db, "servers", serverId));
    const current: Track[] = snap.exists() ? snap.data().queue || [] : [];
    await updateDoc(doc(db, "servers", serverId), {
      queue: [...current, ...tracks],
    });
    showMsg(`Added ${tracks.length} tracks from ${p.name}`);
  }

  async function deletePlaylist(name: string) {
    await deleteDoc(doc(db, "servers", serverId, "aiPlaylists", name));
  }

  return (
    <Card>
      <Collapsible open={expanded} onOpenChange={setExpanded}>
        <CardHeader className="pb-3">
          <CollapsibleTrigger className="flex w-full items-center gap-2">
            <CardTitle className="flex items-center gap-2 text-lg">
              <Sparkles className="h-4 w-4" />
              AI Playlists
            </CardTitle>
            <Badge variant="secondary" className="ml-auto mr-2">
              {playlists.length}
            </Badge>
            <ChevronDown
              className={`h-4 w-4 text-muted-foreground transition-transform ${expanded ? "rotate-180" : ""}`}
            />
          </CollapsibleTrigger>
        </CardHeader>
        <CollapsibleContent>
          <CardContent className="space-y-3 pt-0">
            {actionMsg && (
              <p className="text-xs text-muted-foreground" role="status">
                {actionMsg}
              </p>
            )}
            {playlists.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-4 text-center text-muted-foreground">
                <Sparkles className="mb-1 h-6 w-6" />
                <p className="text-sm">No AI playlists yet.</p>
                <p className="text-xs">
                  On the voice key, say “create a new kpop playlist of 30
                  songs” or “create a playlist of most played songs”.
                </p>
              </div>
            ) : (
              <ul className="space-y-1">
                {playlists.map((p) => (
                  <AiPlaylistRow
                    key={p.name}
                    playlist={p}
                    onLoad={loadPlaylist}
                    onDelete={deletePlaylist}
                    rating={
                      membersUrl && (
                        <PlaylistRating
                          playlist={p}
                          serverId={serverId}
                          membersUrl={membersUrl}
                          value={mine[p.ratingKey ?? ""] ?? 0}
                          onRated={rated}
                        />
                      )
                    }
                  />
                ))}
              </ul>
            )}
          </CardContent>
        </CollapsibleContent>
      </Collapsible>
    </Card>
  );
}
