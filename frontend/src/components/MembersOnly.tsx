import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  PROBLEMS,
  setMemberLogin,
  signInMember,
  signOutMember,
  useMemberLogin,
  type MemberAccess,
  type MemberProblem,
} from "../lib/memberAccess";
import { Button } from "@/components/ui/button";
import { LogIn } from "lucide-react";

interface Props {
  /** The bot's members-only address; null when this bot has no sign-in. */
  url: string | null;
  serverId: string;
  /** What is behind the sign-in, as in "Only members … can see the songs". */
  what: string;
  children: (access: MemberAccess) => ReactNode;
}

/**
 * Asks for a Discord sign-in before showing a section. The rest of the
 * dashboard needs only a session code; this is mounted when such a section is
 * opened, so nobody is asked before they want one.
 *
 * It does not itself keep anything secret: the bot refuses to serve the
 * section's data to anyone who is not a member of the server.
 */
export function MembersOnly({ url, serverId, what, children }: Props) {
  const { login, notice } = useMemberLogin();

  if (!url) {
    return (
      <p className="text-sm text-muted-foreground">
        Only members of this Discord server can see {what}, and this bot has no Discord sign-in
        set up to check that.
      </p>
    );
  }
  if (!login) return <SignIn url={url} what={what} notice={notice} />;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="min-w-0 break-words">Signed in to Discord as {login.name}</span>
        <Button type="button" variant="ghost" className="h-11" onClick={() => signOutMember(url)}>
          Sign out
        </Button>
      </div>
      <Section key={login.token} access={{ url, serverId, token: login.token }}>
        {children}
      </Section>
    </div>
  );
}

/** Remounted for another sign-in, so nothing of the last one's stays. */
function Section({ access, children }: { access: MemberAccess; children: Props["children"] }) {
  return <>{children(access)}</>;
}

/** What is shown in a section's place until the bot has answered. */
export function SectionStatus({ problem }: { problem: MemberProblem | null }) {
  return (
    <p role="status" className="text-sm text-muted-foreground">
      {problem ? PROBLEMS[problem] : "Loading…"}
    </p>
  );
}

function SignIn({ url, what, notice }: { url: string; what: string; notice: string }) {
  const [message, setMessage] = useState(notice);
  const [waiting, setWaiting] = useState(false);
  const attempt = useRef<AbortController | null>(null);
  useEffect(() => () => attempt.current?.abort(), []);

  const start = async () => {
    if (attempt.current) return;
    const abort = new AbortController();
    attempt.current = abort;
    setWaiting(true);
    setMessage("Finish signing in in the Discord window.");
    const result = await signInMember(url, abort.signal);
    // Cancelled, or the panel closed.
    if (abort.signal.aborted) return;
    attempt.current = null;
    setWaiting(false);
    if ("error" in result) setMessage(result.error);
    else setMemberLogin(result);
  };

  const cancel = () => {
    attempt.current?.abort();
    attempt.current = null;
    setWaiting(false);
    setMessage("Sign-in cancelled.");
  };

  return (
    <div className="space-y-2 rounded-lg border p-3 text-sm">
      <p className="text-muted-foreground">
        Only members of this Discord server can see {what}. Sign in with Discord so the bot can
        check; it learns your Discord name and id, nothing else.
      </p>
      <Button
        type="button"
        className="h-11"
        variant={waiting ? "outline" : "default"}
        onClick={waiting ? cancel : () => void start()}
      >
        <LogIn aria-hidden="true" />
        {waiting ? "Cancel sign-in" : "Sign in with Discord"}
      </Button>
      <p role="status" className="min-h-4 text-xs text-muted-foreground">
        {message}
      </p>
    </div>
  );
}
