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
  // Where the bot serves the members-only sections (lib/memberAccess.ts).
  membersUrl?: string | null;
  // Model tiers the Listen button may offer ("luna" … "astra"), cheapest
  // first. Bot-owned, like the address.
  webVoiceModels?: string[];
  serverName?: string;
  serverIcon?: string;
  // The bot's: how many people like the playing track, and whether its video
  // is marked as the wrong version. Ratings are sent to `membersUrl`.
  trackFeedback?: TrackFeedback | null;
}

// "like" / "dislike": this person's taste in the song. "wrong": the video is
// a cover, a live clip, not the song at all — never pick it again. "unfit":
// the right song, but it does not belong in the playlist that was asked for.
export type TrackVerdict = "like" | "dislike" | "wrong" | "unfit";

// What one person said about a track.
export interface TrackOpinion {
  value: number; // 1 likes it, -1 dislikes it, 0 has not said
  wrong: boolean;
  unfit: boolean;
}

export interface TrackFeedback {
  // The link this is about. Shown only while it is the playing one.
  url: string;
  up: number; // people who like the song
  down: number;
  rejected: boolean;
  // Was this track chosen for a playlist on this server — and for which one.
  canUnfit: boolean;
  label: string;
}

// A keyword someone added for the song catalog to search the web for
// (servers/{id}/growKeywords). Clients create and delete; the bot adds where
// it stands. Times are epoch seconds; 0 means "never".
export type GrowKeywordStatus =
  | "queued"
  | "scheduled"
  | "failed"
  | "over-limit"
  | "invalid"
  | "off";

export interface GrowKeyword {
  id: string;
  keyword: string;
  addedBy?: string;
  status?: GrowKeywordStatus;
  lastRunAt?: number;
  lastAdded?: number;
  nextRunAt?: number;
}

// catalogStatus/global — written by the bot, the same for every server.
export interface CatalogStatus {
  songs: number;
  playable: number;
  described: number;
  grown: number;
  confirmed: number;
  rejected: number;
  addedLately: number;
  schedule: {
    keywordsEnabled: boolean;
    intervalHours: number;
    dailySearches: number;
    searchesToday: number;
    perServerLimit: number;
  };
  builtinKeywords: Omit<GrowKeyword, "id" | "addedBy">[];
  playlists: { name: string; lastReadAt: number; newEntries: number }[];
}

// One song of the catalog, as the bot lists it (GET /control/members/catalog).
// The bot leaves empty values out, so nearly everything is optional.
export interface CatalogTrack {
  id: number;
  title: string;
  artist?: string;
  // Why it is here: found by one of the catalog's own jobs; a candidate of a
  // person's AI playlist request; or asked for by name.
  origin: "growth" | "playlist" | "play";
  addedAt: number;
  // Has a link to play; not looked up yet; looked for in vain; or people
  // marked its only links wrong.
  state: "ready" | "waiting" | "missing" | "rejected";
  described?: boolean;
  about?: string; // how it sounds and what it is about, in a sentence or two
  url?: string;
  thumbnail?: string;
  duration?: number;
  released?: string;
  year?: number;
  language?: string;
  genres?: string[];
  moods?: string[];
  plays?: number;
  up?: number;
  down?: number;
}

export type CatalogJobName = "grow-playlists" | "grow-keywords" | "find-links" | "describe";

// How a job's last requested run went (catalogStatus/jobs, bot-written).
export interface CatalogJob {
  available: boolean;
  state: "idle" | "queued" | "running" | "done" | "failed";
  text: string;
  at: number;
  readyAt: number;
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
  // Why it holds fewer songs than were asked for; "" or absent when it does not.
  shortfall?: string;
  // How many people say it answers its request well, or badly. Absent until
  // somebody does; their answers are filed under `ratingKey`.
  rating?: { up: number; down: number };
  ratingKey?: string;
  // How it was made. Absent on playlists built before the record existed.
  basis?: AiOrigin[];
  log?: AiLogEntry[];
  // How long each stage took and what it ran on. Absent on older playlists.
  timing?: AiStageTiming[];
  stats?: {
    searched: boolean;
    found: number;
    picked: number;
    skipped: number;
    rejected?: number; // candidates that did not meet the request
    seconds: number;
  };
}

