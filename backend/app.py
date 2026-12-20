import os
import re as _re
import sys
import time
import traceback
from fastapi import FastAPI, HTTPException, Query, Request, UploadFile, File, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from fastapi.middleware.cors import CORSMiddleware
from typing import Optional, Dict, Any, List

from backend.models import (
    IdeaNode, IdeaEdge, GraphData, BOMSummary,
    IdeaBrainstormRequest, FuseIdeasRequest, SplitIdeaRequest,
    McpChatRequest, ChatSessionSave
)
from backend import database
from backend.graph_engine import engine
from backend.antigravity_client import antigravity_client, turn_text
from backend import acp_agents, acp_client
from backend import plugins
from backend import whisper_service
from backend import agent_actions
from backend import updates

# Initialize database & sync markdown files on disk
database.init_db()
engine.reload_graph()

app = FastAPI(title="Creative Idea Mindmap API", version="2.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def revalidate_files(request: Request, call_next):
    # Without this the browser may reuse an old index.html for days after an update (heuristic caching)
    response = await call_next(request)
    response.headers.setdefault("Cache-Control", "no-cache")
    return response

@app.get("/api/health")
async def health():
    return {
        "status": "online",
        "app": "Creative Idea Mindmap",
        "ideas_count": len(engine.ideas_map),
        "connections_count": engine.graph.number_of_edges(),
        "categories_count": len(engine.categories)
    }

@app.get("/api/graph", response_model=GraphData)
async def get_graph(category: Optional[str] = Query(None, description="Category filter")):
    engine.reload_graph()
    return engine.get_graph_data(category_filter=category)

@app.get("/api/ideas", response_model=List[IdeaNode])
async def list_ideas(category: Optional[str] = None, status: Optional[str] = None, q: Optional[str] = None):
    ideas = database.get_all_ideas()
    if category and category.lower() != "all":
        ideas = [i for i in ideas if i.category.lower() == category.lower()]
    if status and status.lower() != "all":
        ideas = [i for i in ideas if i.status.lower() == status.lower()]
    if q:
        wild = q.lower()
        ideas = [i for i in ideas if wild in i.title.lower() or wild in i.description.lower() or any(wild in t.lower() for t in i.tags)]
    return ideas

@app.get("/api/ideas/{idea_id}", response_model=IdeaNode)
async def get_idea(idea_id: str):
    idea = database.get_idea_by_id(idea_id)
    if not idea:
        raise HTTPException(status_code=404, detail="Idea not found")
    return idea

@app.post("/api/ideas")
async def save_or_update_idea_endpoint(idea: IdeaNode):
    saved = database.save_or_update_idea(idea)
    engine.reload_graph()
    return {"success": True, "idea": saved}

@app.delete("/api/ideas/{idea_id}")
async def delete_idea_endpoint(idea_id: str):
    # Same as the agent's deletes: a copy goes to the trash so it can be restored
    success = agent_actions.trash_idea(idea_id)
    engine.reload_graph()
    return {"success": success}

@app.post("/api/ideas/{idea_id}/open")
async def open_idea_file_endpoint(idea_id: str):
    """Opens the project's markdown file in the system's default editor (e.g. Obsidian, VS Code)."""
    import subprocess
    path = os.path.join(database.IDEAS_DIR, f"{os.path.basename(idea_id)}.md")
    if not os.path.isfile(path):
        raise HTTPException(status_code=404, detail="Markdown file not found")
    try:
        if sys.platform.startswith("win"):
            os.startfile(path)
        else:
            subprocess.Popen(["open" if sys.platform == "darwin" else "xdg-open", path],
                             env=whisper_service._get_clean_subprocess_env(),
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Could not open the file: {e}")
    return {"success": True, "path": path}

@app.post("/api/actions")
async def run_actions_endpoint(payload: Dict[str, Any]):
    """Runs the same commands the AI agent uses (update, merge, link, rename category/tag, delete)."""
    actions = payload.get("actions")
    if not isinstance(actions, list) or not actions:
        raise HTTPException(status_code=400, detail="'actions' must be a non-empty list")
    results = agent_actions.run_actions([a for a in actions if isinstance(a, dict)])
    engine.reload_graph()
    return {"success": all(ok for ok, _ in results), "results": [{"ok": ok, "message": msg} for ok, msg in results]}

@app.get("/api/trash")
async def list_trash_endpoint():
    return agent_actions.list_trash()

@app.post("/api/trash/restore")
async def restore_trash_endpoint(payload: Dict[str, Any]):
    ok, message, idea_id = agent_actions.restore_from_trash(str(payload.get("file", "")))
    if not ok:
        raise HTTPException(status_code=404, detail=message)
    engine.reload_graph()
    return {"success": True, "message": message, "id": idea_id}

@app.post("/api/edges")
async def create_edge_endpoint(edge: IdeaEdge):
    success = database.insert_edge(edge)
    engine.reload_graph()
    return {"success": success}

@app.delete("/api/edges")
async def delete_edge_endpoint(source: str = Query(...), target: str = Query(...)):
    success = database.delete_edge(source, target)
    engine.reload_graph()
    return {"success": success}

@app.get("/api/bom/summary", response_model=BOMSummary)
async def get_bom_summary(idea_ids: Optional[str] = Query(None)):
    id_list = [i.strip() for i in idea_ids.split(",") if i.strip()] if idea_ids else None
    return database.get_bom_aggregation(idea_ids=id_list)

@app.get("/api/similarity/{idea_id}")
async def get_similarities(idea_id: str, limit: int = 6):
    return engine.find_similar_ideas(idea_id, limit=limit)

@app.post("/api/ai/propose-link")
async def propose_link_endpoint(payload: Dict[str, Any]):
    source_id = payload.get("source")
    target_id = payload.get("target")
    use_ai = payload.get("use_ai", False)
    model = payload.get("model")

    if not source_id or not target_id:
        raise HTTPException(status_code=400, detail="Both source and target IDs are required")

    s1 = engine.ideas_map.get(source_id)
    s2 = engine.ideas_map.get(target_id)
    if not s1 or not s2:
        raise HTTPException(status_code=404, detail="Idea not found")

    proposal = engine.propose_link_details(source_id, target_id)

    if use_ai:
        ai_res = await antigravity_client.evaluate_link(
            idea_a=s1.model_dump(),
            idea_b=s2.model_dump(),
            model=model,
            agent=payload.get("agent")
        )
        if ai_res.get("success") and ai_res.get("data"):
            d = ai_res["data"]
            if "relation_type" in d:
                proposal["relation_type"] = d["relation_type"]
            if "weight" in d:
                proposal["weight"] = round(float(d["weight"]), 2)
            if "description" in d:
                proposal["description"] = d["description"]
            if "shared_parts" in d and isinstance(d["shared_parts"], list):
                proposal["shared_parts"] = d["shared_parts"]
            proposal["ai_enhanced"] = True

    return proposal

@app.post("/api/ai/brainstorm")
async def brainstorm_endpoint(req: IdeaBrainstormRequest):
    print(f"\n[API /api/ai/brainstorm] Idea: '{req.idea[:80]}...', Model: {req.model}, Category: {req.category}", flush=True)
    result = await antigravity_client.brainstorm_idea(
        idea_prompt=req.idea,
        category=req.category,
        existing_categories=engine.categories,
        model=req.model,
        agent=req.agent
    )
    if result.get("success"):
        print(f"[API /api/ai/brainstorm] Success (attempts: {result.get('attempts', 1)})", flush=True)
    else:
        print(f"[API /api/ai/brainstorm] Failed: {result.get('error')}", flush=True)
    return result

@app.get("/api/ai/ollama-models")
async def get_ollama_models():
    try:
        import urllib.request
        import json
        req = urllib.request.Request("http://localhost:11434/api/tags", headers={"User-Agent": "SquirrelMap"})
        with urllib.request.urlopen(req, timeout=3.0) as resp:
            data = json.loads(resp.read().decode())
            models = [m.get("name") for m in data.get("models", [])]
            return {"available": True, "models": models}
    except Exception as e:
        return {"available": False, "models": [], "error": str(e)}

# ---------------------------------------------------------------- ACP agents (Agent Client Protocol)

@app.get("/api/acp/agents")
async def acp_agents_endpoint():
    found = await acp_agents.discover()
    for a in found["agents"]:
        a.pop("argv", None)  # the browser needs names, not paths to run
    return found


@app.post("/api/acp/agents/test")
async def acp_test_endpoint(payload: Dict[str, Any]):
    return await acp_client.test_agent(str(payload.get("agent") or ""), acp_agents.work_dir())


@app.get("/api/acp/models")
async def acp_models_endpoint(agent: Optional[str] = None, refresh: bool = False):
    agent = agent or (await acp_agents.discover())["default"]
    if not agent:
        return {"available": False, "models": [], "error": "No ACP agent installed"}
    live = next((c for c in acp_client.registry.conns.values() if c.agent["id"] == agent and c.session), None)
    result = live.model_list() if live else await acp_client.list_models(agent, acp_agents.work_dir(), refresh)
    return {**result, "agent_id": agent, "saved": acp_agents.load_settings()["agent_models"].get(agent)}


@app.get("/api/acp/settings")
async def acp_settings_get():
    return acp_agents.load_settings()


@app.put("/api/acp/settings")
async def acp_settings_put(payload: Dict[str, Any]):
    s = acp_agents.load_settings()
    for c in payload.get("agents") or []:
        if isinstance(c, dict) and c.get("command") and not c.get("id"):
            c["id"] = acp_agents.new_custom_id(c.get("name") or "agent", [x.get("id") for x in s["agents"]] + list(acp_agents.KNOWN_BY_ID))
    s.update({k: v for k, v in payload.items() if k in acp_agents.DEFAULT_SETTINGS})
    saved = acp_agents.save_settings(s)
    for conn in acp_client.registry.conns.values():  # takes effect from each chat's next session
        await conn.set_instructions(saved["instructions"])
    return saved


async def _acp_event(chat_id: str, event: Dict[str, Any]):
    # The agent changed the mindmap through the MCP bridge: the graph is read again before pages reload it
    if event["type"] == "graph_changed":
        engine.reload_graph()


acp_client.registry.on_event = _acp_event


@app.on_event("shutdown")
async def _stop_agents():
    await acp_client.registry.shutdown_all()


async def _acp_op(chat_id: str, ws: WebSocket, msg: Dict[str, Any]):
    op = msg.get("op")
    reg = acp_client.registry
    conn = reg.conns.get(chat_id)
    if op == "start":
        agent_id = str(msg.get("agent") or "")
        if conn and conn.agent["id"] == agent_id and conn.state not in ("exited", "failed") and not msg.get("restart"):
            for e in conn.snapshot():
                await ws.send_json(e)
            return
        agent = await acp_agents.resolve(agent_id)
        if not agent:
            await reg.close(chat_id)
            await ws.send_json({"type": "exited", "starting": True, "tail": [acp_agents.install_hint(agent_id)]})
            return
        settings = acp_agents.update_settings(agent_last=agent_id)
        await reg.connect(chat_id, agent, acp_agents.work_dir(), acp_client.bridge_server(),
                          acp_client.system_note(settings["instructions"]),
                          msg.get("load_session") or None, [h for h in msg.get("history") or [] if isinstance(h, dict)])
        return
    if op == "close":
        await reg.close(chat_id)
        return
    if not conn:
        await ws.send_json({"type": "error", "message": "The agent is not connected."})
        return
    conn.last_used = time.monotonic()
    if op == "prompt":
        parts = {"text": turn_text(str(msg.get("text") or ""), msg.get("referenced_ideas"), bool(msg.get("is_voice"))),
                 "images": [i for i in msg.get("images") or [] if isinstance(i, dict) and i.get("data") and i.get("mime")],
                 "documents": [d for d in msg.get("documents") or [] if isinstance(d, dict) and d.get("data") and d.get("mime")]}
        if msg.get("send_now"):
            await conn.interrupt_and_send(parts)
        else:
            await conn.prompt(parts)
    elif op == "cancel":
        await conn.cancel()
    elif op == "new":
        await conn.new_session()
    elif op == "send_now":
        await conn.send_queued_now()
    elif op == "load":
        await conn.load(msg.get("session_id") or None, [h for h in msg.get("history") or [] if isinstance(h, dict)])
    elif op == "set_model":
        await conn.choose_model(str(msg.get("model") or ""))
    elif op == "set_mode":
        await conn.set_mode(str(msg.get("mode") or ""))
    elif op == "set_config":
        cid, value = str(msg.get("id") or ""), str(msg.get("value") or "")
        opt = next((o for o in conn.current_config if o["id"] == cid), None)
        if opt and opt["category"] == "model":
            await conn.choose_model(value)  # remembered per agent
        else:
            await conn.set_config_option(cid, value)
    elif op == "permission":
        await conn.answer_permission(int(msg.get("key") or 0), msg.get("option") or None)
    elif op == "authenticate":
        await conn.authenticate(str(msg.get("method") or ""))
    else:
        await ws.send_json({"type": "error", "message": f"Unknown operation {op!r}"})


@app.websocket("/api/acp/chat/{chat_id}")
async def acp_chat_ws(ws: WebSocket, chat_id: str):
    """One open chat: the page sends operations, the agent's events stream back."""
    if not _CHAT_ID_RE.match(chat_id):
        await ws.close(code=1008)
        return
    await ws.accept()
    acp_client.registry.attach(chat_id, ws)
    try:
        while True:
            msg = await ws.receive_json()
            if isinstance(msg, dict):
                try:
                    await _acp_op(chat_id, ws, msg)
                except Exception as e:
                    traceback.print_exc()
                    await ws.send_json({"type": "error", "message": f"{type(e).__name__}: {e}"})
    except (WebSocketDisconnect, RuntimeError):
        pass
    finally:
        acp_client.registry.detach(chat_id, ws)

@app.get("/api/whisper/status")
async def whisper_status_endpoint():
    return whisper_service.is_whisper_available()

@app.post("/api/whisper/transcribe")
async def whisper_transcribe_endpoint(file: UploadFile = File(...), model: Optional[str] = Query("base")):
    audio_bytes = await file.read()
    if not audio_bytes:
        raise HTTPException(status_code=400, detail="Empty audio recording submitted")
    print(f"\n[API /api/whisper/transcribe] Received {file.filename} ({len(audio_bytes)} bytes)...", flush=True)
    res = await whisper_service.transcribe_audio_file(
        file_bytes=audio_bytes,
        original_filename=file.filename,
        model_name=model or "base"
    )
    if not res.get("success"):
        raise HTTPException(status_code=500, detail=res.get("error", "Whisper transcription failed"))
    return res

@app.get("/api/whisper/audio/{filename}")
async def whisper_audio_endpoint(filename: str):
    safe_name = os.path.basename(filename)
    audio_path = os.path.join(whisper_service.get_audio_dir(), safe_name)
    if not os.path.exists(audio_path):
        raise HTTPException(status_code=404, detail="Audio recording not found")
    media_type = "audio/webm"
    if safe_name.endswith(".ogg"):
        media_type = "audio/ogg"
    elif safe_name.endswith(".wav"):
        media_type = "audio/wav"
    elif safe_name.endswith(".mp3"):
        media_type = "audio/mpeg"
    return FileResponse(audio_path, media_type=media_type)

@app.post("/api/mcp/chat")
async def mcp_chat_endpoint(req: McpChatRequest):
    try:
        return await _mcp_chat_impl(req)
    except HTTPException:
        raise
    except Exception as e:
        import traceback
        traceback.print_exc()
        return {"success": False, "response": "", "created_idea": None, "created_ideas": [], "error": f"Internal error: {type(e).__name__}: {e}"}

async def _mcp_chat_impl(req: McpChatRequest):
    message = (req.message or "").strip()
    if not message and not req.referenced_ideas:
        raise HTTPException(status_code=400, detail="Message cannot be empty")
    if not message and req.referenced_ideas:
        message = "Please review and analyze this referenced project."

    voice_tag = " [VOICE-TRANSCRIBED]" if req.is_voice else ""
    print(f"\n[API /api/mcp/chat] Incoming message{voice_tag}: '{message[:80]}...' (provider: {req.provider or 'ollama'}, model: {req.model}, refs: {len(req.referenced_ideas or [])})", flush=True)

    result = await antigravity_client.chat_with_agent(
        message=message,
        history=[{"role": m.role, "content": m.content} for m in req.history],
        provider=req.provider or "ollama",
        model=req.model,
        referenced_ideas=req.referenced_ideas,
        endpoint_url=req.endpoint_url,
        api_key=req.api_key,
        is_voice=req.is_voice
    )

    created_ideas = []
    if result.get("success"):
        resp_len = len(result.get("response", ""))
        attempts = result.get("attempts", 1)
        print(f"[API /api/mcp/chat] Success (attempts: {attempts}, len: {resp_len} chars)", flush=True)

        # Save project notes drafted with YAML frontmatter, then execute the commands the agent issued
        # (delete/update/link/merge) and report them in the reply
        result["response"], action_results, created = agent_actions.process_response(result.get("response", ""))
        for idea_obj in created:
            created_ideas.append(idea_obj.model_dump())
            print(f"[API /api/mcp/chat] Auto-saved parsed project note: '{idea_obj.title}' ({idea_obj.id})", flush=True)
        for ok, msg in action_results:
            print(f"[API /api/mcp/chat] Agent action {'OK' if ok else 'FAILED'}: {msg}", flush=True)
    else:
        err = result.get("error", "Unknown error")
        print(f"[API /api/mcp/chat] Failure: {err}", flush=True)

    # Reload graph in case tools updated markdown files
    engine.reload_graph()

    return {
        "success": result.get("success", False),
        "response": result.get("response", ""),
        "created_idea": created_ideas[0] if created_ideas else None,
        "created_ideas": created_ideas,
        "provider": req.provider or "ollama",
        "model": result.get("model", req.model),
        "attempts": result.get("attempts", 1),
        "error": result.get("error"),
        "stats": {
            "total_ideas": len(engine.ideas_map),
            "total_connections": engine.graph.number_of_edges(),
            "categories": engine.categories
        }
    }


_CHAT_ID_RE = _re.compile(r"^[A-Za-z0-9_-]{1,64}$")

def _check_chat_id(chat_id: str):
    if not _CHAT_ID_RE.match(chat_id):
        raise HTTPException(status_code=400, detail="Invalid chat id")

@app.get("/api/chats")
async def list_chats_endpoint():
    return database.list_chat_sessions()

@app.get("/api/chats/{chat_id}")
async def get_chat_endpoint(chat_id: str):
    _check_chat_id(chat_id)
    sess = database.get_chat_session(chat_id)
    if not sess:
        raise HTTPException(status_code=404, detail="Chat not found")
    return sess

@app.put("/api/chats/{chat_id}")
async def save_chat_endpoint(chat_id: str, body: ChatSessionSave):
    _check_chat_id(chat_id)
    database.save_chat_session(chat_id, body.title[:200] or "Untitled chat", body.provider, body.model, body.messages, body.history,
                               body.agent, body.acp_session_id)
    return {"success": True}

@app.delete("/api/chats/{chat_id}")
async def delete_chat_endpoint(chat_id: str):
    _check_chat_id(chat_id)
    messages = database.delete_chat_session(chat_id)
    if messages is None:
        raise HTTPException(status_code=404, detail="Chat not found")
    # Remove voice recordings that belonged to this chat
    audio_dir = whisper_service.get_audio_dir()
    for m in messages:
        url = m.get("audioUrl") if isinstance(m, dict) else None
        if url:
            path = os.path.join(audio_dir, os.path.basename(url))
            try:
                if os.path.isfile(path):
                    os.remove(path)
            except OSError:
                pass
    return {"success": True}

# ---------------------------------------------------------------- appearance plugins (SolidCraft format)

@app.delete("/api/trash")
async def empty_trash_endpoint(request: Request):
    _same_app(request)  # deleting for good: only from SquirrelMap's own page
    return {"success": True, "removed": agent_actions.empty_trash()}

@app.get("/api/update")
async def update_status(force: bool = False):
    return await updates.status(force)

@app.put("/api/update")
async def update_check_settings(payload: Dict[str, Any], request: Request):
    _same_app(request)
    updates.set_enabled(bool(payload.get("enabled")))
    return await updates.status()

@app.get("/api/plugins")
async def plugins_list():
    return plugins.list_plugins()


def _same_app(request: Request):
    """Changes to installed code come only from SquirrelMap's own page: other sites can POST here (CORS is open),
    but they cannot send this header without a preflight the browser refuses for them."""
    if request.headers.get("x-squirrelmap") != "1":
        raise HTTPException(status_code=403, detail="This can only be changed from SquirrelMap itself")


GPU_FLAG = os.path.join(plugins.DATA_DIR, "gpu-backgrounds")


@app.get("/api/appearance/gpu")
async def gpu_get():
    return {"enabled": os.path.exists(GPU_FLAG)}


@app.put("/api/appearance/gpu")
async def gpu_put(payload: Dict[str, Any], request: Request):
    """The desktop app turns on WebGPU (and Vulkan) on Linux only when this is set; it applies at the next start."""
    _same_app(request)
    if payload.get("enabled"):
        open(GPU_FLAG, "w").close()
    elif os.path.exists(GPU_FLAG):
        os.remove(GPU_FLAG)
    return {"enabled": os.path.exists(GPU_FLAG)}


@app.post("/api/plugins")
async def plugins_install(request: Request, file: UploadFile = File(...)):
    _same_app(request)
    data = await file.read(plugins.MAX_ZIP_BYTES + 1)
    try:
        return plugins.install_zip(data)
    except plugins.PluginError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.delete("/api/plugins/{plugin_id}")
async def plugins_remove(plugin_id: str, request: Request):
    _same_app(request)
    if not plugins.remove(plugin_id):
        raise HTTPException(status_code=404, detail="No installed plugin with that id")
    return {"success": True}


os.makedirs(plugins.PLUGINS_DIR, exist_ok=True)
app.mount("/user-plugins", StaticFiles(directory=plugins.PLUGINS_DIR), name="user-plugins")

# Mount static files for the frontend
custom_fe = os.environ.get("SQUIRRELMAP_FRONTEND_DIR")
if custom_fe and os.path.exists(custom_fe):
    FRONTEND_DIR = os.path.abspath(custom_fe)
elif getattr(sys, 'frozen', False):
    base_dir = getattr(sys, '_MEIPASS', os.path.dirname(sys.executable))
    FRONTEND_DIR = os.path.abspath(os.path.join(base_dir, "frontend"))
    if not os.path.exists(FRONTEND_DIR):
        FRONTEND_DIR = os.path.abspath(os.path.join(os.path.dirname(sys.executable), "..", "frontend"))
else:
    FRONTEND_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "frontend"))

plugins.BUILTIN_DIR = os.path.join(FRONTEND_DIR, "plugins")
if os.path.exists(FRONTEND_DIR):
    app.mount("/", StaticFiles(directory=FRONTEND_DIR, html=True), name="frontend")
