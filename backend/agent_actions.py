"""
Commands the AI agent can run on the user's mindmap.

The agent (any provider: Claude, AGY, Ollama, ...) appends a fenced block to its reply:

    ```squirrelmap-actions
    [{"action": "delete_idea", "id": "chronoflow"}]
    ```

The backend parses and executes the block, removes it from the visible reply and reports the outcome.
Deleted notes are copied to a trash folder first so nothing is lost by accident.
"""
import json
import os
import re
import shutil
from datetime import datetime
from typing import Any, Dict, List, Optional, Tuple

import yaml

from backend import database
from backend.models import IdeaEdge, IdeaNode, BOMItem

ACTION_BLOCK_RE = re.compile(r"```squirrelmap-actions\s*\n(.*?)```", re.DOTALL)

COMMAND_REFERENCE = """SQUIRRELMAP COMMANDS (you CAN change the mindmap - do not tell the user to do it by hand):
To perform changes, end your reply with ONE fenced block of JSON actions. SquirrelMap executes them right after your reply.
```squirrelmap-actions
[
  {"action": "delete_idea", "id": "<project id>"},
  {"action": "update_idea", "id": "<project id>", "title": "...", "category": "...", "status": "concept|prototyping|in-progress|completed|archived",
   "description": "...", "tags": ["replace","all"], "add_tags": ["append"], "content_markdown": "full new note body",
   "append_markdown": "text added to the end of the note",
   "bom": [{"item": "Part", "qty": 1, "notes": ""}],          // replaces the whole BOM
   "add_bom": [{"item": "Part", "qty": 2, "notes": ""}],      // adds / increases quantity
   "remove_bom": ["Part name"]},
  {"action": "add_connection", "source": "<id>", "target": "<id>", "relation_type": "synergy|shared_bom|depends_on|subproject|related", "weight": 0.5, "description": "why", "shared_parts": ["Part"]},
  {"action": "remove_connection", "source": "<id>", "target": "<id>"},
  {"action": "merge_ideas", "keep_id": "<id>", "remove_id": "<id>"},  // moves note/BOM/tags/connections of remove_id into keep_id, then deletes remove_id
  {"action": "rename_category", "from": "Old Category", "to": "New Category"},  // every project in the category; an existing name merges them
  {"action": "rename_tag", "from": "old-tag", "to": "new-tag"}   // on every project; "to": "" removes the tag
]
```
Rules: the block must be strictly valid JSON (no comments, no trailing commas). Use the exact project ids from the PROJECT INDEX. Only include fields you want to change. Use the block only when the user asked for a change.
To CREATE a new project, do NOT use an action: write the project note with YAML frontmatter as described below and SquirrelMap saves it.
The note is saved before the actions run, so in the same reply you can link the new project with add_connection, using its title as the id.
Deleted projects are moved to a trash folder, so a mistake can be undone by the user. After the block do not write anything else."""


def build_project_index(max_items: int = 300) -> str:
    """Compact overview of all projects (ids, titles, status, connections) for the agent prompt."""
    try:
        ideas = database.get_all_ideas()
        edges = database.get_all_edges()
    except Exception as e:
        return f"(project index unavailable: {e})"
    links: Dict[str, List[str]] = {}
    for e in edges:
        links.setdefault(e.source, []).append(e.target)
        links.setdefault(e.target, []).append(e.source)
    if not ideas:
        return "PROJECT INDEX: (no projects yet)"
    lines = ["PROJECT INDEX (id | title | category | status | BOM items | connected to):"]
    for i in ideas[:max_items]:
        lines.append(f"- {i.id} | {i.title} | {i.category} | {i.status} | {len(i.bom)} | {', '.join(sorted(set(links.get(i.id, [])))) or '-'}")
    if len(ideas) > max_items:
        lines.append(f"... and {len(ideas) - max_items} more")
    return "\n".join(lines)


