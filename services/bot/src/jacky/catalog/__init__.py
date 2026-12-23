"""The track catalog: every song the bot has looked for, and which video is it.

See store.py for what is kept and why it lives in a file beside the bot
rather than in Firestore.
"""

from jacky.catalog.store import Catalog, open_catalog, url_key

__all__ = ["Catalog", "open_catalog", "url_key"]
