import { useLayoutEffect, useRef, type RefObject } from "react";
import { User, Users } from "lucide-react";
import { SEARCH_QUERY_MAX } from "../../lib/limits";
import { useSide } from "./context";
import { Flag } from "./Flag";
import { SearchField } from "./kit";
import { hue } from "./names";
import { cx } from "./tools";

/** The search for songs, above the tabs and so the same on all of them. With
 *  the shared view on it is also the same for everybody. */
export function Find({ box, field, show }: {
  box: RefObject<HTMLDivElement | null>;
  field: RefObject<HTMLInputElement | null>;
  /** Shows what is found, from its start; `mine` when it is the reader who looks for it. */
  show: (mine: boolean) => void;
}) {
  const { find, together } = useSide();
  const { text, set, by, live, caret } = find;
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
    if (words) latest.current(!by);
  }, [words, by]);
  // Nothing is said of somebody who has just emptied it.
  const typing = !!by && live && !!words;
  return (
    <div className={cx("find-all hued", typing && "typing")} style={by ? hue(by) : undefined} role="search" ref={box}>
      <SearchField value={text} box={field} spot="search" maxLength={SEARCH_QUERY_MAX} aria-keyshortcuts="/"
        set={(value) => set(value, field.current?.selectionStart ?? undefined)}
        placeholder="Song, singer, mood or a YouTube link" label="Find songs, or paste a link"
        onKeyDown={(e) => {
          if (e.key === "Enter" && words) show(true);
        }}
        over={by && words ? (
          <span className="theirs-here" aria-hidden="true">
            <span className="place"><s>{text.slice(0, caret)}</s>{typing && <i />}</span>
            <Flag id={by} does={typing ? "is searching" : undefined} />
          </span>
        ) : null} />
      <button type="button" className={cx("btn share", together.on && "on")} aria-pressed={together.on} aria-label="Shared view"
        data-tip={together.on ? "Everyone here sees the same page.\nPress to look around on your own"
          : "You look around on your own.\nPress to see the same page as everyone here"} data-spot="share"
        onClick={together.flip}>
        {together.on ? <Users aria-hidden="true" size={24} /> : <User aria-hidden="true" size={24} />}
        <span>Shared view{together.on ? "" : " off"}</span>
      </button>
    </div>
  );
}
