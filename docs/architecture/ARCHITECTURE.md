# Architecture

> Living document. Derived from the approved design spec
> (`docs/superpowers/specs/2026-07-02-stability-rewrite-design.md`);
> update THIS file as the system evolves — the spec stays frozen.

## Governing principle: crash-only

Every container may be killed at any instant; the system converges back to
correct state because durable state lives outside containers (Firestore +
token volume). Recovery is always "restart," never choreography.

## System overview

One host running Docker Compose, plus three cloud services that are not ours
to run: Discord, Firestore/Firebase Hosting, and Cloudflare. Durable state
lives outside the containers, in Firestore (queues, player state, playlists,
session codes, control tokens) and in named volumes: the current YouTube
token, and the bot's song catalog.

```
   people                         cloud                              the host (Docker Compose)
 ───────────                 ───────────────          ┌──────────────────────────────────────────────────┐
 Discord chat  ─────────────► Discord ◄──── gateway + voice (outbound) ────┐                              │
 "j!play ..."                                         │                    │                              │
                                                      │   ┌────────────────┴───┐  REST + WebSocket  ┌─────┴──────┐
 Web dashboard ─────────────► Firestore ◄─────────────┼───┤        bot         ├───────────────────►│  lavalink  ├──► YouTube
 (session code)               (shared state)          │   └─┬──────────────▲───┘                    └─▲───────▲──┘   SoundCloud
                                                      │     │ /health      │ /control/*               │       │
 Stream Deck / ─► Cloudflare ◄──── tunnel (outbound) ─┼─────┼──── cloudflared                  cipher ┘       │ token push
 Creative Console  (HTTPS)                            │     │                                                  │
                                                      │   ┌─▼─────────┐   list / restart only   ┌──────────────┴─┐
                                                      │   │ guardian  ├──► socket-proxy ──► Docker   token-minter ├──► pot-provider
                                                      │   └─────┬─────┘                         └────────────────┘
                                                      └─────────┼────────────────────────────────────────────────┘
                                                                ▼
                                                   Discord webhook (alerts to the operator)
```

Nothing listens for inbound connections. The bot dials Discord, the tunnel
dials Cloudflare, and the dashboard controls playback by writing to Firestore,
where the bot reacts. For what Firestore cannot do — voice commands, and data
only members of a server may see — the dashboard calls the bot's control API
through the same tunnel.

### What each part is for

| Part | What it is for | The problem it solves |
|------|----------------|------------------------|
| **bot** (Python, discord.py) | Turns requests from three places (Discord commands, dashboard writes in Firestore, the control API) into one queue, and tells the audio server what to play. | Without a single coordinator the three front ends would disagree about what is playing. It keeps no state of its own, so a restart rebuilds everything from Firestore. |
| **lavalink** (Java) | The audio server. Fetches the stream, decodes and re-encodes it, and sends Discord one audio packet every 20 ms. | Real-time audio is timing-sensitive and CPU-heavy. Keeping it out of the bot means the bot can restart without stopping the music, and a stall in one does not freeze the other. |
| **youtube-source** (plugin inside lavalink) | Knows how to obtain a playable stream from YouTube. | YouTube offers no playback API and changes its site often. This is the part that breaks most, so its version is declared in exactly one place (`.env`). |
| **cipher** (yt-cipher sidecar) | Runs YouTube's own player JavaScript to compute the signatures that stream URLs require. | Hand-written signature extraction broke on every YouTube player update (the July 2026 outages). Running the real code survives those updates. |
| **pot-provider** (bgutil sidecar) | Produces "proof of origin" tokens by solving the challenge YouTube gives real browsers. | YouTube refuses or throttles clients that cannot show one, especially from server addresses. |
| **token-minter** | Every 5.5 hours asks pot-provider for a fresh token, pushes it into the running Lavalink, and saves it to a volume for cold starts. | Tokens expire after about six hours. Without a scheduler, playback would stop a few hours after every start. |
| **guardian** | A watchdog outside the things it watches. Every two minutes it checks that Lavalink can find a track, that the bot answers, and that a "playing" position is really moving. It classifies failures (playbooks F1 to F9), restarts what a restart can fix, and alerts the operator with the fix when a human is needed. | A hung process cannot report that it is hung, and failures happen when nobody is looking. |
| **socket-proxy** | Sits between guardian and Docker and permits exactly two requests: list containers, restart a container. | Restart ability normally means full control of Docker, which is root on the host. On a home server the host holds personal files, so guardian gets only the two calls it uses. |
| **cloudflared** | Keeps an outbound tunnel to Cloudflare, through which `https://control.<domain>/control/*` reaches the bot. | The hardware keys and the dashboard's voice and members-only sections can reach the bot from anywhere without a forwarded port, and without the host's address being visible. |
| **Firestore** (cloud) | The single source of truth, shared by the bot and the dashboard. | Queue and playback need no direct connection between dashboard and bot, and any container can die without losing the queue. |
| **Web dashboard** (React on Firebase Hosting) | Shows and controls a session for anyone who has its code. "My Servers" and activation use Google sign-in; the members-only sections use Discord sign-in. | Gives people a queue and controls without Discord commands, with nothing to install and no account for guests. |
| **Hardware plugins** | Physical keys for play/pause, skip, volume, summon, playlists, "post to Discord", and a voice-command key. They sign in with Discord and call the control API. | Control without switching windows. The voice key sends a short recording to the bot, which transcribes it and may only run commands from a fixed list. |
| **Host firewall rule** (`deploy/nas/egress-firewall.sh`) | Lets the containers reach the internet and each other, and nothing on a private address. | The stack fetches media on behalf of anyone who can queue a track. On a home network that must never include the router or other devices. |

