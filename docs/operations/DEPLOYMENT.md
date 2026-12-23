# Deployment

The deploy contract on ANY Linux host with Docker:
`git clone` → `cp deploy/.env.example deploy/.env` (fill it) → `make up`.
No cloud-specific dependencies, and no inbound network access: every
connection the stack makes is outbound.

## Development workflow

`master` is the only long-lived branch.

1. Branch from `master`, commit, push the branch.
2. Merge into `master`, through a pull request or directly. These run on
   every pull request and on every push to `master`:
   - **CI** (`.github/workflows/ci.yml`): Python lint and tests, compose
     validation, image builds, the dashboard's type-check and unit tests,
     and `firestore.rules` against the emulator.
   - **Integration** (`integration.yml`), when `services/` or `deploy/`
     changed: boots the audio stack and the guardian together.
3. Deploy once the checks are green.

Branches named `ci/…` run both on every push, to try a change to the checks
themselves.

| Changed | Deploy |
|---|---|
| `frontend/`, `firestore.rules`, `firebase.json`, `.firebaserc` | By hand: `npm run build` in `frontend/`, then `firebase deploy --only hosting,firestore:rules`. Or automatically, once turned on (below) |
| `services/`, `deploy/` | On the NAS: `make deploy` (pulls `master`, rebuilds, restarts). No runner can reach the NAS — it accepts no inbound connections |

### Automatic website deploys

`.github/workflows/deploy-firebase.yml` can publish the dashboard and the
rules whenever a change to them lands on `master`. It is **off**, and shows
as skipped, until all of this is set in the repository's settings on GitHub:

1. **Environment `production`**, limited to the `master` branch, with two
   secrets:
   - `FRONTEND_ENV` — the full contents of `frontend/.env` (the `VITE_*`
     build settings).
   - `FIREBASE_SERVICE_ACCOUNT` — the JSON key of a service account used
     only for deploys, with the roles Firebase Hosting Admin, Firebase Rules
     Admin and Service Usage Consumer on the Firebase project. It is NOT the
     bot's service account (see Secrets below), which must never leave the
     host.
2. **Repository variable `FIREBASE_AUTO_DEPLOY`** = `true` — last, because
   it is the switch.

Once on, a change that needs both halves (a dashboard feature with new bot
behaviour) goes out in two steps: the site on merge, the bot when
`make deploy` is run. It can also be started by hand from the Actions tab
("Deploy Firebase" → Run workflow).

### Optional: protect `master`

A branch ruleset can require a pull request and green checks before anything
reaches `master`. The checks to require: `lint`, `test (bot)`,
`test (guardian)`, `test (token-minter)`, `compose-validate`,
`docker-build (bot)`, `docker-build (guardian)`, `docker-build (lavalink)`,
`docker-build (token-minter)`, `frontend` and `firestore-rules`. Not
Integration: it does not run for every change, and a required check that
never runs blocks the merge.

## Target host: home NAS (UGREEN DXP2800)

Step-by-step installation, including the host firewall rule that keeps the
containers off the home network: **[NAS-SETUP.md](NAS-SETUP.md)**.

- Update: `git pull && make up` (or the raw compose command in NAS-SETUP.md
  when `make` is not installed), then re-run its verification section.
- A host on a home network needs one thing a cloud VM did not: containers must
  not be able to reach private addresses. `deploy/nas/egress-firewall.sh`
  enforces that, and the compose file pins the subnets it keys on
  (172.28.0.0/16) and gives every service public DNS resolvers so name
  resolution keeps working behind it.

## The dashboard and the bot change together

The web dashboard and `firestore.rules` are deployed from a developer
machine or the NAS, not by `make deploy`: see [PRODUCTION.md](../../PRODUCTION.md).
When a release touches both sides, the order matters:

1. **the bot**, which publishes what the new dashboard looks for;
2. **the dashboard**;
3. **the rules**, last, when they take access away. An old dashboard stops
   working the moment they close. (Rules that *add* access go before the
   dashboard that needs it.)

## Previous host: GCP `personal-project-machine`

Ran the stack from 2026-04 until the NAS cutover. It also hosts an unrelated
project (`geo-assistant`), so retire it deliberately, not as a side effect.
SSH: `gcloud compute ssh personal-project-machine --project=personal-server-492701`.