def extract_actions(text: str) -> Tuple[str, List[Dict[str, Any]], Optional[str]]:
    """Returns (text without the action block, actions, parse_error)."""
    actions: List[Dict[str, Any]] = []
    error = None
    for m in ACTION_BLOCK_RE.finditer(text or ""):
        try:
            data = json.loads(m.group(1).strip())
            if isinstance(data, dict):
                data = data.get("actions", [data])
            if isinstance(data, list):
                actions.extend(a for a in data if isinstance(a, dict))
        except Exception as e:
            error = f"Could not read the action block: {e}"
    return ACTION_BLOCK_RE.sub("", text or "").strip(), actions, error


def _resolve(ref: Any):
    """Finds a project by id, or falls back to an exact (case-insensitive) title match."""
    if not ref:
        return None
    ref = str(ref).strip()
    idea = database.get_idea_by_id(ref)
    if idea:
        return idea
    low = ref.lower()
    for i in database.get_all_ideas():
        if i.title.strip().lower() == low or i.id.lower() == low:
            return i
    return None


def _split_frontmatter(raw: str) -> Tuple[Dict[str, Any], str]:
    parts = re.split(r"^---\s*$", raw, maxsplit=2, flags=re.MULTILINE)
    if raw.startswith("---") and len(parts) >= 3:
        return yaml.safe_load(parts[1]) or {}, parts[2]
    return {}, raw


def _trash(idea_id: str):
    src = os.path.join(database.IDEAS_DIR, f"{idea_id}.md")
    if not os.path.isfile(src):
        return
    trash_dir = os.path.join(os.path.dirname(database.IDEAS_DIR), "trash")
    os.makedirs(trash_dir, exist_ok=True)
    dest = os.path.join(trash_dir, f"{idea_id}.{datetime.now().strftime('%Y%m%d-%H%M%S')}.md")
    shutil.copy2(src, dest)
    # Links from other projects live in their notes and are removed on delete; keep them for a restore
    incoming = [e for e in database.get_all_edges() if e.target == idea_id and e.source != idea_id]
    if incoming:
        with open(dest, encoding="utf-8") as f:
            front, body = _split_frontmatter(f.read())
        front["incoming_connections"] = [{"source": e.source, "relation": e.relation_type, "notes": e.description or "",
                                          "shared_parts": e.shared_parts, "weight": e.weight} for e in incoming]
        with open(dest, "w", encoding="utf-8") as f:
            f.write(f"---\n{yaml.dump(front, sort_keys=False, allow_unicode=True)}---{body}")


def _bom_from(items: Any) -> List[BOMItem]:
    out = []
    for b in items or []:
        if isinstance(b, str):
            out.append(BOMItem(item=b))
        elif isinstance(b, dict) and b.get("item"):
            try:
                qty = max(1, int(b.get("qty", 1)))
            except (TypeError, ValueError):
                qty = 1
            out.append(BOMItem(item=str(b["item"]), qty=qty, notes=str(b.get("notes", "") or ""), link=str(b.get("link", "") or "")))
    return out


def _do_delete(a):
    idea = _resolve(a.get("id"))
    if not idea:
        return False, f"delete_idea: project '{a.get('id')}' not found"
    _trash(idea.id)
    database.delete_idea(idea.id)
    return True, f"Deleted project **{idea.title}** (`{idea.id}`) - a copy is in the trash folder"