### How the parts are kept apart

- **No published ports.** Every service is reachable only on its compose
  networks. See `docs/operations/DEPLOYMENT.md` for which service shares a
  network with which.
- **Least privilege.** Every container drops all Linux capabilities and cannot
  gain new privileges. The bot, guardian and token-minter run as an
  unprivileged user on a read-only filesystem. Each service has a memory
  limit taken from measured use.
- **Only known media sources.** Lavalink's generic http source is off, and the
  bot refuses any link that is not YouTube or SoundCloud before it reaches
  Lavalink. The two lists must change together
  (`services/lavalink/application.yml.tmpl`, `services/bot/src/jacky/audio/models.py`).

### `bot`

- Discord commands, voice connection, playback orchestration, the control API
  (`/control/*`), and the listener that reacts to dashboard writes.
- Talks to Lavalink through a **thin owned client** (REST for track loading,
  WebSocket for events). We own reconnect behavior; no monkey-patching.
- **Stateless:** on startup it rebuilds all player state from Firestore and
  re-attaches to Lavalink's session (session resuming lets a restarted bot
  adopt still-playing players).
- Contains **zero** watchdog/recovery code — that is the guardian's job.
- Keeps a **track catalog** — which link is the right recording of which
  song, what each song is like, and what people voted — in one SQLite file
  on the `catalog` volume. It is knowledge, not state: without it the bot
  behaves as it always did and searches again. How it finds the right
  version, answers playlist requests from it and grows it is in
  [TRACK-CATALOG.md](TRACK-CATALOG.md); why it is a file and not a RAG
  stack or Firestore is [ADR-0005](decisions/0005-track-catalog.md).
- How a spoken playlist request is read before it is built (a misheard
  name corrected, the playlist titled) and how the build is shown as
  steps on the dashboard: [AI-PLAYLISTS.md](AI-PLAYLISTS.md).
- Records the audio server's per-minute frame statistics (frames sent, frames
  with no audio ready, frames not sent on time) and reports them in `/health`
  and `j!status`, so audio-quality problems can be traced to the source or to
  the sender.

### `lavalink` (Lavalink v4 + youtube-source plugin)

- Client order is tuned for hard-to-please addresses (`MUSIC` search-only,
  `TVHTML5_SIMPLY` first for playback, then `WEB`, `WEBEMBEDDED`,
  `TV` carrying OAuth, `ANDROID_VR`).
- The plugin version is declared in **exactly one place** (`.env`) and
  templated into `application.yml` at container start, and the jar's checksum
  is verified on every boot.
- The garbage collector is pinned and the send queue and frame buffer are
  configurable (`LAVALINK_BUFFER_MS`, `LAVALINK_FRAME_BUFFER_MS`), because
  audio pacing is what listeners hear as speeding up and slowing down.
