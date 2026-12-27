import { useLayoutEffect, useRef, type RefObject } from "react";
import { SEARCH_QUERY_MAX } from "../../lib/limits";
import { useSide } from "./context";
import { SearchField } from "./kit";

/** The search for songs, above the tabs and so the same on all of them. */
export function Find({ box, field, show }: {
  box: RefObject<HTMLDivElement | null>;
  field: RefObject<HTMLInputElement | null>;
  /** Shows what is found, from its start. */
  show: () => void;
}) {
  const { text, set } = useSide().find;
  // With other words it is another list: one may have scrolled far down in the last one.
  const words = text.trim();
  const was = useRef(words);
  const latest = useRef(show);
  useLayoutEffect(() => {
    latest.current = show;
  });
  useLayoutEffect(() => {
    if (was.current === words) return;
    was.current = words;
    if (words) latest.current();
  }, [words]);
  return (
    <div className="find-all" role="search" ref={box}>
      <SearchField value={text} set={set} box={field} maxLength={SEARCH_QUERY_MAX} aria-keyshortcuts="/"
        placeholder="Song, singer, mood or a YouTube link" label="Find songs, or paste a link"
        onKeyDown={(e) => {
          if (e.key === "Enter" && words) show();
        }} />
    </div>
  );
}
