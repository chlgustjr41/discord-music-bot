/**
 * "Keep me signed in": how long a browser may sit idle before it is signed
 * out, and the per-browser choice that decides it.
 *
 * Signed in, a browser is held to IDLE_LIMIT_MS (30 minutes) unless its owner
 * ticked "Keep me signed in", which stretches the limit to REMEMBERED_LIMIT_MS
 * (30 days). The choice is off by default, stored in localStorage so every
 * tab agrees, and dropped again by an explicit sign-out (see useAuth).
 *
 * Kept apart from idleSignOut.ts, which enforces the limit, so that a
 * component showing the checkbox does not have to load Firebase to do it.
 */

import { useSyncExternalStore } from "react";

/** Idle time before sign-out on a browser that has not been remembered. */
export const IDLE_LIMIT_MS = 30 * 60_000;
/** Idle time before sign-out once "Keep me signed in" is on. */
export const REMEMBERED_LIMIT_MS = 30 * 24 * 60 * 60_000;

const REMEMBER_KEY = "jacky:rememberLogin";
const REMEMBER_EVENT = "jacky:rememberLogin";

/** Whether this browser asked to be kept signed in. */
export function isLoginRemembered(): boolean {
  try {
    return localStorage.getItem(REMEMBER_KEY) === "1";
  } catch {
    return false;
  }
}

/** Turn "Keep me signed in" on or off for this browser. */
export function setLoginRemembered(remembered: boolean): void {
  try {
    if (remembered) localStorage.setItem(REMEMBER_KEY, "1");
    else localStorage.removeItem(REMEMBER_KEY);
  } catch {
    // Storage unavailable: the choice cannot be kept, so the short limit stays.
  }
  // `storage` only fires in OTHER tabs; this tells the current one.
  window.dispatchEvent(new Event(REMEMBER_EVENT));
}

function subscribeRemembered(onChange: () => void): () => void {
  window.addEventListener("storage", onChange);
  window.addEventListener(REMEMBER_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(REMEMBER_EVENT, onChange);
  };
}

/** The remember-me choice as React state, in step across components and tabs. */
export function useRememberLogin(): [boolean, (remembered: boolean) => void] {
  const remembered = useSyncExternalStore(
    subscribeRemembered,
    isLoginRemembered,
    () => false
  );
  return [remembered, setLoginRemembered];
}

/** The idle limit this browser is currently held to. */
export function idleLimitMs(remembered: boolean = isLoginRemembered()): number {
  return remembered ? REMEMBERED_LIMIT_MS : IDLE_LIMIT_MS;
}

/** The limit in words, for the menu and the sign-out toast. */
export function describeIdleLimit(limitMs: number = idleLimitMs()): string {
  const days = Math.round(limitMs / 86_400_000);
  if (days >= 1) return `${days} ${days === 1 ? "day" : "days"}`;
  return `${Math.round(limitMs / 60_000)} minutes`;
}