- The threads that send the voice packets run at real-time priority
  (`LAVALINK_SENDER_RT_PRIORITY`), and the container's memory is kept out of
  swap. Lavalink's frame statistics count packets per minute, so they stay
  clean when a busy host makes packets leave late; only the timing of the
  packets on the wire shows it.

### `guardian`

The supervisor, outside every failure domain it watches. Four duties, one
module each:

1. **Probe** — every 2 min: a canary track lookup against Lavalink REST + a
   health ping to the bot; also compares Lavalink player position between
   probes when state says "playing" (frozen position = silent failure).
2. **Classify** — maps failure signatures to playbook IDs F1–F10 (see the
   [Runbook](../operations/RUNBOOK.md)).
3. **Act** — restarts sick containers through the socket proxy, with a
   ten-minute cooldown per service; triggers an immediate token-minter run on
   poToken rejection.
4. **Alert** — Discord webhook to the admin channel with the playbook ID,
   diagnosis, and exact fix command when a human is required. Daily
   youtube-source release check. Weekly heartbeat proving the alert channel
   itself works.

## Data Flow

**Playback (happy path):**
1. `j!play` (or a dashboard command doc) → bot resolves the request
2. Bot asks Lavalink to load the track; youtube-source hits YouTube carrying poToken + OAuth + client ordering
3. Bot writes queue/player state to **Firestore first**, then instructs Lavalink to play — Firestore is the source of truth; containers hold only caches
4. Track-end events arrive over the owned WebSocket → bot pops the next track from Firestore

**Recovery (any container dies):**
- `bot` restarts → reads Firestore + re-attaches Lavalink session → converges; audio continues during the gap via session resuming
- `lavalink` restarts → guardian detects; bot's client reconnects with backoff and re-issues "play at position X" from Firestore → seconds of gap, then resumes
- `guardian` restarts → Docker `restart: unless-stopped`; it is stateless
- `token-minter` fails → previous token remains valid (token validity windows overlap)

## Web app: three designs of one dashboard

The session dashboard has three designs, and a press on its title turns to the next one (`hooks/useDesign.ts`; the choice is kept in the browser). The logo leads to the home page.

| Design | Where | For |
|---|---|---|
| **Side by side** (shown first) | `components/side/` | Easy reading: the record player on the left, one page at a time on the right, large text, a picture for every song |
| **Jukebox** | `components/jukebox/` | Everything at a glance, with song codes for a keypad |
| **Original** | `components/OriginalDashboard.tsx` | The panels from before the Jukebox |

- **The session lives outside of them.** `Dashboard.tsx` holds the live document, presence and the log, and gives every design the same `DesignProps`, so a turn changes only the looks.
- **One place changes the queue.** The first two designs share `jukebox/session.ts` (every write, and its Undo) and the other `.ts` modules beside it (voting, saved servers, what happened, the catalog's jobs, server taste, the map's drawing). A fix there reaches both; a component file holds looks only. The original has its own older hooks.
- **Nothing leaks from one to another.** The side-by-side styles sit under `.sd`, the Jukebox's under `.jb`. What the first one sets on `<html>` (text size, light or dark) is taken back when it leaves the page.
- **A song asked for is shown at once.** The record changes on the press and waits up to eight seconds for the bot to confirm with a new `currentTrack`; then the page shows what the document says. When somebody else asked for it, the first song of the queue is shown in the same way, so no page passes through "Nothing is playing".

## Web app: one record player for everybody (Side by side)

Everyone on the dashboard sees the record player being used while it happens: a record held over it, the volume dial and the arm being turned, a like, a new order of the queue.

**Two sources, and no third.** What *came of* an action is in the session document, as always, and each page animates the change itself: the rows glide to their new order, thumbs rise when `trackFeedback.up` grows, the coming record is put on. Only what is still *under way*, or is no more than a view, needs a message of its own. What a hand is doing: `presence/{sessionCode}/hands/{pid}`, one small document per person, in three kinds (`disc`, `dial`, `arm`).

