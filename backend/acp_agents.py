"""Finding the coding agents the user has installed that speak the Agent Client Protocol, and the agent
settings SquirrelMap keeps for them. Ported from SolidCraft's agent_chat/discover.rs and agents.rs."""
import asyncio
import glob
import json
import os
import re
import shlex
import sys
import threading
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Tuple

from backend.database import DATA_DIR as _DB_DATA_DIR, IDEAS_DIR

DATA_DIR = _DB_DATA_DIR or os.path.dirname(IDEAS_DIR)
SETTINGS_PATH = os.path.join(DATA_DIR, "agent_settings.json")
# The agents' working folder: empty, so they reach the mindmap through SquirrelMap's tools, not by browsing files
WORK_DIR = os.path.join(DATA_DIR, ".agent_work")
WINDOWS = os.name == "nt"

PROBE_LIMIT = 3.0
PROBLEM_CHARS = 300
INSTRUCTIONS_LIMIT = 4000
MAX_ALWAYS_ALLOW = 500
PERMISSION_MODES = ("ask", "edits", "all")


@dataclass(frozen=True)
class Known:
    id: str
    name: str
    programs: Tuple[str, ...]
    args: Tuple[str, ...]
    install: str
    credentials: Optional[str] = None           # under home
    config_dir_var: Optional[Tuple[str, str]] = None  # (VAR, file in that folder)
    key_vars: Tuple[str, ...] = ()
    retired: bool = False
    reports_version: bool = True


# The agents shown in the picker, in this order. The first one found is the default.
KNOWN: Tuple[Known, ...] = (
    Known("claude", "Claude Code", ("claude-agent-acp", "claude-code-acp"), (),
          "npm install -g @agentclientprotocol/claude-agent-acp", ".claude/.credentials.json",
          ("CLAUDE_CONFIG_DIR", ".credentials.json"), ("ANTHROPIC_API_KEY",)),
    Known("codex", "Codex", ("codex-acp",), (), "npm install -g @agentclientprotocol/codex-acp",
          ".codex/auth.json", ("CODEX_HOME", "auth.json"), ("OPENAI_API_KEY", "CODEX_API_KEY")),
    # Google's `agy` CLI has no ACP mode; its ACP server is a separate download listed in the ACP registry.
    Known("antigravity", "Google Antigravity", ("agy_acp_server.par", "agy_acp_server"), (),
          "download the Antigravity ACP server for your system (see agentclientprotocol.com/registry), unzip it and put agy_acp_server.par on your PATH",
          ".gemini/antigravity-acp/acp_token.json", None, ("GEMINI_API_KEY",), reports_version=False),
    # Retired by Google in favour of Antigravity: found if installed, never suggested.
    Known("gemini", "Gemini CLI", ("gemini",), ("--acp",), "npm install -g @google/gemini-cli",
          ".gemini/oauth_creds.json", None, ("GEMINI_API_KEY", "GOOGLE_API_KEY"), retired=True),
    Known("opencode", "OpenCode", ("opencode",), ("acp",), "npm install -g opencode-ai",
          ".local/share/opencode/auth.json"),
    Known("grok", "XAI Grok", ("grok",), ("agent", "stdio"),
          "see https://docs.x.ai/build/overview (Grok Build installer); then run grok login", ".grok/auth.json",
          None, ("XAI_API_KEY",)),
    Known("copilot", "GitHub Copilot CLI", ("copilot",), ("--acp",), "npm install -g @github/copilot",
          None, None, ("GH_TOKEN", "GITHUB_TOKEN")),
    Known("qwen", "Qwen Code", ("qwen",), ("--acp",), "npm install -g @qwen-code/qwen-code",
          ".qwen/oauth_creds.json", None, ("DASHSCOPE_API_KEY",)),
    Known("goose", "goose", ("goose",), ("acp",), "see block.github.io/goose (installer script or Homebrew)"),
    Known("vibe", "Mistral Vibe", ("vibe-acp",), (), "uv tool install mistral-vibe", None, None, ("MISTRAL_API_KEY",)),
)
KNOWN_BY_ID = {k.id: k for k in KNOWN}


