"""Tests of the Agent Client Protocol client (ported from SolidCraft's acp.rs / discover.rs tests) and of a live
connection to a scripted agent (tests/fake_acp_agent.py)."""
import asyncio
import os
import stat
import sys
import tempfile
import time
import unittest

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from backend import acp_agents, acp_client as acp  # noqa: E402

FAKE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fake_acp_agent.py")


class IsolatedSettings(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self._path = acp_agents.SETTINGS_PATH
        acp_agents.SETTINGS_PATH = os.path.join(self.tmp.name, "agent_settings.json")

    def tearDown(self):
        acp_agents.SETTINGS_PATH = self._path
        self.tmp.cleanup()


class TestMessages(unittest.TestCase):
    def test_models_of_a_session_reply(self):
        v = {"sessionId": "s", "models": {"currentModelId": "sonnet", "availableModels": [
            {"modelId": "sonnet", "name": "Sonnet"}, {"modelId": "haiku"}, {"name": "no id"}]}}
        current, models = acp.models(v)
        self.assertEqual(current, "sonnet")
        self.assertEqual([m["id"] for m in models], ["sonnet", "haiku"])
        self.assertEqual(models[1]["name"], "haiku")
        self.assertIsNone(acp.models({"sessionId": "s"}))
        self.assertIsNone(acp.models({"models": {"currentModelId": "x", "availableModels": []}}))

    def test_modes(self):
        current, modes = acp.modes({"modes": {"currentModeId": "a", "availableModes": [{"id": "a", "name": "Ask"}, {"id": "b"}]}})
        self.assertEqual((current, modes[1]["name"]), ("a", "b"))
        self.assertIsNone(acp.modes({}))

    def test_config_options_are_a_bounded_snapshot(self):
        v = {"configOptions": [
            {"id": "model", "type": "select", "category": "model", "currentValue": "a",
             "options": [{"name": "Group", "options": [{"value": "a"}, {"value": "a"}, {"value": ""}]}, {"value": "b", "name": "B"}]},
            {"id": "toggle", "type": "boolean", "currentValue": True},
            {"id": "model", "type": "select", "currentValue": "x", "options": [{"value": "x"}]}]}
        opts = acp.config_options(v)
        self.assertEqual(len(opts), 1)  # other types skipped, duplicate ids dropped
        self.assertEqual([(c["value"], c["group"]) for c in opts[0]["options"]], [("a", "Group"), ("b", None)])
        self.assertIsNone(acp.config_options({}))
        self.assertEqual(acp.config_options({"configOptions": []}), [])
        self.assertEqual(acp.config_options({"configOptions": None}), "invalid")
        self.assertEqual(acp.config_options({"configOptions": [{"type": "select", "id": "broken"}]}), "invalid")
        self.assertEqual(acp.config_options({"configOptions": [{"type": "select", "id": "e", "currentValue": "x", "options": []}]}), "invalid")

    def test_the_system_note_takes_each_agents_route(self):
        note = acp.system_note("answer in German")
        self.assertIn("answer in German", note)
        self.assertEqual(acp.system_note("   "), acp.SYSTEM_NOTE)
        self.assertLessEqual(len(acp.system_note("x" * 9000)) - len(acp.SYSTEM_NOTE), acp_agents.INSTRUCTIONS_LIMIT + 200)
        bridge = {"name": acp.BRIDGE_NAME, "command": "py", "args": [], "env": []}
        plain = acp.session_new_params("/w", bridge, {}, note)
        self.assertNotIn("systemPrompt", plain)
        self.assertEqual(plain["_meta"]["systemPrompt"]["append"], note)  # the Claude adapter's key, always
        self.assertIn("Bash", plain["_meta"]["claudeCode"]["options"]["disallowedTools"])
        self.assertFalse(plain["_meta"]["claudeCode"]["options"]["allowDangerouslySkipPermissions"])
        self.assertNotIn("antigravity", plain["_meta"])
        self.assertEqual(plain["mcpServers"], [bridge])
        std = acp.session_new_params("/w", None, {"agentCapabilities": {"sessionCapabilities": {"systemPrompt": {}}}}, note)
        self.assertEqual(std["systemPrompt"]["content"][0]["text"], note)
        self.assertEqual(std["mcpServers"], [])
        agy = acp.session_new_params("/w", None, {"agentCapabilities": {"_meta": {"antigravity": {"systemPrompt": {"append": True}}}}}, note)
        self.assertEqual(agy["_meta"]["antigravity"]["systemPrompt"]["append"], note)
        no = acp.session_new_params("/w", None, {"agentCapabilities": {"_meta": {"antigravity": {"systemPrompt": {"append": False}}}}}, note)
        self.assertNotIn("antigravity", no["_meta"])

    def test_bridge_tools_are_recognised_strictly(self):
        self.assertTrue(acp.is_bridge_tool("mcp__squirrelmap-app__mindmap_add_idea", "other"))
        self.assertTrue(acp.is_bridge_tool("mcp__squirrelmap-app__mindmap_add_idea", None))
        self.assertTrue(acp.is_bridge_tool("squirrelmap-app_mindmap_delete_idea", "other"))
        for title, kind in [("mcp__squirrelmap-app__x y", "other"), ("mcp__squirrelmap-app__", None), ("Bash", None),
                            ("mcp__squirrelmap-app__mindmap_add_idea", "execute"), ("mcp__other__mindmap_add_idea", None),
                            ("squirrelmap-app_rm -rf /", "other")]:
            self.assertFalse(acp.is_bridge_tool(title, kind), title)

    def test_auth_methods(self):
        init = {"authMethods": [
            {"id": "t", "name": "Terminal", "type": "terminal", "args": ["--login"],
             "_meta": {"terminal-auth": {"command": "/usr/bin/node", "args": ["/x/index.js", "--login"]}}},
            {"id": "e", "type": "env_var", "vars": [{"name": "FOO_KEY"}]},
            {"id": "k", "_meta": {"api-key": {"provider": "gemini"}}},
            {"id": "g", "name": "Google"}, {"name": "no id"}]}
        m = acp.auth_methods(init)
        self.assertEqual([x["kind"] for x in m], ["terminal", "env_var", "env_var", "agent"])
        self.assertEqual(m[0]["command"], ["/usr/bin/node", "/x/index.js", "--login"])
        self.assertEqual(m[1]["vars"], ["FOO_KEY"])
        self.assertEqual(m[2]["vars"], ["GEMINI_API_KEY"])  # SquirrelMap never takes keys itself
        vibe = acp.auth_methods({"agentInfo": {"name": "@mistralai/mistral-vibe"},
                                 "authMethods": [{"id": "vibe-setup", "type": "terminal", "args": [r"C:\vibe-acp", "--setup"]}]})
        self.assertEqual((vibe[0]["args"], vibe[0]["command"]), (["--setup"], None))

    def test_parse(self):
        self.assertIsNone(acp.parse("not json"))
        self.assertEqual(acp.parse('{"jsonrpc":"2.0","id":3,"result":{"a":1}}'), {"kind": "reply", "id": 3, "result": {"a": 1}})
        err = acp.parse('{"jsonrpc":"2.0","id":4,"error":{"code":-32000,"message":"auth"}}')
        self.assertEqual(err["error"], (-32000, "auth"))
        perm = acp.parse('{"jsonrpc":"2.0","id":"p1","method":"session/request_permission","params":{"toolCall":{"title":"T","kind":"edit"},'
                         '"options":[{"optionId":"o","name":"Allow","kind":"allow_once"},{"name":"broken"}]}}')
        self.assertEqual((perm["kind"], perm["rpc"], perm["title"], perm["tool_kind"], len(perm["options"])), ("permission", "p1", "T", "edit", 1))
        self.assertEqual(acp.parse('{"jsonrpc":"2.0","id":9,"method":"fs/read_text_file","params":{}}')["kind"], "unsupported")
        upd = lambda u: acp.parse('{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s","update":%s}}' % u)  # noqa: E731
        self.assertEqual(upd('{"sessionUpdate":"agent_thought_chunk","content":{"type":"text","text":"hm"}}'),
                         {"kind": "text", "thought": True, "text": "hm"})
        tool = upd('{"sessionUpdate":"tool_call_update","toolCallId":"t","status":"done?","content":[{"type":"content","content":{"type":"text","text":"%s"}},{"type":"diff","path":"a.md"}]}' % ("x" * 3000))
        self.assertIsNone(tool["status"])
        self.assertTrue(tool["output"].endswith("…"))
        self.assertLessEqual(len(tool["output"]), acp.MAX_OUTPUT + 1)
        self.assertEqual(upd('{"sessionUpdate":"current_model_update","currentModelId":"haiku"}'), {"kind": "model_changed", "model": "haiku"})
        self.assertEqual(upd('{"sessionUpdate":"plan","entries":[{"content":"a","status":"pending"}]}')["entries"][0]["content"], "a")
        self.assertEqual(upd('{"sessionUpdate":"config_option_update","configOptions":[]}'), {"kind": "config_options", "session": "s", "options": []})
        self.assertEqual(upd('{"sessionUpdate":"usage_update"}'), {"kind": "ignored"})
        self.assertEqual(acp.parse('{"jsonrpc":"2.0","method":"_auth/status_update","params":{"authStatus":{"label":"Pro"}}}'),
                         {"kind": "auth_status", "label": "Pro"})
        self.assertEqual(acp.permission_reply("p", None)["result"], {"outcome": {"outcome": "cancelled"}})
        self.assertEqual(acp.permission_reply("p", "o")["result"], {"outcome": {"outcome": "selected", "optionId": "o"}})

    def test_content_blocks_follow_the_agents_capabilities(self):
        parts = {"text": "hi", "images": [{"mime": "image/png", "data": "AA=="}], "documents": [{"name": "a b.pdf", "mime": "application/pdf", "data": "BB=="}]}
        self.assertEqual(acp.content_blocks(parts, False, False), [{"type": "text", "text": "hi"}])
        blocks = acp.content_blocks(parts, True, True)
        self.assertEqual(blocks[1], {"type": "image", "mimeType": "image/png", "data": "AA=="})
        self.assertEqual(blocks[2]["resource"]["uri"], "file:///a_b.pdf")

    def test_history_preface(self):
        self.assertEqual(acp.history_preface([]), "")
        p = acp.history_preface([{"role": "user", "content": "a"}, {"role": "assistant", "content": "b"}])
        self.assertIn("User: a\nAssistant: b", p)


class TestDiscovery(IsolatedSettings):
    @unittest.skipIf(os.name == "nt", "POSIX paths and executable bits")
    def test_found_in_an_extra_folder(self):
        d = os.path.join(self.tmp.name, "bin")
        os.makedirs(d)
        prog = os.path.join(d, "codex-acp")
        with open(prog, "w") as f:
            f.write("#!/bin/sh\n")
        self.assertIsNone(acp_agents.find_in("codex-acp", [d]))  # not runnable
        os.chmod(prog, os.stat(prog).st_mode | stat.S_IXUSR)
        self.assertEqual(acp_agents.find_in("codex-acp", [self.tmp.name, d]), prog)
        self.assertEqual(acp_agents.names_for("codex-acp", True), ["codex-acp.exe", "codex-acp.cmd", "codex-acp.bat"])

    @unittest.skipIf(os.name == "nt", "POSIX paths and executable bits")
    def test_search_dirs(self):
        home = self.tmp.name
        os.makedirs(os.path.join(home, ".nvm/versions/node/v20.1.0/bin"))
        dirs = acp_agents.search_dirs({"PATH": "/a" + os.pathsep + "relative" + os.pathsep + "/a", "HOME": home,
                                       "NPM_CONFIG_PREFIX": "/npm"}, windows=False)
        self.assertEqual(dirs[:2], ["/a", "/npm/bin"])  # relative and repeated entries dropped
        self.assertIn(os.path.join(home, ".nvm/versions/node/v20.1.0/bin"), dirs)
        self.assertIn(os.path.join(home, ".local/bin"), dirs)

    def test_login_state_from_files_and_keys(self):
        k = acp_agents.KNOWN_BY_ID["antigravity"]
        self.assertEqual(acp_agents.login_of(k, self.tmp.name, {}), "signed_out")
        self.assertEqual(acp_agents.login_of(k, self.tmp.name, {"GEMINI_API_KEY": "x"}), "key")
        os.makedirs(os.path.join(self.tmp.name, ".gemini/antigravity-acp"))
        open(os.path.join(self.tmp.name, ".gemini/antigravity-acp/acp_token.json"), "w").close()
        self.assertEqual(acp_agents.login_of(k, self.tmp.name, {}), "login_found")
        self.assertEqual(acp_agents.login_of(acp_agents.KNOWN_BY_ID["goose"], self.tmp.name, {}), "unknown")
        claude = acp_agents.KNOWN_BY_ID["claude"]
        cfg = os.path.join(self.tmp.name, "cfg")
        os.makedirs(cfg)
        open(os.path.join(cfg, ".credentials.json"), "w").close()
        if sys.platform != "darwin":
            self.assertEqual(acp_agents.login_of(claude, "/nonexistent", {"CLAUDE_CONFIG_DIR": cfg}), "login_found")

    def test_versions_commands_and_retired_agents(self):
        self.assertEqual(acp_agents.version_of("@agentclientprotocol/codex-acp 2.2.2"), "2.2.2")
        self.assertEqual(acp_agents.version_of("1.0.34."), "1.0.34")
        self.assertEqual(acp_agents.version_of("v0.93.0"), "0.93.0")
        self.assertEqual(acp_agents.split_command('my-agent --acp "a b"'), ["my-agent", "--acp", "a b"])
        self.assertTrue(acp_agents.KNOWN_BY_ID["gemini"].retired)
        self.assertEqual(acp_agents.KNOWN_BY_ID["antigravity"].programs[0], "agy_acp_server.par")

    def test_settings_are_cleaned(self):
        s = acp_agents.save_settings({"permissions": "sudo", "instructions": "x" * 5000, "agent_permissions": {"a": "all", "b": "nope"},
                                      "agents": [{"id": "claude", "command": "x"}, {"id": "mine-1", "command": "my --acp"}, {"id": "x"}],
                                      "bogus": 1, "agent_models": "not a dict"})
        self.assertEqual(s["permissions"], "edits")
        self.assertEqual(len(s["instructions"]), acp_agents.INSTRUCTIONS_LIMIT)
        self.assertEqual(s["agent_permissions"], {"a": "all"})
        self.assertEqual([a["id"] for a in s["agents"]], ["mine-1"])  # a known id can't be shadowed
        self.assertEqual(s["agent_models"], {})
        self.assertNotIn("bogus", acp_agents.load_settings())
        self.assertEqual(acp_agents.new_custom_id("My Agent", ["my-agent-1"]), "my-agent-2")
        self.assertEqual(acp_agents.permission_mode(acp_agents.load_settings(), "a"), "all")
        self.assertEqual(acp_agents.permission_mode(acp_agents.load_settings(), "z"), "edits")


class TestLiveConnection(IsolatedSettings):
    """A real process speaking ACP: the scripted agent."""

    def run_async(self, coro):
        return asyncio.run(asyncio.wait_for(coro, 30))

    async def connect(self, **kw):
        events = []

        async def emit(e):
            events.append(e)

        conn = acp.AcpConnection({"id": "fake", "name": "Fake", "argv": [sys.executable, FAKE]}, self.tmp.name, None, emit)
        await conn.start(acp.system_note(""), **kw)
        await self.wait(events, lambda e: e["type"] in ("ready", "exited"))
        return conn, events

    async def wait(self, events, pred, start=0, timeout=10.0):
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            hit = next((e for e in events[start:] if pred(e)), None)
            if hit:
                return hit
            await asyncio.sleep(0.02)
        self.fail(f"no matching event in {[e['type'] for e in events[start:]]}")

    async def turn(self, conn, events, text, **parts):
        start = len(events)
        await conn.prompt({"text": text, **parts})
        end = await self.wait(events, lambda e: e["type"] == "turn_ended", start)
        out = "".join(e["text"] for e in events[start:] if e["type"] == "text" and not e["thought"])
        return out, end["reason"], events[start:]

    def test_a_turn_streams_text_tools_plan_and_thoughts(self):
        async def go():
            conn, events = await self.connect()
            self.assertEqual(conn.state, "ready")
            ready = next(e for e in events if e["type"] == "ready")
            self.assertEqual((ready["agent"], ready["images"], ready["loaded"]), ("Fake Agent 1.0", True, False))
            self.assertEqual(next(e for e in events if e["type"] == "config_options")["options"][0]["id"], "model")
            out, reason, turn = await self.turn(conn, events, "hello", images=[{"mime": "image/png", "data": "AA=="}])
            self.assertEqual((out, reason), ("echo[fast|img=1]: hello", ""))
            kinds = [e["type"] for e in turn]
            for k in ("turn_started", "plan", "tool", "graph_changed", "text"):
                self.assertIn(k, kinds)
            self.assertTrue(any(e["type"] == "text" and e["thought"] for e in turn))
            self.assertEqual([e["status"] for e in turn if e["type"] == "tool"], ["in_progress", "completed"])
            self.assertEqual(conn.state, "ready")
            await conn.shutdown()
        self.run_async(go())

    def test_models_are_chosen_remembered_and_refusals_revert(self):
        async def go():
            conn, events = await self.connect()
            self.assertEqual(conn.model_list()["current"], "fast")
            self.assertEqual([m["id"] for m in conn.model_list()["models"]], ["fast", "smart"])
            await conn.choose_model("smart")
            await self.wait(events, lambda e: e["type"] == "config_finished")
            self.assertEqual(acp_agents.load_settings()["agent_models"], {"fake": "smart"})
            out, _, _ = await self.turn(conn, events, "hi")
            self.assertTrue(out.startswith("echo[smart"))
            start = len(events)
            await conn.set_config_option("effort", "bad")
            done = await self.wait(events, lambda e: e["type"] == "config_finished", start)
            self.assertFalse(done["ok"])
            self.assertEqual(conn.current_config[1]["currentValue"], "low")
            await conn.shutdown()
            # A new session puts the remembered model back
            conn2, events2 = await self.connect()
            await self.wait(events2, lambda e: e["type"] == "config_finished")
            self.assertEqual(conn2.model_list()["current"], "smart")
            await conn2.shutdown()
        self.run_async(go())

    def test_the_gate(self):
        async def go():
            conn, events = await self.connect()
            # Default mode "edits": a mindmap tool runs without asking
            out, _, turn = await self.turn(conn, events, "permission")
            self.assertEqual(out, "permission:yes")
            self.assertTrue(any(e["type"] == "permission_auto" for e in turn))
            # Anything else asks; the user's answer goes back
            start = len(events)
            await conn.prompt({"text": "permission shell"})
            ask = await self.wait(events, lambda e: e["type"] == "permission", start)
            self.assertEqual(ask["title"], "rm -rf /")
            await conn.answer_permission(ask["key"], "no")
            await self.wait(events, lambda e: e["type"] == "turn_ended", start)
            self.assertIn("permission:no", "".join(e.get("text", "") for e in events[start:]))
            # "ask" asks even for mindmap tools; Always is remembered for the agent
            acp_agents.update_settings(agent_permissions={"fake": "ask"})
            start = len(events)
            await conn.prompt({"text": "permission"})
            ask = await self.wait(events, lambda e: e["type"] == "permission", start)
            await conn.answer_permission(ask["key"], "always")
            await self.wait(events, lambda e: e["type"] == "turn_ended", start)
            self.assertEqual(acp_agents.load_settings()["always_allow"]["fake"], ["mcp__squirrelmap-app__mindmap_add_idea"])
            out, _, turn = await self.turn(conn, events, "permission")
            self.assertEqual(out, "permission:always")
            await conn.shutdown()
        self.run_async(go())

    def test_cancel_queue_and_send_now(self):
        async def go():
            conn, events = await self.connect()
            start = len(events)
            await conn.prompt({"text": "slow"})
            await self.wait(events, lambda e: e["type"] == "text", start)
            await conn.prompt({"text": "next one"})
            self.assertEqual(next(e for e in events[start:] if e["type"] == "queued")["count"], 1)
            await conn.send_queued_now()
            ended = await self.wait(events, lambda e: e["type"] == "turn_ended", start)
            self.assertEqual(ended["reason"], "cancelled")
            second = await self.wait(events, lambda e: e["type"] == "text" and "echo" in e["text"], start)
            self.assertIn(acp.INTERRUPT_NOTE, second["text"])
            self.assertIn("next one", second["text"])
            await self.wait(events, lambda e: e["type"] == "turn_ended" and e is not ended, start)
            # Cancelling an idle session does nothing
            await conn.cancel()
            self.assertIsNone(conn.cancelling)
            self.assertEqual(conn.state, "ready")
            await conn.shutdown()
        self.run_async(go())

    def test_an_agent_that_ignores_cancel_is_disconnected(self):
        async def go():
            conn, events = await self.connect()
            start = len(events)
            await conn.prompt({"text": "hang"})
            await self.wait(events, lambda e: e["type"] == "text", start)
            await conn.cancel()
            gone = await self.wait(events, lambda e: e["type"] == "exited", start, timeout=acp.CANCEL_GRACE + 5)
            self.assertIn("did not stop", " ".join(gone["tail"]))
            self.assertEqual(conn.state, "exited")
            self.assertIsNotNone(conn.proc.returncode)
        self.run_async(go())

    def test_login_required_and_messages_while_starting(self):
        async def go():
            events = []

            async def emit(e):
                events.append(e)

            conn = acp.AcpConnection({"id": "fake", "name": "Fake", "argv": [sys.executable, FAKE]}, self.tmp.name, None, emit)
            await conn.start()
            await conn.prompt({"text": "early"})  # before the agent is ready: waits, then goes
            out = await self.wait(events, lambda e: e["type"] == "text" and "echo" in e["text"])
            self.assertIn("early", out["text"])
            await self.wait(events, lambda e: e["type"] == "turn_ended")
            start = len(events)
            await conn.prompt({"text": "auth"})
            need = await self.wait(events, lambda e: e["type"] == "auth_required", start)
            self.assertEqual(need["methods"][0]["kind"], "terminal")
            self.assertEqual(conn.state, "needs_auth")
            self.assertEqual(next(e for e in events[start:] if e["type"] == "turn_ended")["reason"], "auth")
            await conn.shutdown()
        self.run_async(go())

    def test_a_saved_session_is_loaded(self):
        async def go():
            conn, events = await self.connect(load_session="old-1", history=[{"role": "user", "content": "before"}])
            ready = next(e for e in events if e["type"] == "ready")
            self.assertEqual((ready["session_id"], ready["loaded"]), ("old-1", True))
            out, _, _ = await self.turn(conn, events, "again")
            self.assertNotIn("before", out)  # the agent has the history itself
            # Another chat without a session to load: a new one, primed with its history
            start = len(events)
            await conn.load(None, [{"role": "user", "content": "earlier words"}])
            ready = await self.wait(events, lambda e: e["type"] == "ready", start)
            self.assertFalse(ready["loaded"])
            out, _, _ = await self.turn(conn, events, "go on")
            self.assertIn("earlier words", out)
            await conn.shutdown()
        self.run_async(go())

    def test_an_agent_that_cannot_start(self):
        async def go():
            events = []

            async def emit(e):
                events.append(e)

            conn = acp.AcpConnection({"id": "x", "name": "X", "argv": [os.path.join(self.tmp.name, "missing")]}, self.tmp.name, None, emit)
            await conn.start()
            self.assertEqual(conn.state, "failed")
            self.assertTrue(events[-1]["starting"])
        self.run_async(go())


if __name__ == "__main__":
    unittest.main()
