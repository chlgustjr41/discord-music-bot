"""The catalog's background loop: one task, started with the bot.

Everything the catalog does that nobody is waiting for happens here, a
little at a time, so that none of it can be in the way of playback or of a
playlist being built. Each job is a coroutine that answers how long to wait
before it wants to run again; a job that raises is logged and tried again
later, and never takes the loop or another job down with it.
"""

import asyncio
import logging
from collections.abc import Awaitable, Callable

log = logging.getLogger("jacky.catalog.worker")

# How long after startup the first pass waits: the bot has voice sessions
# to rejoin first.
START_DELAY_S = 60
RETRY_AFTER_ERROR_S = 10 * 60

# A job: () -> seconds until it wants to run again.
Job = Callable[[], Awaitable[float]]


class CatalogWorker:
    def __init__(
        self, jobs: dict[str, Job], *,
        start_delay: float = START_DELAY_S,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
        clock: Callable[[], float] | None = None,
    ) -> None:
        self.jobs = dict(jobs)
        self.start_delay = start_delay
        self.sleep = sleep
        self.clock = clock or (lambda: asyncio.get_running_loop().time())
        self._task: asyncio.Task | None = None
        self._due: dict[str, float] = {}
        self._woken: asyncio.Event | None = None

    def start(self) -> None:
        if self._task is None and self.jobs:
            self._task = asyncio.get_running_loop().create_task(self.run())

    async def stop(self) -> None:
        task, self._task = self._task, None
        if task is not None:
            task.cancel()
            try:
                await task
            except (asyncio.CancelledError, Exception):  # noqa: BLE001
                pass

    async def run_due(self, due: dict[str, float]) -> float:
        """Run every job whose time has come; `due` (job -> when) is
        updated in place. Returns seconds until the next one is due."""
        now = self.clock()
        for name, job in self.jobs.items():
            if due.get(name, 0.0) > now:
                continue
            try:
                wait = float(await job())
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # noqa: BLE001 — contained per job
                log.warning("catalog job %s failed: %s", name, type(exc).__name__)
                wait = RETRY_AFTER_ERROR_S
            due[name] = self.clock() + max(1.0, wait)
        return max(1.0, min(due.values()) - self.clock())

    def wake(self, name: str) -> None:
        """Make job `name` due now and cut the current wait short: something
        it works from has just changed (a keyword was added on a dashboard).
        Call from the bot's event loop."""
        if name in self.jobs:
            self._due[name] = 0.0
            if self._woken is not None:
                self._woken.set()

    async def _wait(self, seconds: float) -> None:
        """Sleep, or until woken — whichever comes first."""
        self._woken.clear()
        try:
            await asyncio.wait_for(self._woken.wait(), timeout=seconds)
        except TimeoutError:
            pass

    async def run(self) -> None:
        self._woken = asyncio.Event()
        await self.sleep(self.start_delay)
        while True:
            await self._wait(await self.run_due(self._due))
