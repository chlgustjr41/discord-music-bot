# System Status

> Snapshot of the running system. Update when production state changes
> (cutover events, incidents, host moves) — not for routine deploys.

**Last updated: 2026-12-20**

## Production

- **Host:** home NAS (UGREEN DXP2800, UGOS Pro, Docker) — **cut over
  2026-11-29** from the GCP VM, following
  [operations/NAS-SETUP.md](operations/NAS-SETUP.md). The bot token was
  reset at cutover, so the token the VM held is no longer valid.
- **Stack:** v2, all eight compose services (`bot`, `lavalink`, `cipher`,
  `pot-provider`, `token-minter`, `guardian`, `socket-proxy`,
  `cloudflared`). No ports are published; every connection is outbound.
- **Running since 2026-12-20:** `master`. `bot`, `lavalink`, `guardian` and
  `token-minter` were rebuilt from it with every version pinned
  ([DEPLOYMENT.md](operations/DEPLOYMENT.md#pinned-versions)): Lavalink
  4.3.0, Python 3.11.18, the youtube-source snapshot `7e11ffa8`. The
  dashboard on Firebase Hosting was released from the same commit.
- **Lavalink 4.3.0 was not a planned upgrade:** a rebuild on 2026-12-20
  picked it up from the floating `:4` tag (4.2.2 before). It has run clean
  since and is now the pinned version.
- **Network:** the containers are fenced off from the home network by
  `deploy/nas/egress-firewall.sh`, re-applied by the
  `jacky-egress-firewall` systemd service and timer (both enabled). At
  cutover the router was unreachable from inside the containers and the
  internet reachable.
- **Verified at cutover:** bot online in 4 guilds with `/health` ok;
  lavalink and pot-provider `(healthy)`; only the YouTube and SoundCloud
  sources enabled; a poToken minted; the tunnel registered; guardian limited
  to listing and restarting containers (create and images refused);
  `j!play` confirmed by the operator.
- **Not yet confirmed on the NAS:** the web dashboard showing a session,
  the Stream Deck / Creative Console keys, and the outside checks on the
  control address (`/health` → 404, `/control/now-playing` → 401).
- **Old host:** GCP e2-medium `personal-project-machine` (us-east1-b,
  project `personal-server-492701`). Its Jacky stack is stopped. The VM
  still exists and also hosts an unrelated project, so retire it
  deliberately. The stopped legacy v1 containers on it go away with it.
- **Legacy v1:** not a rollback path. Its compose file, deploy scripts and
  the `rollback-legacy` target are removed from the repository (they
  published the audio server on the host with a default password).
- **Alerting:** guardian → Discord webhook. The channel was last proven on
  the VM (heartbeat 2026-07-04); no alert or weekly heartbeat (F9) has been
  seen from the NAS yet. Alerts carry playbook IDs keyed to the
  [runbook](operations/RUNBOOK.md).
- **Secrets:** `deploy/.env` (mode 600) and
  `deploy/firebase-service-account.json` (mode 400, owned by uid 10001) on
  the NAS, git-ignored. Copies on the VM should be removed when it is
  retired.

## Known issues / degradations

- **Resume after a restart (fixed 2026-12-20, seen working):** on the NAS
  every resume at a position failed (4 of 4, 2026-12-17..20) and the track
  was skipped. Not the VM's F3 signature error: the plugin gives up at the
  first client whose stream answers 403 once a track is past 3 s, and
  `ANDROID_VR`, which was answering 403, sat ahead of the one client that
  worked (`TV`). `TV` now comes first of the two. After the 2026-12-20
  restart the playing track resumed at 77 s and carried on.
- **Tracks skipped mid-play (mitigated 2026-12-20, not yet seen live):** six
  more tracks were skipped that week when the stream's read timed out at
  the start or minutes in. The bot now re-sends a failed track once, from
  where it stopped, before moving on. Why the reads time out is not known
  (YouTube stalling the stream, or the host stalling).
- **One working YouTube client:** in every failure logged that week
  `TVHTML5_SIMPLY` (bot check), `WEB` (no audio formats), `WEBEMBEDDED`
  (unavailable) and `ANDROID_VR` (403) were refused; only signed-in `TV`
  played. There is no second client to fall back on.
- **Audio slowing down and speeding up (fixed 2026-12-20):** packets left
  late when the host was reclaiming memory. The sender threads now run at
  real-time priority and the Lavalink container cannot be swapped. A
  listening check over a busy evening is still owed.
- **Host memory:** 7.5 GB of RAM, with about 4.8 GB of the 5.9 GB swap in
  use on 2026-12-20, mostly by Immich, a Firefox container and the NAS's
  own services; the whole music stack is about 1.2 GB. Lavalink is
  shielded from it, the rest of the stack is not.
- **After a resume the bot reports the player as not playing** (`/health`
  `playing: false` while the position advances), until the next track
  starts. Harmless to listeners, but guardian's frozen-playback check (F6)
  does not cover that stretch.
- **Legacy STT bot:** removed 2026-07-04 (container, image, env). It was
  not part of the rewrite and had been crash-looping. Code survives on
  branch `backup-stt-era-20260612` if ever wanted.

## Operator checklist (remaining)

- [ ] Confirm the dashboard, the control keys and the outside control
      checks listed under "Not yet confirmed on the NAS".
- [ ] Decide which model tiers the dashboard may choose for playlist
      searches (`AI_PLAYLIST_MODEL_TIERS` in `deploy/.env`). Unset, all four
      are offered, the dearest at roughly 80 times the cheapest per token.
- [ ] `ci/github-flow` is not merged: it expects the default branch to be
      `main`, protected, with deploy secrets set in GitHub. Until those
      exist it would break `make deploy`.
- [ ] `~/.docker/buildx` and `~/.claude/projects` on the NAS are owned by
      root, so builds as the login user need `BUILDX_CONFIG` pointed
      elsewhere. `deploy/nas/restore-home-ownership.sh` (not committed, not
      installed) was written for this.
- [ ] Run `sudo sh deploy/nas/egress-firewall.sh status` (expect "in
      place"); repeat after any NAS firmware or Docker update.
- [ ] Router: no port forwards, UPnP off, reserved address for the NAS.
- [ ] Outside heartbeat monitor for the NAS (playbook F7) — guardian cannot
      report its own host or the home internet being down. Do not publish
      guardian's status port to satisfy one.
- [ ] `make reauth` drill once, to validate the F2 flow live (the carried-
      over OAuth token currently works; drill before you need it).
- [ ] Back up `deploy/.env` and the service-account file to a password
      manager.
- [ ] Retire the GCP VM (mind the unrelated project on it).
- [ ] Archive `bot/` (legacy source, reference only).

## Health signals (what "working" looks like)

- `make ps` — lavalink + pot-provider `(healthy)`, all eight `Up`.
- Guardian log quiet between probes; alerts channel silent except the
  weekly 💓. One `bot health failing (strike 1)` line right after a full
  `up` is a startup race, not a fault, if nothing follows it.
- `make logs s=token-minter` shows "minted and pushed" every ~5.5h.
- `j!status` and the bot's `/health` report the audio server's frame
  statistics. (Releases from the NAS hardening on no longer write an HTTP
  access log, so `GET /health` lines are gone from the bot log by design.)
