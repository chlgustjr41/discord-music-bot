"""Closed action vocabulary for voice commands, plus the validator.

This is the security boundary. The model's output is UNTRUSTED input: the
JSON schema constrains it at decode time, but that guarantee is re-checked
here regardless. A schema the model should obey is not the same as one it did.

There is deliberately no verb for deleting a playlist, history, or a session.
That is the guarantee — not a prompt instruction the model might ignore.
`clear_queue` is the only destructive action and empties only the queue.
"""

import re
from dataclasses import dataclass, replace

MAX_ACTIONS = 5
MAX_SKIP = 10
PLACEMENTS = ("now", "next", "end")
LOOP_MODES = ("off", "track", "queue")
# Where an AI-built playlist's songs come from. "web" is a curated web search
# on a topic; the two history sources are plain Firestore reads with no model
# call at all; "taste" is a web search steered by the server's play history.
PLAYLIST_SOURCES = ("web", "history_top", "history_recent", "taste")
_HISTORY_SOURCES = ("history_top", "history_recent")
DEFAULT_PLAYLIST_COUNT = 20
MAX_PLAYLIST_COUNT = 50
# A topic is a few spoken words. The cap bounds what one utterance can put
# into a prompt and into a Firestore document id derived from it.
MAX_TOPIC_CHARS = 80
# The recognized speech kept with a created playlist, as its record's first
# line. A voice clip is at most 15 seconds; this is far more than it can say.
MAX_PROMPT_CHARS = 300
# How hard a web search for a created playlist should work — chosen on the
# dashboard's Listen button. It sets how many searches the model may run and
# how strictly it must check each song against what was asked for (see
# EFFORT in api/playlist_curator.py). Nothing else reads it.
EFFORTS = ("quick", "balanced", "thorough")
DEFAULT_EFFORT = "balanced"


# Model tiers the dashboard's Listen button may ask a playlist search to be
# run with, cheapest first. Which model each tier IS lives in one table
# (LATEST_MODELS in api/playlist_curator.py); this is only the vocabulary.
MODEL_TIERS = ("luna", "terra", "sol", "astra")


def normalize_model(value: object) -> str:
    """A tier name, or "" — which means "whatever the bot is configured to
    use". Unknown values are "" rather than an error, like the language."""
    text = value.strip().lower() if isinstance(value, str) else ""
    return text if text in MODEL_TIERS else ""


def normalize_effort(value: object) -> str:
    """Any unknown or missing value becomes the default — a stale or mistyped
    setting must leave a working button, exactly as with the language."""
    text = value.strip().lower() if isinstance(value, str) else ""
    return text if text in EFFORTS else DEFAULT_EFFORT

_VERBS = (
    "play", "playlist", "skip", "pause", "resume",
    "volume", "shuffle", "clear_queue", "loop",
    # Read-and-announce, plus one client-side action. None of these removes
    # anything — the no-deletion-verb guarantee is unchanged. All four
    # inquiries post through the shared Announcer (spec:
    # 2026-08-14-voice-announce-unification-design) and are argument-free.
    "now_playing", "session_info", "queue_info", "status_info",
    "open_dashboard",
    # ADDITIVE, like everything above: it writes a NEW document under a name
    # nothing else holds (jacky/ai_playlist.py de-duplicates), and appends to
    # the queue. It can cost money, which is why enforce_intent gates it on
    # words the user actually said rather than on the model's say-so.
    "create_playlist",
)
_NEEDS_QUERY = ("play",)
_NEEDS_NAME = ("playlist",)


@dataclass(frozen=True)
class Action:
    action: str
    query: str = ""
    name: str = ""
    placement: str = "now"
    count: int = 1
    level: int | None = None
    delta: int | None = None
    mode: str = "off"
    # create_playlist only. `language` is not model output: enforce_intent
    # stamps it with the code the transcript was produced in, so the builder
    # searches in the language the user spoke.
    source: str = "web"
    language: str = "en"
    # What the user was heard to say, stamped by enforce_intent alongside the
    # language. Kept ONLY on create_playlist, and only so the playlist's
    # record can show it — the same transcript the command history stores.
    prompt: str = ""
    # create_playlist only: one of EFFORTS, stamped by the route from the
    # request (never model output).
    effort: str = DEFAULT_EFFORT
    # create_playlist only: one of MODEL_TIERS or "" (the bot's default),
    # stamped by the route from the request (never model output).
    model: str = ""


