import { useState } from "react";
import { doc, getDoc, setDoc, serverTimestamp } from "firebase/firestore";
import { db } from "../firebase";
import { useAuth } from "../hooks/useAuth";
import { RememberLoginCheckbox } from "./RememberLoginCheckbox";
import { isSnowflake } from "../lib/limits";
import { useNavigate } from "react-router-dom";
import { CheckCircle, LogIn, LogOut, ArrowLeft, Loader2 } from "lucide-react";
import "./site.css";

const TAKEN_MESSAGE =
  "This server has already been activated by another account. " +
  "If that wasn't you, ask whoever set the bot up.";

/** Firestore's "the rules said no", as opposed to offline / unavailable. */
function isPermissionDenied(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { code?: unknown }).code === "permission-denied"
  );
}

export function ActivateServer() {
  const {
    user,
    loading: authLoading,
    error: authError,
    signInWithGoogle,
    logout,
  } = useAuth();
  const [serverId, setServerId] = useState("");
  const [status, setStatus] = useState<"idle" | "saving" | "done" | "error">(
    "idle"
  );
  const [errorMsg, setErrorMsg] = useState("");
  const navigate = useNavigate();

  const handleActivate = async () => {
    const id = serverId.trim();
    if (!id || !user) return;
    setErrorMsg("");

    // The rules only accept a Discord snowflake as the document id. Say so
    // here, in words, rather than after a refused write.
    if (!isSnowflake(id)) {
      setErrorMsg(
        "That doesn't look like a Discord Server ID — it should be a 17–20 digit number."
      );
      setStatus("error");
      return;
    }

    setStatus("saving");
    const ref = doc(db, "serverOwners", id);

    // "Is this server already taken?" Owner records are private: the rules
    // let a signed-in user read their OWN record, or a path where no record
    // exists yet, and refuse anyone else's. So a refusal here is the answer
    // — it is activated, and not by this account.
    try {
      await getDoc(ref);
    } catch (err) {
      setErrorMsg(
        isPermissionDenied(err)
          ? TAKEN_MESSAGE
          : "Couldn't check that server right now. Please try again."
      );
      setStatus("error");
      return;
    }

    try {
      await setDoc(ref, {
        ownerDiscordId: "",
        ownerEmail: user.email,
        firebaseUid: user.uid,
        activatedAt: serverTimestamp(),
        isActive: true,
      });
      setStatus("done");
    } catch (err) {
      // Someone else can claim it between the check and the write.
      setErrorMsg(
        isPermissionDenied(err)
          ? TAKEN_MESSAGE
          : "Failed to activate server. Please try again."
      );
      setStatus("error");
    }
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

  return (
    <div className="jb site">
      <main className="site-centre">
        <header className="site-centre-head">
          <h1 className="site-title">Activate your server</h1>
          <p className="soft">
            {!user
              ? "Sign in with Google to activate Jacky Music for your Discord server."
              : status === "done"
                ? "Your server is now activated!"
                : "Enter your Discord Server ID to activate."}
          </p>
        </header>

        <div className="site-well site-stack">
          {!user ? (
            <>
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
            </>
          ) : status === "done" ? (
            <div className="site-stack site-stack-centre">
              <CheckCircle size={40} className="site-ok" aria-hidden="true" />
              <p>
                Server <strong className="site-id">{serverId}</strong> has been activated!
              </p>
              <p className="soft">Jacky Music will now respond to commands in your server.</p>
              <button type="button" className="btn main site-full" onClick={() => navigate("/me")}>
                Go to My Servers
              </button>
              <button type="button" className="btn site-full" onClick={() => navigate("/")}>
                <ArrowLeft size={18} aria-hidden="true" />
                Back to Home
              </button>
            </div>
          ) : (
            <>
              <div className="site-row">
                <p className="soft site-grow cut">
                  Signed in as <strong>{user.email}</strong>
                </p>
                <button type="button" className="btn plain" onClick={logout}>
                  <LogOut size={18} aria-hidden="true" />
                  Sign Out
                </button>
              </div>
              <div className="site-stack" style={{ gap: 8 }}>
                <div className="field site-field-mono">
                  <input
                    type="text"
                    aria-label="Discord Server ID"
                    aria-describedby="activate-help"
                    value={serverId}
                    onChange={(e) => setServerId(e.target.value)}
                    placeholder="Discord Server ID"
                    autoComplete="off"
                    spellCheck={false}
                  />
                </div>
                <p id="activate-help" className="site-note">
                  Right-click your server name in Discord → Copy Server ID. Enable Developer
                  Mode in Discord settings if you don't see this option.
                </p>
              </div>
              <button
                type="button"
                className="btn main site-full"
                onClick={handleActivate}
                disabled={status === "saving" || !serverId.trim()}
              >
                {status === "saving" ? (
                  <>
                    <Loader2 size={20} className="animate-spin" aria-hidden="true" />
                    Activating...
                  </>
                ) : (
                  "Activate Server"
                )}
              </button>
              {errorMsg && (
                <p className="site-error" role="alert">
                  {errorMsg}
                </p>
              )}
            </>
          )}
        </div>

        <button type="button" className="btn plain site-back" onClick={() => navigate("/")}>
          <ArrowLeft size={18} aria-hidden="true" />
          Back
        </button>
      </main>
    </div>
  );
}
