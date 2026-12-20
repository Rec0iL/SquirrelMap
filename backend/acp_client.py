"""The client side of the Agent Client Protocol (ACP, https://agentclientprotocol.com), version 1:
JSON-RPC 2.0, one message per line over the agent's stdin/stdout. Ported from SolidCraft's
agent_chat (acp.rs: messages; acp_client.rs + process.rs: the live connection; gate.rs: permissions).

The top half only builds and reads messages (plain data, unit-tested without an agent). `AcpConnection`
holds one agent process and its session for one chat; the web UI sees only the event dicts it emits.

What SquirrelMap says it can do (`clientCapabilities`): no file system and no terminal (the agent reaches
the mindmap through SquirrelMap's MCP server instead), and terminal login, so an agent that needs one
describes a command for the user to run rather than asking for a key."""
import asyncio
import json
import os
import re
import signal
import sys
import time
from typing import Any, Awaitable, Callable, Dict, List, Optional, Tuple

from backend import acp_agents

PROTOCOL_VERSION = 1
METHOD_NOT_FOUND = -32601
AUTH_REQUIRED = -32000
MAX_OUTPUT = 2000
MAX_TOOL_INPUT = 64 * 1024
MAX_PROMPT = 100_000
MAX_PENDING = 20
CANCEL_GRACE = 5.0
SHUTDOWN_GRACE = 1.2
APPROVAL_TIMEOUT = 240.0
IDLE_REAP = 15 * 60
STDERR_KEEP = 40
STDERR_SHOW = 6
BRIDGE_NAME = "squirrelmap-app"
INTERRUPT_NOTE = "[The user interrupted your previous step.]"

SYSTEM_NOTE = (
    "You are running inside SquirrelMap, a 3D mindmap of the user's creative ideas and maker projects, as the user's "
    "assistant. Each project is a Markdown note with frontmatter (title, status, category, tags, connections) and a Bill "
    "of Materials. The user's mindmap is reachable through the `squirrelmap-app` MCP server: use its tools "
    "(mindmap_list_ideas, mindmap_get_idea, mindmap_add_idea, mindmap_update_idea, mindmap_link_ideas, "
    "mindmap_unlink_ideas, mindmap_delete_idea, mindmap_merge_ideas, mindmap_fuse_ideas, mindmap_split_idea, "
    "mindmap_rename_category, mindmap_rename_tag, mindmap_find_similarities, mindmap_analyze_bom, mindmap_get_graph_stats) "
    "to read and change the projects the user is looking at. Categories are open-ended: invent a fitting one when an idea "
    "opens a new domain. Deleted projects go to a trash folder the user can restore from. Don't use shell or file tools "
    "and never edit the Markdown files directly: work through the SquirrelMap tools, the app updates the graph by itself. "
    "Be concise, practical and creative, and reference specific components and connections."
)

# The Claude Code adapter's own tools that reach the computer rather than the mindmap: turned off for the session.
CLAUDE_DISALLOWED_TOOLS = ["Bash", "BashOutput", "KillShell", "Read", "Write", "Edit", "MultiEdit", "NotebookEdit",
                           "Glob", "Grep", "WebFetch", "WebSearch", "Task"]


# ================================================================ messages

def request(rid: int, method: str, params: Any) -> Dict[str, Any]:
    return {"jsonrpc": "2.0", "id": rid, "method": method, "params": params}


def notification(method: str, params: Any) -> Dict[str, Any]:
    return {"jsonrpc": "2.0", "method": method, "params": params}


def reply(rid: Any, result: Any) -> Dict[str, Any]:
    return {"jsonrpc": "2.0", "id": rid, "result": result}


def reply_error(rid: Any, code: int, message: str) -> Dict[str, Any]:
    return {"jsonrpc": "2.0", "id": rid, "error": {"code": code, "message": message}}


def permission_reply(rid: Any, option: Optional[str]) -> Dict[str, Any]:
    outcome = {"outcome": "selected", "optionId": option} if option else {"outcome": "cancelled"}
    return reply(rid, {"outcome": outcome})


def initialize_params(version: str = "1") -> Dict[str, Any]:
    return {
        "protocolVersion": PROTOCOL_VERSION,
        "clientCapabilities": {
            "fs": {"readTextFile": False, "writeTextFile": False},
            "terminal": False,
            "auth": {"terminal": True},
            "_meta": {"terminal-auth": True},
        },
        "clientInfo": {"name": "squirrelmap", "title": "SquirrelMap", "version": version},
    }


def system_note(instructions: str = "") -> str:
    """SYSTEM_NOTE with the user's custom instructions after it. Blank instructions leave it as it is."""
    text = (instructions or "").strip()[:acp_agents.INSTRUCTIONS_LIMIT].rstrip()
    if not text:
        return SYSTEM_NOTE
    return f"{SYSTEM_NOTE}\n\nThe user's custom instructions, set in SquirrelMap's agent settings:\n{text}"


def _ptr(v: Any, *path: str) -> Any:
    for p in path:
        if not isinstance(v, dict):
            return None
        v = v.get(p)
    return v


def takes_standard_note(init: Dict[str, Any]) -> bool:
    return _ptr(init, "agentCapabilities", "sessionCapabilities", "systemPrompt") is not None


def takes_antigravity_note(init: Dict[str, Any]) -> bool:
    """Antigravity offers its own key under `_meta` and doesn't read the Claude adapter's."""
    return _ptr(init, "agentCapabilities", "_meta", "antigravity", "systemPrompt", "append") is True


def takes_images(init: Dict[str, Any]) -> bool:
    return _ptr(init, "agentCapabilities", "promptCapabilities", "image") is True


def takes_documents(init: Dict[str, Any]) -> bool:
    return _ptr(init, "agentCapabilities", "promptCapabilities", "embeddedContext") is True


def loads_sessions(init: Dict[str, Any]) -> bool:
    return _ptr(init, "agentCapabilities", "loadSession") is True


