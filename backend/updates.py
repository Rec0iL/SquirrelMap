"""Tells the user when a newer SquirrelMap release is on GitHub. Only notifies; installing stays manual.

The check runs at most once a day (the answer is cached in the data folder) and can be turned off.
"""
import json
import os
import re
import time
from typing import Any, Dict, Optional

import httpx

from backend import plugins

RELEASES_API = "https://api.github.com/repos/Rec0iL/SquirrelMap/releases/latest"
RELEASES_PAGE = "https://github.com/Rec0iL/SquirrelMap/releases"
CHECK_EVERY = 24 * 3600


def _paths():
    return os.path.join(plugins.DATA_DIR, "update-check.json"), os.path.join(plugins.DATA_DIR, "no-update-check")


def current_version() -> Optional[str]:
    """Electron passes its version; a run from the source folder reads package.json."""
    v = os.environ.get("SQUIRRELMAP_VERSION")
    if v:
        return v
    try:
        with open(os.path.join(os.path.dirname(__file__), "..", "package.json"), encoding="utf-8") as f:
            return json.load(f).get("version")
    except (OSError, ValueError):
        return None


def parse(v: Optional[str]):
    """'v1.2.10' -> (1, 2, 10); None for anything that isn't a plain release number."""
    m = re.fullmatch(r"v?(\d+)\.(\d+)(?:\.(\d+))?", (v or "").strip())
    return tuple(int(x or 0) for x in m.groups()) if m else None


def is_newer(latest: Optional[str], current: Optional[str]) -> bool:
    a, b = parse(latest), parse(current)
    return bool(a and b and a > b)


def enabled() -> bool:
    return not os.path.exists(_paths()[1])


def set_enabled(on: bool) -> None:
    flag = _paths()[1]
    if on:
        if os.path.exists(flag):
            os.remove(flag)
    else:
        os.makedirs(os.path.dirname(flag), exist_ok=True)
        open(flag, "w").close()


async def status(force: bool = False) -> Dict[str, Any]:
    current = current_version()
    out: Dict[str, Any] = {"current": current, "enabled": enabled(), "latest": None, "url": RELEASES_PAGE, "newer": False}
    if not out["enabled"] or not current:
        return out
    cache_file = _paths()[0]
    cache: Dict[str, Any] = {}
    try:
        with open(cache_file, encoding="utf-8") as f:
            cache = json.load(f)
    except (OSError, ValueError):
        pass
    if force or time.time() - cache.get("checked_at", 0) > CHECK_EVERY:
        try:
            async with httpx.AsyncClient(timeout=6.0) as client:
                r = await client.get(RELEASES_API, headers={"Accept": "application/vnd.github+json", "User-Agent": "SquirrelMap"})
            if r.status_code == 200:
                data = r.json()
                cache = {"checked_at": time.time(), "latest": data.get("tag_name"), "url": data.get("html_url") or RELEASES_PAGE}
            else:  # rate limited or no release yet: try again tomorrow
                cache = {**cache, "checked_at": time.time()}
            os.makedirs(os.path.dirname(cache_file), exist_ok=True)
            with open(cache_file, "w", encoding="utf-8") as f:
                json.dump(cache, f)
        except (httpx.HTTPError, OSError, ValueError):
            pass  # offline: say nothing, ask again next start
    latest = cache.get("latest")
    url = cache.get("url") or RELEASES_PAGE
    out.update(latest=latest, newer=is_newer(latest, current),
               url=url if str(url).startswith("https://github.com/Rec0iL/SquirrelMap/") else RELEASES_PAGE)
    return out
