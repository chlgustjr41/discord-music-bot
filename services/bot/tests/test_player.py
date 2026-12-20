"""PlayerService orchestration against all-fake dependencies."""

from jacky.audio.models import LoadResult
from tests.conftest import make_track


async def test_play_next_pops_queue_and_issues_play(service, guild_id, sid):
    await service.repo.add_to_queue(sid, {
        "title": "Song", "artist": "Artist", "url": "https://youtu.be/abc123",
        "thumbnail": "", "duration": 0, "requestedBy": "Jacob",
    })
    await service.play_next(guild_id)

    state = await service.repo.get_state(sid)
    assert state["queue"] == []
    assert state["isPlaying"] is True
    assert state["currentTrack"]["title"] == "Song"
    assert "startedAt" in state["currentTrack"]

    gid, payload = service.node.updates[-1]
    assert gid == guild_id
    assert payload["track"]["encoded"] == "ENC1"
    assert payload["volume"] == 80
    # Firestore-first ordering: music history logged before/with the play.
    assert service.repo.music_log


async def test_play_next_empty_queue_goes_idle(service, guild_id, sid):
    await service.play_next(guild_id)
    state = await service.repo.get_state(sid)
    assert state["isPlaying"] is False and state["currentTrack"] is None
    assert guild_id in service.idle_tasks
    assert service.node.updates == []


async def test_track_end_advances_and_respects_loop_track(service, guild_id, sid):
    current = {"title": "Song", "artist": "Artist", "url": "https://youtu.be/abc123",
               "thumbnail": "", "duration": 180, "requestedBy": "Jacob"}
    await service.repo.set_current_track(sid, current)
    await service.repo.update_state(sid, {"loopMode": "track"})

    await service.on_track_end(guild_id, "finished")
    # Loop=track: same track re-played, queue untouched.
    assert service.node.updates[-1][1]["track"]["encoded"] == "ENC1"
    assert (await service.repo.get_state(sid))["queue"] == []


async def test_track_end_loop_queue_requeues_current(service, guild_id, sid):
    current = {"title": "Song", "artist": "Artist", "url": "https://youtu.be/abc123",
               "thumbnail": "", "duration": 180, "requestedBy": "Jacob"}
    await service.repo.set_current_track(sid, current)
    await service.repo.update_state(sid, {"loopMode": "queue", "queue": []})

    await service.on_track_end(guild_id, "finished")
    state = await service.repo.get_state(sid)
    # Current went to the back of the queue, then play_next popped it again.
    assert state["currentTrack"]["title"] == "Song"


async def test_track_end_ignores_replaced_and_stopping(service, guild_id, sid):
    await service.repo.update_state(sid, {"queue": [{"title": "Next", "url": "u"}]})
    await service.on_track_end(guild_id, "replaced")
    assert service.node.updates == []

    service._stopping.add(guild_id)
    await service.on_track_end(guild_id, "finished")
    assert service.node.updates == []


async def test_repeated_resolve_failures_halt_and_preserve_queue(service, guild_id, sid):
    service.node.fail_loads = True
    tracks = [{"title": f"T{i}", "artist": "", "url": f"https://youtu.be/{i}",
               "thumbnail": "", "duration": 0, "requestedBy": ""} for i in range(5)]
    await service.repo.update_state(sid, {"queue": list(tracks)})

    await service.play_next(guild_id)

    state = await service.repo.get_state(sid)
    # Breaker at 3 failures: the third track went back to the front,
    # remaining queue intact, playback halted, user notified.
    assert state["isPlaying"] is False
    assert [t["title"] for t in state["queue"]] == ["T2", "T3", "T4"]
    assert any(m.get("error") for m in service.fake_notifier.sent)


async def test_teardown_requeues_current_and_clears_session(service, guild_id, sid):
    current = {"title": "Song", "url": "u", "startedAt": "2026-07-03T00:00:00+00:00"}
    await service.repo.set_current_track(sid, current)
    await service.repo.update_state(
        sid, {"voiceChannelId": "42", "queue": [{"title": "Next", "url": "u2"}]}
    )

    await service.teardown_session(guild_id, requeue_current=True)

    state = await service.repo.get_state(sid)
    assert state["currentTrack"] is None and state["voiceChannelId"] is None
    assert [t["title"] for t in state["queue"]] == ["Song", "Next"]
    assert "startedAt" not in state["queue"][0]
    assert service.bot.get_guild(guild_id).voice_client.disconnected