def session_new_params(cwd: str, bridge: Optional[Dict[str, Any]], init: Dict[str, Any], note: str) -> Dict[str, Any]:
    """`session/new` parameters. Agents read the system note from different places, and the standard
    field may only go to an agent offering it."""
    meta: Dict[str, Any] = {
        "systemPrompt": {"append": note},  # the Claude adapter's own key
        # Every tool call the agent asks about reaches the chat; its own shell and file tools are off.
        "claudeCode": {"options": {"allowDangerouslySkipPermissions": False, "disallowedTools": CLAUDE_DISALLOWED_TOOLS}},
    }
    if takes_antigravity_note(init):
        meta["antigravity"] = {"systemPrompt": {"append": note}}
    params: Dict[str, Any] = {"cwd": cwd, "mcpServers": [bridge] if bridge else [], "_meta": meta}
    if takes_standard_note(init):
        params["systemPrompt"] = {"mode": "append", "content": [{"type": "text", "text": note}]}
    return params


_BRIDGE_TITLE = re.compile(r"(?:mcp__" + re.escape(BRIDGE_NAME) + r"__|" + re.escape(BRIDGE_NAME) + r"_)[a-z0-9_]+")


def is_bridge_tool(title: str, kind: Optional[str]) -> bool:
    """Whether a permission question is about a tool of the chat's own MCP server. Strict: the whole title is
    the tool's name as the agents form it (Claude: `mcp__squirrelmap-app__tool`, Antigravity:
    `squirrelmap-app_tool`), one word with no room for a command line or a path."""
    return bool(_BRIDGE_TITLE.fullmatch(title or "")) and kind in (None, "other")


def agent_info(init: Dict[str, Any]) -> str:
    i = init.get("agentInfo") or {}
    name, version = i.get("title") or i.get("name"), i.get("version")
    return f"{name} {version}" if name and version else (name or "")


def modes(session: Dict[str, Any]) -> Optional[Tuple[str, List[Dict[str, str]]]]:
    m = session.get("modes")
    if not isinstance(m, dict) or not isinstance(m.get("availableModes"), list):
        return None
    available = [{"id": x["id"], "name": x.get("name") or x["id"]}
                 for x in m["availableModes"][:16] if isinstance(x, dict) and isinstance(x.get("id"), str)]
    return (m.get("currentModeId") or "", available) if available else None


def models(session: Dict[str, Any]) -> Optional[Tuple[str, List[Dict[str, str]]]]:
    """`models`: `currentModelId` and `availableModels: [{modelId, name, description?}]`."""
    m = session.get("models")
    if not isinstance(m, dict) or not isinstance(m.get("availableModels"), list):
        return None
    available = []
    for x in m["availableModels"][:200]:
        if not isinstance(x, dict):
            continue
        mid = x.get("modelId") or x.get("id")
        if isinstance(mid, str):
            available.append({"id": mid, "name": x.get("name") or mid, "description": x.get("description") or ""})
    return (m.get("currentModelId") or "", available) if available else None


def _s(v: Any, limit: int) -> str:
    return v[:limit] if isinstance(v, str) else ""


def config_options(v: Dict[str, Any]):
    """ACP select options as a bounded authoritative snapshot: None (absent), "invalid", or a list."""
    if "configOptions" not in v:
        return None
    raw_list = v["configOptions"]
    if not isinstance(raw_list, list):
        return "invalid"
    out, ids = [], set()
    for x in raw_list[:64]:
        if not isinstance(x, dict):
            return "invalid"
        t = x.get("type")
        if t is None:
            return "invalid"
        if t != "select":
            continue
        oid, current, raw = x.get("id"), x.get("currentValue"), x.get("options")
        if not isinstance(oid, str) or not oid or len(oid) > 256:
            return "invalid"
        if not isinstance(current, str) or len(current) > 256 or not isinstance(raw, list):
            return "invalid"
        if oid in ids:
            continue
        ids.add(oid)
        choices, values = [], set()

        def add(c, group):
            value = c.get("value") if isinstance(c, dict) else None
            if not isinstance(value, str) or not value or len(value) > 256 or value in values:
                return
            values.add(value)
            choices.append({"value": value, "name": _s(c.get("name"), 256) or value,
                            "description": _s(c.get("description"), 1024), "group": group})

        for item in raw[:128]:
            if len(choices) >= 128 or not isinstance(item, dict):
                break
            if isinstance(item.get("options"), list):
                group = _s(item.get("name") or item.get("group"), 256) or None
                for c in item["options"][:128]:
                    if len(choices) >= 128:
                        break
                    add(c, group)
            else:
                add(item, None)
        if not choices:
            return "invalid"
        out.append({"id": oid, "name": _s(x.get("name"), 256) or oid, "description": _s(x.get("description"), 1024),
                    "category": _s(x.get("category"), 128), "currentValue": current, "options": choices})
    return out


def auth_methods(init: Dict[str, Any]) -> List[Dict[str, Any]]:
    """The ways to log in the agent offers: kind agent (it signs in when asked), terminal (the user runs
    the agent's own login), env_var (the user sets a key; SquirrelMap never handles keys)."""
    def strings(v):
        return [x for x in v[:64] if isinstance(x, str)] if isinstance(v, list) else []

    out = []
    for m in (init.get("authMethods") or [])[:32]:
        if not isinstance(m, dict) or not m.get("id"):
            continue
        mid = str(m["id"])
        meta = m.get("_meta") if isinstance(m.get("_meta"), dict) else {}
        entry = {"id": mid, "name": m.get("name") or mid, "description": m.get("description") or ""}
        if m.get("type") == "terminal":
            t = meta.get("terminal-auth") if isinstance(meta.get("terminal-auth"), dict) else None
            command = [t["command"], *strings(t.get("args"))] if t and isinstance(t.get("command"), str) else None
            args = strings(m.get("args"))
            # Vibe's Python launcher can advertise its own path as an argument; its ACP command accepts --setup
            if mid == "vibe-setup" and _ptr(init, "agentInfo", "name") == "@mistralai/mistral-vibe":
                args, command = ["--setup"], None
            entry.update(kind="terminal", args=args, command=command)
        elif m.get("type") == "env_var":
            entry.update(kind="env_var", vars=[x["name"] for x in (m.get("vars") or [])[:16]
                                               if isinstance(x, dict) and isinstance(x.get("name"), str)])
        elif isinstance(meta.get("api-key"), dict):
            provider = meta["api-key"].get("provider") or "agent"
            entry.update(kind="env_var", vars=[f"{str(provider).upper()}_API_KEY"])
        else:
            entry.update(kind="agent")
        out.append(entry)
    return out


