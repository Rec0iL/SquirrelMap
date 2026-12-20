import unittest
import os
import sys

# Add project root to sys.path
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from backend import database
from backend.graph_engine import engine, MindmapGraphEngine
from backend import whisper_service

class TestSquirrelMapBackend(unittest.TestCase):
    def setUp(self):
        database.init_db()
        engine.reload_graph()

    def test_database_and_engine(self):
        ideas = database.get_all_ideas()
        self.assertIsInstance(ideas, list)
        data = engine.get_graph_data()
        self.assertTrue(hasattr(data, "nodes"))
        self.assertTrue(hasattr(data, "edges"))
        self.assertTrue(hasattr(data, "categories"))

    def test_acp_turn_text_carries_tagged_projects_and_voice(self):
        from backend.antigravity_client import turn_text
        self.assertEqual(turn_text("hi"), "hi")
        text = turn_text("hi", [{"title": "Lamp", "bom": [{"item": "LED", "qty": 2}]}], True)
        self.assertIn("VOICE TRANSCRIPTION DIRECTIVE", text)
        self.assertIn("Lamp", text)
        self.assertIn("LED (x2)", text)
        self.assertTrue(text.endswith("hi"))

    def test_no_reseed_when_all_deleted(self):
        conn = database.get_connection()
        cur = conn.cursor()
        cur.execute("SELECT value FROM meta WHERE key = 'has_seeded_defaults'")
        row = cur.fetchone()
        conn.close()
        self.assertIsNotNone(row)
        self.assertIn(row[0], ["true", "1"])

    def test_whisper_availability(self):
        status = whisper_service.is_whisper_available()
        self.assertIn("available", status)
        if status.get("available"):
            self.assertIn(status.get("mode"), ["module", "cli"])
            self.assertIn("cuda", status)
            self.assertIn("device", status)
            self.assertEqual(status.get("default_model"), "base")

    def test_status_normalization_and_extraction(self):
        sample = """Here is the proposal:
---
title: ChronoFlow
status: idea
category: Kinetic Art
tags: [stepper, esp32]
---
# ChronoFlow
An overview.
## BOM
| Item | Spec |
| ESP32-S3 | Controller |
"""
        extracted = database.extract_idea_from_text(sample)
        self.assertIsNotNone(extracted)
        self.assertEqual(extracted["title"], "ChronoFlow")
        self.assertEqual(extracted["status"], "concept")
        self.assertEqual(len(extracted["bom"]), 1)

    def test_chat_history_crud(self):
        cid = "test-chat-crud"
        database.save_chat_session(cid, "Hello", "claude", "sonnet",
                                   [{"role": "user", "kind": "html", "html": "hi"}], [{"role": "user", "content": "hi"}])
        self.assertTrue(any(c["id"] == cid and c["message_count"] == 1 for c in database.list_chat_sessions()))
        database.save_chat_session(cid, "Hello 2", "claude", "sonnet", [], [])
        sess = database.get_chat_session(cid)
        self.assertEqual(sess["title"], "Hello 2")
        self.assertIsNotNone(database.delete_chat_session(cid))
        self.assertIsNone(database.get_chat_session(cid))
        self.assertIsNone(database.delete_chat_session(cid))

    def test_agent_actions(self):
        from backend import agent_actions
        from backend.models import IdeaNode, BOMItem
        a = IdeaNode(id="zz-act-a", title="Act A", bom=[BOMItem(item="ESP32", qty=1)])
        b = IdeaNode(id="zz-act-b", title="Act B", tags=["x"], bom=[BOMItem(item="LED", qty=3)])
        database.save_or_update_idea(a)
        database.save_or_update_idea(b)
        try:
            reply = ("Done.\n```squirrelmap-actions\n"
                     '[{"action":"update_idea","id":"zz-act-a","add_bom":[{"item":"esp32","qty":2}],"status":"idea"},'
                     '{"action":"add_connection","source":"zz-act-a","target":"Act B"},'
                     '{"action":"merge_ideas","keep_id":"zz-act-a","remove_id":"zz-act-b"},'
                     '{"action":"delete_idea","id":"nope"}]\n```')
            shown, results, created = agent_actions.process_response(reply)
            self.assertEqual(created, [])
            self.assertNotIn("squirrelmap-actions", shown)
            self.assertEqual([ok for ok, _ in results], [True, True, True, False])
            merged = database.get_idea_by_id("zz-act-a")
            self.assertEqual({x.item.lower(): x.qty for x in merged.bom}, {"esp32": 3, "led": 3})
            self.assertIsNone(database.get_idea_by_id("zz-act-b"))
            ok, _ = agent_actions.run_actions([{"action": "delete_idea", "id": "zz-act-a"}])[0]
            self.assertTrue(ok)
            self.assertIsNone(database.get_idea_by_id("zz-act-a"))
        finally:
            database.delete_idea("zz-act-a")
            database.delete_idea("zz-act-b")

    def test_note_blocks_keep_nested_code_and_find_all_notes(self):
        reply = ("Two projects:\n\n```markdown\n---\nstatus: concept\ntitle: Note One\n---\n\n# Note One\nIntro.\n\n"
                 "```cpp\nvoid setup() {}\n```\n\nAfter the code.\n```\n\nand\n\n"
                 "```md\n---\ntitle: Note Two\n---\n# Note Two\n```\n")
        blocks = database.extract_note_blocks(reply)
        self.assertEqual(len(blocks), 2)
        self.assertIn("void setup()", blocks[0])
        self.assertIn("After the code.", blocks[0])
        self.assertEqual(database.extract_idea_from_text(reply)["title"], "Note One")

    def test_new_project_is_saved_before_actions_run(self):
        from backend import agent_actions
        from backend.models import IdeaNode
        database.save_or_update_idea(IdeaNode(id="zz-link-target", title="ZZ Link Target"))
        reply = ("```markdown\n---\ntitle: ZZ Fresh Project\ncategory: Test\n"
                 "connections:\n  - target: zz-link-target\n    relation: shared_bom\n---\n# ZZ Fresh Project\nNew.\n```\n\n"
                 "```squirrelmap-actions\n[{\"action\": \"update_idea\", \"id\": \"ZZ Fresh Project\", \"add_tags\": [\"linked\"]}]\n```")
        try:
            shown, results, created = agent_actions.process_response(reply)
            self.assertEqual([i.id for i in created], ["zz-fresh-project"])
            self.assertTrue(all(ok for ok, _ in results), results)
            self.assertIn("linked", database.get_idea_by_id("zz-fresh-project").tags)
            self.assertTrue(any(e.source == "zz-fresh-project" and e.target == "zz-link-target" and e.relation_type == "shared_bom"
                                for e in database.get_all_edges()))
            # Drafting the same project again must not overwrite it
            _, results, created = agent_actions.process_response(reply.split("\n\n```squirrelmap-actions")[0])
            self.assertEqual(created, [])
            self.assertFalse(results[0][0])
            self.assertIn("linked", database.get_idea_by_id("zz-fresh-project").tags)
        finally:
            database.delete_idea("zz-fresh-project")
            database.delete_idea("zz-link-target")

    def test_rename_category_tag_merge_note_and_trash_restore(self):
        from backend import agent_actions
        from backend.models import IdeaNode, IdeaEdge
        a = IdeaNode(id="zz-par-a", title="Par A", category="ZZ Old Cat", tags=["ZZTag", "keep"], content_markdown="# Par A\nNote A.")
        b = IdeaNode(id="zz-par-b", title="Par B", category="zz old cat", tags=["zztag"], content_markdown="# Par B\nNote B only.")
        database.save_or_update_idea(a)
        database.save_or_update_idea(b)
        try:
            results = agent_actions.run_actions([
                {"action": "rename_category", "from": "ZZ Old Cat", "to": "ZZ New Cat"},
                {"action": "rename_tag", "from": "zztag", "to": "zz-renamed"},
            ])
            self.assertTrue(all(ok for ok, _ in results), results)
            self.assertEqual({database.get_idea_by_id(i).category for i in ("zz-par-a", "zz-par-b")}, {"ZZ New Cat"})
            self.assertEqual(database.get_idea_by_id("zz-par-a").tags, ["zz-renamed", "keep"])

            ok, _ = agent_actions.run_actions([{"action": "merge_ideas", "keep_id": "zz-par-a", "remove_id": "zz-par-b"}])[0]
            self.assertTrue(ok)
            merged = database.get_idea_by_id("zz-par-a")
            self.assertIn("## Merged from Par B", merged.content_markdown)
            self.assertIn("Note B only.", merged.content_markdown)

            # A user delete goes to the trash and can be restored with its links
            database.save_or_update_idea(IdeaNode(id="zz-par-c", title="Par C"))
            database.insert_edge(IdeaEdge(source="zz-par-a", target="zz-par-c", relation_type="depends_on"))
            database.save_or_update_idea(IdeaNode(id="zz-par-d", title="Par D"))
            database.insert_edge(IdeaEdge(source="zz-par-d", target="zz-par-a", relation_type="subproject"))
            self.assertTrue(agent_actions.trash_idea("zz-par-a"))
            self.assertIsNone(database.get_idea_by_id("zz-par-a"))
            entry = next(t for t in agent_actions.list_trash() if t["id"] == "zz-par-a")
            ok, _, restored_id = agent_actions.restore_from_trash(entry["file"])
            self.assertTrue(ok)
            self.assertEqual(restored_id, "zz-par-a")
            self.assertIn("Note B only.", database.get_idea_by_id("zz-par-a").content_markdown)
            edges = database.get_all_edges()
            self.assertTrue(any(e.source == "zz-par-a" and e.target == "zz-par-c" and e.relation_type == "depends_on" for e in edges))
            # the link from another project to it comes back too
            self.assertTrue(any(e.source == "zz-par-d" and e.target == "zz-par-a" and e.relation_type == "subproject" for e in edges))
        finally:
            for i in ("zz-par-a", "zz-par-b", "zz-par-c", "zz-par-d"):
                database.delete_idea(i)
            for t in agent_actions.list_trash():
                if t["id"].startswith("zz-par-"):
                    os.remove(os.path.join(agent_actions.trash_dir(), t["file"]))

    def test_empty_trash_removes_only_trash_entries(self):
        import tempfile
        from unittest import mock
        from backend import agent_actions
        with tempfile.TemporaryDirectory() as tmp:  # never the real trash
            for name in ("zz-a.20260101-120000.md", "zz-b.20260102-120000.md", "notes.txt"):
                open(os.path.join(tmp, name), "w").close()
            with mock.patch.object(agent_actions, "trash_dir", return_value=tmp):
                self.assertEqual(agent_actions.empty_trash(), 2)
                self.assertEqual(agent_actions.list_trash(), [])
            self.assertEqual(os.listdir(tmp), ["notes.txt"])

    def test_update_check_compares_versions_and_can_be_turned_off(self):
        import asyncio, tempfile
        from unittest import mock
        from backend import updates, plugins
        self.assertTrue(updates.is_newer("v1.0.10", "1.0.9"))
        self.assertFalse(updates.is_newer("v1.0.8", "1.0.8"))
        self.assertFalse(updates.is_newer("nightly", "1.0.8"))
        self.assertFalse(updates.is_newer("v2.0.0-beta", "1.0.8"))  # pre-releases are not offered
        with tempfile.TemporaryDirectory() as tmp, mock.patch.object(plugins, "DATA_DIR", tmp), \
                mock.patch.dict(os.environ, {"SQUIRRELMAP_VERSION": "1.0.8"}):
            # a fresh cache answers without going online
            with open(os.path.join(tmp, "update-check.json"), "w") as f:
                f.write('{"checked_at": 9e12, "latest": "v1.1.0", "url": "https://evil.example/x"}')
            st = asyncio.run(updates.status())
            self.assertEqual((st["current"], st["latest"], st["newer"]), ("1.0.8", "v1.1.0", True))
            self.assertEqual(st["url"], updates.RELEASES_PAGE)  # only links to the project's own releases
            updates.set_enabled(False)
            st = asyncio.run(updates.status())
            self.assertEqual((st["enabled"], st["newer"]), (False, False))
            updates.set_enabled(True)
            self.assertTrue(updates.enabled())

if __name__ == "__main__":
    unittest.main()
