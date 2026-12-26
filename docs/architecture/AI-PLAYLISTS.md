# AI playlists: reading the request, and showing the work

How a spoken "create a playlist of …" is read before anything is built, and
how the build is shown on the dashboard while it runs. Where the songs come
from is in [TRACK-CATALOG.md](TRACK-CATALOG.md).

## 1. Reading the request

Speech-to-text writes a name it does not know as ordinary words: "new
genes", "le sera fim", "ten cm". Searched for literally, those find
nothing useful. So a playlist request with a topic is read once before it
is built (`jacky/api/request_reader.py`, one call on the intent model,
about a second, a 12 s limit).

The model is given the topic, the whole transcript, and up to 120 names
this server plays (artists from its play history, then the catalog's most
common artists). It answers with:

- **names** — each thing the topic names: the words as heard, the name as
  officially written, and whether it is sure;
- **title** — a short name for the playlist;
- **summary** — one sentence on what the playlist will hold.

What is done with the answer is decided in code, not by the model:

| Rule | Why |
|---|---|
| The model never writes the topic. A correction replaces exactly the heard words, as whole words, and only if they are in the topic. | The model cannot drop or add a condition ("from 2015 to 2020", "upbeat"). |
| Only a correction marked sure is applied; at most three. | A guess costs more than a miss: an unchanged topic still builds. |
| A correction whose heard words include words the model kept in its own title is dropped. | "persona five battle themes" → "Persona 5" would lose "battle themes". |
| The same letters respelled ("ive" → "IVE") are applied but not reported. | Nobody needs telling. |
| A title that shares no word with the topic is discarded; a link is never accepted. | An unrelated title is an invention. |
| Any failure — timeout, bad shape, no key — leaves the topic and the name exactly as before. | The pass may only help. |

"Play X", "most played" and "recently played" are not read: the first never
builds a playlist and the others have fixed names.

Checked against the real model with twenty typed requests (misheard
artists in English and Korean, genres, moods, a nonsense phrase, an
injection attempt): 19–20 as intended over two runs, the unstable one left
as heard. A real spoken request end to end has not been measured.

The corrected topic is what the catalog and the web search see, next to the
conditions below. The saved playlist keeps `topic` (as built), `heard` (as spoken, when
corrected) and `summary`; its build record opens with an `understand`
entry.

## 2. The conditions, and holding every song to them

The topic is a short form and can lose a condition: "K-pop idols that have
been released in the last six months" once became "K-pop idols", was
answered from an earlier undated search, and brought songs from 1997 to
2024 under a title that said "Last Six Months". So the build does not rely
on the topic. A second small call (`RequestParser` in
`api/catalog_models.py`) reads **all the user's words** into conditions:
period, artists, artists to leave out, female or male performers, language,
genres, moods, and a list of plain-language criteria. A period said outright
("the last N months", also in Korean) is worked out by the calendar in code
and wins over the model's arithmetic; "recent" is 90 days, unless an artist
was named, whose latest songs may be older. The reading is then checked
against the words (`grounded`): "female" or "male" stands only when something
like it was said. Tried on the real model with twelve typed requests on
2026-12-22, which is where both rules come from: it had read "idols" as women
only, and "recent" as since 2023.

The conditions are used three times:

1. **Asking.** The catalog is filtered by them; the web search is given them
   as requirements, with today's date, and returns each song's release
   date, performer and language.
2. **Choosing.** `jacky/playlist_guard.py` checks each candidate as the
   playlist is filled. One that fails is replaced by the next.
3. **Reporting.** The record lists what was checked and why each song was
   left out.