def content_text(c: Any) -> Optional[str]:
    if not isinstance(c, dict):
        return None
    block = c.get("content") if c.get("type") == "content" else c
    if not isinstance(block, dict):
        return None
    t = block.get("type")
    if t == "text":
        return block.get("text") if isinstance(block.get("text"), str) else None
    if t == "image":
        return "[image]"
    if t == "resource_link":
        return f"[{block['uri']}]" if isinstance(block.get("uri"), str) else None
    if t == "diff":
        return f"[diff {block['path']}]" if isinstance(block.get("path"), str) else None
    if t == "terminal":
        return "[terminal]"
    return None


def tool_output(u: Dict[str, Any]) -> Optional[str]:
    content = u.get("content")
    if not isinstance(content, list):
        return None
    parts = [p for p in (content_text(c) for c in content[:16]) if p]
    if not parts:
        return None
    s = "\n".join(parts)
    return s if len(s) <= MAX_OUTPUT else s[:MAX_OUTPUT] + "…"


def parse(line: str) -> Optional[Dict[str, Any]]:
    """One line from the agent, as {"kind": ...}. None for anything that isn't JSON."""
    try:
        msg = json.loads(line.strip())
    except (ValueError, AttributeError):
        return None
    if not isinstance(msg, dict):
        return None
    method, rid = msg.get("method"), msg.get("id")
    params = msg.get("params") if isinstance(msg.get("params"), dict) else {}
    if method is None and rid is not None:
        if not isinstance(rid, int):
            return None
        if "error" in msg:
            e = msg.get("error") or {}
            return {"kind": "reply", "id": rid, "error": (e.get("code") or 0, e.get("message") or "error")}
        return {"kind": "reply", "id": rid, "result": msg.get("result") if msg.get("result") is not None else {}}
    if method == "session/request_permission" and rid is not None:
        call = params.get("toolCall") if isinstance(params.get("toolCall"), dict) else {}
        options = [{"id": o["optionId"], "name": o.get("name") or "", "kind": o.get("kind") or ""}
                   for o in (params.get("options") or [])[:8] if isinstance(o, dict) and isinstance(o.get("optionId"), str)]
        return {"kind": "permission", "rpc": rid, "title": call.get("title") or "", "tool_kind": call.get("kind"),
                "options": options}
    if method is not None and rid is not None:
        return {"kind": "unsupported", "rpc": rid, "method": method}
    if method == "session/update":
        u = params.get("update")
        return update(u, params.get("sessionId") or "") if isinstance(u, dict) else None
    if method == "_auth/status_update":
        label = _ptr(params, "authStatus", "label")
        return {"kind": "auth_status", "label": label} if isinstance(label, str) else None
    return {"kind": "ignored"}


def update(u: Dict[str, Any], session: str) -> Dict[str, Any]:
    kind = u.get("sessionUpdate")
    s = lambda k: u.get(k) if isinstance(u.get(k), str) else None  # noqa: E731
    if kind in ("agent_message_chunk", "agent_thought_chunk"):
        text = content_text(u.get("content"))
        return {"kind": "text", "thought": kind == "agent_thought_chunk", "text": text} if text else {"kind": "ignored"}
    if kind in ("tool_call", "tool_call_update"):
        if not s("toolCallId"):
            return {"kind": "ignored"}
        status = s("status")
        raw = u.get("rawInput") if isinstance(u.get("rawInput"), dict) else None
        if raw is not None and len(json.dumps(raw)) > MAX_TOOL_INPUT:
            raw = None
        return {"kind": "tool", "id": s("toolCallId"), "title": s("title"), "tool_kind": s("kind"),
                "status": status if status in ("pending", "in_progress", "completed", "failed") else None,
                "input": raw, "output": tool_output(u)}
    if kind == "current_mode_update":
        m = s("currentModeId") or s("modeId")
        return {"kind": "mode_changed", "mode": m} if m else {"kind": "ignored"}
    if kind == "current_model_update":
        m = s("currentModelId") or s("modelId")
        return {"kind": "model_changed", "model": m} if m else {"kind": "ignored"}
    if kind == "config_option_update":
        opts = config_options(u)
        return {"kind": "config_options", "session": session, "options": opts} if isinstance(opts, list) and session else {"kind": "ignored"}
    if kind == "plan":
        entries = [{"content": e.get("content") or "", "status": e.get("status") or ""}
                   for e in (u.get("entries") or [])[:64] if isinstance(e, dict)]
        return {"kind": "plan", "entries": entries}
    return {"kind": "ignored"}


def content_blocks(parts: Dict[str, Any], images: bool, documents: bool) -> List[Dict[str, Any]]:
    """The prompt: its text, then pictures and documents when the agent takes them."""
    blocks = [{"type": "text", "text": parts.get("text") or ""}]
    if images:
        for im in parts.get("images") or []:
            blocks.append({"type": "image", "mimeType": im["mime"], "data": im["data"]})
    if documents:
        for d in parts.get("documents") or []:
            blocks.append({"type": "resource", "resource": {"uri": "file:///" + re.sub(r"[^\w.\-]", "_", d.get("name") or "document"),
                                                             "mimeType": d["mime"], "blob": d["data"]}})
    return blocks


def history_preface(history: List[Dict[str, str]]) -> str:
    """A reopened chat whose agent can't load its session: the recent turns go before the next message."""
    turns = [f"{'User' if h.get('role') == 'user' else 'Assistant'}: {h.get('content', '')}" for h in history[-6:]]
    return ("Conversation so far (this chat was reopened, continue it):\n" + "\n".join(turns) + "\n\n") if turns else ""


