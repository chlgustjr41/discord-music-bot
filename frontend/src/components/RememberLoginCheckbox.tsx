import {
  REMEMBERED_LIMIT_MS,
  describeIdleLimit,
  useRememberLogin,
} from "../lib/rememberLogin";
import { cn } from "@/lib/utils";
import "./site.css";

const REMEMBERED_FOR = describeIdleLimit(REMEMBERED_LIMIT_MS);

/**
 * "Keep me signed in" — the opt-in that trades the 30-minute idle sign-out
 * for the long one. Sits under each "Sign in with Google" button.
 *
 * It is a per-browser preference, not part of the sign-in call: ticking it
 * takes effect at once, before or after signing in, which is also why the
 * account menu can offer the same switch to someone already signed in.
 *
 * Styled by `.site-remember` / `.site-check` in site.css, which carry their
 * own colours: the nickname dialog shows this outside the public pages.
 */
export function RememberLoginCheckbox({ className }: { className?: string }) {
  const [remembered, setRemembered] = useRememberLogin();

  return (
    <label className={cn("site-remember", className)}>
      <input
        type="checkbox"
        checked={remembered}
        onChange={(e) => setRemembered(e.target.checked)}
        className="site-check"
      />
      Keep me signed in on this device for {REMEMBERED_FOR}
    </label>
  );
}
