"""Appearance plugins in SolidCraft's format (`plugin.json` with `themes@0.1` theme files and `shaders@0.2` WGSL
background shaders plus their textures). Installed ones live in `<data>/plugins/<id>/` and are served at
`/user-plugins/<id>/`; built-in ones ship in `frontend/plugins/<id>/` and are served at `/plugins/<id>/`.

A plugin zip is untrusted: only the files its manifest names are unpacked, with safe relative paths and known
extensions, within size limits."""
import io
import json
import os
import re
import shutil
import zipfile
import zlib
from typing import Any, Dict, List, Optional

from backend.database import DATA_DIR as _DB_DATA_DIR, IDEAS_DIR

DATA_DIR = _DB_DATA_DIR or os.path.dirname(IDEAS_DIR)
PLUGINS_DIR = os.path.join(DATA_DIR, "plugins")
BUILTIN_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "frontend", "plugins")

MAX_ZIP_BYTES = 64 * 1024 * 1024
MAX_UNPACKED_BYTES = 256 * 1024 * 1024
MAX_FILE_BYTES = 64 * 1024 * 1024
MAX_FILES = 64
MAX_MANIFEST_BYTES = 256 * 1024
EXTENSIONS = {".json", ".wgsl", ".png", ".jpg", ".jpeg", ".webp"}
ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")
SUPPORTED = {"themes@0.1", "shaders@0.2", "shaders@0.1"}


class PluginError(Exception):
    pass


def _safe_rel(path: Any) -> str:
    """A manifest file path: relative, no `..`, no drive, a known extension."""
    if not isinstance(path, str) or not path or len(path) > 200:
        raise PluginError(f"bad file name {path!r}")
    p = path.replace("\\", "/")
    parts = p.split("/")
    if p.startswith("/") or re.match(r"^[A-Za-z]:", p) or any(x in ("", ".", "..") for x in parts):
        raise PluginError(f"file {path!r} must be a plain relative path")
    if os.path.splitext(p)[1].lower() not in EXTENSIONS:
        raise PluginError(f"file {path!r} has a type plugins may not contain")
    return p


def _entries(m: Dict[str, Any], key: str) -> List[Dict[str, Any]]:
    v = m.get(key) or []
    if not isinstance(v, list) or not all(isinstance(x, dict) for x in v):
        raise PluginError(f"`{key}` must be a list of objects")
    return v


def _number(v: Any, what: str) -> float:
    if isinstance(v, bool) or not isinstance(v, (int, float)) or v != v or v in (float("inf"), float("-inf")):
        raise PluginError(f"{what} must be a number")
    return float(v)


def _manifest_files(m: Dict[str, Any]) -> List[str]:
    files = []
    for s in _entries(m, "shaders"):
        files.append(_safe_rel(s.get("source")))
        files += [_safe_rel(t.get("file")) for t in _entries(s, "textures")]
    files += [_safe_rel(t.get("source")) for t in _entries(m, "themes")]
    if m.get("preview"):
        files.append(_safe_rel(m["preview"]))
    return list(dict.fromkeys(files))


def validate_manifest(m: Any) -> Dict[str, Any]:
    if not isinstance(m, dict):
        raise PluginError("plugin.json must be an object")
    pid = m.get("id")
    if not isinstance(pid, str) or not ID_RE.match(pid):
        raise PluginError("plugin id must be lowercase letters, digits, - or _")
    caps = m.get("capabilities") or []
    if not isinstance(caps, list) or not set(caps) & SUPPORTED:
        raise PluginError("SquirrelMap uses plugins with themes or background shaders (themes@0.1, shaders@0.2)")
    for key in ("name", "version", "description"):
        if m.get(key) is not None and (not isinstance(m[key], str) or len(m[key]) > 2000):
            raise PluginError(f"`{key}` must be text")
    for t in _entries(m, "themes"):
        if not isinstance(t.get("id"), str) or not ID_RE.match(t["id"]):
            raise PluginError("each theme needs an id of lowercase letters, digits, - or _")
    for s in _entries(m, "shaders"):
        if not isinstance(s.get("id"), str) or not ID_RE.match(s["id"]):
            raise PluginError("each shader needs an id of lowercase letters, digits, - or _")
        if s.get("name") is not None and (not isinstance(s["name"], str) or len(s["name"]) > 200):
            raise PluginError("a shader's name must be text")
        if len(_entries(s, "textures")) > 8:
            raise PluginError("a shader may have at most 8 textures")
        settings = _entries(s, "settings")
        if len(settings) > 4:
            raise PluginError("a shader may have at most 4 settings")
        for st in settings:
            if not isinstance(st.get("id"), str) or not re.match(r"^[a-z_][a-z0-9_]{0,31}$", st["id"]):
                raise PluginError("setting ids must be lowercase identifiers")
            lo, hi = _number(st.get("min", 0), "a setting's min"), _number(st.get("max", 1), "a setting's max")
            d = _number(st.get("default", lo), "a setting's default")
            if not lo <= d <= hi:
                raise PluginError("a setting's default must lie between its min and max")
            if st.get("name") is not None and (not isinstance(st["name"], str) or len(st["name"]) > 80):
                raise PluginError("a setting's name must be text")
        for t in _entries(s, "textures"):
            if not isinstance(t.get("name"), str) or not re.match(r"^[a-z_][a-z0-9_]{0,31}$", t["name"]):
                raise PluginError("texture names must be WGSL identifiers")
    if len(_manifest_files(m)) > MAX_FILES:
        raise PluginError(f"a plugin may have at most {MAX_FILES} files")
    return m


