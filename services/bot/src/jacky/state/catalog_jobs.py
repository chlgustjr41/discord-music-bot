"""'Run now' for the catalog's jobs, on the session dashboard.

The jobs run on their own schedule (catalog/worker.py). A dashboard may ask
for one of them to run once, now:

REQUEST, dashboard -> bot. A document servers/{guild}/catalogRuns/{job}. A
  document of its own rather than a field of the server document, because
  that one is only listened to while the bot is in a voice session, and
  growing the catalog needs none. The bot deletes it as soon as it is read.

STATE, bot -> dashboard. catalogStatus/jobs: for each job, whether this bot
  has it, and how the last requested run went. The same for every server,
  like the catalog itself, so it says nothing about who asked.

Whoever has a session code can press these buttons, so what a press can
cause is bounded here: a job this bot has, once at a time, and not again
until COOLDOWN_S after it finished. The one job that costs a web search
also stays within the operator's daily number (Grower.keywords_now).
"""

import asyncio
import logging
import re
import time
from collections.abc import Awaitable, Callable
from typing import Any

from jacky.catalog.grow import NotDone

log = logging.getLogger("jacky.catalog.jobs")

JOBS = ("grow-playlists", "grow-keywords", "find-links", "describe")
COOLDOWN_S = 5 * 60
# A request made while the bot was away is dropped, not run when it is back.
STALE_S = 10 * 60
_PATH = re.compile(r"servers/([0-9]{15,22})/catalogRuns/([a-z-]{1,40})")

# Runs a job once and answers with a line for the dashboard. Raises NotDone
# with the reason when the work was not done.
Run = Callable[[], Awaitable[str]]


class JobRuns:
    def __init__(
        self, repo: Any, worker: Any, runs: dict[str, Run], *,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self.repo, self.worker, self.runs, self.clock = repo, worker, runs, clock
        self.jobs = {
            name: {"available": name in runs, "state": "idle", "text": "",
                   "at": 0.0, "readyAt": 0.0}
            for name in JOBS
        }

    async def publish(self) -> None:
        """Best effort: a run is not undone because it could not be shown."""
        try:
            await self.repo.set_catalog_jobs(
                {"jobs": {name: dict(job) for name, job in self.jobs.items()}}
            )
        except Exception as exc:  # noqa: BLE001
            log.warning("catalog job status not written (%s)", type(exc).__name__)

    async def request(self, name: str) -> bool:
        """Queue one run of `name`. False when it is not to be run: not a job
        of this bot, already queued or running, or run too recently."""
        job = self.jobs.get(name)
        if job is None or not job["available"]:
            return False
        if job["state"] in ("queued", "running") or self.clock() < job["readyAt"]:
            return False
        job.update(state="queued", text="", at=self.clock())
        self.worker.once(lambda: self._run(name))
        await self.publish()
        return True

    async def _run(self, name: str) -> None:
        job = self.jobs[name]
        job.update(state="running", at=self.clock())
        await self.publish()
        log.info("catalog job %s: running once, on request", name)
        try:
            state, text = "done", await self.runs[name]()
        except NotDone as exc:
            state, text = "failed", str(exc)
        except Exception as exc:  # noqa: BLE001 — said on the dashboard, not raised
            log.warning("catalog job %s failed on request: %s", name, type(exc).__name__)
            state, text = "failed", "Something went wrong. Try again later."
        now = self.clock()
        job.update(state=state, text=text, at=now, readyAt=now + COOLDOWN_S)
        await self.publish()
        # The dashboards show what came of it, and new chart entries are
        # looked up. No other job is woken: after a keyword search, that
        # would go straight on to pay for the next one.
        if name == "grow-playlists":
            self.worker.wake(name)
        self.worker.wake("publish-status")
        self.worker.wake("publish-tracks")


class CatalogRunWatcher:
    def __init__(self, bot: Any, repo: Any, jobs: JobRuns) -> None:
        self.bot, self.repo, self.jobs = bot, repo, jobs
        self._unsubscribe = None
        self._tasks: set[asyncio.Task] = set()      # held until they are done

    def _spawn(self, work) -> None:
        task = asyncio.get_running_loop().create_task(work)
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    def start(self) -> None:
        # Shown before anything is pressed: which jobs this bot has. It also
        # clears a "running" left by a bot that stopped halfway.
        self._spawn(self.jobs.publish())
        self._unsubscribe = (
            self.repo.db.collection_group("catalogRuns").on_snapshot(self._on_snapshot)
        )

    def stop(self) -> None:
        if self._unsubscribe:
            self._unsubscribe.unsubscribe()
            self._unsubscribe = None

    def _on_snapshot(self, snapshot, changes, read_time) -> None:
        """On an SDK thread. The documents are written by web clients: only
        their path and the time Firestore stamped on them are looked at."""
        for change in changes:
            try:
                if change.type.name == "REMOVED":
                    continue
                match = _PATH.fullmatch(change.document.reference.path)
                asked_at = change.document.update_time.timestamp()
            except Exception:  # noqa: BLE001 — one document must not stop the rest
                continue
            if match is not None:
                self.bot.loop.call_soon_threadsafe(
                    self._accept, match[1], match[2], asked_at
                )

    def _accept(self, server_id: str, name: str, asked_at: float) -> None:
        self._spawn(self.handle(server_id, name, asked_at))

    async def handle(self, server_id: str, name: str, asked_at: float) -> None:
        try:
            await self.repo.delete_catalog_run(server_id, name)
        except Exception as exc:  # noqa: BLE001 — it goes stale by itself
            log.warning("catalog run request not cleared (%s)", type(exc).__name__)
        if self.jobs.clock() - asked_at > STALE_S:
            return
        if self.bot.get_guild(int(server_id)) is None:
            return
        await self.jobs.request(name)
