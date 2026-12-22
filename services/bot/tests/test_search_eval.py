"""The search test set (evals/): that it is well formed and scores rightly.
Offline — the run that asks a model is evals/search_eval.py itself."""

import json

import pytest

from evals import search_eval
from evals.search_eval import (
    _NoJitter,
    describe,
    evaluate,
    load_requests,
    load_songs,
    main,
    precision,
    report,
    score,
)
from jacky.catalog.vocabulary import GENRES, MOODS

SONGS, REQUESTS = load_songs(), load_requests()


def test_every_title_is_listed_once():
    titles = [s["title"] for s in SONGS]
    assert len(set(titles)) == len(titles) >= 100


@pytest.mark.parametrize("request_", REQUESTS, ids=lambda r: r["topic"])
def test_a_request_names_listed_songs_and_offered_words(request_):
    titles = {s["title"] for s in SONGS}
    should, should_not = set(request_["should"]), set(request_["shouldNot"])
    assert should and should_not and not should & should_not
    assert should | should_not <= titles
    assert set(request_["genres"]) <= set(GENRES) and set(request_["moods"]) <= set(MOODS)
    assert request_["vibe"]


def test_scoring_counts_the_first_few_only():
    request = {"should": ["a", "b"], "shouldNot": ["x", "y"]}
    assert score(["a", "x", "c", "b"], request, top=3)[:2] == (0.5, 1)
    assert score([], request) == (0.0, 0, 0.0)
    # More right answers than places: filling every place is full marks.
    assert score(["a"], request, top=1)[:2] == (1.0, 0)
    assert precision(["a", "x", "c", "b"], request) == (1 + 2 / 4) / 2


def test_embeddings_that_separate_the_songs_score_better():
    songs = [{"title": t, "artist": "A", "genres": [], "moods": []} for t in ("fits", "not")]
    request = {"topic": "t", "vibe": "v", "genres": [], "moods": [],
               "should": ["fits"], "shouldNot": ["not"]}
    asked = [[1.0, 0.0]]
    good = evaluate(songs, [[1.0, 0.0], [0.0, 1.0]], [request], asked)
    bad = evaluate(songs, [[0.0, 1.0], [1.0, 0.0]], [request], asked)
    assert (good, bad) == ([(1.0, 0, 1.0)], [(0.0, 1, 0.0)])
    text = report([request], bad, good)
    assert text.splitlines()[2].endswith("+") and "100%" in text.splitlines()[-1]
    assert _NoJitter().random() == 0.0
    # Sentences that point the right way outweigh tags that do not...
    tags, abouts = [[0.6, 0.8], [0.8, 0.6]], [[1.0, 0.0], [0.0, 1.0]]
    assert evaluate(songs, tags, [request], asked)[0][2] == 0.5            # second
    assert evaluate(songs, tags, [request], asked, abouts)[0][2] == 1.0    # first
    # ...and songs without any are judged by their tags.
    assert evaluate(songs, [[1.0, 0.0], [0.0, 1.0]], [request], asked, [[], []]) == good


async def test_what_the_model_said_is_asked_for_once(tmp_path, monkeypatch):
    monkeypatch.setattr(search_eval, "HERE", tmp_path)

    class Tagger:
        model, calls = "m", 0

        async def tag(self, tracks):
            Tagger.calls += 1
            return {i: {"about": "x", "genres": [], "moods": [], "year": 1}
                    for i in range(len(tracks))}

    first = await describe(Tagger(), SONGS[:30], fresh=False)
    assert Tagger.calls == 2 and first[0]["year"] == SONGS[0]["year"]
    assert await describe(Tagger(), SONGS[:30], fresh=False) == first
    assert Tagger.calls == 2
    assert json.loads(next((tmp_path / ".cache").iterdir()).read_text(encoding="utf-8")) == first


async def test_without_a_key_it_asks_for_one_and_calls_nothing(monkeypatch, capsys):
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    assert await main([]) == 2
    assert "OPENAI_API_KEY" in capsys.readouterr().out