ACTION_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": ["actions"],
    "properties": {
        "actions": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": [
                    "action", "query", "name", "placement",
                    "count", "level", "delta", "mode", "source",
                ],
                "properties": {
                    "action": {"type": "string", "enum": list(_VERBS)},
                    "query": {"type": "string"},
                    "name": {"type": "string"},
                    "placement": {"type": "string", "enum": list(PLACEMENTS)},
                    "count": {"type": "integer"},
                    # Nullable so the model can express "no absolute level" /
                    # "no relative delta" — validate_actions reads which of the
                    # two is None to tell absolute volume from relative.
                    # Strict mode has no optional fields, so optionality must
                    # be a union with null.
                    "level": {"type": ["integer", "null"]},
                    "delta": {"type": ["integer", "null"]},
                    "mode": {"type": "string", "enum": list(LOOP_MODES)},
                    "source": {"type": "string", "enum": list(PLAYLIST_SOURCES)},
                },
            },
        }
    },
}


def _clamp(value, low: int, high: int, default: int) -> int:
    try:
        return max(low, min(high, int(value)))
    except (TypeError, ValueError):
        return default


def _playlist_count(value) -> int:
    """How many songs a created playlist holds.

    0 (or anything unusable) means "no number was said" and becomes the
    default — the schema has no optional fields, so the model reports the
    absence of a count as 0 rather than omitting it.
    """
    try:
        count = int(value)
    except (TypeError, ValueError):
        return DEFAULT_PLAYLIST_COUNT
    if count <= 0:
        return DEFAULT_PLAYLIST_COUNT
    return min(MAX_PLAYLIST_COUNT, count)


def validate_actions(raw) -> list[Action]:
    """Drop anything not in the vocabulary; clamp every number. Never raises."""
    if not isinstance(raw, list):
        return []
    out: list[Action] = []
    creating = False
    for entry in raw:
        if not isinstance(entry, dict):
            continue
        verb = entry.get("action")
        if verb not in _VERBS:
            continue
        query = str(entry.get("query") or "").strip()
        name = str(entry.get("name") or "").strip()
        if verb in _NEEDS_QUERY and not query:
            continue
        if verb in _NEEDS_NAME and not name:
            continue
        if verb == "create_playlist":
            # ONE per utterance: each can cost a paid search, and a model
            # that repeats itself must not multiply the bill.
            if creating:
                continue
            source = entry.get("source")
            source = source if source in PLAYLIST_SOURCES else "web"
            query = query[:MAX_TOPIC_CHARS].strip()
            # A web search needs something to search for. The history and
            # taste sources read the server's own plays, so no topic is fine.
            if source == "web" and not query:
                continue
            creating = True
            out.append(Action(
                action=verb,
                query=query,
                count=_playlist_count(entry.get("count")),
                source=source,
            ))
            if len(out) == MAX_ACTIONS:
                break
            continue
        placement = entry.get("placement")
        mode = entry.get("mode")
        level = entry.get("level")
        delta = entry.get("delta")
        out.append(Action(
            action=verb,
            query=query,
            name=name,
            placement=placement if placement in PLACEMENTS else "now",
            count=_clamp(entry.get("count", 1), 1, MAX_SKIP, 1),
            level=None if level is None else _clamp(level, 0, 100, 80),
            delta=None if delta is None else _clamp(delta, -100, 100, 0),
            mode=mode if mode in LOOP_MODES else "off",
        ))
        if len(out) == MAX_ACTIONS:
            break
    return out