async def test_resume_track_estimates_position_from_started_at(service, guild_id):
    import datetime
    from datetime import timezone

    started = datetime.datetime.now(timezone.utc) - datetime.timedelta(seconds=30)
    td = {"title": "Song", "url": "https://youtu.be/abc123",
          "startedAt": started.isoformat()}
    ok = await service.resume_track(guild_id, td)
    assert ok
    _, payload = service.node.updates[-1]
    assert 29000 <= payload["position"] <= 35000


async def test_node_ready_not_resumed_reprimes_active_guilds(service, guild_id, sid):
    import asyncio

    await service.repo.set_current_track(sid, {
        "title": "Song", "url": "https://youtu.be/abc123",
        "startedAt": "2026-07-03T00:00:00+00:00",
    })
    await service.on_node_ready(resumed=False)
    await asyncio.sleep(0.05)  # let the per-guild re-prime task run
    # Voice re-sent + track re-issued on the fresh session.
    assert any("track" in p for _, p in service.node.updates)


async def test_node_ready_resumed_is_a_noop(service):
    await service.on_node_ready(resumed=True)
    assert service.node.updates == []


async def test_skip_stops_track_and_volume_clamps(service, guild_id, sid):
    await service.skip(guild_id)
    assert service.node.updates[-1][1] == {"track": {"encoded": None}}

    vol = await service.set_volume(guild_id, 250)
    assert vol == 100
    assert (await service.repo.get_state(sid))["volume"] == 100


async def test_cycle_loop_mode(service, guild_id, sid):
    assert await service.cycle_loop_mode(guild_id) == "track"
    assert await service.cycle_loop_mode(guild_id) == "queue"
    assert await service.cycle_loop_mode(guild_id) == "off"


async def test_recover_playback_reissues_at_cached_position(service, guild_id, sid):
    service.recovery_settle_delay = 0
    await service.repo.set_current_track(sid, {
        "title": "Song", "url": "https://youtu.be/abc123",
        "startedAt": "2026-07-05T00:00:00+00:00",
    })
    service.positions[guild_id] = {"position": 92000, "connected": True}

    await service.recover_playback(guild_id, "voice endpoint changed")

    _, payload = service.node.updates[-1]
    assert payload["track"]["encoded"] == "ENC1"
    assert payload["position"] == 92000  # cached position wins over startedAt estimate


async def test_recover_playback_debounces_and_skips_idle(service, guild_id, sid):
    service.recovery_settle_delay = 0
    # Idle guild: nothing to recover.
    await service.recover_playback(guild_id, "voice ws closed (4014)")
    assert service.node.updates == []

    await service.repo.set_current_track(sid, {"title": "Song", "url": "https://youtu.be/a"})
    service.positions[guild_id] = {"position": 1000}
    await service.recover_playback(guild_id, "flap 1")
    # The idle attempt above already consumed the debounce window.
    assert service.node.updates == []


async def test_voice_ws_closed_routes_to_recovery(service, guild_id, sid):
    service.recovery_settle_delay = 0
    await service.repo.set_current_track(sid, {"title": "Song", "url": "https://youtu.be/a"})
    service.positions[guild_id] = {"position": 5000}

    await service.on_voice_ws_closed(guild_id, {"code": 4014, "byRemote": True})

    assert service.node.updates  # play re-issued
    assert service.node.updates[-1][1]["position"] == 5000


WEDGED_QUEUE = [{"title": "Song", "artist": "", "url": "https://youtu.be/abc123",
                 "thumbnail": "", "duration": 0, "requestedBy": "Jacob"}]


async def test_reconciler_unwedges_isplaying_without_current_track(service, guild_id, sid):
    service.reconcile_interval = 0
    # The production wedge: isPlaying stuck true, no current track, full queue.
    await service.repo.update_state(sid, {
        "isPlaying": True, "currentTrack": None, "queue": list(WEDGED_QUEUE),
    })

    await service.on_player_update(guild_id, {"connected": True, "position": 0})

    state = await service.repo.get_state(sid)
    assert state["currentTrack"]["title"] == "Song"
    assert service.node.updates  # play issued
    assert service.playing[guild_id] is True


async def test_reconciler_leaves_healthy_and_stopped_states_alone(service, guild_id, sid):
    service.reconcile_interval = 0
    # Actively playing: belief flag short-circuits before any Firestore read.
    service.playing[guild_id] = True
    await service.on_player_update(guild_id, {"connected": True, "position": 5000})
    assert service.node.updates == []

    # Deliberately stopped (isPlaying False) with a queue: must NOT auto-start.
    service.playing[guild_id] = False
    await service.repo.update_state(sid, {
        "isPlaying": False, "currentTrack": None, "queue": list(WEDGED_QUEUE),
    })
    await service.on_player_update(guild_id, {"connected": True, "position": 0})
    assert service.node.updates == []


