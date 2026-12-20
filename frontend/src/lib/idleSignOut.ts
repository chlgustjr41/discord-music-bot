/**
 * Idle auto sign-out for the web dashboard.
 *
 * An unattended browser left on the dashboard otherwise keeps the signed-in
 * Google account (and the servers it can activate) available to whoever walks
 * past the machine. After IDLE_LIMIT_MS with no interaction we sign out, with
 * a warning toast shortly before so active-but-still users can stay.
 *
 * A browser its owner trusts can opt out of that short leash: "Keep me signed
 * in" stretches the limit to 30 days. That choice, and both limits, live in
 * rememberLogin.ts; this module only enforces whichever limit applies.
 *
 * Three deliberate design choices:
 *
 * - **Timestamps, not timers.** We compare "when did activity last happen" to
 *   the clock on a slow interval instead of arming a long setTimeout. A laptop
 *   closed for an hour therefore signs out the moment it wakes, rather than
 *   resuming a stale timer and granting a fresh idle window.
 * - **Cross-tab via localStorage.** Activity in any tab keeps every tab alive,
 *   and the countdown survives a reload. Firebase already propagates the
 *   resulting sign-out to other tabs through its own persistence layer.
 * - **Closing the tab does not stop the clock.** A session Firebase restores
 *   on page load is checked against the stamp it left behind before it is
 *   given a fresh window, so "30 days" means 30 days whether or not a tab
 *   happened to be open. The stamp is dropped on sign-out, which is how a
 *   restored session is told apart from a fresh sign-in.
 */

import { useEffect, useRef } from "react";
import { onAuthStateChanged, signOut } from "firebase/auth";
import { toast } from "sonner";
import { auth } from "../firebase";
import { IDLE_LIMIT_MS, describeIdleLimit, idleLimitMs } from "./rememberLogin";

/** How long before the deadline the warning toast appears. */
export const WARN_BEFORE_MS = 60_000;

const CHECK_INTERVAL_MS = 15_000;
const STAMP_THROTTLE_MS = 5_000;
const STORAGE_KEY = "jacky:lastActivity";
const WARN_TOAST_ID = "idle-warning";

const ACTIVITY_EVENTS = [
  "pointerdown",
  "pointermove",
  "keydown",
  "wheel",
  "touchstart",
] as const;

export type IdleVerdict = "active" | "warn" | "expired";

/**
 * Pure decision function — the whole policy in one testable place.
 * `lastActivity` and `now` are epoch milliseconds.
 */
export function idleVerdict(
  lastActivity: number,
  now: number,
  limitMs: number = IDLE_LIMIT_MS,
  warnMs: number = WARN_BEFORE_MS
): IdleVerdict {
  const idleFor = now - lastActivity;
  if (idleFor >= limitMs) return "expired";
  if (idleFor >= limitMs - warnMs) return "warn";
  return "active";
}

/** The stored stamp, or null when there is none (or it is unreadable). */
function readStoredActivity(): number | null {
  try {
    const raw = Number(localStorage.getItem(STORAGE_KEY));
    return Number.isFinite(raw) && raw > 0 ? raw : null;
  } catch {
    return null;
  }
}

function readLastActivity(): number {
  // A missing/corrupt stamp means "we don't know" — treat it as activity now
  // so a storage hiccup can never sign someone out instantly.
  return readStoredActivity() ?? Date.now();
}

function stampActivity(now: number = Date.now()): void {
  try {
    localStorage.setItem(STORAGE_KEY, String(now));
  } catch {
    // Private-mode / quota failures degrade to per-tab in-memory tracking.
  }
}

function clearActivity(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Nothing stored, nothing to clear.
  }
}

/**
 * Runs the idle watchdog for as long as someone is signed in. Call once, at
 * the app root — it is a no-op while signed out.
 */
export function useIdleSignOut(): void {
  const warnedRef = useRef(false);

  useEffect(() => {
    let signedIn = false;
    let lastStamp = 0;
    let interval: ReturnType<typeof setInterval> | undefined;

    const clearWarning = () => {
      if (warnedRef.current) {
        toast.dismiss(WARN_TOAST_ID);
        warnedRef.current = false;
      }
    };

    const onActivity = () => {
      if (!signedIn) return;
      const now = Date.now();
      if (now - lastStamp < STAMP_THROTTLE_MS) return;
      lastStamp = now;
      stampActivity(now);
      clearWarning();
    };

    const expire = async () => {
      clearWarning();
      // Read before signing out: the limit that was exceeded is the one to name.
      const limit = describeIdleLimit();
      try {
        await signOut(auth);
        toast.info(`Signed out after ${limit} of inactivity.`);
      } catch {
        // Network failure mid-sign-out: try again on the next tick rather
        // than leaving a session that believes it is expired but isn't.
        return;
      }
      clearActivity();
    };

    const tick = () => {
      if (!signedIn) return;
      // Read the limit every tick so toggling "Keep me signed in" — here or in
      // another tab — takes effect without a reload.
      const verdict = idleVerdict(readLastActivity(), Date.now(), idleLimitMs());
      if (verdict === "expired") {
        void expire();
        return;
      }
      if (verdict === "warn" && !warnedRef.current) {
        warnedRef.current = true;
        toast.warning("You'll be signed out shortly due to inactivity.", {
          id: WARN_TOAST_ID,
          duration: WARN_BEFORE_MS,
          action: {
            label: "Stay signed in",
            onClick: () => {
              lastStamp = 0; // bypass the throttle so the click always counts
              onActivity();
            },
          },
        });
      } else if (verdict === "active") {
        clearWarning();
      }
    };

    const stopWatching = () => {
      if (interval !== undefined) {
        clearInterval(interval);
        interval = undefined;
      }
      for (const evt of ACTIVITY_EVENTS) {
        window.removeEventListener(evt, onActivity);
      }
      clearWarning();
    };

    const startWatching = () => {
      if (interval !== undefined) return;
      const now = Date.now();
      const previous = readStoredActivity();
      interval = setInterval(tick, CHECK_INTERVAL_MS);
      // A stamp is only ever present while signed in (it is dropped on
      // sign-out), so finding one means Firebase restored an existing session.
      // If that session sat unused past its limit, end it now instead of
      // handing it a fresh window. The interval above retries a failed
      // sign-out; listeners stay off so a stray pointer move cannot revive it.
      if (
        previous !== null &&
        idleVerdict(previous, now, idleLimitMs()) === "expired"
      ) {
        void expire();
        return;
      }
      // A fresh sign-in, or a restored session still inside its window:
      // arriving counts as activity.
      stampActivity(now);
      lastStamp = now;
      for (const evt of ACTIVITY_EVENTS) {
        window.addEventListener(evt, onActivity, { passive: true });
      }
    };

    const unsubscribe = onAuthStateChanged(auth, (user) => {
      signedIn = !!user;
      if (signedIn) {
        startWatching();
      } else {
        stopWatching();
        // Signed out, by any route: the stamp belongs to no session now, and
        // leaving it would sign the next sign-in out on arrival.
        clearActivity();
      }
    });

    return () => {
      unsubscribe();
      stopWatching();
    };
  }, []);
}
