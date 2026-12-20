import asyncio
import json
import os
import re
import urllib.error
import urllib.request
from typing import Optional, Dict, Any, List

from backend.database import DATA_DIR as _DB_DATA_DIR, IDEAS_DIR
from backend import agent_actions, acp_agents, acp_client

# DATA_DIR may be unset (dev mode); fall back to the ideas folder's parent
DATA_DIR = _DB_DATA_DIR or os.path.dirname(IDEAS_DIR)


def _http_error_text(e: Exception) -> str:
    """Includes the response body of HTTP errors (e.g. 'invalid API key'), not just the status line."""
    if isinstance(e, urllib.error.HTTPError):
        try:
            body = e.read().decode("utf-8", "replace").strip()[:300]
        except Exception:
            body = ""
        return f"HTTP {e.code} {e.reason}" + (f": {body}" if body else "")
    return str(e)


def _parse_json_reply(raw_output: str) -> Dict[str, Any]:
    cleaned = re.sub(r"^```json\s*", "", raw_output, flags=re.MULTILINE)
    cleaned = re.sub(r"^```\s*", "", cleaned, flags=re.MULTILINE)
    cleaned = re.sub(r"\s*```$", "", cleaned, flags=re.MULTILINE).strip()
    json_match = re.search(r"(\{.*\})", cleaned, re.DOTALL)
    return json.loads(json_match.group(1) if json_match else cleaned)


async def _chat_agent(agent: Optional[str]) -> str:
    """The ACP agent to use when none is given: the chat's (default, else last used, else first installed)."""
    if agent:
        return agent
    return (await acp_agents.discover())["default"]


def _saved_model(agent: str, model: Optional[str]) -> Optional[str]:
    return model or acp_agents.load_settings()["agent_models"].get(agent)


def referenced_context(referenced_ideas: Optional[List[Dict[str, Any]]]) -> str:
    referenced_context = ""
    if referenced_ideas:
        ref_texts = []
        for r in referenced_ideas:
            title = r.get("title", "Untitled")
            category = r.get("category", "General")
            status = r.get("status", "concept")
            desc = r.get("description", "")
            tags = ", ".join(r.get("tags", []))
            bom_items = ", ".join([f"{b.get('item')} (x{b.get('qty', 1)})" for b in r.get("bom", [])]) or "None"
            ref_texts.append(
                f"--- Referenced Context Project: {title} ---\n"
                f"Category: {category} | Status: {status} | Tags: {tags}\n"
                f"Description: {desc}\n"
                f"Bill of Materials (BOM): {bom_items}"
            )
        referenced_context = "USER REFERENCED CONTEXT PROJECTS (The user tagged these cards):\n" + "\n\n".join(ref_texts) + "\n\n"
    return referenced_context


def voice_directive(is_voice: bool) -> str:
    if not is_voice:
        return ""
    voice_directive = """
[VOICE TRANSCRIPTION DIRECTIVE - WHISPER SPEECH-TO-PROJECT SYNTHESIS]
The user message below was transcribed from a spoken recording using Whisper AI.
Spoken descriptions are naturally loosely structured, full of tangents, side notes, and stream-of-consciousness brainstorming.
Your task is to:
1. STRUCTURE INTO A PROPER PROJECT:
   - Identify the primary project concept and give it a crisp, memorable Project Title.
   - Suggest or assign a fitting Category (from existing categories or invent a fresh one if it breaks new ground).
   - Core Concept & Objectives: Summarize what the user is trying to build.
   - Key Features: Organized, bulleted list of functionality.
   - Implementation / Prototyping Roadmap: Practical steps to assemble or code it.
   - Preliminary Bill of Materials (BOM): List specific parts, sensors, modules, mechanical hardware, or materials mentioned or implied.
2. EXTRACT OPEN QUESTIONS, ISSUES & TANGENTS:
   At the very end of your response, create a dedicated markdown section:
   ### ❓ Open Questions, Tangents & Unresolved Ideas
   Extract and highlight every tangent, unresolved doubt, alternative direction, or question the user mentioned during their speech, and provide your constructive recommendation or resolution for each one.
"""
    return voice_directive