def test_listener_playing_signal_uses_bot_belief_not_voice_connected(service, guild_id):
    from jacky.state.listener import ServerDocListener

    listener = ServerDocListener(service.bot, service.repo, service, str(guild_id))
    # Idle in voice: connected playerUpdates exist but nothing is playing.
    service.positions[guild_id] = {"connected": True, "position": 0}
    assert listener._playing_now() is False
    service.playing[guild_id] = True
    assert listener._playing_now() is True


async def test_reset_session_rebuilds_voice_and_resumes_queue(service, guild_id, sid):
    service.recovery_settle_delay = 0
    guild = service.bot.get_guild(guild_id)
    old_voice = guild.voice_client
    guild.add_voice_channel(42, name="Lounge")
    await service.repo.update_state(sid, {
        "voiceChannelId": "42",
        "sessionCode": "ABC123",
        "currentTrack": {"title": "Interrupted", "url": "https://youtu.be/abc123",
                         "startedAt": "2026-07-06T00:00:00+00:00"},
        "queue": [{"title": "Next", "url": "https://youtu.be/next", "artist": "",
                   "thumbnail": "", "duration": 0, "requestedBy": ""}],
        "isPlaying": True,
    })

    ok = await service.reset_session(guild_id)

    assert ok
    assert old_voice.disconnected
    assert guild.voice_client is not None and guild.voice_client is not old_voice
    state = await service.repo.get_state(sid)
    # Interrupted track requeued at the front and popped first — its resolved
    # metadata (fake node title "Song") is now playing; "Next" still queued;
    # the web session survives (code intact).
    assert state["sessionCode"] == "ABC123"
    assert state["currentTrack"]["title"] == "Song"
    assert "startedAt" in state["currentTrack"]
    assert [t["title"] for t in state["queue"]] == ["Next"]
    assert service.node.updates  # play issued on the rebuilt player


async def test_reset_session_without_voice_channel_is_refused(service, guild_id, sid):
    await service.repo.update_state(sid, {"voiceChannelId": None})
    assert await service.reset_session(guild_id) is False
    assert service.node.updates == []


async def test_begin_session_sets_code_and_state(service, guild_id, sid):
    from types import SimpleNamespace

    guild = service.bot.get_guild(guild_id)
    voice_channel = SimpleNamespace(id=42, name="General")
    text_channel = SimpleNamespace(id=99)
    code = await service.begin_session(guild, voice_channel, text_channel)

    assert len(code) == 6
    state = await service.repo.get_state(sid)
    assert state["voiceChannelId"] == "42" and state["textChannelId"] == "99"
    assert state["sessionCode"] == code
    assert guild.me.nick == f"Jacky Music · {code}"


async def test_playlist_expansion_from_load_result():
    result = LoadResult.from_response({
        "loadType": "playlist",
        "data": {"info": {"name": "Mix"},
                 "tracks": [make_track(title=f"S{i}") for i in range(3)]},
    })
    assert [t["info"]["title"] for t in result.tracks] == ["S0", "S1", "S2"]


# ── a failed track gets one more try before the queue moves on ───────────

FAILED = {"title": "Song", "artist": "Artist", "url": "https://youtu.be/abc123",
          "thumbnail": "", "duration": 180, "requestedBy": "Jacob"}
NEXT = {"title": "Next", "artist": "Other", "url": "https://youtu.be/next456",
        "thumbnail": "", "duration": 200, "requestedBy": "Jacob"}


async def _playing(service, guild_id, sid, *, queue=()):
    """FAILED is playing, started the ordinary way, with `queue` behind it."""
    # The fake node answers every lookup with "Song" unless told otherwise.
    service.node.load_results[NEXT["url"]] = LoadResult(kind="track", tracks=[make_track(
        title="Next", url=NEXT["url"], encoded="ENC2", identifier="next456", author="Other",
    )])
    await service.repo.update_state(sid, {"queue": [dict(FAILED), *map(dict, queue)]})
    await service.play_next(guild_id)
    await service.on_track_start(guild_id, {"info": {"identifier": "abc123"}})


