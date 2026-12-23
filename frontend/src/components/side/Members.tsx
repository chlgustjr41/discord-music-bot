import type { ReactNode } from "react";
import { LogIn } from "lucide-react";
import { useDiscordSignIn } from "../../hooks/useDiscordSignIn";
import type { Rating } from "../../hooks/useRating";
import { PROBLEMS, useMemberLogin, type MemberAccess, type MemberLogin } from "../../lib/memberAccess";
import { Dialog } from "../jukebox/kit";
import { useJukebox } from "../jukebox/session";
import { Button, Nothing } from "./kit";

/** The button that opens Discord's sign-in, and what came of it. */
export function DiscordSignIn({ url, notice = "", quiet, onDone }: {
  url: string;
  notice?: string;
  /** Not the main thing here. */
  quiet?: boolean;
  onDone?: (login: MemberLogin) => void;
}) {
  const { message, waiting, start, cancel } = useDiscordSignIn(url, notice, onDone);
  return (
    <div className="sign-in">
      <Button icon={LogIn} kind={quiet || waiting ? undefined : "strong"} onClick={waiting ? cancel : () => void start()}>
        {waiting ? "Cancel sign-in" : quiet ? "Sign in" : "Sign in with Discord"}
      </Button>
      <p role="status" className="hint">{message}</p>
    </div>
  );
}

/**
 * What only members of the Discord server may see. It keeps nothing secret
 * itself: the bot refuses the data to anyone who is not a member.
 */
export function Members({ what, children }: {
  /** Begins a sentence: "The song map". */
  what: string;
  children: (access: MemberAccess) => ReactNode;
}) {
  const { membersUrl, access, problem } = useJukebox();
  const { notice } = useMemberLogin();
  const title = `${what} is for members of the server`;
  if (!membersUrl) {
    return <Nothing title={title}><p>This bot has no Discord sign-in set up to check who is one.</p></Nothing>;
  }
  if (!access) {
    return (
      <Nothing title={title}>
        <p>Sign in with Discord to see it. The bot learns your Discord name and id, nothing else.</p>
        <DiscordSignIn url={membersUrl} notice={notice} />
      </Nothing>
    );
  }
  if (problem === "not-a-member") {
    return (
      <Nothing title={title}>
        <p>{PROBLEMS[problem]} To use another Discord account, press your name at the top and sign out there.</p>
      </Nothing>
    );
  }
  // Mounted anew for another sign-in, so that nothing of the last one's stays.
  return <Section key={access.token} access={access}>{children}</Section>;
}

function Section({ access, children }: { access: MemberAccess; children: (access: MemberAccess) => ReactNode }) {
  return <>{children(access)}</>;
}

/** Ratings are kept for each person: whoever is not signed in is asked to at
 *  the first press, and that press is then sent. */
export function RatingSignIn({ rating }: { rating: Rating }) {
  return (
    <Dialog open={rating.needsSignIn} onClose={rating.cancel} label="Sign in to rate" className="box small">
      <h2>Whose answer is it?</h2>
      <p>Answers are kept for each person. Sign in with Discord to save yours; the bot learns your Discord name and id, nothing else.</p>
      <div className="line-up">
        <DiscordSignIn url={rating.url} onDone={(login) => rating.signedIn(login.token)} />
        <Button onClick={rating.cancel}>Not now</Button>
      </div>
    </Dialog>
  );
}
