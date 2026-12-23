import { LogIn } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useDiscordSignIn } from "../hooks/useDiscordSignIn";
import type { Rating } from "../hooks/useRating";

/** Under a group of rating buttons: the sign-in, when a press is waiting for
 *  one, and what came of the last press. */
export function RatingNote({ rating }: { rating: Rating }) {
  return (
    <>
      {rating.needsSignIn && <SignInToRate url={rating.url} onDone={rating.signedIn} />}
      <p
        role="status"
        className={rating.message ? "text-xs text-muted-foreground" : "sr-only"}
      >
        {rating.message}
      </p>
    </>
  );
}

function SignInToRate({ url, onDone }: { url: string; onDone: (token: string) => void }) {
  const { message, waiting, start, cancel } = useDiscordSignIn(url, "", (login) =>
    onDone(login.token),
  );
  return (
    <div className="space-y-2 rounded-lg border p-3 text-sm">
      <p className="text-muted-foreground">
        Ratings are kept for each person. Sign in with Discord to save yours; the bot learns your
        Discord name and id, nothing else.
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