# ================================================================ the live connection

Emit = Callable[[Dict[str, Any]], Awaitable[None]]


class AcpConnection:
    """One agent process and its session for one chat."""

    def __init__(self, agent: Dict[str, Any], cwd: str, bridge: Optional[Dict[str, Any]], emit: Emit,
                 headless: bool = False):
        self.agent = agent              # {id, name, argv}
        self.cwd = cwd
        self.bridge = bridge
        self.emit = emit
        self.headless = headless        # no UI: permission questions are declined
        self.proc: Optional[asyncio.subprocess.Process] = None
        self.tasks: List[asyncio.Task] = []
        self.init: Dict[str, Any] = {}
        self.note = SYSTEM_NOTE
        self.next_id = 0
        self.pending: Dict[int, str] = {}
        self.session: Optional[str] = None
        self.state = "off"              # starting / ready / busy / needs_auth / exited / failed
        self.info = ""
        self.images = self.documents = False
        self.auth: List[Dict[str, Any]] = []
        self.permissions: Dict[int, Tuple[Any, Dict[str, Any], Optional[asyncio.TimerHandle]]] = {}
        self.next_key = 0
        self.cancelling: Optional[Tuple[int, float]] = None
        self.config_pending: Optional[Tuple[int, str, Any]] = None
        self.modern_config = False
        self.current_config: List[Dict[str, Any]] = []
        self.current_models: Optional[Tuple[str, List[Dict[str, str]]]] = None
        self.current_modes: Optional[Tuple[str, List[Dict[str, str]]]] = None
        self.model_request: Optional[Tuple[int, str]] = None
        self.queue: List[Dict[str, Any]] = []
        self.resend: Optional[Dict[str, Any]] = None   # a message interrupted by a login request
        self.send_now = False
        self.preface = ""                # history for the first prompt of a reopened chat
        self.load_id: Optional[str] = None
        self.loading = False
        self.stderr: List[str] = []
        self.last_used = time.monotonic()
        self.ready = asyncio.Event()

    # ---------------------------------------------------------- process

    async def start(self, note: str = SYSTEM_NOTE, load_session: Optional[str] = None,
                    history: Optional[List[Dict[str, str]]] = None):
        self.note = note
        self.load_id = load_session
        self.preface = history_preface(history or [])
        self.state = "starting"
        await self.emit({"type": "state", "state": "starting", "agent": self.agent["id"]})
        argv, env = acp_agents.command_for(self.agent["argv"])
        try:
            self.proc = await asyncio.create_subprocess_exec(
                *argv, cwd=self.cwd, env=env, stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE, start_new_session=(os.name == "posix"), limit=32 * 1024 * 1024)
        except OSError as e:
            self.state = "failed"
            await self.emit({"type": "exited", "starting": True, "tail": [f"Could not start {argv[0]}: {e}"]})
            return
        self.tasks = [asyncio.create_task(self._read()), asyncio.create_task(self._read_stderr())]
        await self._request("initialize", initialize_params())

    async def _send(self, msg: Dict[str, Any]):
        if not self.proc or self.proc.returncode is not None or self.proc.stdin.is_closing():
            return
        try:
            self.proc.stdin.write((json.dumps(msg) + "\n").encode("utf-8"))
            await self.proc.stdin.drain()
        except (BrokenPipeError, ConnectionResetError):
            pass

    async def _request(self, what: str, params: Dict[str, Any], method: Optional[str] = None) -> int:
        self.next_id += 1
        self.pending[self.next_id] = what
        await self._send(request(self.next_id, method or what, params))
        return self.next_id

    async def _read_stderr(self):
        while self.proc and (line := await self.proc.stderr.readline()):
            self.stderr.append(line.decode("utf-8", "replace").rstrip())
            del self.stderr[:-STDERR_KEEP]

    async def _read(self):
        try:
            while True:
                line = await self.proc.stdout.readline()
                if not line:
                    break
                msg = parse(line.decode("utf-8", "replace"))
                if msg:
                    try:
                        await self._handle(msg)
                    except Exception as e:  # one bad message must not end the chat
                        print(f"[acp:{self.agent['id']}] error handling message: {e!r}", flush=True)
        finally:
            if self.proc:
                await self.proc.wait()
                await asyncio.sleep(0.05)  # let stderr drain
            if self.state not in ("exited", "failed"):
                await self._exited(self.stderr[-STDERR_SHOW:])

    async def _exited(self, tail: List[str]):
        starting = self.state == "starting"
        self.state = "failed" if starting else "exited"
        self.session = None
        self.pending.clear()
        self.cancelling = None
        self.config_pending = None
        for _, (_, _, timer) in self.permissions.items():
            if timer:
                timer.cancel()
        self.permissions.clear()
        self.ready.set()
        await self.emit({"type": "exited", "starting": starting, "tail": tail})

    async def shutdown(self):
        """Close stdin, give the agent a moment, then end its whole process group."""
        p = self.proc
        if p and p.returncode is None:
            try:
                p.stdin.close()
                await asyncio.wait_for(p.wait(), SHUTDOWN_GRACE)
            except (asyncio.TimeoutError, Exception):
                for sig in (signal.SIGTERM, signal.SIGKILL) if os.name == "posix" else (None,):
                    try:
                        if sig is None:
                            p.kill()
                        else:
                            os.killpg(p.pid, sig)
                    except (ProcessLookupError, PermissionError):
                        pass
                    try:
                        await asyncio.wait_for(p.wait(), 1.0)
                        break
                    except asyncio.TimeoutError:
                        continue
        # The group can outlive its leader (helpers the agent started): end it too
        if p and os.name == "posix":
            try:
                os.killpg(p.pid, signal.SIGKILL)
            except (ProcessLookupError, PermissionError):
                pass
        for t in self.tasks:
            t.cancel()

    # ---------------------------------------------------------- session

    async def _new_session(self):
        self.config_pending = None
        self.pending = {k: v for k, v in self.pending.items() if v != "session/set_config_option"}
        params = session_new_params(self.cwd, self.bridge, self.init, self.note)
        if self.load_id and loads_sessions(self.init):
            self.loading = True
            params = {"sessionId": self.load_id, "cwd": self.cwd, "mcpServers": params["mcpServers"]}
            await self._request("session/load", params)
        else:
            await self._request("session/new", params)

    async def _session_opened(self, v: Dict[str, Any], session_id: str, loaded: bool):
        if self.cancelling:
            # New chat opened: retire the old turn; its late reply must not end the new one
            self.pending.pop(self.cancelling[0], None)
            self.cancelling = None
            await self._turn_ended("cancelled")
        self.session = session_id
        if loaded:
            self.preface = ""  # the agent has the history itself; otherwise the preface carries it
        self.load_id = None
        opts = config_options(v)
        self.current_config, self.current_models, self.current_modes = [], None, None
        if isinstance(opts, list):
            self.modern_config = True
            self.current_config = opts
            await self.emit({"type": "config_options", "options": opts})
        else:
            self.modern_config = False
            self.current_modes = modes(v)
            self.current_models = models(v)
            if self.current_modes:
                await self.emit({"type": "modes", "current": self.current_modes[0], "available": self.current_modes[1]})
            if self.current_models:
                await self.emit({"type": "models", "current": self.current_models[0], "available": self.current_models[1]})
        _models_cache[self.agent["id"]] = self.model_list()
        was_auth = self.state == "needs_auth"
        self.state = "ready"
        await self.emit({"type": "ready", "session_id": session_id, "agent": self.info, "agent_id": self.agent["id"],
                         "images": self.images, "documents": self.documents, "loaded": loaded})
        self.ready.set()
        if not self.headless:  # one-shot runs pick their model themselves
            await self._apply_saved_model()
        if was_auth and self.resend:
            parts, self.resend = self.resend, None
            await self.prompt(parts)
        elif self.queue:
            await self._send_queue()

    def model_list(self) -> Dict[str, Any]:
        """The agent's models as one list: the model config option, else the legacy `models`."""
        opt = next((o for o in self.current_config if o["category"] == "model"), None)
        if opt:
            return {"available": True, "current": opt["currentValue"], "config_id": opt["id"],
                    "models": [{"id": c["value"], "name": c["name"], "group": c.get("group")} for c in opt["options"]],
                    "agent": self.info}
        if self.current_models:
            return {"available": True, "current": self.current_models[0], "config_id": None,
                    "models": self.current_models[1], "agent": self.info}
        return {"available": True, "current": "", "config_id": None, "models": [], "agent": self.info}

    async def _apply_saved_model(self):
        saved = acp_agents.load_settings()["agent_models"].get(self.agent["id"])
        if saved:
            await self.choose_model(saved, remember=False)

    async def choose_model(self, model: str, remember: bool = True):
        """Pick a model through whichever route the agent offers. Unknown ids keep the agent's own model."""
        ml = self.model_list()
        if not model or model == ml["current"] or model not in {m["id"] for m in ml["models"]}:
            if remember and model:
                acp_agents.update_settings(agent_models={**acp_agents.load_settings()["agent_models"], self.agent["id"]: model})
            return
        if ml["config_id"]:
            await self.set_config_option(ml["config_id"], model)
        else:
            await self.set_model(model)
        if remember:
            acp_agents.update_settings(agent_models={**acp_agents.load_settings()["agent_models"], self.agent["id"]: model})

    # ---------------------------------------------------------- incoming

    async def _handle(self, msg: Dict[str, Any]):
        k = msg["kind"]
        if k == "reply":
            await self._on_reply(msg)
        elif self.loading and k in ("text", "tool", "plan"):
            return  # history the agent replays while loading a session: the chat already shows it
        elif k == "text":
            await self.emit({"type": "text", "thought": msg["thought"], "text": msg["text"]})
        elif k == "tool":
            await self.emit({"type": "tool", **{x: msg[x] for x in ("id", "title", "status", "input", "output")},
                             "kind": msg["tool_kind"]})
            if msg["status"] == "completed":
                await self.emit({"type": "graph_changed"})
        elif k == "plan":
            await self.emit({"type": "plan", "entries": msg["entries"]})
        elif k == "permission":
            await self._on_permission(msg)
        elif k == "auth_status":
            await self.emit({"type": "auth_status", "label": msg["label"]})
        elif k == "mode_changed" and not self.modern_config:
            if self.current_modes:
                self.current_modes = (msg["mode"], self.current_modes[1])
            await self.emit({"type": "modes", "current": msg["mode"], "available": []})
        elif k == "model_changed" and not self.modern_config:
            if self.current_models:
                self.current_models = (msg["model"], self.current_models[1])
            await self.emit({"type": "models", "current": msg["model"], "available": []})
        elif k == "config_options" and msg["session"] == self.session:
            self.current_config = msg["options"]
            await self.emit({"type": "config_options", "options": msg["options"]})
        elif k == "unsupported":
            await self._send(reply_error(msg["rpc"], METHOD_NOT_FOUND, f"SquirrelMap does not serve `{msg['method']}`"))

    async def _on_reply(self, msg: Dict[str, Any]):
        rid = msg["id"]
        what = self.pending.pop(rid, None)
        if what is None:
            return
        if self.cancelling and self.cancelling[0] == rid:
            self.cancelling = None
        if "error" not in msg:
            v = msg["result"] if isinstance(msg["result"], dict) else {}
            if what == "initialize":
                self.init = v
                self.info = agent_info(v)
                self.images, self.documents = takes_images(v), takes_documents(v)
                self.auth = auth_methods(v)
                await self._new_session()
            elif what == "session/new":
                sid = v.get("sessionId")
                if isinstance(sid, str):
                    await self._session_opened(v, sid, loaded=False)
                else:
                    await self.emit({"type": "error", "message": "session/new: no sessionId"})
            elif what == "session/load":
                self.loading = False
                await self._session_opened(v, self.load_id or "", loaded=True)
            elif what == "session/prompt":
                reason = v.get("stopReason") or ""
                await self._turn_ended("" if reason == "end_turn" else reason)
            elif what == "authenticate":
                await self._new_session()  # signed in: try the session again
            elif what == "session/set_config_option":
                if self.config_pending and self.config_pending[0] == rid:
                    _, cid, _ = self.config_pending
                    self.config_pending = None
                    opts = config_options(v)
                    if isinstance(opts, list):
                        self.current_config = opts
                        await self.emit({"type": "config_options", "options": opts})
                        await self.emit({"type": "config_finished", "id": cid, "ok": True})
                    else:
                        await self.emit({"type": "config_finished", "id": cid, "ok": False,
                                         "error": "The agent returned no valid configuration options."})
            elif what == "session/set_model" and self.model_request and self.model_request[0] == rid:
                if self.current_models:
                    self.current_models = (self.model_request[1], self.current_models[1])
                await self.emit({"type": "models", "current": self.model_request[1], "available": []})
                self.model_request = None
            return

        code, message = msg["error"]
        if what == "session/load":
            # The agent no longer has that session: start a new one, the preface carries the history
            self.loading = False
            self.load_id = None
            await self._new_session()
            return
        if what == "session/set_model" and code == METHOD_NOT_FOUND:
            return  # session/set_model is still unstable in ACP: the agent keeps its own model
        if what == "session/set_config_option" and self.config_pending and self.config_pending[0] == rid:
            cid = self.config_pending[1]
            self.config_pending = None
            await self.emit({"type": "config_options", "options": self.current_config})  # revert the picker
            await self.emit({"type": "config_finished", "id": cid, "ok": False, "error": message})
        if code == AUTH_REQUIRED or "auth" in message.lower():
            self.session = None
            self.modern_config = False
            self.config_pending = None
            self.pending = {k: v for k, v in self.pending.items() if v != "session/set_config_option"}
            if what == "session/prompt":
                await self._turn_ended("auth")
            self.state = "needs_auth"
            self.ready.set()
            await self.emit({"type": "auth_required", "methods": self.auth, "argv": self.agent["argv"],
                             "message": message})
        elif what == "session/set_model":
            self.model_request = None
            await self.emit({"type": "model_rejected", "message": message})
        elif what != "session/set_config_option":
            if what == "session/prompt":
                await self._turn_ended("error")
            elif self.state == "starting":
                self.state = "failed"
                self.ready.set()
            await self.emit({"type": "error", "message": message})

    # ---------------------------------------------------------- permissions (gate)

    async def _on_permission(self, msg: Dict[str, Any]):
        rpc, title, kind, options = msg["rpc"], msg["title"], msg["tool_kind"], msg["options"]
        if self.state != "busy" or self.headless:
            # Requests outside a turn are refused; with no UI to ask, the safe answer is no
            reject = next((o["id"] for o in options if o["kind"].startswith("reject")), None)
            await self._send(permission_reply(rpc, reject if self.headless else None))
            return
        settings = acp_agents.load_settings()
        aid = self.agent["id"]
        mode = acp_agents.permission_mode(settings, aid)
        remembered = title in settings["always_allow"].get(aid, [])
        if mode == "all" or remembered or (mode != "ask" and is_bridge_tool(title, kind)):
            pick = next((o for o in options if o["kind"] == "allow_always"), None) if remembered else None
            pick = pick or next((o for o in options if o["kind"] == "allow_once"), None) \
                or next((o for o in options if o["kind"].startswith("allow")), None)
            if pick:
                await self._send(permission_reply(rpc, pick["id"]))
                await self.emit({"type": "permission_auto", "title": title, "option": pick["name"] or pick["kind"]})
                return
        self.next_key += 1
        key = self.next_key
        timer = asyncio.get_running_loop().call_later(APPROVAL_TIMEOUT, lambda: asyncio.ensure_future(self.answer_permission(key, None, timed_out=True)))
        self.permissions[key] = (rpc, {"title": title, "options": options}, timer)
        await self.emit({"type": "permission", "key": key, "title": title, "kind": kind, "options": options})

    async def answer_permission(self, key: int, option: Optional[str], timed_out: bool = False):
        entry = self.permissions.pop(key, None)
        if not entry:
            return
        rpc, info, timer = entry
        if timer:
            timer.cancel()
        chosen = next((o for o in info["options"] if o["id"] == option), None)
        if chosen and chosen["kind"] == "allow_always":
            s = acp_agents.load_settings()
            lst = s["always_allow"].get(self.agent["id"], [])
            if info["title"] and info["title"] not in lst:
                acp_agents.update_settings(always_allow={**s["always_allow"], self.agent["id"]: (lst + [info["title"]])[-acp_agents.MAX_ALWAYS_ALLOW:]})
        await self._send(permission_reply(rpc, chosen["id"] if chosen else None))
        await self.emit({"type": "permission_closed", "key": key, "timed_out": timed_out,
                         "option": chosen["name"] if chosen else None})

    # ---------------------------------------------------------- user actions

    async def prompt(self, parts: Dict[str, Any]):
        """Sends a message, or queues it while a turn runs (sent after the turn ends normally)."""
        self.last_used = time.monotonic()
        text = parts.get("text") or ""
        if len(text) > MAX_PROMPT:
            await self.emit({"type": "error", "message": f"The message is too long ({len(text)} characters, at most {MAX_PROMPT})."})
            return
        if self.state in ("busy", "starting"):  # sent once the turn ends, or once the agent is ready
            if len(self.queue) >= MAX_PENDING:
                await self.emit({"type": "error", "message": f"At most {MAX_PENDING} messages can wait."})
                return
            self.queue.append(parts)
            await self.emit({"type": "queued", "count": len(self.queue)})
            return
        if self.state != "ready" or not self.session:
            if self.state == "needs_auth":
                self.resend = parts
            await self.emit({"type": "error", "message": "The agent is not ready." if self.state != "needs_auth"
                             else "Sign in first; the message is sent once the agent is ready."})
            return
        if self.preface:
            parts = {**parts, "text": self.preface + "User: " + text}
            self.preface = ""
        self.state = "busy"
        self.resend = parts
        await self.emit({"type": "turn_started"})
        blocks = content_blocks(parts, self.images, self.documents)
        await self._request("session/prompt", {"sessionId": self.session, "prompt": blocks})

    async def _turn_ended(self, reason: str):
        if self.state == "busy":
            self.state = "ready"
        if reason != "auth":
            self.resend = None
        await self.emit({"type": "turn_ended", "reason": reason})
        await self.emit({"type": "graph_changed"})
        if self.send_now or (reason == "" and self.queue):
            interrupted, self.send_now = self.send_now, False
            await self._send_queue(interrupted)

    async def _send_queue(self, interrupted: bool = False):
        if not self.queue or self.state != "ready":
            return
        items, self.queue = self.queue, []
        text = "\n\n".join(p.get("text") or "" for p in items)
        if interrupted:
            text = f"{INTERRUPT_NOTE}\n\n{text}"
        merged = {"text": text, "images": [i for p in items for i in p.get("images") or []],
                  "documents": [d for p in items for d in p.get("documents") or []]}
        await self.emit({"type": "queued", "count": 0})
        await self.prompt(merged)

    async def cancel(self):
        for key in list(self.permissions):
            await self.answer_permission(key, None)
        if not self.session:
            return
        await self._send(notification("session/cancel", {"sessionId": self.session}))
        if self.cancelling is None:
            prompt_id = next((i for i, w in self.pending.items() if w == "session/prompt"), None)
            if prompt_id is not None:
                self.cancelling = (prompt_id, time.monotonic())
                asyncio.get_running_loop().call_later(CANCEL_GRACE, lambda: asyncio.ensure_future(self._cancel_deadline(prompt_id)))

    async def _cancel_deadline(self, prompt_id: int):
        if self.cancelling and self.cancelling[0] == prompt_id:
            # The agent didn't stop: disconnect it
            await self.shutdown()
            if self.state not in ("exited", "failed"):
                await self._exited(["The agent did not stop when asked, so it was disconnected."])

    async def interrupt_and_send(self, parts: Dict[str, Any]):
        """Send now: stop the running step, then send the waiting messages with this one."""
        if self.state != "busy":
            await self.prompt(parts)
            return
        self.queue.append(parts)
        self.send_now = True
        await self.cancel()

    async def send_queued_now(self):
        """Send now: stop the running step, then send the waiting messages with a note that the user interrupted."""
        if self.state == "busy" and self.queue:
            self.send_now = True
            await self.cancel()

    async def load(self, session_id: Optional[str], history: List[Dict[str, str]]):
        """Another saved chat was opened: its agent session if the agent can load it, else a new one primed with its history."""
        await self.new_session(session_id, history)

    async def new_session(self, load_id: Optional[str] = None, history: Optional[List[Dict[str, str]]] = None):
        if any(w == "session/prompt" for w in self.pending.values()):
            await self.cancel()
        self.queue.clear()
        self.session = None
        self.modern_config = False
        self.config_pending = None
        self.preface = history_preface(history or [])
        self.load_id = load_id
        self.pending = {k: v for k, v in self.pending.items() if v != "session/set_config_option"}
        if self.state in ("exited", "failed"):
            return
        self.state = "starting"
        await self.emit({"type": "state", "state": "starting", "agent": self.agent["id"]})
        await self._new_session()

    async def set_instructions(self, text: str):
        self.note = system_note(text)

    async def authenticate(self, method: str):
        await self._request("authenticate", {"methodId": method})

    async def set_mode(self, mode: str):
        if self.session:
            await self._request("session/set_mode", {"sessionId": self.session, "modeId": mode})

    async def set_model(self, model: str):
        if self.session:
            rid = await self._request("session/set_model", {"sessionId": self.session, "modelId": model})
            self.model_request = (rid, model)

    async def set_config_option(self, cid: str, value: str):
        if self.config_pending or not self.session:
            return
        rid = await self._request("session/set_config_option", {"sessionId": self.session, "configId": cid, "value": value})
        self.config_pending = (rid, cid, value)

    def snapshot(self) -> List[Dict[str, Any]]:
        """Events that bring a newly attached page up to date."""
        out = [{"type": "state", "state": self.state, "agent": self.agent["id"]}]
        if self.session:
            out.append({"type": "ready", "session_id": self.session, "agent": self.info, "agent_id": self.agent["id"],
                        "images": self.images, "documents": self.documents, "loaded": True})
        if self.current_config:
            out.append({"type": "config_options", "options": self.current_config})
        if self.current_modes:
            out.append({"type": "modes", "current": self.current_modes[0], "available": self.current_modes[1]})
        if self.current_models:
            out.append({"type": "models", "current": self.current_models[0], "available": self.current_models[1]})
        if self.state == "busy":
            out.append({"type": "turn_started"})
        for key, (_, info, _) in self.permissions.items():
            out.append({"type": "permission", "key": key, "title": info["title"], "kind": None, "options": info["options"]})
        if self.state == "needs_auth":
            out.append({"type": "auth_required", "methods": self.auth, "argv": self.agent["argv"], "message": ""})
        return out