def turn_text(message: str, referenced_ideas: Optional[List[Dict[str, Any]]] = None, is_voice: bool = False) -> str:
    """One chat message for an ACP agent: the voice directive and the projects the user tagged go before it."""
    return f"{voice_directive(is_voice)}{referenced_context(referenced_ideas)}{message}".strip()


class AntigravityClient:
    """Brainstorm, link evaluation and the HTTP chat providers (Ollama, OpenAI-compatible, custom).
    Coding agents (Claude Code, Antigravity, OpenCode, ...) are reached over ACP: backend/acp_client.py."""

    async def brainstorm_idea(
        self,
        idea_prompt: str,
        category: Optional[str] = None,
        existing_categories: Optional[List[str]] = None,
        model: Optional[str] = None,
        agent: Optional[str] = None
    ) -> Dict[str, Any]:
        """Expands an informal idea into a structured project node with category, tags, BOM, and markdown.
        Retries with the parse error when the agent's JSON is invalid."""
        agent = await _chat_agent(agent)
        if not agent:
            return {"success": False, "error": "No ACP agent installed. Open the chat settings to set one up."}
        model = _saved_model(agent, model)
        cats_str = ", ".join(existing_categories) if existing_categories else "General"

        if category and category.strip():
            cat_guidance = f'The user preferred category is: "{category.strip()}". Use this category or a refined version.'
        else:
            cat_guidance = (
                f"Existing categories in the mindmap: [{cats_str}].\n"
                "You are FREE and encouraged to assign one of these existing categories OR invent a fresh, distinct category "
                "if this project opens a new domain or theme."
            )

        base_prompt = f"""You are the Creative Idea Mindmap Architect.
The user wants to add an idea/project to their creative mindmap:
"{idea_prompt}"

Category Instructions:
{cat_guidance}

Respond ONLY with valid JSON matching this schema:
{{
  "title": "Descriptive Project Name",
  "category": "Category Name",
  "description": "Concise 2-3 sentence overview of what this project does and why it is cool.",
  "tags": ["tag1", "tag2", "tag3"],
  "bom": [
    {{"item": "Component or Material name", "qty": 1, "specs": "Key specification (e.g. 5V 2A, 10k resistor)"}},
    {{"item": "Another part", "qty": 2, "specs": "..."}}
  ],
  "markdown_content": "# Clean Descriptive Project Title\n\n## Concept & Objectives\nDetailed notes...\n\n## Key Features\n- ...\n\n## Assembly & Implementation Plan\n..."
}}"""

        current_prompt = base_prompt
        last_error = None
        max_attempts = 3
        for attempt in range(1, max_attempts + 1):
            try:
                print(f"[Brainstorm ({agent}/{model or 'default'}) Attempt {attempt}/{max_attempts}]", flush=True)
                raw_output, used = await acp_client.run_once(agent, current_prompt, acp_agents.work_dir(), model, timeout=180.0)
            except asyncio.TimeoutError:
                return {"success": False, "error": "The agent did not answer within 3 minutes."}
            except Exception as e:
                return {"success": False, "error": f"Brainstorm error: {e}"}
            try:
                parsed = _parse_json_reply(raw_output)
                return {"success": True, "data": parsed, "model": used, "agent": agent, "attempts": attempt}
            except (json.JSONDecodeError, AttributeError) as jde:
                last_error = f"JSON parse error: {jde}"
                print(f"[Brainstorm Attempt {attempt} JSON Error]: {last_error}", flush=True)
                current_prompt = (
                    f"{base_prompt}\n\n"
                    f"[SYSTEM SELF-CORRECTION: Your previous output was not valid JSON ({jde}). "
                    f"Raw output snippet:\n{raw_output[:250]}\n"
                    f"Please fix any unescaped quotes or missing brackets, and return strictly valid JSON ONLY.]"
                )
        return {"success": False, "error": f"Failed to parse AI JSON response after {max_attempts} attempts: {last_error}"}

    async def evaluate_link(
        self,
        idea_a: Dict[str, Any],
        idea_b: Dict[str, Any],
        model: Optional[str] = None,
        agent: Optional[str] = None
    ) -> Dict[str, Any]:
        """Analyzes connection and shared parts between two ideas."""
        agent = await _chat_agent(agent)
        if not agent:
            return {"success": False, "error": "No ACP agent installed"}

        prompt = f"""Analyze the creative/engineering connection between two mindmap ideas:

Project A: {idea_a.get('title')} ({idea_a.get('category')}): {idea_a.get('description')}
BOM A: {json.dumps(idea_a.get('bom', []))}

Project B: {idea_b.get('title')} ({idea_b.get('category')}): {idea_b.get('description')}
BOM B: {json.dumps(idea_b.get('bom', []))}

Determine:
1. 'relation_type': 'shared_bom' | 'synergy' | 'depends_on' | 'subproject' | 'related'
2. 'shared_parts': array of component names that can be bought together or shared
3. 'weight': float 0.1 to 1.0 (strength of synergy)
4. 'description': 1-2 concise sentences explaining why they connect and any bulk-buy opportunity.

Respond ONLY with valid JSON:
{{
  "relation_type": "shared_bom" | "synergy" | "depends_on" | "subproject" | "related",
  "shared_parts": ["part1"],
  "weight": 0.8,
  "description": "Explanation..."
}}"""

        try:
            raw_output, _ = await acp_client.run_once(agent, prompt, acp_agents.work_dir(), _saved_model(agent, model), timeout=90.0)
            return {"success": True, "data": _parse_json_reply(raw_output)}
        except Exception as e:
            return {"success": False, "error": str(e) or "Link evaluation failed"}

    async def chat_with_agent(
        self,
        message: str,
        history: Optional[List[Dict[str, str]]] = None,
        provider: str = "ollama",
        model: Optional[str] = None,
        referenced_ideas: Optional[List[Dict[str, Any]]] = None,
        endpoint_url: Optional[str] = None,
        api_key: Optional[str] = None,
        is_voice: Optional[bool] = False
    ) -> Dict[str, Any]:
        """The HTTP chat providers: Ollama, OpenAI-compatible (codex) and custom endpoints.
        Their replies carry notes and action blocks that agent_actions applies."""
        provider = (provider or "ollama").lower()

        # The client sends its history including the message being sent; drop it so the agent does not see it twice
        history = list(history or [])
        if history and history[-1].get("role") == "user" and (history[-1].get("content") or "").strip() == message.strip():
            history.pop()

        project_index = agent_actions.build_project_index()
        command_reference = agent_actions.COMMAND_REFERENCE
        system_instruction = f"""You are the Creative Mindmap AI Partner.
Your job is to manage, connect, organize, and expand the user's creative ideas and maker projects.
Each project has a Markdown file, frontmatter metadata, a Bill of Materials (BOM), and connections.
You help brainstorm, audit BOM parts for bulk purchasing synergies, link related projects, and curate ideas.
You have full authority to suggest or create new project categories whenever ideas branch into new topics or domains. In SquirrelMap, categories are open-ended and dynamically generated from the projects.

WORKING DIRECTORY & PROJECT VAULT:
Your working directory is: {DATA_DIR}
Project Markdown files are stored in: {IDEAS_DIR}. You may read them, but NEVER edit or delete files yourself - use the SquirrelMap commands below.

{project_index}

{command_reference}

WHEN THE USER ASKS YOU TO CREATE, ADD, OR STASH A PROJECT:
1. Always format your project note with full YAML frontmatter and structured markdown:
---
title: Project Title
status: concept
category: Category Name
tags: [tag1, tag2]
connections: []
---

# Project Title
1-2 sentence overview and objectives.

## Features
- Key bulleted features

## BOM
| Item | Qty | Notes |
| --- | --- | --- |

2. Do NOT try to write or edit any files yourself. SquirrelMap saves and indexes the project automatically from your reply.
3. Always include the complete Markdown block (with YAML frontmatter) in your response, wrapped in a ```markdown code fence.
Always be concise, practical, creative, and reference specific components and connections."""

        referenced_context_text = referenced_context(referenced_ideas)
        voice_directive_text = voice_directive(bool(is_voice))
        last_error = None
        max_attempts = 3

        if provider == "ollama":
            url = endpoint_url or "http://localhost:11434/api/chat"
            selected_model = model or "llama3.1:8b"

            for attempt in range(1, max_attempts + 1):
                ollama_messages = [{"role": "system", "content": f"{system_instruction}\n{voice_directive_text}\n\n{referenced_context_text}"}]
                for h in history[-6:]:
                    ollama_messages.append({"role": h.get("role", "user"), "content": h.get("content", "")})
                ollama_messages.append({"role": "user", "content": message})

                payload = {
                    "model": selected_model,
                    "messages": ollama_messages,
                    "stream": False
                }
                print(f"[chat_with_agent:ollama] Attempt {attempt}/{max_attempts} to {url}...", flush=True)

                try:
                    req = urllib.request.Request(
                        url,
                        data=json.dumps(payload).encode("utf-8"),
                        headers={"Content-Type": "application/json", "User-Agent": "SquirrelMap"}
                    )
                    loop = asyncio.get_event_loop()
                    def do_request():
                        with urllib.request.urlopen(req, timeout=90.0) as resp:
                            return json.loads(resp.read().decode())
                    data = await loop.run_in_executor(None, do_request)
                    resp_text = data.get("message", {}).get("content", "").strip()

                    if not resp_text:
                        last_error = "Ollama returned empty response content"
                        if attempt < max_attempts:
                            await asyncio.sleep(1.0)
                            continue
                        return {"success": False, "error": last_error, "model": selected_model}

                    print(f"[chat_with_agent:ollama] Success on attempt {attempt}", flush=True)
                    return {"success": True, "response": resp_text, "model": selected_model, "provider": "ollama", "attempts": attempt}

                except Exception as e:
                    last_error = _http_error_text(e)
                    print(f"[chat_with_agent:ollama] Attempt {attempt} error: {last_error}", flush=True)
                    if attempt < max_attempts:
                        await asyncio.sleep(1.0)
                        continue
                    return {"success": False, "error": f"Ollama connection error: {last_error}. Ensure Ollama is running at {url}.", "model": selected_model}

            return {"success": False, "error": last_error or "Ollama error", "model": selected_model}

        # -------------------------------------------------------------
        # 5. PROVIDER: OpenAI Codex / GPT or Custom Agent Endpoint
        # -------------------------------------------------------------
        elif provider in ["codex", "custom"]:
            url = endpoint_url or "https://api.openai.com/v1/chat/completions"
            selected_model = model or ("gpt-4o" if provider == "codex" else "custom-model")
            headers = {"Content-Type": "application/json"}
            if api_key:
                headers["Authorization"] = f"Bearer {api_key}"

            for attempt in range(1, max_attempts + 1):
                messages = [{"role": "system", "content": f"{system_instruction}\n{voice_directive_text}\n\n{referenced_context_text}"}]
                for h in history[-6:]:
                    messages.append({"role": h.get("role", "user"), "content": h.get("content", "")})
                messages.append({"role": "user", "content": message})

                payload = {
                    "model": selected_model,
                    "messages": messages,
                    "temperature": 0.7
                }
                print(f"[chat_with_agent:{provider}] Attempt {attempt}/{max_attempts} to {url}...", flush=True)

                try:
                    req = urllib.request.Request(url, data=json.dumps(payload).encode("utf-8"), headers=headers)
                    loop = asyncio.get_event_loop()
                    def do_request():
                        with urllib.request.urlopen(req, timeout=90.0) as resp:
                            return json.loads(resp.read().decode())
                    data = await loop.run_in_executor(None, do_request)
                    resp_text = data["choices"][0]["message"]["content"].strip()
                    if not resp_text:
                        last_error = "API returned empty content"
                        if attempt < max_attempts:
                            await asyncio.sleep(1.0)
                            continue
                        return {"success": False, "error": last_error, "model": selected_model}

                    return {"success": True, "response": resp_text, "model": selected_model, "provider": provider, "attempts": attempt}

                except Exception as e:
                    last_error = _http_error_text(e)
                    print(f"[chat_with_agent:{provider}] Attempt {attempt} error: {last_error}", flush=True)
                    if attempt < max_attempts:
                        await asyncio.sleep(1.0)
                        continue
                    return {"success": False, "error": f"{provider.capitalize()} API error: {last_error}", "model": selected_model}

            return {"success": False, "error": last_error or "API error", "model": selected_model}

        return {"success": False, "error": f"Unknown agent provider: {provider}"}


antigravity_client = AntigravityClient()
