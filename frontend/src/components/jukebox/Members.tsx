import type { ReactNode } from "react";
import { LogIn } from "lucide-react";
import { useDiscordSignIn } from "../../hooks/useDiscordSignIn";
import type { Rating } from "../../hooks/useRating";
import { PROBLEMS, useMemberLogin, type MemberAccess, type MemberLogin } from "../../lib/memberAccess";
import { useJukebox } from "./session";

/** The button that opens Discord's sign-in, and what came of it. */
export function DiscordSignIn({ url, notice = "", main = true, onDone }: {
  url: string;
  notice?: string;
  main?: boolean;
  onDone?: (login: MemberLogin) => void;
}) {
  const { message, waiting, start, cancel } = useDiscordSignIn(url, notice, onDone);
  return (
    <>
      <button type="button" className={"btn" + (main && !waiting ? " main" : "")}
        onClick={waiting ? cancel : () => void start()}>
        <LogIn aria-hidden="true" size={20} />
        {waiting ? "Cancel sign-in" : "Sign in with Discord"}
      </button>
      <p role="status" className="quietly" style={{ minHeight: "1.2em" }}>{message}</p>
    </>
  );
}

/**
 * What only members of the Discord server may see: the songs, the map, the
 * commands and the notes. Whoever is not signed in to Discord is asked to;
 * the rest of the dashboard needs only the session's link. It keeps nothing
 * secret itself: the bot refuses the data to anyone who is not a member.
 */
export function Members({ what, children }: { what: string; children: (access: MemberAccess) => ReactNode }) {
  const { membersUrl, access, problem } = useJukebox();
  const { notice } = useMemberLogin();
  if (!membersUrl) {
    return (
      <div className="empty" style={{ padding: "20px 4px" }}>
        <h3>For members of this server</h3>
        <p>Only members of this Discord server can see {what}, and this bot has no Discord sign-in set up to check that.</p>
      </div>
    );
  }
  if (!access) {
    return (
      <div className="empty" style={{ padding: "20px 4px" }}>
        <h3>For members of this server</h3>
        <p>
          Only members of this Discord server can see {what}. Sign in with Discord so the bot can check; it learns
          your Discord name and id, nothing else.
        </p>
        <DiscordSignIn url={membersUrl} notice={notice} />
      </div>
    );
  }
  if (problem === "not-a-member") {
    return (
      <div className="empty" style={{ padding: "20px 4px" }}>
        <h3>For members of this server</h3>
        <p>{PROBLEMS[problem]} You can sign out of Discord in The room, under Here now.</p>
      </div>
    );
  }
  // Remounted for another sign-in, so nothing of the last one's stays.
  return <Section key={access.token} access={access}>{children}</Section>;
}

function Section({ access, children }: { access: MemberAccess; children: (access: MemberAccess) => ReactNode }) {
  return <>{children(access)}</>;
}

/** Under rating buttons: the sign-in, when a press waits for one, and what came of the last press. */
export function RatingNote({ rating }: { rating: Rating }) {
  return (
    <div className="inside">
      {rating.needsSignIn && (
        <>
          <p>Ratings are kept for each person. Sign in with Discord to save yours; the bot learns your Discord name and id, nothing else.</p>
          <DiscordSignIn url={rating.url} onDone={(login) => rating.signedIn(login.token)} />
        </>
      )}
      <p role="status">{rating.message}</p>
    </div>
  );
}
