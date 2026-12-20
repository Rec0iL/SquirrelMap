# 🐿️ SquirrelMap — 3D Idea Mindmap & Sourcing Graph

> **Stash your ideas, connect your hardware, and bulk-buy your parts.**  
> SquirrelMap is an interactive 3D capability & project mindmap where every idea is backed by an individual, human-and-agent-readable **local Markdown file** (`ideas/<id>.md`) with YAML frontmatter, Bill of Materials (BOM), and relationship links.

---

## 🌟 Highlights

- **🐿️ Stash Ideas Easily**: Enter a rough thought or speak with the agent; SquirrelMap automatically categorizes your idea, extracts or estimates required hardware components, and creates a local Markdown file.
- **🛒 Cross-Project BOM Sourcing**: Identifies common parts across your builds (e.g. RP2040 microcontrollers, Noctua fans, Neodymium magnets) and computes consolidated bulk-buy recommendations so you can order hardware efficiently.
- **📝 Markdown Source of Truth**: Each idea is stored as a clean `.md` file in `ideas/`. Edit notes directly in the Web UI using the built-in Markdown editor with live preview, or edit externally in Obsidian / VSCode.
- **🤖 Bring Your Own Coding Agent**: The chat runs the agent you already have installed and signed in — Claude Code, Codex, Google Antigravity, OpenCode, GitHub Copilot, Qwen Code, goose, Mistral Vibe or any custom command — over the [Agent Client Protocol](https://agentclientprotocol.com), with the agent's own live model list. The agent edits your mindmap through SquirrelMap's MCP tools (deletes go to the trash), asks before anything else, and needs no API keys in SquirrelMap. Local Ollama and OpenAI-compatible endpoints work too.
  Antigravity's ACP server is a separate download from the [ACP registry](https://agentclientprotocol.com/registry) (`agy_acp_server.par` on your PATH); Claude Code needs `npm install -g @agentclientprotocol/claude-agent-acp`.

---

## 🚀 Quick Launch

### From Desktop Menu
Search for **SquirrelMap** in your KDE Plasma Start / Kickoff menu or KRunner (`Alt+Space`).

### From Terminal
```bash
/home/rec0il/Dokumente/Scritps/SquirrelMap/launch.sh
```

### Direct Server
```bash
cd /home/rec0il/Dokumente/Scritps/SquirrelMap
python3 run.py
```
Open **`http://localhost:8766`** in your browser.

---

## 🛠️ MCP Agent Tools (`squirrelmap`)

| Tool | Description |
| :--- | :--- |
| `mindmap_add_idea` | Stash a new project with auto-categorization and BOM indexing |
| `mindmap_get_idea` | Read complete Markdown notes, frontmatter, BOM, and links |
| `mindmap_update_idea` | Update notes, BOM items, tags, category, or status |
| `mindmap_list_ideas` | Filter stashed ideas by category, status, or search query |
| `mindmap_link_ideas` | Connect projects (`shared_bom`, `synergy`, `depends_on`, `subproject`) |
| `mindmap_find_similarities`| Scan for hardware overlap and creative synergies |
| `mindmap_analyze_bom` | Cross-project BOM aggregator with bulk-buy recommendations |
| `mindmap_fuse_ideas` | Merge two overlapping ideas into one consolidated project |
| `mindmap_split_idea` | Split a complex project into modular sub-projects |
| `mindmap_get_graph_stats`| Summary stats of ideas, categories, and connection density |

---

## 📦 Desktop Installers & Releases

SquirrelMap is wrapped with Electron and packaged into native installers for Linux, Windows, and macOS:

| Platform | Format | Details |
| :--- | :--- | :--- |
| **Linux** | `.deb`, `.rpm`, `.AppImage` | Native Debian/Ubuntu package, RedHat/Fedora RPM, and standalone AppImage |
| **Windows** | `.exe` | NSIS Desktop Setup Installer (x64) |
| **macOS** | `.dmg`, `.zip` | Apple Disk Image and standalone archive |

Every tagged release (`v*`) triggers automated GitHub Actions workflows that compile the standalone Python backend with PyInstaller, bundle the Electron frontend, and publish installer artifacts directly to [GitHub Releases](https://github.com/Rec0iL/SquirrelMap/releases).

### Local Desktop Development (Electron)
```bash
# Install dependencies
npm install

# Run Electron app
npm start

# Build local installers
npm run dist:linux   # Builds .deb, .rpm, .AppImage
npm run dist:win     # Builds Windows NSIS installer
npm run dist:mac     # Builds macOS DMG and ZIP
```

---

## 📄 License

Distributed under the [MIT License](LICENSE). Copyright © 2026 Rec0iL.
