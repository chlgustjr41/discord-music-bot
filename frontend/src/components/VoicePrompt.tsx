import { Mic } from "lucide-react";

/**
 * The words that started an AI playlist, exactly as they were recognised —
 * before the bot corrected a name in them or read anything into them. Set
 * apart from everything around it: it is what the rest is to be judged by.
 */
export function VoicePrompt({ prompt, large = false }: { prompt?: string; large?: boolean }) {
  const words = typeof prompt === "string" ? prompt.trim() : "";
  if (!words) return null;
  return (
    <figure className="rounded-lg border border-accent/50 border-l-4 border-l-accent bg-accent/10 px-3 py-2">
      <figcaption className="flex items-center gap-1.5 text-xs font-medium text-accent">
        <Mic aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
        Your request, as it was heard
      </figcaption>
      <blockquote
        className={`mt-1 whitespace-pre-wrap font-medium text-foreground [overflow-wrap:anywhere] ${
          large ? "text-lg leading-relaxed" : "text-sm"
        }`}
      >
        “{words}”
      </blockquote>
    </figure>
  );
}
