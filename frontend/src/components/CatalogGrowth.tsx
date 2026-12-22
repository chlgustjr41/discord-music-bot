import { useEffect, useId, useRef, useState } from "react";
import type { FormEvent } from "react";
import { addDoc, collection, deleteDoc, doc, serverTimestamp } from "firebase/firestore";
import { db } from "../firebase";
import { useCatalogStatus, useCatalogTracks, useGrowKeywords } from "../hooks/useCatalog";
import { getIdentityName } from "../lib/identity";
import {
  KEYWORD_MAX,
  catalogSummary,
  checkKeyword,
  keywordStatusText,
  scheduleText,
  sinceTime,
} from "../lib/catalog";
import type { GrowKeyword } from "../types";
import { CatalogJobs } from "./CatalogJobs";
import { CatalogTracks } from "./CatalogTracks";
import { SongMap } from "./SongMap";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { ChevronDown, Library, Plus, X } from "lucide-react";

interface Props {
  serverId: string;
  /** The link of the song playing now: marked on the map. */
  playingUrl?: string;
}

/**
 * The bot's song catalog, and what it goes looking for.
 *
 * The catalog is the bot's own list of songs it knows a good link for; AI
 * playlists are answered from it first. It grows on a schedule: the bot
 * searches the web for each KEYWORD — a genre, an artist, a game or a show —
 * and adds what it finds. This panel lists the songs, shows that growth,
 * and lets anyone on the dashboard add and remove this server's keywords and
 * have one of the bot's jobs run now.
 *
 * How often and how much the bot searches is set by whoever runs it, and is
 * shown here but not changed here: every search is paid for.
 */
