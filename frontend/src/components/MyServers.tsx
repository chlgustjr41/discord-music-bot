import { useEffect, useRef, useState } from "react";
import {
  collection,
  doc,
  getDocs,
  onSnapshot,
  query,
  updateDoc,
  where,
} from "firebase/firestore";
import { useNavigate } from "react-router-dom";
import { db } from "../firebase";
import { useAuth } from "../hooks/useAuth";
import { RememberLoginCheckbox } from "./RememberLoginCheckbox";
import { safeArtworkUrl } from "../lib/artwork";
import { isSnowflake } from "../lib/limits";
import type { KnownVoiceChannel, ServerState } from "../types";
import { Loader2, LogIn, LogOut, Music, Plus, Volume2 } from "lucide-react";
import "./site.css";

interface LiveServer {
  id: string;
  state: Partial<ServerState> | null;
}

/**
 * FUTURE #2 v2 — the personal dashboard for logged-in users (/me).
 *
 * Every owned server doc is LIVE-subscribed, so cards always reflect
 * reality: a running session shows a join button; an idle server shows
 * summon buttons for previously-visited voice channels. Summons resolve
 * through the same live subscription (no one-shot reads, no stale UI —
 * the failure mode of the first SummonPanel). Anonymous visitors keep
 * using the session-code entry at /app.
 */
