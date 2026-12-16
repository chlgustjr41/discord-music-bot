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