def _do_update(a):
    idea = _resolve(a.get("id"))
    if not idea:
        return False, f"update_idea: project '{a.get('id')}' not found"
    changed = []
    for f in ("title", "category", "description"):
        if isinstance(a.get(f), str) and a[f].strip():
            setattr(idea, f, a[f].strip())
            changed.append(f)
    if a.get("status"):
        idea.status = IdeaNode_status(a["status"])
        changed.append("status")
    if isinstance(a.get("tags"), list):
        idea.tags = [str(t) for t in a["tags"]]
        changed.append("tags")
    if isinstance(a.get("add_tags"), list):
        idea.tags = list(dict.fromkeys(idea.tags + [str(t) for t in a["add_tags"]]))
        changed.append("tags")
    if isinstance(a.get("content_markdown"), str):
        idea.content_markdown = a["content_markdown"]
        changed.append("note")
    if isinstance(a.get("append_markdown"), str) and a["append_markdown"].strip():
        idea.content_markdown = (idea.content_markdown.rstrip() + "\n\n" + a["append_markdown"].strip() + "\n")
        changed.append("note")
    if isinstance(a.get("bom"), list):
        idea.bom = _bom_from(a["bom"])
        changed.append("BOM")
    if isinstance(a.get("add_bom"), list):
        by_name = {b.item.strip().lower(): b for b in idea.bom}
        for nb in _bom_from(a["add_bom"]):
            ex = by_name.get(nb.item.strip().lower())
            if ex:
                ex.qty += nb.qty
            else:
                idea.bom.append(nb)
                by_name[nb.item.strip().lower()] = nb
        changed.append("BOM")
    if isinstance(a.get("remove_bom"), list):
        drop = {str(x).strip().lower() for x in a["remove_bom"]}
        idea.bom = [b for b in idea.bom if b.item.strip().lower() not in drop]
        changed.append("BOM")
    if not changed:
        return False, f"update_idea: nothing to change for '{idea.id}'"
    if a.get("title") and not idea.name == idea.title:
        idea.name = idea.title
    database.save_or_update_idea(idea)
    return True, f"Updated **{idea.title}** ({', '.join(dict.fromkeys(changed))})"


def IdeaNode_status(v: str) -> str:
    from backend.models import IdeaNode
    return IdeaNode(id="x", title="x", status=v).status


def _do_connect(a):
    s, t = _resolve(a.get("source")), _resolve(a.get("target"))
    if not s or not t:
        return False, f"add_connection: could not find '{a.get('source') if not s else a.get('target')}'"
    if s.id == t.id:
        return False, "add_connection: cannot connect a project to itself"
    rel = a.get("relation_type") if a.get("relation_type") in ("shared_bom", "synergy", "depends_on", "subproject", "related") else "synergy"
    try:
        w = min(1.0, max(0.0, float(a.get("weight", 0.5))))
    except (TypeError, ValueError):
        w = 0.5
    parts = [str(x) for x in a.get("shared_parts") or [] if str(x).strip()] if isinstance(a.get("shared_parts"), list) else []
    database.insert_edge(IdeaEdge(source=s.id, target=t.id, weight=w, relation_type=rel,
                                  description=str(a.get("description", "") or ""), shared_parts=parts))
    return True, f"Connected **{s.title}** -> **{t.title}** ({rel})"


def _do_disconnect(a):
    s, t = _resolve(a.get("source")), _resolve(a.get("target"))
    if not s or not t:
        return False, f"remove_connection: could not find '{a.get('source') if not s else a.get('target')}'"
    database.delete_edge(s.id, t.id)
    return True, f"Removed connection between **{s.title}** and **{t.title}**"


def _do_merge(a):
    keep, gone = _resolve(a.get("keep_id")), _resolve(a.get("remove_id"))
    if not keep or not gone:
        return False, f"merge_ideas: could not find '{a.get('keep_id') if not keep else a.get('remove_id')}'"
    if keep.id == gone.id:
        return False, "merge_ideas: keep_id and remove_id are the same project"
    by_name = {b.item.strip().lower(): b for b in keep.bom}
    for b in gone.bom:
        ex = by_name.get(b.item.strip().lower())
        if ex:
            ex.qty = max(ex.qty, b.qty)
        else:
            keep.bom.append(b)
    keep.tags = list(dict.fromkeys(keep.tags + gone.tags))
    gone_note = re.sub(r"^#\s+.*\n", "", (gone.content_markdown or "").strip(), count=1).strip()
    if gone_note:
        keep.content_markdown = f"{(keep.content_markdown or '').rstrip()}\n\n## Merged from {gone.title}\n\n{gone_note}\n"
    edges = database.get_all_edges()
    database.save_or_update_idea(keep)
    for e in edges:
        if gone.id in (e.source, e.target):
            other = e.target if e.source == gone.id else e.source
            if other != keep.id:
                database.insert_edge(IdeaEdge(source=keep.id, target=other, weight=e.weight, relation_type=e.relation_type,
                                              description=e.description, shared_parts=e.shared_parts))
    _trash(gone.id)
    database.delete_idea(gone.id)
    return True, f"Merged **{gone.title}** into **{keep.title}**"