export function CatalogGrowth({ serverId, playingUrl }: Props) {
  const [expanded, setExpanded] = useState(false);
  const status = useCatalogStatus(expanded);
  const catalog = useCatalogTracks(expanded && status != null);
  const keywords = useGrowKeywords(serverId, expanded);
  const [typed, setTyped] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now() / 1000);
  const inputRef = useRef<HTMLInputElement>(null);
  const id = useId();

  // "in 3 hours" must not go stale on a dashboard left open.
  useEffect(() => {
    if (!expanded) return;
    const timer = setInterval(() => setNow(Date.now() / 1000), 60_000);
    return () => clearInterval(timer);
  }, [expanded]);

  const limit = status?.schedule.perServerLimit ?? 10;
  const full = keywords.length >= limit;

  const add = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const checked = full
      ? { error: `This server already has ${limit} keywords. Remove one to add another.` }
      : checkKeyword(typed, keywords.map((k) => k.keyword));
    if ("error" in checked) {
      setError(checked.error);
      setNotice("");
      inputRef.current?.focus();
      return;
    }
    setBusy(true);
    setError("");
    try {
      await addDoc(collection(db, "servers", serverId, "growKeywords"), {
        keyword: checked.keyword,
        addedBy: getIdentityName().slice(0, 128),
        addedAt: serverTimestamp(),
      });
      setTyped("");
      setNotice(`Added “${checked.keyword}”.`);
    } catch (e) {
      console.warn("CatalogGrowth: keyword not added", e);
      setError("The keyword could not be saved. Check your connection and try again.");
      inputRef.current?.focus();
    } finally {
      setBusy(false);
    }
  };

  const remove = async (keyword: GrowKeyword) => {
    try {
      await deleteDoc(doc(db, "servers", serverId, "growKeywords", keyword.id));
      setNotice(`Removed “${keyword.keyword}”.`);
      // The pressed button is gone with its row: keep focus in the panel.
      inputRef.current?.focus();
    } catch (e) {
      console.warn("CatalogGrowth: keyword not removed", e);
      setNotice(`“${keyword.keyword}” could not be removed. Try again.`);
    }
  };

  return (
    <Card>
      <Collapsible
        open={expanded}
        onOpenChange={(open) => {
          setNow(Date.now() / 1000);
          setExpanded(open);
        }}
      >
        <CardHeader className="pb-3">
          <CollapsibleTrigger className="flex w-full items-center gap-2">
            <CardTitle className="flex items-center gap-2 text-lg">
              <Library aria-hidden="true" className="h-4 w-4" />
              Song Catalog
            </CardTitle>
            <ChevronDown
              aria-hidden="true"
              className={`ml-auto h-4 w-4 text-muted-foreground transition-transform ${expanded ? "rotate-180" : ""}`}
            />
          </CollapsibleTrigger>
        </CardHeader>
        <CollapsibleContent>
          <CardContent className="space-y-4 text-sm">
            {status === undefined ? (
              <p className="text-muted-foreground">Loading…</p>
            ) : status === null ? (
              <p className="text-muted-foreground">
                This bot has not reported a song catalog yet. Keywords you add are saved and
                will be searched once it does.
              </p>
            ) : (
              <div className="space-y-1">
                <p className="font-medium">{catalogSummary(status)}</p>
                <p className="text-muted-foreground">
                  Songs the bot already knows a good link for. AI playlists are answered from
                  here first. {scheduleText(status.schedule)}
                </p>
              </div>
            )}

            {status && (
              <>
                <CatalogTracks catalog={catalog} now={now} fallback={status.recent} />
                {catalog.tracks && (
                  <SongMap serverId={serverId} enabled={expanded} tracks={catalog.tracks}
                    playingUrl={playingUrl} />
                )}
                <CatalogJobs serverId={serverId} enabled={expanded} schedule={status.schedule} />
              </>
            )}

            <section aria-labelledby={`${id}-mine`} className="space-y-2">
              <p id={`${id}-mine`} className="font-medium">
                This server's keywords ({keywords.length} of {limit})
              </p>
              {keywords.length === 0 ? (
                <p className="text-muted-foreground">
                  None yet. Add an artist, a genre, a game or a show and the bot will search
                  the web for its songs.
                </p>
              ) : (
                <ul aria-labelledby={`${id}-mine`} className="space-y-1">
                  {keywords.map((keyword) => (
                    <li
                      key={keyword.id}
                      className="flex items-start gap-2 rounded-lg border px-3 py-2"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="break-words font-medium">{keyword.keyword}</p>
                        <p className="text-xs text-muted-foreground">
                          {keywordStatusText(keyword, now, limit)}
                          {keyword.addedBy ? ` · added by ${keyword.addedBy}` : ""}
                        </p>
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-lg"
                        className="size-11 shrink-0"
                        aria-label={`Remove keyword ${keyword.keyword}`}
                        onClick={() => void remove(keyword)}
                      >
                        <X aria-hidden="true" />
                      </Button>
                    </li>
                  ))}
                </ul>
              )}

              <form onSubmit={add} noValidate className="space-y-1">
                <label htmlFor={`${id}-keyword`} className="block text-xs font-medium">
                  Add a keyword
                </label>
                <div className="flex gap-2">
                  <Input
                    id={`${id}-keyword`}
                    ref={inputRef}
                    value={typed}
                    onChange={(e) => {
                      setTyped(e.target.value);
                      if (error) setError("");
                    }}
                    maxLength={KEYWORD_MAX}
                    autoComplete="off"
                    placeholder="IU, city pop, Persona 5…"
                    aria-invalid={error ? true : undefined}
                    aria-describedby={`${id}-hint${error ? ` ${id}-error` : ""}`}
                    className="h-11"
                  />
                  <Button type="submit" size="lg" disabled={busy} className="h-11 px-4">
                    <Plus aria-hidden="true" />
                    Add
                  </Button>
                </div>
                <p id={`${id}-hint`} className="text-xs text-muted-foreground">
                  An artist or group gets their newest and best-known songs; a genre, game or
                  show gets its recent releases.
                </p>
                {error && (
                  <p id={`${id}-error`} className="text-xs font-medium text-destructive">
                    {error}
                  </p>
                )}
              </form>
              <p role="status" className="min-h-4 text-xs text-muted-foreground">
                {notice}
              </p>
            </section>

            {status && (status.builtinKeywords.length > 0 || status.playlists.length > 0) && (
              <section aria-labelledby={`${id}-builtin`} className="space-y-1">
                <p id={`${id}-builtin`} className="font-medium">
                  Always searched on this bot
                </p>
                <ul aria-labelledby={`${id}-builtin`} className="space-y-1 text-xs">
                  {status.builtinKeywords.map((keyword) => (
                    <li key={`k-${keyword.keyword}`}>
                      <span className="font-medium">{keyword.keyword}</span>
                      <span className="text-muted-foreground">
                        {" — "}
                        {keywordStatusText(keyword, now, limit)}
                      </span>
                    </li>
                  ))}
                  {status.playlists.map((playlist, i) => (
                    <li key={`p-${i}`}>
                      <span className="font-medium">{playlist.name || "A chart playlist"}</span>
                      <span className="text-muted-foreground">
                        {" — "}
                        {playlist.lastReadAt > 0
                          ? `chart read ${sinceTime(playlist.lastReadAt, now)}, ${playlist.newEntries} new`
                          : "chart not read yet"}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </CardContent>
        </CollapsibleContent>
      </Collapsible>
    </Card>
  );
}