async def test_failed_track_is_retried_where_it_stopped(service, guild_id, sid):
    await _playing(service, guild_id, sid, queue=[NEXT])
    await service.on_player_update(guild_id, {"position": 140000, "connected": True})
    sent = len(service.node.updates)

    await service.on_track_exception(guild_id, {
        "type": "TrackExceptionEvent",
        "exception": {"message": "All clients failed", "severity": "suspicious"},
    })
    await service.on_track_end(guild_id, "loadFailed")

    assert len(service.node.updates) == sent + 1
    _, payload = service.node.updates[-1]
    assert payload["track"]["encoded"] == "ENC1"
    assert payload["position"] == 140000
    state = await service.repo.get_state(sid)
    # Same track, same play, and the queue has not moved.
    assert state["currentTrack"]["title"] == "Song"
    assert [t["title"] for t in state["queue"]] == ["Next"]
    assert state["isPlaying"] is True
    assert service.playing[guild_id] is True


async def test_second_failure_of_the_same_play_moves_on(service, guild_id, sid):
    await _playing(service, guild_id, sid, queue=[NEXT])
    await service.on_track_end(guild_id, "loadFailed")           # retried
    await service.on_track_start(guild_id, {"info": {"identifier": "abc123"}})
    await service.on_track_end(guild_id, "loadFailed")           # gives up

    state = await service.repo.get_state(sid)
    assert state["currentTrack"]["title"] == "Next"
    assert state["queue"] == []


async def test_permanent_failure_is_not_retried(service, guild_id, sid):
    await _playing(service, guild_id, sid, queue=[NEXT])
    sent = len(service.node.updates)

    await service.on_track_exception(guild_id, {
        "type": "TrackExceptionEvent",
        "exception": {"message": "This video is unavailable", "severity": "common"},
    })
    await service.on_track_end(guild_id, "loadFailed")

    # One play was sent, and it is the next track — not the dead one again.
    assert len(service.node.updates) == sent + 1
    assert service.node.updates[-1][1]["track"]["encoded"] == "ENC2"
    assert (await service.repo.get_state(sid))["currentTrack"]["title"] == "Next"


async def test_retry_never_uses_the_previous_tracks_position(service, guild_id, sid):
    # The previous track reported 200 s; the new one fails before it reports
    # anything, so it must be retried from where it was started: zero.
    await service.on_player_update(guild_id, {"position": 200000, "connected": True})
    await _playing(service, guild_id, sid)

    await service.on_track_end(guild_id, "loadFailed")

    assert service.node.updates[-1][1]["position"] == 0


async def test_failed_resume_is_retried_at_the_resume_position(service, guild_id, sid):
    # Restart or voice reconnect: the track is re-sent mid-song and fails at
    # once. The retry goes back to that position, not to the beginning.
    await service.repo.set_current_track(sid, {**FAILED, "startedAt": "2026-12-20T06:08:02+00:00"})
    await service.resume_track(guild_id, dict(FAILED), position_ms=122408)
    await service.on_track_start(guild_id, {"info": {"identifier": "abc123"}})

    await service.on_track_end(guild_id, "loadFailed")

    assert service.node.updates[-1][1]["position"] == 122408


async def test_each_play_gets_its_own_retry(service, guild_id, sid):
    await _playing(service, guild_id, sid, queue=[NEXT])
    await service.on_track_end(guild_id, "loadFailed")           # Song retried
    await service.on_track_start(guild_id, {"info": {"identifier": "abc123"}})
    await service.on_track_end(guild_id, "finished")             # Next starts
    await service.on_track_start(guild_id, {"info": {"identifier": "next456"}})
    sent = len(service.node.updates)

    await service.on_track_end(guild_id, "loadFailed")

    # Next is sent again, at its own position — Song's retry did not use it up.
    assert len(service.node.updates) == sent + 1
    assert service.node.updates[-1][1]["track"]["encoded"] == "ENC2"
    assert (await service.repo.get_state(sid))["currentTrack"]["title"] == "Next"


async def test_failed_track_that_cannot_be_found_again_moves_on(service, guild_id, sid):
    await _playing(service, guild_id, sid, queue=[NEXT])
    service.search_retry_delay = 0
    service.node.default_result = LoadResult(kind="empty")      # Song is gone

    await service.on_track_end(guild_id, "loadFailed")

    assert (await service.repo.get_state(sid))["currentTrack"]["title"] == "Next"


async def test_failure_after_stop_is_not_retried(service, guild_id, sid):
    await _playing(service, guild_id, sid)
    await service.repo.set_current_track(sid, None)             # stopped meanwhile
    sent = len(service.node.updates)

    await service.on_track_end(guild_id, "loadFailed")

    assert len(service.node.updates) == sent