## Secrets

Live only in `deploy/.env` and `deploy/firebase-service-account.json` on the
host. Every env file except the `.env.example` templates is git-ignored.
`.env.example` documents every variable.

- Rotate `LAVALINK_PASSWORD` and `YOUTUBE_REMOTE_CIPHER_PASSWORD` freely:
  `make up` re-propagates them.
- The bot, guardian and token-minter run as uid 10001. The service-account
  file is bind-mounted read-only and must be readable by that uid
  (`chown 10001:10001`, mode 400).
- The service account needs the `Cloud Datastore User` role and nothing else;
  the bot only reads and writes Firestore.
- `DOCKER_GID` must equal the group of `/var/run/docker.sock` on the host, or
  the socket proxy cannot reach Docker and guardian loses its restart ability
  (it keeps alerting).

## What may talk to what

No service publishes a host port. Inside the stack, five networks limit reach:

| Network | Members | Why |
|---------|---------|-----|
| `core` | bot, lavalink, guardian, token-minter | The working set |
| `cipher` | lavalink, cipher | Only Lavalink may call the cipher sidecar, which executes JavaScript served by YouTube |
| `pot` | token-minter, pot-provider | Only the minter may ask for tokens |
| `edge` | bot, cloudflared | The tunnel reaches the bot and nothing else |
| `dockerproxy` (no internet) | guardian, socket-proxy | Only guardian may reach the Docker API proxy |

## External uptime monitor (playbook F7)

The host cannot report its own death, and on a home connection that includes
power cuts and ISP outages. Use a push-style heartbeat monitor that alerts
when pings stop. Do not publish guardian's `/status` port to satisfy a
pull-style monitor: it is unauthenticated and is meant for the bot only.

## Moving hosts

Only one bot may be connected with the bot token at a time, and both hosts
would write the same Firestore documents. A move is therefore: stop the old
stack, reset the bot token (which also guarantees the old host cannot come
back by accident), start the new stack. Session state is in Firestore, so
queues survive. NAS-SETUP.md section 6 is the procedure.

One thing is on the host and not in Firestore: the **track catalog**
(`jacky-music_catalog` volume, mounted at `/data` in `bot`; see
[TRACK-CATALOG.md](../architecture/TRACK-CATALOG.md)). Nothing breaks
without it — the bot starts an empty one and searches again — but the
links, descriptions and votes it has gathered are lost. To carry it over,
or to back it up, copy the file out while the bot is stopped (a release
may also upgrade the file in place, so take a copy before one that does):

```bash
docker run --rm -v jacky-music_catalog:/data -v "$PWD":/out alpine \
  cp /data/catalog.db /out/catalog.db
```

and copy it into the new host's volume the same way before the first start.
The volume takes its ownership (uid 10001) from the bot image the first
time it is created; a file copied in by hand must be owned by 10001 too.

## Pinned versions

A rebuild must not change what runs. Everything the stack is built from is
therefore pinned, and moved only on purpose:

| What | Where it is pinned | How to move it |
|---|---|---|
| Python packages of `bot`, `guardian`, `token-minter` (direct and indirect) | `services/<svc>/constraints.txt`, installed with `pip install -c` by the image and by CI | `make lock`, read the diff, `make test`, deploy |
| Base images (Python, Lavalink) | the `FROM …:<version>@sha256:<digest>` line of each `services/*/Dockerfile` | edit both parts; `docker buildx imagetools inspect <image>:<version>` prints the digest |
| YouTube plugin | `YOUTUBE_PLUGIN_VERSION` and `YOUTUBE_PLUGIN_SHA256` in `deploy/.env` | see `deploy/.env.example` |
| `socket-proxy`, `pot-provider` | their `image:` lines in `deploy/docker-compose.yml` | edit the line |

Two images are deliberately NOT pinned, for the reasons given beside them in
`deploy/docker-compose.yml`: `cipher` (it only works while it tracks
YouTube's player) and `cloudflared` (Cloudflare retires old connector
builds). Compose does not pull a newer one by itself; refresh them with
`docker compose pull <service>`.

Why this exists: on 2026-12-20 a routine rebuild moved Lavalink from 4.2.2 to
4.3.0 (the base image was the floating tag `:4`) and four Python packages to
newer patch releases, none of it asked for.