# ================================================================ one-shot helpers

_models_cache: Dict[str, Dict[str, Any]] = {}


async def _quiet(_event):
    return None


async def _headless(agent_id: str, cwd: str, timeout: float):
    agent = await acp_agents.resolve(agent_id)
    if not agent:
        raise RuntimeError(acp_agents.install_hint(agent_id))
    events: List[Dict[str, Any]] = []

    async def collect(e):
        events.append(e)

    conn = AcpConnection(agent, cwd, None, collect, headless=True)
    await conn.start(system_note(acp_agents.load_settings()["instructions"]))
    try:
        await asyncio.wait_for(conn.ready.wait(), timeout)
    except asyncio.TimeoutError:
        await conn.shutdown()
        raise RuntimeError(f"{agent['name']} did not answer within {int(timeout)} seconds.")
    if conn.state != "ready":
        await conn.shutdown()
        problem = next((e for e in reversed(events) if e["type"] in ("auth_required", "error", "exited")), None)
        if problem and problem["type"] == "auth_required":
            raise RuntimeError(f"{agent['name']} needs you to sign in first (open the chat to see how).")
        detail = (problem or {}).get("message") or " ".join((problem or {}).get("tail") or []) or conn.state
        raise RuntimeError(f"{agent['name']} could not start: {detail}")
    return conn, events


