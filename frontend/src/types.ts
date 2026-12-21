export interface Track {
  title: string;
  artist: string;
  url: string;
  thumbnail: string;
  duration: number;
  requestedBy: string;
}

export interface CurrentTrack extends Track {
  startedAt: string;
}

export interface SearchResult {
  videoId: string;
  title: string;
  artist: string;
  url: string;
  thumbnail: string;
  duration: number;
}

export interface KnownVoiceChannel {
  id: string;
  name: string;
}

export interface ServerState {
  sessionCode: string | null;
  knownVoiceChannels?: KnownVoiceChannel[];
  summonRequest?: { channelId: string } | null;
  resetRequested?: boolean | null;
  currentTrack: CurrentTrack | null;
  queue: Track[];
  isPlaying: boolean;
  isPaused: boolean;
  loopMode: "off" | "track" | "queue";
  volume: number;
  voiceChannelId: string | null;
  voiceChannelName?: string;
  textChannelId: string | null;
  idleTimeoutMinutes: number;
  seekPosition?: number | null;
  discordNotify?: boolean;
  searchQuery?: string | null;
  searchResults?: SearchResult[];
  searchPlaylistName?: string | null;
  // Where the Listen button sends its clips. Bot-owned: absent or null when
  // voice is off, and not a field clients can write (firestore.rules).
  webVoiceUrl?: string | null;
  // Model tiers the Listen button may offer ("luna" … "astra"), cheapest
  // first. Bot-owned, like the address.
  webVoiceModels?: string[];
  serverName?: string;
  serverIcon?: string;
}

export interface Playlist {
  name: string;
  tracks: Track[];
  createdBy: string;
  createdAt: string;
}

// A playlist the bot built from a voice request. Written by the bot only
// (servers/{id}/aiPlaylists); clients read and delete. Tracks carry no
// `requestedBy` — whoever queues one becomes the requester.
export interface AiPlaylist {
  name: string;
  tracks: Omit<Track, "requestedBy">[];
  createdBy: string;
  createdAt: unknown; // Firestore Timestamp
  topic?: string; // the user's own words; empty for the history sources
  source?: "web" | "history_top" | "history_recent" | "taste";
  language?: string;
  requestedCount?: number;
  // What the user was heard to say that started the build.
  prompt?: string;
  // The search effort chosen on the Listen button for this request.
  effort?: AiEffort;
  // The model tier chosen for it ("" = the bot's default model).
  model?: string;
  // How it was made. Absent on playlists built before the record existed.
  basis?: AiOrigin[];
  log?: AiLogEntry[];
  stats?: {
    searched: boolean;
    found: number;
    picked: number;
    skipped: number;
    seconds: number;
  };
}

export type AiEffort = "quick" | "balanced" | "thorough";

// Where a build's songs came from: a web search run for this build, songs
// remembered from an earlier web search, the server's own play history, or
// the bot's song catalog (every song it has come to know, asked before a
// web search is paid for).
export type AiOrigin = "web" | "pool" | "history" | "catalog";

// What a request was read as before the catalog was asked for it.
export interface AiCatalogFilters {
  artists?: string[];
  excludeArtists?: string[];
  dateFrom?: string; // YYYY-MM-DD, "" when open
  dateTo?: string;
  genres?: string[];
  moods?: string[];
  languages?: string[];
  vibe?: string;
}

// One step of a build, as the bot recorded it (BuildProgress.record in
// services/bot/src/jacky/ai_playlist.py). `t` is seconds since the build began.
export type AiLogEntry =
  | { t: number; kind: "history"; which: "top" | "recent"; found: number }
  | { t: number; kind: "taste"; tracks: number }
  | {
      t: number;
      kind: "search";
      queries: string[];
      sources: string[]; // host names
      note: string; // the model's own account of how it chose
      reasoning?: string[]; // its working, one step per entry, as written
      criteria?: string[]; // what it checked every song against
      effort?: AiEffort;
      tier?: string; // the model tier asked for ("" = the bot's default)
      model?: string; // the model id that actually answered
      fellBack?: boolean; // the tier's model was refused; the default answered
      searches?: number; // billable web searches this step made
      found: number;
      added: number;
      taste: boolean;
    }
  | {
      t: number;
      kind: "pool";
      size: number;
      searchedAt: number; // epoch seconds of the search these came from
      queries: string[];
      sources: string[];
      note: string;
      reasoning?: string[];
      criteria?: string[];
      effort?: AiEffort; // the effort the earlier search was run at
      tier?: string;
      model?: string;
    }
  | {
      t: number;
      kind: "catalog";
      // "picked", or why the catalog had no answer and the web was searched.
      outcome: "picked" | "small" | "needs-web" | "thin" | "failed";
      size: number; // songs the catalog could offer at all
      matched: number; // of those, how many met the request
      considered: number; // how many the model was shown
      chosen: number; // how many it chose
      note: string;
      criteria?: string[];
      filters?: AiCatalogFilters;
    }
  | { t: number; kind: "no_search"; why: "daily-limit" | "search-failed" }
  | {
      t: number;
      kind: "pick";
      candidate: AiBuildSong;
      reason?: string; // the model's few words on why it suggested this song
      track: AiBuildSong;
      how: "title+artist" | "title" | "artist" | "remembered";
    }
  | {
      t: number;
      kind: "skip";
      candidate: AiBuildSong;
      reason?: string;
      why: "no-match" | "lookup-failed" | "duplicate";
    };

// Live progress of the AI playlist being built right now
// (servers/{id}/aiBuilds/current). Written by the bot only; every field
// reports something the build actually did. See BuildProgress in
// services/bot/src/jacky/ai_playlist.py.
export interface AiBuildSong {
  title: string;
  artist: string;
}

export interface AiBuild {
  id: string; // one value per build; changes when a new build starts
  status: "starting" | "searching" | "picking" | "done" | "failed";
  label: string; // "kpop playlist"
  topic: string;
  source: "web" | "history_top" | "history_recent" | "taste";
  requestedCount: number;
  searched: boolean; // a web search ran for this build
  note?: string; // the model's own summary of how it chose, once known
  // While a web search runs: the model's own words as it writes them (the
  // newest end of them), and the searches it has finished so far.
  thinking?: string;
  queries?: string[];
  effort?: AiEffort;
  basis: AiOrigin[]; // where the songs come from, as it becomes known
  found: number; // candidates available to choose from
  candidates: AiBuildSong[]; // in the order they are considered
  considering: AiBuildSong[]; // being looked up on YouTube at this moment
  picked: (AiBuildSong & { thumbnail: string })[];
  skipped: number; // candidates with no acceptable match
  name: string; // the saved playlist's name, once done
  queued: boolean;
  error: string;
  updatedAt: unknown; // Firestore Timestamp
}

export interface HistorySession {
  id: string;
  startedAt: string;
  endedAt: string;
  tracks: (Track & { playedAt: string })[];
}

export interface CommandHistoryEntry {
  id: string;
  command: string;
  args: string;
  user: string;
  timestamp: unknown; // Firestore Timestamp
  callCount: number;
  source?: string; // "voice" | "streamdeck" | "discord" (absent = discord)
  transcript?: string; // recognized speech, voice entries only
}

export interface MusicHistoryEntry {
  id: string;
  title: string;
  artist: string;
  url: string;
  thumbnail: string;
  duration: number;
  requestedBy: string;
  addedAt: unknown; // Firestore Timestamp
  playCount: number;
}

export interface SessionCodeDoc {
  serverId: string;
  createdAt: string;
}