| Checked in code | Rule |
|---|---|
| Release date | Every known date (the search's, the catalog's, the music store's) must be inside the period. **No date that can be established means no**, but only when a period was asked for. |
| Not out yet | Refused. |
| Artists asked for | Refused when by someone else, unless fewer than half of the candidates match the name: then the name was probably misheard, and the check is dropped. |
| Artists to leave out | Refused. |
| Female / male | Refused when known to be the other; unknown passes. |
| Language | Refused when known to be another; unknown passes. Not applied to K-, J- and C-pop, which are scenes rather than languages. |
| Repeats | The same song under another title suffix is refused. An artist's third song waits until nothing else is left. |

Genre and mood are **not** checked in code: no source states them reliably
enough. They are the model's judgement, and the record does not claim
otherwise.

For a request with a period, up to 12 release dates per build that only the
search vouches for are looked up in the music store, and kept in the
catalog. A store that refuses is not asked again in that build. Songs for a
period are taken from all of it in turn, not only its newest weeks.

### The words, and full screen

The record opens with the request **as it was recognised** (`prompt`), set
apart from the rest (`VoicePrompt.tsx`): before any name in it was corrected
or anything was read into it, so that everything below can be judged by it.
"Full screen" shows the whole record over the window, with the playlist's
👍 / 👎 (does it match the request? TRACK-CATALOG.md, "Ratings and
corrections"). The large view of a running build shows the words too.

### Time and settings

The saved playlist's `timing` has one entry per stage, in order:
`history`, `understand`, `conditions`, `catalog`, `search` (one per search
call), `pick`. Each holds its `seconds`, the `model` that actually answered
("" when none was used) and, where they apply, the `tier` chosen, whether it
`fellBack` to the default model, the search `effort`, how hard the model was
told to think (`thinking`), the web `searches` made, and `failed`.

Stages do not overlap. `pick` is the guard's checks, the music store and
YouTube, all its turns added up. `stats.seconds` is the whole build, from the
request being accepted to the playlist being saved; it does not include
recording and transcribing the voice request, or queueing the songs. The dashboard
shows all of this as a table at the top of "How it was made", with whatever
the stages do not cover as "Everything else". Playlists saved before this
show the model and effort of their web searches, and the total only. The
bot's own log has one line per build, also for one that failed, without the
topic.

### When there are not enough songs

In order: the catalog's other matching songs, then **one** more web search.
After that the playlist is saved with what there is. `shortfall` on the
playlist and on the live build says why in one sentence; the channel
message, the playlist's row and the build panel show it with "12 of 20".
Only a build with no song at all fails.

A lookup YouTube did not answer says nothing about the song: Lavalink reports
it as an answer of type `error`, `audio/finder.py` raises `LookupFailed`, and
the song is not remembered as missing. After four in a row the build stops
looking, makes no further paid search, keeps what it has (songs whose link is
already known can still be added) and says that YouTube is not answering.
Lookups go three at a time with a second between handfuls, because a burst
from one home address is what seems to set such an outage off.

### What is reused, and what never is

| Request | Songs come from |
|---|---|
| About time: a period, a year or decade, "recent", the charts — or the conditions could not be read | A new search every time, plus dated songs from the catalog. No pool is read or written. |
| Anything else, asked again in the same words | Its own pool, for up to a week or three playlists. |
| The same topic in other words | A new search. A pool is keyed by the topic, the conditions **and** the words. |

Pools saved before this (`aiTopicPools/t_<topic>`) are no longer read for
requests made by voice. "Doesn't fit" votes are kept per topic and
conditions, not per wording.

## 3. The build as steps

`servers/{guild}/aiBuilds/current` (written by the bot, read-only to
clients) carries, besides the counters:

| Field | Holds |
|---|---|
| `title`, `summary` | From the reading; empty until it is done or when it failed. |
| `heard` | The topic as spoken, only when it was corrected. |
| `steps` | Up to 18 `{key, title, detail}`, oldest first; the last is what is happening now. |
| `thinking`, `queries` | The model's newest raw words and its finished searches. |

A step's `title` is one short line; `detail` is the raw material behind it.
Steps come from the bot's own milestones (`request`, `conditions`,
`history`, `taste`, `catalog`, `search`, `found`, `pool`, `pick`, `more`,
`check`, `end`) and, while a web
search runs, from the model (`m:0` … up to eight): each section of its
reasoning summary under that section's own heading, or its first sentence
when it has none; consecutive web searches as one line. No second model is
asked to summarise.

The document is rewritten when a step is added or renamed, and otherwise at
most every four seconds — not every second as before.

## 4. The panel on the dashboard

Each design of the dashboard draws the same build its own way:
`side/MakerPanel.tsx` (a strip under the page), `jukebox/BuildView.tsx`, and
the original's `AiPlaylistDream.tsx`, described here. One build, three sizes:

- **Card** (how it appears, bottom right). Title, status line, then the
  steps: earlier ones ticked, the current one with a turning spinner, and the
  one a failed build stopped at with a warning sign. With reduced motion the
  spinner fades in and out instead: it must never look stuck. A new step
  appears no sooner than 1.4 s after the one before. "Show more" on a step opens its
  detail. Once songs are being looked up, the candidates and picks take the
  steps' place.
- **Expanded** (the expand button). A dialog over most of the window: every
  step, the searches, the model's unedited words folded away, and the songs
  picked so far. Escape or its close button returns to the card, with the
  focus on the expand button. A build that finishes while it is open stays
  until it is closed.
- **Pill** (the minimise button). While a build runs the panel can be made
  small but not dismissed. The pill shows the title and the count, reopens
  the card, and leaves by itself a few seconds after the playlist is saved;
  a failed build's pill stays a little longer and can be dismissed.

The size is remembered per build; the next build starts as a card. Nothing
here stops or changes the build.