async def test_agent(agent_id: str, cwd: str) -> Dict[str, Any]:
    """initialize + session/new with a 20 s deadline, then shut the agent down."""
    try:
        conn, _ = await _headless(agent_id, cwd, 20.0)
    except RuntimeError as e:
        return {"ok": False, "error": str(e)}
    await conn.shutdown()
    return {"ok": True, "agent": conn.info}


async def list_models(agent_id: str, cwd: str, refresh: bool = False) -> Dict[str, Any]:
    if not refresh and agent_id in _models_cache:
        return _models_cache[agent_id]
    try:
        conn, _ = await _headless(agent_id, cwd, 60.0)
    except RuntimeError as e:
        return {"available": False, "models": [], "error": str(e)}
    result = conn.model_list()
    await conn.shutdown()
    _models_cache[agent_id] = result
    return result


async def run_once(agent_id: str, text: str, cwd: str, model: Optional[str] = None, timeout: float = 300.0) -> Tuple[str, str]:
    """One prompt in a short session without tools (brainstorm, link evaluation). Returns (reply, model)."""
    conn, events = await _headless(agent_id, cwd, 60.0)
    try:
        if model:
            await conn.choose_model(model, remember=False)
            for _ in range(100):  # wait for the model change to be confirmed
                if not conn.config_pending and not conn.model_request:
                    break
                await asyncio.sleep(0.05)
        used = conn.model_list()["current"]
        done = asyncio.Event()
        start = len(events)

        async def collect(e):
            events.append(e)
            if e["type"] in ("turn_ended", "exited"):
                done.set()

        conn.emit = collect
        await conn.prompt({"text": text})
        await asyncio.wait_for(done.wait(), timeout)
        turn = events[start:]
        end = next((e for e in turn if e["type"] in ("turn_ended", "exited")), {})
        errors = [e["message"] for e in turn if e["type"] == "error"]
        out = "".join(e["text"] for e in turn if e["type"] == "text" and not e["thought"]).strip()
        if end.get("type") == "exited":
            raise RuntimeError("The agent stopped: " + " ".join(end.get("tail") or []))
        if not out:
            raise RuntimeError(errors[-1] if errors else f"The agent returned no answer ({end.get('reason') or 'empty'}).")
        return out, used
    finally:
        await conn.shutdown()