def install_zip(data: bytes) -> Dict[str, Any]:
    if len(data) > MAX_ZIP_BYTES:
        raise PluginError("the plugin zip is larger than 64 MB")
    try:
        z = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile:
        raise PluginError("not a zip file")
    names = [n for n in z.namelist() if not n.endswith("/")]
    manifests = [n for n in names if n.replace("\\", "/").split("/")[-1] == "plugin.json" and n.count("/") <= 1]
    if len(manifests) != 1:
        raise PluginError("the zip must contain exactly one plugin.json (at the top or in one folder)")
    prefix = manifests[0][: -len("plugin.json")]
    if z.getinfo(manifests[0]).file_size > MAX_MANIFEST_BYTES:
        raise PluginError("plugin.json is larger than 256 KB")
    try:
        manifest = validate_manifest(json.loads(z.read(manifests[0]).decode("utf-8")))
    except (ValueError, zipfile.BadZipFile, zlib.error) as e:
        raise PluginError(f"plugin.json cannot be read: {e}")
    files = _manifest_files(manifest)
    infos = {}
    total = 0
    for f in files:
        try:
            info = z.getinfo(prefix + f)
        except KeyError:
            raise PluginError(f"the zip has no {f}, which plugin.json names")
        if info.file_size > MAX_FILE_BYTES:
            raise PluginError(f"{f} is larger than 64 MB")
        total += info.file_size
        infos[f] = info
    if total > MAX_UNPACKED_BYTES:
        raise PluginError("the plugin unpacks to more than 256 MB")
    os.makedirs(PLUGINS_DIR, exist_ok=True)
    pid = manifest["id"]
    tmp = os.path.join(PLUGINS_DIR, f".{pid}.installing")
    shutil.rmtree(tmp, ignore_errors=True)
    os.makedirs(tmp)
    try:
        for f, info in infos.items():
            dest = os.path.join(tmp, *f.split("/"))
            if not os.path.realpath(dest).startswith(os.path.realpath(tmp) + os.sep):
                raise PluginError(f"{f} escapes the plugin folder")
            os.makedirs(os.path.dirname(dest), exist_ok=True)
            try:
                with z.open(info) as src, open(dest, "wb") as out:
                    shutil.copyfileobj(src, out)
            except (zipfile.BadZipFile, zlib.error, EOFError) as e:
                raise PluginError(f"{f} is damaged in the zip: {e}")
        with open(os.path.join(tmp, "plugin.json"), "w", encoding="utf-8") as out:
            json.dump(manifest, out, indent=2)
        final = os.path.join(PLUGINS_DIR, pid)
        shutil.rmtree(final, ignore_errors=True)
        os.replace(tmp, final)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    return describe(pid, PLUGINS_DIR, "/user-plugins", builtin=False)


def describe(pid: str, root: str, url: str, builtin: bool) -> Optional[Dict[str, Any]]:
    try:
        with open(os.path.join(root, pid, "plugin.json"), encoding="utf-8") as f:
            m = validate_manifest(json.load(f))
    except (OSError, ValueError, PluginError):
        return None
    return {**m, "base_url": f"{url}/{pid}/", "builtin": builtin}


def list_plugins() -> List[Dict[str, Any]]:
    out = []
    for root, url, builtin in ((BUILTIN_DIR, "/plugins", True), (PLUGINS_DIR, "/user-plugins", False)):
        if not os.path.isdir(root):
            continue
        for pid in sorted(os.listdir(root)):
            if ID_RE.match(pid):
                d = describe(pid, root, url, builtin)
                if d:
                    out = [p for p in out if p["id"] != pid] + [d]  # an installed one replaces a built-in
    return out


def remove(pid: str) -> bool:
    if not ID_RE.match(pid or ""):
        return False
    path = os.path.join(PLUGINS_DIR, pid)
    if not os.path.isdir(path):
        return False
    shutil.rmtree(path)
    return True