- **Not a shared cursor.** Sent is what a hand *holds* and over which place, never where a pointer is. Over the player a record's position is counted from the middle of the record there, not in pixels, since every player has another size. A song of the queue is also sent while it is moved within its list (`zone: "list"`, with its place) or held over nothing (`"out"`): the others see that row lifted, in the person's colour, where it would land. A reader who is moving a row themselves sees nothing move under their hand.
- **A song that is played flies.** Pressing Play sends the record from its row onto the player (`launch` in `side/carry.ts`), and is told to the others as a record let go there. They see it come from the same row, or from that person's face when the row is not in sight.
- **At most one write under way, and at most one every 180 ms** (`side/live.ts`). Only the latest position counts; the receiving page glides between two of them with a CSS transition. A resting hand repeats itself every 2 s, a hand not heard of for 6 s is dropped, and the document is deleted a moment after the hand lets go.
- **Nothing in it is believed.** Anyone with the code can write one, as with an anonymous avatar row. `firestore.rules` bounds every field, `lib/hands.ts` cuts it to size again on arrival, pictures pass the usual allowlist, and a page listens only to the twelve that moved last. It changes no state: at worst, a visitor makes a record float over the player.
- **It can fail alone.** Without the rule, or without a connection, one warning goes to the console and the page works as if one were alone.

**The queue as stored records** (`side/Crate.tsx`). As soon as a song is held over the player, the queue rolls out below the record, seen from the side. Dropped on the record, the song plays; dropped between two others, it is stored there. The place is written as "before *this* song" (`Slot` in `jukebox/session.ts`), so it stays right when the queue changes during the drag. The colours are read from the song's smallest picture in the browser (`lib/sleeve.ts`), once per song. A reader who is just using the controls it would cover keeps them.

**The queue in the player** (`side/Stack.tsx`). "Up next" in the player pulls the queue up in place of the record, beside whatever page is open on the right; the controls stay. The record becomes a small one in the row of the song's name, and the volume a ring around its number beside it (`side/useDial.ts` is the hand on both this ring and the large knob). While it is open the crate does not roll out: a song held over the list finds an open place between two others, and one put on the controls plays (`PlayHere`). Both are known to `side/carry.ts` through one handle (`holdStack`), so dragging, storing and other people's hands work as they do with the crate.

**Sliders and drags count when they are let go.** The volume (knob, ring, bar), the place in the song, the arm, a record and a row of the queue show where they would go while they are held, here and on the other pages; the session changes once, on release. A touch that the browser takes away (`pointercancel`) changes nothing. The wheel and the arrow keys have no release: they count after 350 ms of rest.

**The shared view** (`side/together.ts`, `hooks/useTogether.ts`, shapes in `lib/together.ts`). Everybody sees the same page: the tab that is open, the words in the search with where they are looked for, what the player shows (record or queue, the picture on it, or only its one line when it is hidden), and what is typed and chosen on each tab (`BOXES`). Each is one small document that the last one to do something writes: `presence/{sessionCode}/shared/{what}`.

- **Nobody's words change under their own fingers.** What others do is held back until 1.2 s after one's own last letter; then the last one to write is right. It is not a merged text as in an editor: a search is a few words.
- **Everybody goes along** to the tab that one of them opens, but not in the middle of something: a menu, a dialog, a drag or a field with the reader's hands in it is finished first (`inHand` in `Side.tsx`). Going along is not said again, or two pages would send each other back and forth.
- **What stays each reader's own**: where they have scrolled to (on a phone their line keeps its place when somebody hides or shows the player), text size, colours, menus, dialogs, the playlist editor, and the song chosen on the map. That song is from the catalog, which only members may see.
- **Who comes later joins the others**, however long ago the page was chosen. Only when nobody else is there does what was left count as old, after 5 minutes.
- **Alone again** (the switch), the reader has the words back that they typed themselves.
- **One page asks the bot.** The document has room for one search, so only the page where the words were typed writes `searchQuery`; the others read the answer from the same document, and ask only when nothing came for 3.5 s (`jukebox/useOnline.ts`).
- **A colour for each person**, made from their id (`hueOf` in `lib/presence.ts`), on their name wherever they are at something and around their face in the title.
- **The switch beside the search** turns all of it off for this browser, hands included: nothing is sent and nothing shown. What is *done* with the music still reaches everybody.
- **Deploy `firestore.rules` before the dashboard.** One refused write turns the sending off until the page is loaded again.

**Pointers and turns** (`side/pointers.ts`, `side/PointerView.tsx`, `side/spots.ts`, `hooks/usePointers.ts`). Each of the others has a pointer in their colour at what they pressed last. It snaps to the next thing, which lights up once in that colour. It floats while they do something, and turns grey after 3 s without.