# ================================================================ connections per chat

class Registry:
    """The live connection of each open chat, and the pages watching it."""

    def __init__(self):
        self.conns: Dict[str, AcpConnection] = {}
        self.sockets: Dict[str, set] = {}
        self.reaper: Optional[asyncio.Task] = None
        self.on_event: Optional[Callable[[str, Dict[str, Any]], Awaitable[None]]] = None

    def emitter(self, chat_id: str) -> Emit:
        async def emit(event: Dict[str, Any]):
            if self.on_event:
                await self.on_event(chat_id, event)
            for ws in list(self.sockets.get(chat_id, ())):
                try:
                    await ws.send_json(event)
                except Exception:
                    self.sockets.get(chat_id, set()).discard(ws)
        return emit

    def attach(self, chat_id: str, ws):
        self.sockets.setdefault(chat_id, set()).add(ws)
        if not self.reaper:
            self.reaper = asyncio.create_task(self._reap())

    def detach(self, chat_id: str, ws):
        self.sockets.get(chat_id, set()).discard(ws)

    async def connect(self, chat_id: str, agent: Dict[str, Any], cwd: str, bridge: Optional[Dict[str, Any]],
                      note: str, load_session: Optional[str], history: List[Dict[str, str]]) -> AcpConnection:
        old = self.conns.pop(chat_id, None)
        if old:
            old.emit = _quiet  # its exit is no news for the page: the new agent replaces it
            await old.shutdown()
        conn = AcpConnection(agent, cwd, bridge, self.emitter(chat_id))
        self.conns[chat_id] = conn
        await conn.start(note, load_session, history)
        return conn

    async def close(self, chat_id: str):
        conn = self.conns.pop(chat_id, None)
        if conn:
            conn.emit = _quiet
            await conn.shutdown()

    async def shutdown_all(self):
        await asyncio.gather(*(c.shutdown() for c in self.conns.values()), return_exceptions=True)
        self.conns.clear()

    async def _reap(self):
        while True:
            await asyncio.sleep(60)
            now = time.monotonic()
            for cid, conn in list(self.conns.items()):
                watched = bool(self.sockets.get(cid))
                if conn.state in ("exited", "failed") and not watched:
                    self.conns.pop(cid, None)
                elif not watched and conn.state != "busy" and now - conn.last_used > IDLE_REAP:
                    await self.close(cid)


registry = Registry()


def bridge_server() -> Dict[str, Any]:
    """The MCP server the agent starts to reach the mindmap: SquirrelMap's own, on the same data folder."""
    from backend.database import DATA_DIR
    if getattr(sys, "frozen", False):
        command, args = sys.executable, ["--mcp"]
    else:
        root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        command, args = sys.executable, [os.path.join(root, "run.py"), "--mcp"]
    # Without a data folder (dev mode) the server finds the project's own ideas and database, as the app does
    env = [{"name": "SQUIRRELMAP_DATA_DIR", "value": DATA_DIR}] if DATA_DIR else []
    return {"name": BRIDGE_NAME, "command": command, "args": args, "env": env}
