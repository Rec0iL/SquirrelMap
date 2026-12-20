"""Appearance plugin installs (backend/plugins.py): only the files plugin.json names are unpacked, safely."""
import io
import json
import os
import shutil
import sys
import tempfile
import unittest
import zipfile

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from backend import plugins  # noqa: E402


def make_zip(files):
    b = io.BytesIO()
    with zipfile.ZipFile(b, "w") as z:
        for name, content in files.items():
            z.writestr(name, content if isinstance(content, (bytes, str)) else json.dumps(content))
    return b.getvalue()


MANIFEST = {"id": "demo", "name": "Demo", "version": "1.0", "capabilities": ["themes@0.1", "shaders@0.2"],
            "themes": [{"id": "t", "source": "theme.json"}],
            "shaders": [{"id": "bg", "source": "bg.wgsl", "textures": [{"name": "pic", "file": "img/pic.png"}],
                         "settings": [{"id": "brightness", "min": 0, "max": 2, "default": 1}]}]}


class TestPlugins(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self._dirs = (plugins.PLUGINS_DIR, plugins.BUILTIN_DIR)
        plugins.PLUGINS_DIR = os.path.join(self.tmp, "installed")
        plugins.BUILTIN_DIR = os.path.join(self.tmp, "builtin")

    def tearDown(self):
        plugins.PLUGINS_DIR, plugins.BUILTIN_DIR = self._dirs
        shutil.rmtree(self.tmp)

    def test_install_list_remove(self):
        data = make_zip({"demo/plugin.json": MANIFEST, "demo/theme.json": {"base": "dark"}, "demo/bg.wgsl": "fn background() {}",
                         "demo/img/pic.png": b"\x89PNG", "demo/extra.exe": b"MZ", "demo/notes.txt": "not listed"})
        d = plugins.install_zip(data)
        self.assertEqual((d["id"], d["base_url"], d["builtin"]), ("demo", "/user-plugins/demo/", False))
        root = os.path.join(plugins.PLUGINS_DIR, "demo")
        found = sorted(os.path.relpath(os.path.join(dp, f), root) for dp, _, fs in os.walk(root) for f in fs)
        self.assertEqual(found, ["bg.wgsl", os.path.join("img", "pic.png"), "plugin.json", "theme.json"])  # unlisted files stay out
        self.assertEqual([p["id"] for p in plugins.list_plugins()], ["demo"])
        # Reinstalling replaces it
        plugins.install_zip(data)
        self.assertTrue(plugins.remove("demo"))
        self.assertFalse(plugins.remove("demo"))
        self.assertEqual(plugins.list_plugins(), [])

    def test_hostile_zips_are_refused(self):
        def bad(manifest, files=None, message=""):
            z = make_zip({"plugin.json": manifest, **(files or {})})
            with self.assertRaises(plugins.PluginError) as ctx:
                plugins.install_zip(z)
            self.assertIn(message, str(ctx.exception))
        theme = lambda src: {"id": "p", "capabilities": ["themes@0.1"], "themes": [{"id": "t", "source": src}]}  # noqa: E731
        bad(theme("../evil.json"), {"../evil.json": "{}"}, "plain relative path")
        bad(theme("/etc/passwd.json"), message="plain relative path")
        bad(theme("C:/x.json"), message="plain relative path")
        bad(theme("run.sh"), {"run.sh": "rm -rf ~"}, "type plugins may not contain")
        bad(theme("missing.json"), message="has no missing.json")
        bad({"id": "../x", "capabilities": ["themes@0.1"]}, message="plugin id")
        bad({"id": "p", "capabilities": ["commands@1"]}, message="themes or background shaders")
        bad({"id": "p", "capabilities": ["shaders@0.2"], "shaders": [{"id": "s", "source": "s.wgsl", "textures": [{"name": "bad name", "file": "a.png"}]}]},
            message="WGSL identifiers")
        shader = lambda st: {"id": "p", "capabilities": ["shaders@0.2"], "shaders": [{"id": "s", "source": "s.wgsl", "settings": [st]}]}  # noqa: E731
        bad(shader({"id": "x", "min": "0\" onfocus=alert(1) x=\"", "max": 1, "default": 0}), message="must be a number")
        bad(shader({"id": "x", "min": 0, "max": 1, "default": 5}), message="between its min and max")
        bad({"id": "p", "capabilities": ["themes@0.1"], "themes": ["t.json"]}, message="list of objects")
        bad({"id": "p", "capabilities": ["themes@0.1"], "name": {"html": "<b>"}}, message="must be text")
        bad({"id": "p", "capabilities": ["themes@0.1"], "description": "x" * 300000}, message="larger than 256 KB")
        with self.assertRaises(plugins.PluginError):
            plugins.install_zip(b"not a zip")
        with self.assertRaises(plugins.PluginError):
            plugins.install_zip(make_zip({"a/plugin.json": MANIFEST, "b/plugin.json": MANIFEST}))
        self.assertFalse(os.path.exists(os.path.join(self.tmp, "evil.json")))

    def test_builtin_plugins_are_listed_and_cannot_be_removed(self):
        os.makedirs(os.path.join(plugins.BUILTIN_DIR, "shipped"))
        with open(os.path.join(plugins.BUILTIN_DIR, "shipped", "plugin.json"), "w") as f:
            json.dump({**MANIFEST, "id": "shipped"}, f)
        listed = plugins.list_plugins()
        self.assertEqual([(p["id"], p["builtin"], p["base_url"]) for p in listed], [("shipped", True, "/plugins/shipped/")])
        self.assertFalse(plugins.remove("shipped"))


if __name__ == "__main__":
    unittest.main()