def _home() -> Optional[str]:
    h = os.environ.get("USERPROFILE" if WINDOWS else "HOME")
    return h if h and os.path.isabs(h) else None


def search_dirs(env: Optional[Dict[str, str]] = None, windows: bool = WINDOWS) -> List[str]:
    """PATH, then where npm, Homebrew, nvm, Volta, bun and others put commands: a desktop launcher can
    start SquirrelMap with a PATH that lacks them, and an npm agent's shim then can't find `node`."""
    env = os.environ if env is None else env
    dirs = [d for d in env.get("PATH", "").split(os.pathsep) if d]
    prefix = env.get("NPM_CONFIG_PREFIX")
    if prefix:
        dirs.append(prefix if windows else os.path.join(prefix, "bin"))
    home = env.get("USERPROFILE" if windows else "HOME")
    if home and os.path.isabs(home):
        for d in (".local/bin", ".npm-global/bin", ".npm-packages/bin", ".volta/bin", ".bun/bin", ".cargo/bin",
                  ".grok/bin", ".opencode/bin", "bin"):
            dirs.append(os.path.join(home, d))
        nvm = sorted(glob.glob(os.path.join(home, ".nvm/versions/node/*/bin")))[:64]
        dirs.extend(reversed(nvm))  # newest Node first
    if windows:
        if env.get("APPDATA"):
            dirs.append(os.path.join(env["APPDATA"], "npm"))
        for pf in ("ProgramFiles", "ProgramFiles(x86)"):
            if env.get(pf):
                dirs.append(os.path.join(env[pf], "nodejs"))
        if env.get("NVM_SYMLINK"):
            dirs.append(env["NVM_SYMLINK"])
    else:
        dirs += ["/opt/homebrew/bin", "/usr/local/bin", "/home/linuxbrew/.linuxbrew/bin", "/usr/bin"]
    seen, out = set(), []
    for d in dirs:
        if os.path.isabs(d) and d not in seen:
            seen.add(d)
            out.append(d)
    return out


def names_for(program: str, windows: bool = WINDOWS) -> List[str]:
    # On Windows only names it can run: npm puts a Unix shell script with the bare name next to the .cmd shim
    return [program + e for e in (".exe", ".cmd", ".bat")] if windows else [program]


def find_in(program: str, dirs: List[str], windows: bool = WINDOWS) -> Optional[str]:
    for d in dirs:
        for n in names_for(program, windows):
            p = os.path.join(d, n)
            if os.path.isfile(p) and (windows or os.access(p, os.X_OK)):
                return p
    return None


def runnable_sibling(program: str) -> Optional[str]:
    """A Windows command saved without an extension: the .exe/.cmd/.bat beside it, if there is one."""
    if os.path.splitext(program)[1]:
        return None
    return next((p for p in (program + e for e in (".exe", ".cmd", ".bat")) if os.path.isfile(p)), None)


def command_for(argv: List[str]) -> Tuple[List[str], Dict[str, str]]:
    """The argv to start and the environment to start it with: the discovery search path as PATH."""
    from backend.whisper_service import _get_clean_subprocess_env
    argv = list(argv)
    if WINDOWS and argv:
        argv[0] = runnable_sibling(argv[0]) or argv[0]
        if os.path.splitext(argv[0])[1].lower() in (".cmd", ".bat"):
            argv = ["cmd", "/C", *argv]
    env = _get_clean_subprocess_env()
    env["PATH"] = os.pathsep.join(search_dirs())
    return argv, env


def split_command(line: str) -> List[str]:
    """A command line split into program and arguments, quotes respected. No shell runs it."""
    try:
        return shlex.split(line, posix=not WINDOWS)
    except ValueError:
        return line.split()