# Whole words only: "displayed" contains "play" but is not the verb, and
# "playlists" is not "playlist". Tokenizing beats a substring test or a
# hand-written \b regex per word, and it treats punctuation the same way the
# grammar's normalizer does.
#
# Unicode-aware (\w, not [a-z0-9]) so an accented word stays ONE token. With
# an ASCII class the Spanish "ponés" splits into "pon" + "s" and the verb
# "pon" matches a word that is not it — the same substring bug "displayed"
# already guards against, one alphabet over.
_WORD = re.compile(r"\w+")

# Play verbs per language, for the placement rule below. The Voice key offers
# these seven (see transcribe.LANGUAGES) and the route passes the same
# normalized code it sent to the transcriber.
#
# NOTE the imperative/infinitive pairs: speech is usually the imperative
# ("spiele"), but transcribers emit the infinitive often enough to be worth
# listing, and an extra verb only costs a missed downgrade on a phrasing that
# already contains a play verb.
_PLAY_VERBS = {
    "en": ("play",),
    "ko": ("재생", "틀어", "플레이"),
    "ja": ("再生", "かけて", "プレイ"),
    "es": ("reproduce", "reproducir", "pon", "toca"),
    "fr": ("joue", "jouer", "lance", "mets"),
    "de": ("spiel", "spiele", "spielen", "abspielen"),
    "zh": ("播放", "放"),
}

# Korean, Japanese and Chinese are not written with spaces around the verb
# stem — "재생해줘" is one token and "재생" is a prefix of it — so whole-word
# matching cannot work and these are matched as substrings. Latin-script
# languages keep whole-word matching, which is what makes "displayed" and
# "ponés" not count.
#
# The tradeoff is asymmetric per script: a substring FALSE POSITIVE (zh "放"
# also appears in 放松 "relax") costs an interrupt the user did not ask for,
# while a false negative costs only an append. "放" is kept because 放音乐 is
# how the command is ordinarily spoken; if that proves too loose in practice
# the fix is to drop the bare character, not to widen the others.
_SUBSTRING_LANGUAGES = frozenset({"ko", "ja", "zh"})


# Verbs that REPLACE what is currently playing when placement is "now".
# `playlist` belongs here as much as `play` does: VoiceIntentDispatcher's
# _playlist_action calls skip() when placement is "now" and something is
# playing, so it interrupts just as hard. The rule this module enforces is
# about interruption, not about which verb happens to carry it.
_INTERRUPTING = ("play", "playlist")


def _said_play(transcript: str, language: str) -> bool:
    """Did the user actually utter a play verb, in the language they set?"""
    verbs = _PLAY_VERBS.get(language)
    if verbs is None:
        # An unlisted language degrades to "assume they did", NOT to "no verb
        # exists". The latter would make the downgrade unconditional and leave
        # that language able only to append — silently, since the key still
        # reports success. That is exactly the failure this table exists to
        # remove, so the degradation must not reintroduce it for the next
        # language added to the dropdown before it is added here.
        return True
    lowered = transcript.lower()
    if language in _SUBSTRING_LANGUAGES:
        return any(verb in lowered for verb in verbs)
    return bool(set(_WORD.findall(lowered)) & set(verbs))


# Words that ASK for a new playlist, and words that NAME the thing asked for,
# per language. create_playlist survives enforce_intent only when the
# transcript holds one of each: the model classifies, but structure decides
# whether a request that can spend money and queue twenty tracks was made.
#
# "recommend"/"추천" are here because that is how the request is ordinarily
# phrased ("케이팝 플레이리스트 추천해줘"); on their own they do nothing — a
# playlist word is still required, and the model must still have chosen the
# verb.
_CREATE_WORDS = {
    "en": ("create", "make", "new", "generate", "build", "recommend"),
    "ko": ("만들", "생성", "새로운", "새 ", "추천", "짜줘", "짜 줘"),
    "ja": ("作って", "作成", "つくって", "新しい", "おすすめ"),
    "es": ("crea", "crear", "haz", "hacer", "genera", "nueva", "nuevo", "recomienda"),
    "fr": ("crée", "cree", "créer", "creer", "fais", "génère", "nouvelle",
           "nouveau", "recommande"),
    "de": ("erstelle", "erstellen", "mach", "mache", "neue", "neuen", "neu",
           "empfiehl"),
    "zh": ("创建", "創建", "新建", "建立", "生成", "做一个", "做一個", "推荐", "推薦"),
}
# "playlist" is listed for every language: it is a loanword people say as-is,
# and transcribers routinely keep it in Latin script inside a foreign
# sentence.
_PLAYLIST_WORDS = {
    "en": ("playlist", "mix"),
    "ko": ("플레이리스트", "재생목록", "재생 목록", "플리", "리스트", "playlist"),
    "ja": ("プレイリスト", "再生リスト", "playlist"),
    "es": ("playlist", "lista"),
    "fr": ("playlist", "liste"),
    "de": ("playlist", "wiedergabeliste", "liste"),
    "zh": ("播放列表", "播放清单", "播放清單", "歌单", "歌單", "playlist"),
}