- **Only the thing is told, never a position.** A page writes its document (`presence/{sessionCode}/pointers/{id}`) on a press: the name of the thing, and a count (`n`) so that the same thing pressed again is seen too. Besides that only whether the reader is active, as yes or no. At most four messages a second. It is deleted when the page is left.
- **Each kind of thing has its place for a pointer** (`standOf` in `PointerView.tsx`): a button's lower corner with the name under it, so that the button beside stays free; the picture of a song; the rim of the record. Several at one thing are a pile: the arrows overlap, and each name has its own line.
- **A pointer goes with its screen.** The name of a thing on a page of the lists holds the page, its shelf and its filter (`pane/{screen}/…`). When somebody opens another one, each page sees that what its reader pressed is gone and says that they are nowhere, until their next press. Pointers at the player, the search and the tabs stay. Nothing is shown at a thing that is scrolled away or covered.
- **Dragging a song** puts the pointer on it as soon as it is taken. From then on only the order is sent (the hand, above), and the pointer rides on the row. To let go is no second press.
- **Who did something in the last 30 seconds is shown** even before their name has come, as “Someone”.
- **A thing goes by a name, not by its place**, since every page has another size: `data-spot` for what matters most, otherwise a number made from its words, and for a song its address and which of its buttons. The words themselves never leave the page. Such a number can still be guessed by whoever has a list of songs, and anybody with the code can read it. So only a pane marked `data-public` (the queue and the playlists, whose songs are open to all) uses them; on every other page a thing goes by its row and how many rows there are, and where that differs there is no pointer. The same place in a list that was made anew has another song, so each page also remembers the row it found: when that row is gone, so is the pointer, until the next press.
- **One at a time.** Typing in a field takes it (`holds`) until 6 s after the last letter, on leaving it, or when the page is gone. Meanwhile it is read-only for the others, and a press on it says who has it, with a second word at the "Shared view" switch. The volume, the place in the song and the sorting of the queue wait for each other in the same way, by the hand that is on them. When two begin at the same moment, the first of their ids has it, on both pages.
- **Why turns and not merged text.** An editor for documents merges every letter of everybody. For fields of a few words, turns feel the same and need one small document instead of a history of edits.

**Three ways to search.** "Online" is the main one. "Similar songs" looks through what the server knows and is for members, like the catalog. "Recently searched" lists what was looked for in this session with the first three songs found (`presence/{sessionCode}/searches`, the latest twelve). It is written only by the page that searched, after the words stood for 3 s, and holds only what the internet gave: songs of the catalog never go there.

**One search above the tabs** (`side/Find.tsx`). Typing opens "Add songs", where the results stay until the search is cleared. The song map, the list of every song the bot knows and the playlist editor keep searches of their own, since they look through something else.

## Web app: members-only sections

A session code opens the dashboard; no account is needed. Three sections ask for more, when they are opened: the **songs of the catalog** (their list, their map, and what is suggested from them), the **Command History** and the **Log**. The visitor signs in with Discord and must be a member of the server.

- **Served by the bot, not Firestore** (`services/bot/src/jacky/api/members.py`, `/control/members/*`). Firestore rules cannot ask Discord who is in a server, so `firestore.rules` gives clients no access to this data at all.
- **The sign-in is the Stream Deck's** (`auth_routes.py`), but a browser's token has the scope `dashboard`: it opens these sections, cannot control playback, and ends after 30 days. `j!unlink` ends it too.
- **Membership** is asked of Discord and believed for two minutes.
- **The Log is different.** Each browser composes it from the live session, which the page shows to anyone with the code. Its sign-in keeps the panel with the others; it does not make the events secret.

## Web app: dashboard presence

The session dashboard (`/dashboard/:sessionCode`) is multi-user by construction — everyone with the code reads one Firestore document, so queue and playback are shared whether or not anyone signs in. On top of that sits one small collaborative feature: **an avatar row showing who is looking at this dashboard right now.**

In the original dashboard, live cursors and shared view state (synced panel expand/collapse and text inputs) were built and then **deliberately removed**: they were noise there. The Side by side design has both again, in another form ("The shared view" and "Pointers and turns", above): pointers that go by what was pressed and not by where the mouse is, and rules for each document that name its writer and bound its shape.