export function MyServers() {
  const { user, loading: authLoading, error: authError, signInWithGoogle, logout } = useAuth();
  const [servers, setServers] = useState<LiveServer[]>([]);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState<string | null>(null); // "serverId:channelId"
  const [error, setError] = useState("");
  const navigate = useNavigate();
  const pendingRef = useRef<string | null>(null);

  // Discover owned servers once per login, then live-subscribe each doc.
  useEffect(() => {
    if (!user) {
      setServers([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    const unsubs: (() => void)[] = [];
    let cancelled = false;
    (async () => {
      try {
        const [owned, pinned] = await Promise.all([
          getDocs(query(collection(db, "serverOwners"), where("firebaseUid", "==", user.uid))),
          getDocs(collection(db, "users", user.uid, "pinnedServers")),
        ]);
        const ids = [
          ...new Set([
            ...owned.docs.filter((d) => d.data().isActive !== false).map((d) => d.id),
            ...pinned.docs.map((d) => d.id),
          ]),
          // A record whose id is not a Discord server id (a mistyped legacy
          // activation) can never have a server document, and the rules
          // refuse the read outright — skip it rather than show a dead card.
        ].filter(isSnowflake);
        if (cancelled) return;
        setServers(ids.map((id) => ({ id, state: null })));
        for (const id of ids) {
          unsubs.push(
            onSnapshot(
              doc(db, "servers", id),
              (snap) => {
                const state = (snap.data() as Partial<ServerState>) ?? null;
                setServers((prev) =>
                  prev.map((s) => (s.id === id ? { ...s, state } : s))
                );
                // A pending summon on this server resolved into a session code.
                if (pendingRef.current?.startsWith(`${id}:`)) {
                  const channelId = pendingRef.current.split(":")[1];
                  if (state?.sessionCode && state?.voiceChannelId === channelId) {
                    pendingRef.current = null;
                    navigate(`/dashboard/${state.sessionCode}`);
                  } else if (state && state.summonRequest == null && !state.sessionCode) {
                    pendingRef.current = null;
                    setPending(null);
                    setError("The bot couldn't join that channel — is it still there?");
                  }
                }
              },
              // One server failing to load (refused, or offline) must not take
              // the page down or log an uncaught listener error: its card just
              // stays in the "no active session" state.
              () => {}
            )
          );
        }
      } catch {
        if (!cancelled) setError("Could not load your servers.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      unsubs.forEach((u) => u());
    };
  }, [user, navigate]);

  const summon = async (serverId: string, channel: KnownVoiceChannel) => {
    const key = `${serverId}:${channel.id}`;
    setPending(key);
    pendingRef.current = key;
    setError("");
    try {
      await updateDoc(doc(db, "servers", serverId), {
        summonRequest: { channelId: channel.id },
      });
    } catch {
      setPending(null);
      pendingRef.current = null;
      setError("Failed to send the summon request.");
      return;
    }
    // The live subscription resolves success/refusal; this only breaks a hang.
    setTimeout(() => {
      if (pendingRef.current === key) {
        pendingRef.current = null;
        setPending(null);
        setError("The bot didn't respond — is it online?");
      }
    }, 20000);
  };

  if (authLoading) {
    return (
      <div className="jb site">
        <div className="site-busy" role="status">
          <Loader2 size={28} className="animate-spin" aria-hidden="true" />
          <span className="sr">Loading</span>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="jb site">
        <main className="site-centre">
          <header className="site-centre-head">
            <h1 className="site-title">My servers</h1>
            <p className="soft">
              Sign in to see your servers, summon the bot, and jump into live sessions. No
              account? Enter a session code instead.
            </p>
          </header>
          <div className="site-well site-stack">
            <button type="button" className="btn main site-full" onClick={signInWithGoogle}>
              <LogIn size={20} aria-hidden="true" />
              Sign in with Google
            </button>
            <RememberLoginCheckbox />
            {authError && (
              <p className="site-error" role="alert">
                {authError}
              </p>
            )}
            <button type="button" className="btn site-full" onClick={() => navigate("/app")}>
              Use a session code instead
            </button>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="jb site">
      <header className="site-bar site-bar-doc">
        <button type="button" className="site-home" onClick={() => navigate("/")}>
          <span className="site-wordmark">Jacky Music</span>
        </button>
        <div className="site-bar-end">
          <span className="site-bar-mail cut">{user.email}</span>
          <button type="button" className="btn plain" onClick={logout}>
            <LogOut size={18} aria-hidden="true" />
            Sign out
          </button>
        </div>
      </header>

      <main className="site-doc">
        <div className="site-doc-head">
          <h1 className="site-title">My servers</h1>
          <button type="button" className="btn" onClick={() => navigate("/activate")}>
            <Plus size={18} aria-hidden="true" />
            Activate a server
          </button>
        </div>

        {error && (
          <p className="site-error" role="alert" style={{ marginBottom: 12 }}>
            {error}
          </p>
        )}

        {loading ? (
          <div className="site-busy" role="status">
            <Loader2 size={20} className="animate-spin" aria-hidden="true" />
            Loading your servers…
          </div>
        ) : servers.length === 0 ? (
          <div className="empty blank">
            <p>No servers are activated for this account yet.</p>
            <button type="button" className="btn main" onClick={() => navigate("/activate")}>
              <Plus size={20} aria-hidden="true" />
              Activate your first server
            </button>
          </div>
        ) : (
          <ul className="site-servers">
            {servers.map(({ id, state }) => {
              const live = !!state?.sessionCode;
              const channels = state?.knownVoiceChannels ?? [];
              const icon = safeArtworkUrl(state?.serverIcon);
              return (
                <li key={id} className="site-server">
                  <div className="site-row">
                    <span className="site-avatar site-avatar-lg">
                      {icon ? (
                        <img src={icon} alt="" />
                      ) : (
                        <Music size={20} aria-hidden="true" />
                      )}
                    </span>
                    <div className="site-grow">
                      <h2 className="cut">{state?.serverName || id}</h2>
                      <div className="site-status">
                        <span className={live ? "site-dot site-dot-live" : "site-dot"} aria-hidden="true" />
                        <span>
                          {live
                            ? `Live in ${state?.voiceChannelName ?? "voice"}`
                            : "No active session"}
                        </span>
                        {live && <span className="site-codechip">{state?.sessionCode}</span>}
                      </div>
                    </div>
                    {live && (
                      <button
                        type="button"
                        className="btn main"
                        onClick={() => navigate(`/dashboard/${state!.sessionCode}`)}
                      >
                        Join
                      </button>
                    )}
                  </div>

                  {!live &&
                    (channels.length > 0 ? (
                      <div className="site-row" style={{ flexWrap: "wrap", gap: 8 }}>
                        {channels.map((channel) => {
                          const key = `${id}:${channel.id}`;
                          return (
                            <button
                              key={channel.id}
                              type="button"
                              className="btn"
                              disabled={pending !== null}
                              onClick={() => summon(id, channel)}
                            >
                              {pending === key ? (
                                <Loader2 size={18} className="animate-spin" aria-hidden="true" />
                              ) : (
                                <Volume2 size={18} aria-hidden="true" />
                              )}
                              {channel.name}
                            </button>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="site-note">
                        No visited voice channels yet — run{" "}
                        <code className="site-code">j!start</code> once and they'll appear here.
                      </p>
                    ))}
                </li>
              );
            })}
          </ul>
        )}
      </main>
    </div>
  );
}
