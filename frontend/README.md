# Jacky Music dashboard

React 19 + TypeScript + Vite, Tailwind, shadcn components. A static app on
Firebase Hosting; what it does is described in the
[root README](../README.md#web-dashboard).

## Run

```bash
npm install
npm run dev                    # http://localhost:5173
npx tsc -b && npx vitest run   # type-check and tests
npm run lint                   # has known findings; add none
npm run build                  # into dist/
```

Needs Node 22 and `frontend/.env`, whose variables are listed in
[PRODUCTION.md](../PRODUCTION.md#frontend-environment-frontendenv) together
with how to deploy. There is no local backend: a dev server talks to the
real Firestore database.

## Pages

| Path | What it is |
|------|------------|
| `/` | Landing page |
| `/app` | Enter a session code |
| `/dashboard/:sessionCode` | The session: queue, controls, playlists, catalog, leaderboard |
| `/me` | "My Servers", for people signed in with Google |
| `/activate` | Activate the bot for a server |
| `/guide` | Setup guide |

## Where things are

- `src/components/` — the panels; `ui/` holds the shadcn primitives.
- `src/hooks/` — live data: Firestore listeners, and what the bot is asked for.
- `src/lib/` — logic without React, with its tests beside it.
- `@/` is `src/`.

## Two sources of data

- **Firestore**, for the session everyone with the code shares. What may be
  read and written is decided in [`firestore.rules`](../firestore.rules);
  change its tests in `firestore-tests/` with it.
- **The bot itself**, through its tunnel: voice commands, and the sections
  for members of the Discord server (`lib/memberAccess.ts`,
  `components/MembersOnly.tsx`). Songs and command history must never be
  read from Firestore.
