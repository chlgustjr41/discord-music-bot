import { useEffect, useState, type ReactNode } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { doc, updateDoc } from "firebase/firestore";
import { db } from "../firebase";
import { useServerState } from "../hooks/useServerState";
import { useActivityToasts } from "../hooks/useActivityToasts.js";
import { useAuth } from "../hooks/useAuth";
import { useDesign } from "../hooks/useDesign";
import { usePresence } from "../hooks/usePresence";
import type { Design } from "./design";
import { TITLE } from "./jukebox/parts";
import { Over } from "./side/Over";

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
  const { design, View, turn, warm } = useDesign();
  // Others' changes are noted for "What happened"; the newer designs say their
  // own in a message on the page, so no pop-ups there.
  const log = useActivityToasts(state, design !== "original");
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

  if (loading || !View) {
    return <Message design={design} role="status"><p>Opening the session…</p></Message>;
  }

  if (sessionExpired) {
    return (
      <Message design={design} role="status">
        <p>This session has ended, or a new one was started. Type j!play in Discord to start one. Taking you back…</p>
      </Message>
    );
  }

  if (error || !state || !serverId) {
    return (
      <Message design={design}>
        <p role="alert">{error || "Session not found."}</p>
        <button type="button" className="btn main strong" onClick={() => navigate("/")}>Back</button>
      </Message>
    );
  }

  const view = (
    <View serverId={serverId} sessionCode={sessionCode ?? state.sessionCode ?? ""} state={state}
      people={participants} selfId={selfId ?? null} resetting={resetting} exiting={exiting} log={log}
      onReset={handleReset} onEnd={handleExit} onTurn={turn} onNearTurn={warm} />
  );
  return design === "jukebox" ? <div className="jb">{view}</div> : view;
}

/** What the page says while there is no session to show, in the design's own look. */
function Message({ design, children, role }: { design: Design; children: ReactNode; role?: "status" }) {
  if (design === "side") return <Over role={role}>{children}</Over>;
  return (
    <div className="jb">
      <div className="over" role={role}>
        <h1>{TITLE}</h1>
        {children}
      </div>
    </div>
  );
}