**Where it lives.** `presence/{sessionCode}/participants/{uid}` — a **top-level collection**, deliberately not under `servers/`. It was placed there when `servers/{id}` had a wildcard subcollection rule that allowed everything: Firestore rules are OR'd across matches, so nothing under `servers/` could have been restricted then. That wildcard is gone (each subcollection is now named, with its own rule), but presence keeps its own top-level home.

**Read is public; write is uid-scoped.** The session code is already the capability for queue, playback and music history, so who is looking is no more sensitive than what is playing — and a signed-out visitor is meant to see the row. You can watch without signing in; you can only put *yourself* on the list, and only you can refresh or remove you. Appearing requires a uid, which is what the write rule is built on, so anonymous visitors see the bar without joining it.

**Why the server stamps the timestamp.** A client-supplied `updatedAt` lets any signed-in user write one far-future value and stay in everyone's avatar row forever — and because writes are uid-scoped, nobody else could delete them. Clock skew alone would make honest users flicker in and out. The client keeps a two-sided sanity window (`|age| <= TTL`), because `updatedAt` is the server's clock while `now` is the browser's; a one-sided clamp makes any viewer with a slow clock see nobody at all.

**Liveness and focus.** Firestore has no server-side disconnect hook, so a 15 s heartbeat plus a 45 s staleness filter — not `onDisconnect` — is what removes someone whose laptop lid closed. Documents are also deleted on unload. A `focused` boolean (visible tab **and** focused window) greys out people who are present but not looking; it is written only when the value actually changes, since alt-tab fires several events per switch.

**Everyone appears, signed in or not.** A signed-out visitor publishes under `anon_<browserId>` — the same stable per-browser id the leaderboard uses — and shows their nickname, or **"Anonymous N"** if they have not set one. The number is assigned at render by sorting nameless anonymous rows by document id, so every viewer independently arrives at the same numbering; it is not join order, because `updatedAt` moves on every heartbeat and a write-once `joinedAt` would be clobbered by the merge writes. Numbering shifts when someone leaves — accepted, not hidden.

The rules split on the document id: a row whose id is `request.auth.uid` is uid-scoped as before, and a row matching `anon_[A-Za-z0-9_-]{8,64}` is writable **without auth**. The consequence is real and accepted: anyone with the session code can create, overwrite or delete an anonymous row. It is the trust level this app already runs at — anyone holding the session code may change the queue and the playback state, which are strictly more valuable — and signed-in rows keep their scoping, so an account's avatar still cannot be forged.

**Why a pending write must not blink you out.** Every heartbeat writes `updatedAt: serverTimestamp()`, and Firestore fires a *local* snapshot first with that field still `null`. Turning that into `NaN` and filtering it — correct for a malformed row — made your own avatar vanish for each round trip, about every 15 seconds. The fix is not to weaken the guard but to use `metadata.hasPendingWrites`: a document this browser is mid-write on is the one row whose liveness is not in question. An unresolved timestamp with **no** pending write is still filtered, so "unresolved" never comes to mean "fresh".

**Names.** `identity.ts` resolves `nickname || accountName || "Web User"` — nickname first, so a signed-in user can rename themselves by clicking their badge, and presence republishes immediately. `photoURL` is restricted to `*.googleusercontent.com` in both the rules and the component: it is an `<img src>` rendered for every viewer, so an arbitrary host would be an IP/User-Agent beacon.

**Leaderboard identity.** Per-member stats (`servers/{id}/memberStats`) are keyed on a **stable id** — the account uid, or a random per-browser id for someone who has only set a nickname — never on the display name. Name-keying meant renaming yourself started a fresh row and left the old one frozen beside it in the leaderboard, and two people who happened to share a display name silently shared a row. The name still travels with the document so the leaderboard can render it; it is data, not identity. A one-time transactional migration folds a legacy name-keyed row into the stable-keyed one on first write, so nobody appears twice.

**Idle sign-out** is app-wide (`src/lib/idleSignOut.ts`): 30 minutes, warning at 60 s, cross-tab via `localStorage`, timestamp-based so a sleeping laptop signs out on wake rather than resuming a stale timer. **"Keep me signed in"** (a checkbox under every sign-in button and in the account menu) stretches the limit to 30 days for that browser; it is off by default and an explicit sign-out switches it back off. Either limit also applies to a session restored on page load — the last-activity stamp is checked before the session is given a fresh window — so closing the tab does not stop the clock.
