import { useLayoutEffect } from "react";
import { useNavigate } from "react-router-dom";
import type { LogEntry } from "../hooks/useActivityToasts";
import type { Participant } from "../lib/presence";
import type { ServerState } from "../types";
import { NowPlaying } from "./NowPlaying";
import { Queue } from "./Queue";
import { PlaybackControls } from "./PlaybackControls";
import { SearchPanel } from "./SearchPanel";
import { PlaylistManager } from "./PlaylistManager";
import { AiPlaylists } from "./AiPlaylists";
import { AiPlaylistDream } from "./AiPlaylistDream";
import { CatalogGrowth } from "./CatalogGrowth";
import { VoiceListen } from "./VoiceListen";
import { safeMembersUrl } from "../lib/memberAccess";
import { safeVoiceUrl } from "../lib/webVoice";
import { CommandHistory } from "./CommandHistory";
import { MusicHistory } from "./MusicHistory";
import { StatsPanel } from "./StatsPanel";
import { IdentityChip } from "./IdentityChip";
import { PinServerButton } from "./PinServerButton";
import { AccountMenu } from "./AccountMenu";
import { PresenceBar } from "./PresenceBar";
import { ActivityLog } from "./ActivityLog";
import { safeArtworkUrl } from "../lib/artwork";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Disc3, Loader2, LogOut, Music, RotateCcw, WifiOff } from "lucide-react";
import "./original.css";

export interface OriginalDashboardProps {
  serverId: string;
  sessionCode: string;
  state: ServerState;
  people: Participant[];
  selfId: string | null;
  resetting: boolean;
  exiting: boolean;
  log: LogEntry[];
  onReset: () => void;
  onEnd: () => void;
  /** Turn over to the new design. */
  onTurn: () => void;
}

/**
 * The dashboard as it was before the Jukebox design, kept as its other side:
 * a press on "Radio" there turns to this one (see useDesign). It is loaded
 * only when asked for. The session itself is held by Dashboard, so that
 * turning over changes nothing but the looks.
 */