def _do_rename_category(a):
    old, new = str(a.get("from") or "").strip(), str(a.get("to") or "").strip()
    if not old or not new:
        return False, "rename_category: 'from' and 'to' are required"
    changed = [i for i in database.get_all_ideas() if i.category.strip().lower() == old.lower()]
    if not changed:
        return False, f"rename_category: no projects in category '{old}'"
    for idea in changed:
        idea.category = new
        database.save_or_update_idea(idea)
    return True, f"Moved {len(changed)} project{'s' if len(changed) != 1 else ''} from category **{old}** to **{new}**"


def _do_rename_tag(a):
    old, new = str(a.get("from") or "").strip(), str(a.get("to") or "").strip()
    if not old:
        return False, "rename_tag: 'from' is required"
    changed = [i for i in database.get_all_ideas() if any(t.strip().lower() == old.lower() for t in i.tags)]
    if not changed:
        return False, f"rename_tag: no projects tagged '{old}'"
    for idea in changed:
        tags = [new if t.strip().lower() == old.lower() else t for t in idea.tags]
        idea.tags = list(dict.fromkeys(t for t in tags if t))
        database.save_or_update_idea(idea)
    what = f"renamed to **{new}**" if new else "removed"
    return True, f"Tag **{old}** {what} on {len(changed)} project{'s' if len(changed) != 1 else ''}"


HANDLERS = {
    "delete_idea": _do_delete,
    "update_idea": _do_update,
    "add_connection": _do_connect,
    "remove_connection": _do_disconnect,
    "merge_ideas": _do_merge,
    "rename_category": _do_rename_category,
    "rename_tag": _do_rename_tag,
}


# ---------------------------------------------------------------------------
# Trash: deleted projects (by the user or the agent) can be restored
# ---------------------------------------------------------------------------

def trash_dir() -> str:
    return os.path.join(os.path.dirname(database.IDEAS_DIR), "trash")


def trash_idea(idea_id: str) -> bool:
    """Deletes a project after keeping a copy of its note in the trash folder."""
    _trash(idea_id)
    return database.delete_idea(idea_id)


def list_trash() -> List[Dict[str, Any]]:
    folder = trash_dir()
    if not os.path.isdir(folder):
        return []
    out = []
    for name in os.listdir(folder):
        m = re.match(r"^(.+)\.(\d{8}-\d{6})\.md$", name)
        if not m:
            continue
        data = database.parse_markdown_file(os.path.join(folder, name)) or {}
        deleted = datetime.strptime(m.group(2), "%Y%m%d-%H%M%S").isoformat()
        out.append({"file": name, "id": m.group(1), "title": data.get("title") or m.group(1),
                    "category": data.get("category", ""), "deleted_at": deleted})
    return sorted(out, key=lambda x: x["deleted_at"], reverse=True)


def empty_trash() -> int:
    """Deletes every trashed note for good. Returns how many were removed."""
    folder = trash_dir()
    if not os.path.isdir(folder):
        return 0
    removed = 0
    for name in os.listdir(folder):
        if re.match(r"^(.+)\.(\d{8}-\d{6})\.md$", name):
            os.remove(os.path.join(folder, name))
            removed += 1
    return removed


