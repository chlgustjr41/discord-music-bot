"""The words the catalog describes songs with.

A FIXED vocabulary, on purpose. Tags are written by one model (describing a
track) and read by another (reading a request); left to themselves they
would say "chill", "chilled", "laid-back" and "mellow" for the same thing
and never match. Both are held to these lists by their JSON schemas, so a
tag on a track and a tag in a request are the same string or they are not
the same thing.

Deliberately coarse: the fine shades of a request ("rainy Sunday morning
coffee") are carried by its free-text `vibe` and compared by embedding, not
by tags. Adding a word is safe; renaming or removing one orphans the tracks
already tagged with it.
"""

GENRES = (
    "pop", "k-pop", "j-pop", "c-pop", "rock", "indie", "alternative", "metal",
    "punk", "hip-hop", "r&b", "soul", "funk", "jazz", "blues", "classical",
    "electronic", "edm", "house", "techno", "lo-fi", "ambient", "folk",
    "country", "latin", "reggae", "afrobeats", "ballad", "dance", "disco",
    "city pop", "trot", "anime", "game soundtrack", "film soundtrack",
    "musical", "orchestral", "instrumental", "singer-songwriter", "acoustic",
    "gospel", "world", "children",
)

MOODS = (
    "upbeat", "energetic", "happy", "bright", "chill", "relaxing", "calm",
    "dreamy", "romantic", "sad", "melancholic", "nostalgic", "dark",
    "intense", "aggressive", "epic", "emotional", "sensual", "groovy",
    "playful", "cute", "empowering", "hopeful", "focus", "party", "workout",
    "sleep", "driving", "rainy day", "summer", "winter", "night",
)

# ISO 639-1 codes a song's language is recorded as; "" when it has no words
# or the language is not one of these.
LANGUAGES = ("en", "ko", "ja", "zh", "es", "fr", "de", "pt", "it", "")


def only(values: object, allowed: tuple[str, ...], limit: int) -> list[str]:
    """`values` reduced to the allowed words, in order, without repeats.
    Model output: anything else in it is dropped, never raised on."""
    out: list[str] = []
    for value in values if isinstance(values, list) else []:
        if isinstance(value, str):
            word = value.strip().lower()
            if word in allowed and word not in out and len(out) < limit:
                out.append(word)
    return out
