import { useEffect, useRef, useState } from "react";
import { LogIn, LogOut, UserRound } from "lucide-react";
import { useAuth } from "../hooks/useAuth";
import {
  REMEMBERED_LIMIT_MS,
  describeIdleLimit,
  idleLimitMs,
  useRememberLogin,
} from "../lib/rememberLogin";
import "./site.css";

/**
 * Signed-in indicator for the nav.
 *
 * It is shown on the landing page and inside the dashboard, so it brings its
 * own look: the `.acct*` rules in site.css carry their colours as plain
 * values and need no particular parent. Signed out it is a plain "Sign in"
 * button; signed in it becomes an avatar that opens a small menu with the
 * account and a sign-out action.
 */

const REMEMBERED_FOR = describeIdleLimit(REMEMBERED_LIMIT_MS);

export function AccountMenu() {
  const { user, loading, signInWithGoogle, logout } = useAuth();
  const [open, setOpen] = useState(false);
  const [remembered, setRemembered] = useRememberLogin();
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  // Avoid flashing "Sign in" before Firebase restores an existing session.
  if (loading) {
    return <div className="acct-slot" aria-hidden="true" />;
  }

  if (!user) {
    return (
      <div className="acct">
        <button
          type="button"
          onClick={() => void signInWithGoogle()}
          aria-label="Sign in"
          className="acct-signin jm-account-signin"
        >
          <LogIn size={18} aria-hidden="true" />
          {/* Collapses to an icon on the landing page's phone nav (site.css). */}
          <span className="jm-account-label">Sign in</span>
        </button>
      </div>
    );
  }

  const label = user.displayName || user.email || "Account";
  const initial = label.trim().charAt(0).toUpperCase() || "?";

  return (
    <div ref={rootRef} className="acct">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Account: ${label}`}
        title={label}
        className="acct-avatar"
      >
        {user.photoURL ? (
          <img src={user.photoURL} alt="" referrerPolicy="no-referrer" />
        ) : (
          <span>{initial}</span>
        )}
      </button>

      {open && (
        <div role="menu" className="acct-menu">
          <div className="acct-who">
            <UserRound size={18} aria-hidden="true" />
            <div>
              <div className="acct-name">{user.displayName || "Signed in"}</div>
              {user.email && <div className="acct-mail">{user.email}</div>}
            </div>
          </div>

          <label className="acct-keep">
            <input
              type="checkbox"
              checked={remembered}
              onChange={(e) => setRemembered(e.target.checked)}
              className="site-check"
            />
            Keep me signed in for {REMEMBERED_FOR}
          </label>

          <p className="acct-hint">
            Signed out automatically after {describeIdleLimit(idleLimitMs(remembered))} of
            inactivity on this device.
          </p>

          <button
            type="button"
            role="menuitem"
            className="acct-item"
            onClick={() => {
              setOpen(false);
              void logout();
            }}
          >
            <LogOut size={18} aria-hidden="true" />
            Sign out
          </button>
        </div>
      )}
    </div>
  );
}
