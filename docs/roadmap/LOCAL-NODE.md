# Local audio node (planned, not built)

Status, 2026-12-22: planned, with no date. Nothing in v2 implements it, and the
website does not mention it. The design starts afresh when the work does: this
note records the goal, what v2 has ready, and what v1 taught. It is not a
design.

## Goal

Let someone run Lavalink on their own machine for their server's audio, for a
shorter path to Discord voice, and fall back to the host's own Lavalink when
that machine goes away. The bot itself stays where it is.

## What v2 has today

- `NodeProvider` (`services/bot/src/jacky/audio/provider.py`) chooses the
  Lavalink node for a server. `SingleNodeProvider`, the only implementation,
  returns the host's node for every server. Player calls go through it.
- Not everything does yet:
  - Searches and link lookups call `node_for(0)`: they belong to no server.
  - `core/bot.py` connects the node's events (ready, track start and end,
    stats, voice closed) to one node, and closes that one at shutdown.
  - `j!status` reports `bot.node`, the host's node, whatever the server.
  - The guardian probes and repairs the host's stack only.
- Lavalink no longer plays YouTube by itself: it relies on `cipher`,
  `pot-provider` and `token-minter` beside it
  ([ARCHITECTURE.md](../architecture/ARCHITECTURE.md)). A local node needs its
  own, or a safe way to reach the host's.

## What v1 did

The legacy bot had this feature: `j!localnode connect | reconnect | disconnect
| status` (`bot/cogs/localnode_cmd.py`), a badge in the dashboard, and a setup
script in the separate repository `jacky-music-local` that started Lavalink
behind a Cloudflare quick tunnel. None of it works with v2.

Worth keeping:

- Probe the address over HTTP before connecting, so that a wrong address or
  password fails in seconds and playback carries on where it was.
- Move the current track to the other node when a node joins or is lost.
- Stop retrying after a few failures, and say so in the text channel.

Not to repeat:

- **The node's password was in Firestore**, and the dashboard sent it through
  `servers/{id}`, which anyone may read. The rules now refuse both legacy fields
  (`localNode`, `localNodeRequest`), and `firestore-tests/` checks that.
- The password was also typed into a Discord channel, as part of the command.
- The connected state was kept in memory and in Firestore, and a loop every 15
  seconds had to put right the times they disagreed.
