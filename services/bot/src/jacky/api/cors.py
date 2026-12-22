"""CORS for the routes the dashboard calls from a browser."""

from collections.abc import Collection

from aiohttp import web


def normalize_origins(origins: Collection[str]) -> frozenset[str]:
    return frozenset(o.rstrip("/") for o in origins if o)


def cors_headers(
    request: web.Request, allowed: frozenset[str]
) -> dict[str, str] | None:
    """CORS headers for an allowed dashboard origin, or None. The origin
    check is not what protects a route — any non-browser client can claim an
    origin — it is what stops some OTHER website's script from using a
    visitor's browser to reach it."""
    origin = request.headers.get("Origin", "")
    if origin not in allowed:
        return None
    return {"Access-Control-Allow-Origin": origin, "Vary": "Origin"}


def preflight(
    request: web.Request, allowed: frozenset[str], *, methods: str, headers: str
) -> web.Response:
    granted = cors_headers(request, allowed)
    if granted is None:
        return web.Response(status=403)
    return web.Response(status=204, headers={
        **granted,
        "Access-Control-Allow-Methods": methods,
        "Access-Control-Allow-Headers": headers,
        "Access-Control-Max-Age": "600",
    })