def _said_any(transcript: str, language: str, table: dict) -> bool:
    """Same matching rule as _said_play: whole words for Latin scripts,
    substrings for the languages written without spaces — and an unlisted
    language degrades to "assume they did" for the reason given there."""
    words = table.get(language)
    if words is None:
        return True
    lowered = transcript.lower()
    if language in _SUBSTRING_LANGUAGES:
        return any(word in lowered for word in words)
    return bool(set(_WORD.findall(lowered)) & set(words))


def said_create_playlist(transcript: str, language: str) -> bool:
    """Did the user ask, in words, for a new playlist to be made?"""
    return (
        _said_any(transcript, language, _CREATE_WORDS)
        and _said_any(transcript, language, _PLAYLIST_WORDS)
    )


def enforce_intent(
    actions: list[Action], transcript: str, language: str = "en"
) -> list[Action]:
    """A second, purely structural pass, applied AFTER validate_actions.

    Two guarantees that do not depend on the model having cooperated:

    - an INTERRUPTING action (`play` or `playlist`) with placement "now" is
      downgraded to "end" unless the transcript actually contains a play verb
      IN `language`. The currently playing track is only overridden by an
      explicit play verb (or by a skip, which this function does not touch);
    - a `play` action becomes a `playlist` action when the transcript
      contains "playlist" — a saved playlist must never reach a YouTube
      search.

    The downgrade runs first, so the conversion carries the enforced
    placement rather than reinstating the one the model asked for.

    The playlist rule stays English-only on purpose: it keys off the word the
    grammar's own playlist table keys off, and mistaking a foreign word for
    "playlist" would route a real search to a playlist lookup that then finds
    nothing. The placement rule is the one with a silent failure mode.

    And a third, for `create_playlist`:

    - it is DROPPED unless the transcript contains both a create word and a
      playlist word in `language` (said_create_playlist). It is the one verb
      that spends money, so it is never taken on the model's word alone;
    - when one survives, every `play`/`playlist` action beside it is dropped.
      The created playlist is queued by the builder when it is ready, and a
      sibling action could only be the model restating "…and play it" as a
      search for, or a lookup of, a playlist that does not exist yet;
    - it is stamped with `language`, which the builder searches in.
    """
    said_play = _said_play(transcript, language)
    said_playlist = "playlist" in set(_WORD.findall(transcript.lower()))
    may_create = said_create_playlist(transcript, language)
    creating = may_create and any(a.action == "create_playlist" for a in actions)

    out: list[Action] = []
    for action in actions:
        if action.action == "create_playlist":
            if may_create:
                out.append(replace(
                    action, language=language,
                    prompt=" ".join(transcript.split())[:MAX_PROMPT_CHARS],
                ))
            continue
        if creating and action.action in _INTERRUPTING:
            continue
        if action.action not in _INTERRUPTING:
            out.append(action)
            continue
        placement = action.placement
        if placement == "now" and not said_play:
            placement = "end"
        if action.action == "play" and said_playlist:
            out.append(Action(
                "playlist", name=action.query, placement=placement,
            ))
        else:
            out.append(replace(action, placement=placement))
    return out