export function OriginalDashboard({
  serverId, sessionCode, state, people, selfId, resetting, exiting, log, onReset, onEnd, onTurn,
}: OriginalDashboardProps) {
  const navigate = useNavigate();
  const botConnected = !!state.voiceChannelId;
  const voiceUrl = safeVoiceUrl(state.webVoiceUrl);
  const membersUrl = safeMembersUrl(state.membersUrl);
  // Only ever load the icon from a known host — see lib/artwork.ts. Named
  // `icon`, not `serverIcon`, so the checked value cannot be mistaken for the
  // raw field at the <img> below.
  const icon = safeArtworkUrl(state.serverIcon);

  // Its own lettering, on the page itself: its dialogs open outside this tree.
  useLayoutEffect(() => {
    document.documentElement.classList.add("original");
    return () => document.documentElement.classList.remove("original");
  }, []);

  return (
    <>
      <header className="border-b bg-card/50 backdrop-blur supports-backdrop-filter:bg-card/60">
        <div className="mx-auto max-w-3xl flex items-center px-4 py-3">
          <button
            type="button"
            onClick={() => navigate("/")}
            className="flex items-center gap-2 rounded-md px-2 py-1 -mx-2 text-sm font-semibold hover:bg-muted/50 transition-colors"
            aria-label="Back to landing page"
          >
            <img src="/favicon.svg" alt="" className="h-6 w-6" />
            <span>Jacky Music</span>
          </button>
          <Button
            variant="ghost"
            size="sm"
            className="ml-auto text-muted-foreground hover:text-foreground"
            onClick={onTurn}
            data-turn-over
          >
            <Disc3 className="mr-1 h-4 w-4" />
            New design
          </Button>
        </div>
      </header>
      <div className="mx-auto max-w-3xl p-4 space-y-4">
        {/* Header with server info */}
        <Card>
        <CardContent className="flex flex-wrap items-center gap-4 p-4">
          {icon ? (
            <img
              src={icon}
              alt=""
              className="h-12 w-12 rounded-full object-cover"
            />
          ) : (
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-primary/10">
              <Music className="h-6 w-6 text-primary" />
            </div>
          )}
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="truncate text-xl font-bold">
                {state.serverName || "Jacky Music"}
              </h1>
              <div className={`h-2 w-2 shrink-0 rounded-full ${botConnected ? "bg-green-500" : "bg-red-500"}`} />
            </div>
            <div className="flex items-center gap-2 mt-0.5 flex-wrap">
              {botConnected && state.voiceChannelName && (
                <>
                  <span className="text-xs text-muted-foreground">{state.voiceChannelName}</span>
                  <span className="text-xs text-muted-foreground/40">·</span>
                </>
              )}
              <span className="text-xs text-muted-foreground">Session</span>
              <Badge variant="secondary" className="font-mono text-xs">
                {sessionCode}
              </Badge>
            </div>
          </div>
          {/* One wrapping cluster: at narrow widths the whole group drops to
              its own line instead of squeezing (or clipping) the controls. */}
          <div className="flex w-full flex-wrap items-center justify-end gap-1 sm:w-auto sm:gap-2">
          <IdentityChip />
          <PinServerButton serverId={serverId} serverName={state.serverName} />
          <Button
            variant="ghost"
            size="sm"
            className="shrink-0 text-muted-foreground hover:text-foreground"
            onClick={onReset}
            disabled={resetting || !botConnected}
            title="Force-restart the voice session (queue is preserved)"
          >
            {resetting ? (
              <Loader2 className="mr-1 h-4 w-4 animate-spin" />
            ) : (
              <RotateCcw className="mr-1 h-4 w-4" />
            )}
            {resetting ? "Resetting…" : "Reset"}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="shrink-0 text-muted-foreground hover:text-foreground"
            onClick={onEnd}
            disabled={exiting}
            title="Disconnect the bot and end this session"
          >
            {exiting ? (
              <Loader2 className="mr-1 h-4 w-4 animate-spin" />
            ) : (
              <LogOut className="mr-1 h-4 w-4" />
            )}
            {exiting ? "Disconnecting…" : "Exit"}
          </Button>
          <AccountMenu />
          </div>
          {/* Its own full-width row rather than a member of the control
              cluster: the avatars expand on hover, and sharing a wrapping row
              with six buttons would either shove them around or clip the
              expansion. `basis-full` puts it on a new line without needing a
              second flex container. */}
          <div className="flex basis-full justify-end">
            <PresenceBar participants={people} selfId={selfId} />
          </div>
        </CardContent>
      </Card>

      {/* Disconnected warning banner */}
      {!botConnected && (
        <Card className="border-destructive/50 bg-destructive/5">
          <CardContent className="flex items-center gap-3 p-4">
            <WifiOff className="h-5 w-5 shrink-0 text-destructive" />
            <div>
              <p className="text-sm font-medium text-destructive">
                Bot disconnected
              </p>
              <p className="text-xs text-muted-foreground">
                The bot has left the voice channel. Use{" "}
                <code className="rounded bg-muted px-1">j!play</code> in
                Discord to start a new session. Controls are disabled until the
                bot reconnects.
              </p>
            </div>
          </CardContent>
        </Card>
      )}

      <NowPlaying
        track={state.currentTrack}
        isPaused={state.isPaused || !botConnected}
        serverId={serverId}
        feedback={state.trackFeedback}
        membersUrl={membersUrl}
      />
      <PlaybackControls state={state} serverId={serverId} disabled={!botConnected} />
      {voiceUrl && sessionCode && (
        <VoiceListen
          url={voiceUrl}
          sessionCode={sessionCode}
          disabled={!botConnected}
          offered={state.webVoiceModels}
        />
      )}
      <Queue queue={state.queue} serverId={serverId} />
      <SearchPanel serverId={serverId} searchResults={state.searchResults} searchQuery={state.searchQuery} searchPlaylistName={state.searchPlaylistName} />
      <PlaylistManager
        serverId={serverId}
        currentQueue={state.queue}
        currentTrack={state.currentTrack}
        searchResults={state.searchResults}
        searchQuery={state.searchQuery}
        searchPlaylistName={state.searchPlaylistName}
      />
      <AiPlaylists serverId={serverId} membersUrl={membersUrl} />
      <CatalogGrowth
        serverId={serverId}
        membersUrl={membersUrl}
        playingUrl={state.currentTrack?.url}
      />
      <StatsPanel serverId={serverId} membersUrl={membersUrl} />
      <MusicHistory serverId={serverId} />
      <CommandHistory serverId={serverId} membersUrl={membersUrl} />
      <ActivityLog entries={log} serverId={serverId} membersUrl={membersUrl} />
      <AiPlaylistDream serverId={serverId} />
      </div>
    </>
  );
}
