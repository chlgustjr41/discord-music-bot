import type { CSSProperties } from "react";
import { ANONYMOUS_NAME } from "../../lib/identity";
import { hueOf, type Participant } from "../../lib/presence";
import { isMe } from "./tools";

/** A person's own colour, for whatever has the class `hued`: the same for every reader. */
export const hue = (id: string) => ({ "--hue": hueOf(id) }) as CSSProperties;

/** The person behind a hand on the player, as this reader sees them. */
export function nameOf(id: string, people: Participant[], me: string): string {
  const name = people.find((p) => p.uid === id)?.name;
  return !name ? "Someone" : isMe(name, me) ? "Me" : name;
}
/** The name that the queue will have for what they added. */
export function signs(id: string, people: Participant[]): string | undefined {
  const name = people.find((p) => p.uid === id)?.name;
  return name && /^Anonymous \d+$/.test(name) ? ANONYMOUS_NAME : name;
}
