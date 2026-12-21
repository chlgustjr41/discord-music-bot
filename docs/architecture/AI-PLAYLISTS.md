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

The corrected topic is what the catalog, the web search and the topic pool
see. The saved playlist keeps `topic` (as built), `heard` (as spoken, when
corrected) and `summary`; its build record opens with an `understand`
entry.

## 2. The build as steps

`servers/{guild}/aiBuilds/current` (written by the bot, read-only to
clients) carries, besides the counters:

| Field | Holds |
|---|---|
| `title`, `summary` | From the reading; empty until it is done or when it failed. |
| `heard` | The topic as spoken, only when it was corrected. |
| `steps` | Up to 18 `{key, title, detail}`, oldest first; the last is what is happening now. |
| `thinking`, `queries` | The model's newest raw words and its finished searches. |

A step's `title` is one short line; `detail` is the raw material behind it.
Steps come from the bot's own milestones (`request`, `history`, `taste`,
`catalog`, `search`, `found`, `pool`, `pick`, `end`) and, while a web
search runs, from the model (`m:0` … up to eight): each section of its
reasoning summary under that section's own heading, or its first sentence
when it has none; consecutive web searches as one line. No second model is
asked to summarise.

The document is rewritten when a step is added or renamed, and otherwise at
most every four seconds — not every second as before.

## 3. The panel on the dashboard

`frontend/src/components/AiPlaylistDream.tsx`. One build, three sizes:

- **Card** (how it appears, bottom right). Title, status line, then the
  steps: earlier ones ticked, the current one marked. A new step appears no
  sooner than 1.4 s after the one before. "Show more" on a step opens its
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
