import type { LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * One answer a person can give and take back. Icon only: the name is the
 * button's label for assistive technology, and a small tip on hover and on
 * keyboard focus for everyone else — the same words, so hidden from the
 * former.
 */
export function RatingButton({
  name,
  icon: Icon,
  pressed,
  count,
  onPress,
}: {
  name: string;
  icon: LucideIcon;
  pressed: boolean;
  count?: number;
  onPress: () => void;
}) {
  const people = count ? `, ${count} ${count === 1 ? "person" : "people"}` : "";
  return (
    <span className="group relative inline-flex">
      <Button
        type="button"
        variant={pressed ? "secondary" : "outline"}
        aria-label={`${name}${people}`}
        aria-pressed={pressed}
        onClick={onPress}
        className="h-11 min-w-11 gap-1.5 px-3"
      >
        <Icon aria-hidden="true" className={pressed ? "fill-current text-accent" : undefined} />
        {count ? (
          <span aria-hidden="true" className="tabular-nums text-muted-foreground">
            {count}
          </span>
        ) : null}
      </Button>
      <span
        aria-hidden="true"
        className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1.5 w-max max-w-[14rem] -translate-x-1/2 rounded-md bg-foreground px-2 py-1 text-xs text-background opacity-0 shadow transition-opacity group-focus-within:opacity-100 group-hover:opacity-100"
      >
        {name}
      </span>
    </span>
  );
}