def login_of(k: Known, home: Optional[str] = None, env: Optional[Dict[str, str]] = None) -> str:
    """login_found / key / signed_out / unknown. The file is only checked for existence, never read."""
    env = os.environ if env is None else env
    home = _home() if home is None else home
    if k.id == "claude" and sys.platform == "darwin":
        return "unknown"  # macOS keeps Claude's login in the keychain
    path = None
    if k.config_dir_var and env.get(k.config_dir_var[0]):
        path = os.path.join(env[k.config_dir_var[0]], k.config_dir_var[1])
    elif k.credentials and home:
        path = os.path.join(home, k.credentials)
    if path and os.path.isfile(path):
        return "login_found"
    if any(env.get(v) for v in k.key_vars):
        return "key"
    return "signed_out" if path else "unknown"


def version_of(line: str) -> str:
    """The first word starting with a digit: `@agentclientprotocol/codex-acp 2.2.2` → `2.2.2`."""
    m = re.search(r"(?:^|\s|v)(\d[\w.\-+]*)", line)
    return m.group(1).rstrip(".,;") if m else line.strip()[:40]


_probe_cache: Dict[str, Tuple[Optional[str], Optional[str]]] = {}


async def probe(program: str) -> Tuple[Optional[str], Optional[str]]:
    """(version, problem) from `program --version`. Running out of time says nothing either way."""
    if program in _probe_cache:
        return _probe_cache[program]
    argv, env = command_for([program, "--version"])
    try:
        proc = await asyncio.create_subprocess_exec(*argv, env=env, stdin=asyncio.subprocess.DEVNULL,
                                                    stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
    except OSError as e:
        result = (None, str(e)[:PROBLEM_CHARS])
        _probe_cache[program] = result
        return result
    try:
        out, err = await asyncio.wait_for(proc.communicate(), PROBE_LIMIT)
    except asyncio.TimeoutError:
        proc.kill()
        await proc.wait()
        return None, None  # not cached: a slow machine may answer next time
    line = next((l.strip() for l in out.decode("utf-8", "replace").splitlines() if l.strip()), None)
    if line:
        result = (version_of(line), None)
    elif proc.returncode == 0:
        result = (None, None)
    else:
        reason = next((l.strip() for l in err.decode("utf-8", "replace").splitlines() if l.strip()), f"exit code {proc.returncode}")
        result = (None, reason[:PROBLEM_CHARS])
    _probe_cache[program] = result
    return result


# ---------------------------------------------------------------- settings

_settings_lock = threading.Lock()

DEFAULT_SETTINGS: Dict[str, Any] = {
    "agents": [],            # custom agents: {id, name, command}
    "agent_default": "",
    "agent_last": "",
    "permissions": "edits",  # ask / edits / all
    "agent_permissions": {},  # agent id -> mode
    "agent_models": {},       # agent id -> last model
    "always_allow": {},       # agent id -> [tool titles]
    "instructions": "",
}


def load_settings() -> Dict[str, Any]:
    s = json.loads(json.dumps(DEFAULT_SETTINGS))
    try:
        with open(SETTINGS_PATH, "r", encoding="utf-8") as f:
            saved = json.load(f)
        if isinstance(saved, dict):
            s.update({k: v for k, v in saved.items() if k in DEFAULT_SETTINGS and isinstance(v, type(DEFAULT_SETTINGS[k]))})
    except (OSError, ValueError):
        pass
    return s


def save_settings(s: Dict[str, Any]) -> Dict[str, Any]:
    clean = load_settings()
    for k, v in s.items():
        if k in DEFAULT_SETTINGS and isinstance(v, type(DEFAULT_SETTINGS[k])):
            clean[k] = v
    clean["instructions"] = clean["instructions"][:INSTRUCTIONS_LIMIT]
    if clean["permissions"] not in PERMISSION_MODES:
        clean["permissions"] = "edits"
    clean["agent_permissions"] = {a: m for a, m in clean["agent_permissions"].items() if m in PERMISSION_MODES}
    clean["always_allow"] = {a: [str(t) for t in ts][:MAX_ALWAYS_ALLOW] for a, ts in clean["always_allow"].items() if isinstance(ts, list)}
    clean["agents"] = [a for a in clean["agents"]
                       if isinstance(a, dict) and a.get("id") and a.get("command") and a["id"] not in KNOWN_BY_ID][:64]
    with _settings_lock:
        os.makedirs(os.path.dirname(SETTINGS_PATH), exist_ok=True)
        tmp = SETTINGS_PATH + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(clean, f, indent=2)
        os.replace(tmp, SETTINGS_PATH)
    return clean


def update_settings(**changes) -> Dict[str, Any]:
    s = load_settings()
    s.update(changes)
    return save_settings(s)


def new_custom_id(name: str, taken: List[str]) -> str:
    base = re.sub(r"[^a-z0-9]+", "-", (name or "agent").lower()).strip("-") or "agent"
    i = 1
    while f"{base}-{i}" in taken:
        i += 1
    return f"{base}-{i}"


def permission_mode(settings: Dict[str, Any], agent_id: str) -> str:
    return settings["agent_permissions"].get(agent_id) or settings["permissions"]


# ---------------------------------------------------------------- discovery

async def discover() -> Dict[str, Any]:
    """Installed known agents (with version and login), custom agents, and known ones that are missing."""
    dirs = search_dirs()
    settings = load_settings()
    found_known = [(k, find_in_any(k, dirs)) for k in KNOWN]
    installed = [(k, p) for k, p in found_known if p]
    probes = await asyncio.gather(*[probe(p) if k.reports_version else _none() for k, p in installed])
    agents = []
    for (k, path), (version, problem) in zip(installed, probes):
        agents.append({
            "id": k.id, "name": k.name, "argv": [path, *k.args], "version": version, "problem": problem,
            "login": login_of(k), "install": k.install, "custom": False, "retired": k.retired,
        })
    for c in settings["agents"]:
        argv = split_command(c["command"])
        agents.append({"id": c["id"], "name": c.get("name") or c["id"], "argv": argv, "command": c["command"],
                       "version": None, "problem": None if argv else "empty command", "login": "unknown",
                       "install": "", "custom": True, "retired": False})
    missing = [{"id": k.id, "name": k.name, "install": k.install} for k, p in found_known if not p and not k.retired]
    ids = [a["id"] for a in agents]
    default = next((x for x in (settings["agent_default"], settings["agent_last"]) if x in ids), None)
    if not default:
        default = next((a["id"] for a in agents if not a["retired"] and not a["problem"]), ids[0] if ids else "")
    return {"agents": agents, "missing": missing, "default": default}


async def _none():
    return None, None


def find_in_any(k: Known, dirs: List[str]) -> Optional[str]:
    return next((p for p in (find_in(prog, dirs) for prog in k.programs) if p), None)


async def resolve(agent_id: str) -> Optional[Dict[str, Any]]:
    """The agent with this id (known or custom), or None when it isn't installed."""
    settings = load_settings()
    custom = next((c for c in settings["agents"] if c["id"] == agent_id), None)
    if custom:
        argv = split_command(custom["command"])
        return {"id": agent_id, "name": custom.get("name") or agent_id, "argv": argv} if argv else None
    k = KNOWN_BY_ID.get(agent_id)
    if not k:
        return None
    path = find_in_any(k, search_dirs())
    return {"id": k.id, "name": k.name, "argv": [path, *k.args]} if path else None


def install_hint(agent_id: str) -> str:
    k = KNOWN_BY_ID.get(agent_id)
    return f"{k.name} is not installed: {k.install}" if k else f"Agent '{agent_id}' is not set up."


def work_dir() -> str:
    os.makedirs(WORK_DIR, exist_ok=True)
    return WORK_DIR
