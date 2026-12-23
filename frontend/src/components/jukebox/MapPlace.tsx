import type { Song } from "./session";

export interface MapPlaceProps {
  query: string;
  setQuery: (query: string) => void;
  /** A song to open the map at. */
  start: Song | null;
  phone: boolean;
}

/** Place 3: the map of every song. */
export function MapPlace(_: MapPlaceProps) {
  return <div className="panel" />;
}
