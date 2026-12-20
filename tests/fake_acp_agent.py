#!/usr/bin/env python3
"""A scripted ACP agent for the tests (like SolidCraft's acp_test_agent.rs). What a prompt says decides what it does:
"permission" asks before a tool call, "slow" streams until cancelled, "hang" ignores cancel, "auth" needs a login,
anything else is echoed back after one tool call."""
import json
import sys
import threading
import time

lock = threading.Lock()
cancelled = threading.Event()
answers = {}
answered = threading.Condition()
model = {"value": "fast"}


def send(msg):
    with lock:
        sys.stdout.write(json.dumps({"jsonrpc": "2.0", **msg}) + "\n")
        sys.stdout.flush()


def config():
    return [{"id": "model", "name": "Model", "category": "model", "type": "select", "currentValue": model["value"],
             "options": [{"name": "Quick", "options": [{"value": "fast", "name": "Fast"}]},
                         {"value": "smart", "name": "Smart"}]},
            {"id": "effort", "name": "Effort", "category": "thought_level", "type": "select", "currentValue": "low",
             "options": [{"value": "low", "name": "Low"}, {"value": "high", "name": "High"}]}]


def update(session, u):
    send({"method": "session/update", "params": {"sessionId": session, "update": u}})


def chunk(session, text):
    update(session, {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": text}})


def prompt(rid, p):
    session = p["sessionId"]
    text = "".join(b.get("text", "") for b in p["prompt"] if b.get("type") == "text")
    images = sum(1 for b in p["prompt"] if b.get("type") == "image")
    cancelled.clear()
    if "auth" in text:
        send({"id": rid, "error": {"code": -32000, "message": "Authentication required"}})
        return
    if "permission" in text:
        update(session, {"sessionUpdate": "tool_call", "toolCallId": "t1", "title": "mcp__squirrelmap-app__mindmap_add_idea",
                         "kind": "other", "status": "pending", "rawInput": {"title": "X"}})
        title = "rm -rf /" if "shell" in text else "mcp__squirrelmap-app__mindmap_add_idea"
        send({"id": 900, "method": "session/request_permission", "params": {"sessionId": session, "toolCall": {
            "toolCallId": "t1", "title": title, "kind": "execute" if "shell" in text else "other"},
            "options": [{"optionId": "yes", "name": "Allow", "kind": "allow_once"},
                        {"optionId": "always", "name": "Always", "kind": "allow_always"},
                        {"optionId": "no", "name": "Deny", "kind": "reject_once"}]}})
        with answered:
            answered.wait_for(lambda: 900 in answers, timeout=10)
        outcome = answers.pop(900, {}).get("outcome", {})
        chunk(session, f"permission:{outcome.get('optionId') or outcome.get('outcome')}")
        send({"id": rid, "result": {"stopReason": "end_turn"}})
        return
    if "slow" in text or "hang" in text:
        for _ in range(200):
            if cancelled.is_set() and "slow" in text:
                send({"id": rid, "result": {"stopReason": "cancelled"}})
                return
            chunk(session, ".")
            time.sleep(0.05)
        send({"id": rid, "result": {"stopReason": "end_turn"}})
        return
    update(session, {"sessionUpdate": "plan", "entries": [{"content": "Echo", "status": "in_progress"}]})
    update(session, {"sessionUpdate": "tool_call", "toolCallId": "t2", "title": "mcp__squirrelmap-app__mindmap_list_ideas",
                     "kind": "other", "status": "in_progress"})
    update(session, {"sessionUpdate": "tool_call_update", "toolCallId": "t2", "status": "completed",
                     "content": [{"type": "content", "content": {"type": "text", "text": "3 ideas"}}]})
    update(session, {"sessionUpdate": "agent_thought_chunk", "content": {"type": "text", "text": "hmm"}})
    chunk(session, f"echo[{model['value']}|img={images}]: {text}")
    send({"id": rid, "result": {"stopReason": "end_turn"}})


def main():
    sessions = 0
    for line in sys.stdin:
        msg = json.loads(line)
        rid, method, p = msg.get("id"), msg.get("method"), msg.get("params") or {}
        if method is None:
            with answered:
                answers[rid] = msg.get("result", {})
                answered.notify_all()
        elif method == "initialize":
            send({"id": rid, "result": {"protocolVersion": 1, "agentInfo": {"name": "fake", "title": "Fake Agent", "version": "1.0"},
                                        "agentCapabilities": {"loadSession": True, "promptCapabilities": {"image": True},
                                                              "sessionCapabilities": {"systemPrompt": {}}},
                                        "authMethods": [{"id": "login", "name": "Log in", "type": "terminal", "args": ["login"]}]}})
        elif method == "session/new":
            sessions += 1
            note = (p.get("systemPrompt") or {}).get("content", [{}])[0].get("text", "")
            send({"id": rid, "result": {"sessionId": f"s{sessions}", "configOptions": config(),
                                        "_meta": {"noteSeen": "SquirrelMap" in note}}})
        elif method == "session/load":
            send({"id": rid, "result": {"configOptions": config()}})
        elif method == "session/set_config_option":
            if p["value"] == "bad":
                send({"id": rid, "error": {"code": -32602, "message": "unknown value"}})
            else:
                if p["configId"] == "model":
                    model["value"] = p["value"]
                send({"id": rid, "result": {"configOptions": config()}})
        elif method == "session/prompt":
            threading.Thread(target=prompt, args=(rid, p), daemon=True).start()
        elif method == "session/cancel":
            cancelled.set()
        elif rid is not None:
            send({"id": rid, "error": {"code": -32601, "message": "nope"}})


if __name__ == "__main__":
    main()
