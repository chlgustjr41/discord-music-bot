import { useEffect, useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { doc, updateDoc } from "firebase/firestore";
import { db } from "../firebase";
import { useServerState } from "../hooks/useServerState";
import { useActivityToasts } from "../hooks/useActivityToasts.js";
import { useAuth } from "../hooks/useAuth";
import { usePresence } from "../hooks/usePresence";
import { NowPlaying } from "./NowPlaying";
import { Queue } from "./Queue";
import { PlaybackControls } from "./PlaybackControls";
import { SearchPanel } from "./SearchPanel";
import { PlaylistManager } from "./PlaylistManager";
import { AiPlaylists } from "./AiPlaylists";
import { AiPlaylistDream } from "./AiPlaylistDream";
import { CatalogGrowth } from "./CatalogGrowth";
import { VoiceListen } from "./VoiceListen";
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
import { Music, Loader2, WifiOff, AlertTriangle, LogOut, RotateCcw } from "lucide-react";

/**
 * The session code is this screen's IDENTITY, not merely an input to it.
 *
 * React Router reuses one component instance when only the param changes, so
 * every per-session initializer inside DashboardView would otherwise run once
 * per mount and carry the previous session's state into the next one. Keying
 * on the code makes the whole screen re-initialise instead.
 */
export function Dashboard() {
  const { sessionCode } = useParams<{ sessionCode: string }>();
  return <DashboardView key={sessionCode} sessionCode={sessionCode} />;
}

function DashboardView({ sessionCode }: { sessionCode: string | undefined }) {
  const { serverId, state, error, loading, sessionExpired } = useServerState(sessionCode);
  const navigate = useNavigate();
  const logEntries = useActivityToasts(state);
  const { user } = useAuth();
  const [exiting, setExiting] = useState(false);
  const [resetting, setResetting] = useState(false);
  // Presence changes on join, leave and heartbeat only — a handful of events
  // per session — so it lives here with everything else rather than behind an
  // isolating wrapper.
  const { participants, selfId } = usePresence(sessionCode, user);

  const botConnected = !!state?.voiceChannelId;
  const voiceUrl = safeVoiceUrl(state?.webVoiceUrl);
  // Only ever load the icon from a known host — see lib/artwork.ts. Named
  // `icon`, not `serverIcon`, so the checked value cannot be mistaken for the
  // raw field at the <img> below.
  const icon = safeArtworkUrl(state?.serverIcon);

  // Force-rebuild the voice session (buggy-scenario escape hatch): the bot
  // disconnects, rejoins, and resumes — queue and this web session survive.
  async function handleReset() {
    if (resetting || !serverId) return;
    setResetting(true);
    try {
      await updateDoc(doc(db, "servers", serverId), { resetRequested: true });
    } catch {
      setResetting(false);
      return;
    }
    setTimeout(() => setResetting(false), 12000);
  }

  useEffect(() => {
    // The bot clears the flag when the reset completes.
    if (resetting && state && !state.resetRequested) setResetting(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state?.resetRequested]);

  async function handleExit() {
    if (exiting) return;
    setExiting(true);
    if (!serverId) {
      navigate("/");
      return;
    }
    try {
      await updateDoc(doc(db, "servers", serverId), {
        endSessionRequested: true,
      });
    } catch {
      // If we can't even reach Firestore, just bail out to landing.
      navigate("/");
      return;
    }
    // Safety: if the bot never picks this up (offline), navigate manually.
    setTimeout(() => navigate("/"), 5000);
  }

  useEffect(() => {
    if (sessionExpired) {
      const timeout = setTimeout(() => navigate("/", { replace: true }), 2000);
      return () => clearTimeout(timeout);
    }
  }, [sessionExpired, navigate]);

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  if (sessionExpired) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-4">
        <AlertTriangle className="h-10 w-10 text-yellow-500" />
        <p className="text-lg font-medium">Session expired</p>
        <p className="text-sm text-muted-foreground">
          A new session was started or this session has ended. Redirecting...
        </p>
      </div>
    );
  }

  if (error || !state || !serverId) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-4">
        <p className="text-destructive">{error || "Session not found."}</p>
        <Button variant="outline" onClick={() => navigate("/")}>
          Back
        </Button>
      </div>
    );
  }

  return (
    <div className="jb">
      <Jukebox
        serverId={serverId}
        sessionCode={sessionCode ?? state.sessionCode}
        state={state}
        people={participants}
        selfId={selfId}
        resetting={resetting}
        onReset={handleReset}
        onEnd={handleExit}
      />
    </div>
  );
}
