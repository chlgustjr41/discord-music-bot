import { useEffect, useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { doc, updateDoc } from "firebase/firestore";
import { db } from "../firebase";
import { useServerState } from "../hooks/useServerState";
import { useActivityToasts } from "../hooks/useActivityToasts.js";
import { useAuth } from "../hooks/useAuth";
import { useDesign } from "../hooks/useDesign";
import { usePresence } from "../hooks/usePresence";
import { Jukebox } from "./jukebox/Jukebox";
import { TITLE } from "./jukebox/parts";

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
  const { Original, turn, warm } = useDesign();
  // Others' changes are noted for the room's "What happened"; the new design
  // says its own in the toast under the queue, so no pop-ups there.
  const log = useActivityToasts(state, !Original);
  const { user } = useAuth();
  const [exiting, setExiting] = useState(false);
  const [resetting, setResetting] = useState(false);
  // Presence changes on join, leave and heartbeat only — a handful of events
  // per session — so it lives here with everything else rather than behind an
  // isolating wrapper.
  const { participants, selfId } = usePresence(sessionCode, user);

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

  if (loading || Original === undefined) {
    return (
      <div className="jb">
        <div className="over" role="status">
          <h1>{TITLE}</h1>
          <p>Opening the session…</p>
        </div>
      </div>
    );
  }

  if (sessionExpired) {
    return (
      <div className="jb">
        <div className="over" role="status">
          <h1>{TITLE}</h1>
          <p>This session has ended, or a new one was started. Type j!play in Discord to start one. Taking you back…</p>
        </div>
      </div>
    );
  }

  if (error || !state || !serverId) {
    return (
      <div className="jb">
        <div className="over">
          <h1>{TITLE}</h1>
          <p role="alert">{error || "Session not found."}</p>
          <button type="button" className="btn main" onClick={() => navigate("/")}>Back</button>
        </div>
      </div>
    );
  }

  const session = {
    serverId,
    sessionCode: sessionCode ?? state.sessionCode ?? "",
    state,
    people: participants,
    selfId: selfId ?? null,
    resetting,
    log,
    onReset: handleReset,
    onEnd: handleExit,
  };
  if (Original) return <Original {...session} exiting={exiting} onTurn={() => void turn()} />;
  return (
    <div className="jb">
      <Jukebox {...session} onTurn={turn} onNearTurn={warm} />
    </div>
  );
}
