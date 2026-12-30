import { useJukebox } from "../jukebox/session";
import { useSide } from "./context";
import { hue, nameOf } from "./names";

/** The name of whoever is at something right now, in their colour. */
export function Flag({ id, does }: { id: string; does?: string }) {
  const { people } = useSide();
  const { me } = useJukebox();
  const name = nameOf(id, people, me);
  return <span className="flag hued" style={hue(id)} aria-hidden="true"><b>{name}</b>{does && name !== "Me" && <em> {does}</em>}</span>;
}
