import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { doc, getDoc } from "firebase/firestore";
import { db } from "../firebase";
import { useAuth } from "../hooks/useAuth";
import { RememberLoginCheckbox } from "./RememberLoginCheckbox";
import { LogIn, LogOut, Bot, ExternalLink, BookOpen } from "lucide-react";
import "./site.css";

const BOT_CLIENT_ID = import.meta.env.VITE_DISCORD_CLIENT_ID || "";

export function EntryScreen() {
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const { user, loading: authLoading, signInWithGoogle, logout } = useAuth();
  const navigate = useNavigate();

  const handleConnect = async () => {
    if (!code.trim()) return;
    setLoading(true);
    setError("");

    const codeDoc = await getDoc(doc(db, "sessionCodes", code.toUpperCase()));
    if (!codeDoc.exists()) {
      setError("Invalid or expired session code.");
      setLoading(false);
      return;
    }

    navigate(`/dashboard/${code.toUpperCase()}`);
  };

  const botInviteUrl = BOT_CLIENT_ID
    ? `https://discord.com/oauth2/authorize?client_id=${BOT_CLIENT_ID}&permissions=3230720&scope=bot`
    : "";

  return (
    <div className="jb site">
      <main className="site-centre">
        <header className="site-centre-head">
          <h1 className="site-wordmark site-wordmark-lg">Jacky Music</h1>
          <p className="soft">Enter your session code to access the playlist</p>
        </header>

        <div className="site-well site-stack">
          <div className="site-coderow">
            <div className="field">
              <input
                type="text"
                aria-label="Session code"
                value={code}
                onChange={(e) => setCode(e.target.value.toUpperCase())}
                placeholder="Enter session code"
                maxLength={6}
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                onKeyDown={(e) => e.key === "Enter" && handleConnect()}
              />
            </div>
            <button
              type="button"
              className="btn main"
              onClick={handleConnect}
              disabled={loading || !code.trim()}
            >
              {loading ? "Opening…" : "Open"}
            </button>
          </div>

          {error && (
            <p className="site-error" role="alert">
              {error}
            </p>
          )}

          <hr className="site-hr" />

          {/* Account section */}
          {!authLoading && user ? (
            <>
              <div className="site-row">
                <span className="site-avatar">
                  {user.photoURL ? (
                    <img src={user.photoURL} alt="" />
                  ) : (
                    (user.displayName || user.email || "U").trim().charAt(0).toUpperCase()
                  )}
                </span>
                <div className="site-grow">
                  <p className="cut">
                    <strong>{user.displayName || "User"}</strong>
                  </p>
                  <p className="soft cut">{user.email}</p>
                </div>
                <button type="button" className="btn plain" onClick={logout}>
                  <LogOut size={18} aria-hidden="true" />
                  Sign Out
                </button>
              </div>

              <div className="site-row site-row-wrap">
                <button type="button" className="btn" onClick={() => navigate("/activate")}>
                  Activate Server
                </button>
                {botInviteUrl && (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => window.open(botInviteUrl, "_blank")}
                  >
                    <Bot size={18} aria-hidden="true" />
                    Add Bot
                    <ExternalLink size={16} aria-hidden="true" />
                    <span className="sr">(opens in a new tab)</span>
                  </button>
                )}
              </div>
            </>
          ) : (
            <>
              <button
                type="button"
                className="btn site-full"
                onClick={signInWithGoogle}
                disabled={authLoading}
              >
                <LogIn size={18} aria-hidden="true" />
                Sign in with Google
              </button>
              <RememberLoginCheckbox />
              <p className="site-note site-note-centre">
                Sign in to activate servers or add the bot to new servers
              </p>
            </>
          )}

          {/* Setup guide link */}
          <hr className="site-hr" />
          <div className="site-row">
            <p className="soft site-grow">New here? Follow the full setup guide to get started.</p>
            <button type="button" className="btn plain" onClick={() => navigate("/guide")}>
              <BookOpen size={18} aria-hidden="true" />
              Setup Guide
            </button>
          </div>
        </div>
      </main>
    </div>
  );
}
