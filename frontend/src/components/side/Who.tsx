import { useJukebox } from "../jukebox/session";
import { cx, isMe, whose } from "./tools";

/** Who added a song, so that it stands out. */
export function Who({ name }: { name: string | undefined }) {
  const { me } = useJukebox();
  return <b className={cx("whom", isMe(name, me) && "me")}>{whose(name, me)}</b>;
}