// One stage of a build. `seconds` never overlap between stages, so they add
// up to no more than `stats.seconds`.
export interface AiStageTiming {
  stage: "history" | "understand" | "conditions" | "catalog" | "search" | "pick";
  seconds: number;
  model: string; // the model id that answered; "" when none was used
  tier?: string; // the tier it was chosen as; "" = the bot's own default
  fellBack?: boolean; // the tier's model was refused; the default answered
  effort?: AiEffort; // the search effort: how many searches, how strict
  thinking?: string; // how hard the model was told to think, "" = not told
  searches?: number; // web searches made
  failed?: boolean;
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
  performer?: "" | "female" | "male";
}

// One step of a build, as the bot recorded it (BuildProgress.record in
// services/bot/src/jacky/ai_playlist.py). `t` is seconds since the build began.
export type AiLogEntry =
  | { t: number; kind: "history"; which: "top" | "recent"; found: number }
  | {
      t: number;
      // The request as read before anything was built: `heard` is the topic
      // as spoken, `topic` what it was built from (different when a misheard
      // name was corrected).
      kind: "understand";
      heard: string;
      topic: string;
      changed: boolean;
      title: string;
      summary: string;
      corrections?: { heard: string; meant: string }[];
    }
  | {
      t: number;
      // The conditions read from everything the user said. `checks` are those
      // every song is held to in code; the rest is the AI's judgement.
      kind: "conditions";
      filters: AiCatalogFilters;
      criteria?: string[];
      checks: string[];
      fresh: boolean; // about time: never answered from an earlier search
    }
  | {
      t: number;
      // How the checks went, once the songs were chosen.
      kind: "check";
      rules: string[];
      passed: number;
      rejected: Record<string, number>; // reason -> songs
      confirmed: number; // release dates confirmed by a music store
      missing: number; // songs fewer than asked for
      note: string; // why, "" when none are missing
    }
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
      taste?: number; // songs this server plays that nudged their order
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
      released?: string; // YYYY[-MM[-DD]], "" when unknown
    }
  | {
      t: number;
      kind: "skip";
      candidate: AiBuildSong;
      reason?: string;
      why:
        | "no-match"
        | "lookup-failed"
        | "duplicate"
        // It did not meet the request (services/bot/src/jacky/playlist_guard.py).
        | "date"
        | "no-date"
        | "unreleased"
        | "artist"
        | "excluded"
        | "performer"
        | "language";
      detail?: string; // what was found instead: "released 2018-06-15"
    };

// Live progress of the AI playlist being built right now
// (servers/{id}/aiBuilds/current). Written by the bot only; every field
// reports something the build actually did. See BuildProgress in
// services/bot/src/jacky/ai_playlist.py.
export interface AiBuildSong {
  title: string;
  artist: string;
}

export interface AiBuildStep {
  key: string;
  title: string;
  detail: string;
}

export interface AiBuild {
  id: string; // one value per build; changes when a new build starts
  status: "starting" | "searching" | "picking" | "done" | "failed";
  label: string; // "kpop playlist"
  topic: string;
  prompt?: string; // the words of the request as they were recognised
  source: "web" | "history_top" | "history_recent" | "taste";
  requestedCount: number;
  searched: boolean; // a web search ran for this build
  note?: string; // the model's own summary of how it chose, once known
  // While a web search runs: the model's own words as it writes them (the
  // newest end of them), and the searches it has finished so far.
  thinking?: string;
  queries?: string[];
  // The build as a short list to follow, oldest first; the last one is what
  // is happening now. `detail` is the raw material behind a step.
  steps?: AiBuildStep[];
  // From the bot's reading of the request: the playlist's name-to-be, a
  // sentence on what it will hold, and the topic as HEARD when a misheard
  // name in it was corrected (`topic` is then the corrected one).
  title?: string;
  summary?: string;
  heard?: string;
  effort?: AiEffort;
  basis: AiOrigin[]; // where the songs come from, as it becomes known
  found: number; // candidates available to choose from
  candidates: AiBuildSong[]; // in the order they are considered
  considering: AiBuildSong[]; // being looked up on YouTube at this moment
  picked: (AiBuildSong & { thumbnail: string })[];
  skipped: number; // candidates with no acceptable match
  rejected?: number; // candidates that did not meet the request
  shortfall?: string; // why there are fewer songs than asked for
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
  timestamp: number; // epoch milliseconds, 0 when unknown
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
