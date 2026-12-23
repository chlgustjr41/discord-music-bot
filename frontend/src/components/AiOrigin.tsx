import { Archive, Globe, History, Library } from "lucide-react";
import { ORIGIN_LABEL } from "../lib/aiBuild";
import type { AiOrigin } from "../types";

const ICON = { web: Globe, pool: Archive, history: History, catalog: Library } as const;

// Each origin has its own colour as well as its own icon and words, so they
// are told apart at a glance — but never by colour alone.
const TONE: Record<AiOrigin, string> = {
  web: "border-accent/60 bg-accent/10 text-accent",
  pool: "border-primary/60 bg-primary/15 text-foreground",
  history: "border-chart-3/60 bg-chart-3/10 text-chart-3",
  catalog: "border-chart-2/60 bg-chart-2/10 text-chart-2",
};

/** One labelled chip: icon + the origin's name in words. */
export function OriginBadge({ origin }: { origin: AiOrigin }) {
  const Icon = ICON[origin];
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium leading-4 ${TONE[origin]}`}
    >
      <Icon aria-hidden="true" className="h-3 w-3" />
      {ORIGIN_LABEL[origin]}
    </span>
  );
}

/**
 * Where an AI playlist's songs came from: a web search run for it, songs
 * remembered from an earlier web search, the server's play history, the
 * bot's song catalog — or a combination, in the order they happened. Renders
 * nothing when unknown.
 */
export function OriginBadges({
  origins,
  className = "",
}: {
  origins: AiOrigin[];
  className?: string;
}) {
  if (origins.length === 0) return null;
  return (
    <ul className={`flex flex-wrap gap-1.5 ${className}`}>
      {origins.map((o) => (
        <li key={o}>
          <OriginBadge origin={o} />
        </li>
      ))}
    </ul>
  );
}