def restore_from_trash(file_name: str) -> Tuple[bool, str, Optional[str]]:
    """Restores a trashed note (with its own links to projects that still exist). Returns (ok, message, id)."""
    name = os.path.basename(file_name or "")
    path = os.path.join(trash_dir(), name)
    if not name.endswith(".md") or not os.path.isfile(path):
        return False, "Trash entry not found", None
    data = database.parse_markdown_file(path)
    if not data:
        return False, "Could not read the trashed note", None
    idea_id = data["id"]
    if database.get_idea_by_id(idea_id):  # the id was taken again meanwhile
        n = 2
        while database.get_idea_by_id(f"{idea_id}-{n}"):
            n += 1
        idea_id = f"{idea_id}-{n}"
    idea = IdeaNode(id=idea_id, title=data["title"], category=data["category"], status=data["status"],
                    description=data["description"], content_markdown=data["content_markdown"], tags=data["tags"],
                    bom=[BOMItem(**b) for b in data["bom"]], created_at=str(data.get("created_at") or "") or None)
    database.save_or_update_idea(idea)
    with open(path, encoding="utf-8") as f:
        incoming = _split_frontmatter(f.read())[0].get("incoming_connections") or []
    links = [(idea_id, c.get("target"), c) for c in data.get("connections") or [] if isinstance(c, dict)]
    links += [(c.get("source"), idea_id, c) for c in incoming if isinstance(c, dict)]
    for source, target, c in links:
        other = target if source == idea_id else source
        if not other or not database.get_idea_by_id(other):
            continue
        rel = c.get("relation") or c.get("relation_type")
        try:
            weight = min(1.0, max(0.0, float(c.get("weight", 0.5))))
        except (TypeError, ValueError):
            weight = 0.5
        database.insert_edge(IdeaEdge(source=source, target=target, weight=weight,
                                      relation_type=rel if rel in ("shared_bom", "synergy", "depends_on", "subproject", "related") else "synergy",
                                      description=str(c.get("notes") or c.get("description") or ""),
                                      shared_parts=[str(x) for x in c.get("shared_parts") or []]))
    os.remove(path)
    return True, f"Restored **{idea.title}**", idea_id


def save_new_projects(text: str) -> Tuple[List[IdeaNode], List[Tuple[bool, str]], List[Dict[str, Any]]]:
    """Saves project notes the agent drafted with YAML frontmatter.
    Returns (created projects, problems, add_connection actions for the notes' `connections`).
    A note for a project that already exists is not saved: overwriting would silently replace the user's note."""
    created: List[IdeaNode] = []
    problems: List[Tuple[bool, str]] = []
    links: List[Dict[str, Any]] = []
    for raw in database.extract_note_blocks(text):
        data = database.parse_markdown_string(raw)
        if not data:
            continue
        existing = _resolve(data["id"]) or _resolve(data["title"])
        if existing:
            problems.append((False, f"Not saved as a new project: **{existing.title}** (`{existing.id}`) already exists - ask me to update it instead"))
            continue
        idea = IdeaNode(**data)
        database.save_or_update_idea(idea)
        created.append(idea)
        conns = data.get("connections")
        for c in conns if isinstance(conns, list) else []:
            target = c.get("target") if isinstance(c, dict) else c
            if target:
                link = {"action": "add_connection", "source": idea.id, "target": target}
                if isinstance(c, dict):
                    link["relation_type"] = c.get("relation") or c.get("relation_type")
                    link["description"] = c.get("notes") or c.get("description") or ""
                links.append(link)
    return created, problems, links


def run_actions(actions: List[Dict[str, Any]]) -> List[Tuple[bool, str]]:
    results = []
    for a in actions[:50]:
        handler = HANDLERS.get(str(a.get("action", "")).strip())
        if not handler:
            results.append((False, f"Unknown action '{a.get('action')}'"))
            continue
        try:
            results.append(handler(a))
        except Exception as e:
            results.append((False, f"{a.get('action')} failed: {type(e).__name__}: {e}"))
    return results


def process_response(text: str) -> Tuple[str, List[Tuple[bool, str]], List[IdeaNode]]:
    """Saves new project notes and executes any action block in an agent reply.
    Notes are saved first so actions can link the projects created in the same reply.
    Returns (reply to show, action results, created projects)."""
    clean, actions, err = extract_actions(text)
    created, results, links = save_new_projects(clean)
    results += run_actions(links + actions)
    if err:
        results.append((False, err))
    if not results:
        return text, [], created
    summary = "\n".join(f"> {'✅' if ok else '⚠️'} {msg}" for ok, msg in results)
    return f"{clean}\n\n> 🐿️ **SquirrelMap actions**\n{summary}".strip(), results, created
