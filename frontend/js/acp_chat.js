/**
 * acp_chat.js - The chat's coding agents over the Agent Client Protocol (Claude Code, Codex, Antigravity,
 * OpenCode, Copilot, Qwen, goose, Vibe or a custom command). Ported from SolidCraft's agent chat.
 *
 * The backend runs the agent (backend/acp_client.py); this page holds one WebSocket to it per browser tab,
 * sends operations and renders the events: streamed text and thoughts, tool cards, the plan, permission
 * questions, login, the agent's models / modes / options, and the agent settings in the chat's ⚙ panel.
 */

const ACP_MAX_FILES = 8;
const ACP_MAX_IMAGE_SIDE = 2048;
const ACP_MAX_IMAGE_BYTES = 3.75 * 1024 * 1024;
const ACP_MAX_TEXT_BYTES = 256 * 1024;
const ACP_MAX_PDF_BYTES = 12 * 1024 * 1024;
const ACP_TEXT_EXT = /\.(txt|md|markdown|json|csv|tsv|ya?ml|toml|ini|cfg|conf|py|js|ts|jsx|tsx|html?|css|xml|svg|log|ino|c|h|cpp|hpp|rs|go|java|kt|sh|bat|ps1|scad|gcode)$/i;
const ACP_STATE_LABEL = {
  off: 'Not connected', starting: 'Connecting…', ready: 'Ready', busy: 'Working…',
  needs_auth: 'Needs sign-in', exited: 'Disconnected', failed: 'Could not start'
};
const ACP_LOGIN_LABEL = { login_found: '✓ signed in', key: '✓ API key set', signed_out: 'not signed in', unknown: '' };

class AcpChat {
  constructor(manager) {
    this.m = manager;
    this.ws = null;
    this.wsReady = null;
    // One agent process per browser tab: a reload re-attaches to the same one
    this.connId = sessionStorage.getItem('squirrelmap_acp_conn');
    if (!this.connId) {
      this.connId = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
      sessionStorage.setItem('squirrelmap_acp_conn', this.connId);
    }
    this.agentId = null;
    this.state = 'off';
    this.info = '';
    this.sessionId = null;
    this.caps = { images: false, documents: false };
    this.configOptions = [];
    this.models = null;   // legacy {current, available}
    this.modes = null;    // legacy {current, available}
    this.configPending = null;
    this.queued = 0;
    this.turn = null;
    this.lastTurn = null;
    this.lastError = '';
    this.attachments = [];
    this.agents = null;   // discovery result
    this.settings = null;
    this.graphTimer = null;

    this.bar = document.getElementById('acpBar');
    this.btnStop = document.getElementById('btnStopAgent');
    this.btnAttach = document.getElementById('btnAttachFiles');
    this.fileInput = document.getElementById('acpFileInput');
    this.attachBox = document.getElementById('acpAttachments');

    if (this.btnStop) this.btnStop.addEventListener('click', () => this.cancel());
    if (this.btnAttach) this.btnAttach.addEventListener('click', () => this.fileInput && this.fileInput.click());
    if (this.fileInput) this.fileInput.addEventListener('change', () => { this.addFiles(this.fileInput.files); this.fileInput.value = ''; });
    this.wireSettings();
  }

  get active() { return (this.m.agentConfig.provider || 'acp') === 'acp'; }

  // ================================================================ connection

  socket() {
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) return this.wsReady;
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}/api/acp/chat/${this.connId}`);
    this.ws = ws;
    this.wsReady = new Promise((resolve, reject) => {
      ws.onopen = () => resolve(ws);
      ws.onerror = () => reject(new Error('Could not reach the SquirrelMap backend.'));
    });
    ws.onmessage = (ev) => {
      let e;
      try { e = JSON.parse(ev.data); } catch (_) { return; }
      try { this.handle(e); } catch (err) { console.error('ACP event failed', e, err); }
    };
    ws.onclose = () => {
      if (this.ws === ws) this.ws = null;
      if (this.turn) this.endTurn('error', 'The connection to the SquirrelMap backend was lost.');
    };
    return this.wsReady;
  }

  async send(msg) {
    const ws = await this.socket();
    ws.send(JSON.stringify(msg));
  }

  /** Connects the chosen agent (or re-attaches to the one already running for this tab). */
  async connect({ restart = false, loadSession = null, history = null } = {}) {
    if (!this.active) return;
    const agent = await this.chosenAgent();
    if (!agent) {
      this.state = 'failed';
      this.renderBar('No ACP agent installed. Open ⚙ to see how to install one.');
      return;
    }
    this.agentId = agent;  // the backend restarts only when another agent runs for this tab
    if (this.state === 'off' || restart) this.state = 'starting';
    this.renderBar();
    try {
      await this.send({ op: 'start', agent, restart, load_session: loadSession, history });
    } catch (err) {
      this.state = 'failed';
      this.renderBar(err.message);
    }
  }

  async chosenAgent() {
    if (this.m.agentConfig.agent) {
      // Names come with discovery, which asks every agent for its version: don't make the connection wait for it
      if (!this.agents) this.discover().then(() => { this.renderBar(); this.m.applyAgentConfigUI(); });
      return this.m.agentConfig.agent;
    }
    const found = await this.discover();
    if (found && found.default) {
      this.m.saveAgentConfig({ provider: 'acp', agent: found.default, model: '' });
      return found.default;
    }
    return null;
  }

  async discover(force = false) {
    if (this.agents && !force) return this.agents;
    const r = await fetch('/api/acp/agents').catch(() => null);
    this.agents = r && r.ok ? await safeJson(r) : null;
    return this.agents;
  }

  agentName(id = this.agentId) {
    const a = this.agents && this.agents.agents.find(x => x.id === id);
    return a ? a.name : (id || 'Agent');
  }

  // ================================================================ events

  handle(e) {
    switch (e.type) {
      case 'state':
        this.state = e.state;
        if (e.state === 'starting') { this.configOptions = []; this.models = null; this.modes = null; this.authLabel = ''; }
        this.renderBar();
        break;
      case 'ready':
        this.state = this.turn ? 'busy' : 'ready';
        this.sessionId = e.session_id;
        this.info = e.agent;
        this.caps = { images: !!e.images, documents: !!e.documents };
        this.renderBar();
        this.m.applyAgentConfigUI();
        this.m.scheduleSaveChat();
        break;
      case 'config_options':
        this.configOptions = e.options || [];
        this.renderBar();
        this.m.applyAgentConfigUI();
        break;
      case 'config_finished':
        this.configPending = null;
        if (!e.ok) this.notice(`⚠️ ${this.agentName()} kept its setting: ${e.error}`);
        this.renderBar();
        this.m.applyAgentConfigUI();
        break;
      case 'models':
        this.models = { current: e.current, available: e.available.length ? e.available : (this.models ? this.models.available : []) };
        this.renderBar();
        this.m.applyAgentConfigUI();
        break;
      case 'modes':
        this.modes = { current: e.current, available: e.available.length ? e.available : (this.modes ? this.modes.available : []) };
        this.renderBar();
        break;
      case 'model_rejected':
        this.notice(`⚠️ ${this.agentName()} did not switch model: ${e.message}`);
        break;
      case 'turn_started':
        this.state = 'busy';
        this.beginTurn();
        this.renderBar();
        break;
      case 'text':
        this.ensureTurn();
        e.thought ? this.addThought(e.text) : this.addText(e.text);
        break;
      case 'tool':
        this.ensureTurn();
        this.updateTool(e);
        break;
      case 'plan':
        this.ensureTurn();
        this.renderPlan(e.entries);
        break;
      case 'permission':
        this.ensureTurn();
        this.showPermission(e);
        break;
      case 'permission_auto':
        if (this.turn) this.turn.autoAllowed = (this.turn.autoAllowed || 0) + 1;
        break;
      case 'permission_closed':
        this.closePermission(e);
        break;
      case 'queued':
        this.queued = e.count;
        this.renderBar();
        break;
      case 'turn_ended':
        this.state = this.state === 'busy' ? 'ready' : this.state;
        this.endTurn(e.reason);
        this.renderBar();
        break;
      case 'graph_changed':
        clearTimeout(this.graphTimer);
        this.graphTimer = setTimeout(() => this.m.app.loadGraphData && this.m.app.loadGraphData(), 400);
        break;
      case 'auth_required':
        this.state = 'needs_auth';
        this.renderBar();
        this.showAuth(e);
        break;
      case 'auth_status':
        this.authLabel = e.label;
        this.renderBar();
        break;
      case 'error':
        this.lastError = e.message;
        if (!this.turn) this.notice(`⚠️ ${this.escape(e.message)}`, true);
        break;
      case 'exited':
        this.state = e.starting ? 'failed' : 'exited';
        this.sessionId = e.starting ? this.sessionId : null;
        if (this.turn) this.endTurn('exited', (e.tail || []).join('\n'));
        this.showExited(e);
        this.renderBar();
        break;
    }
  }

  // ================================================================ turns

  /** The chat manager's send: the message goes to the agent (or waits, if a turn is running). */
  async runTurn(turn) {
    const files = this.takeAttachments();
    let text = turn.text || '';
    for (const f of files.texts) text += `\n\nAttached file \`${f.name}\`:\n\`\`\`\n${f.text}\n\`\`\``;
    this.lastTurn = turn;
    this.setBusy(!!this.turn);  // a voice turn marks the chat busy while it transcribes
    this.m.history.push({ role: 'user', content: turn.text });
    if (this.state === 'off' || this.state === 'exited' || this.state === 'failed') {
      await this.connect({ restart: true, history: this.m.history.slice(0, -1) });
    }
    try {
      await this.send({
        op: 'prompt', text, referenced_ideas: turn.referencedNodes || [], is_voice: !!turn.isVoice,
        images: files.images, documents: files.documents
      });
    } catch (err) {
      this.m.appendErrorCard({ provider: this.agentName(), model: this.currentModel(), errorMessage: err.message, turn });
    }
  }

  async cancel() {
    if (this.state === 'busy') await this.send({ op: 'cancel' }).catch(() => {});
  }

  async sendQueuedNow() {
    await this.send({ op: 'send_now' }).catch(() => {});
  }

  setBusy(busy) {
    this.m.isBusy = busy;
    if (this.m.btnSend) this.m.btnSend.disabled = false;  // while busy, Send queues the message
    if (this.m.btnVoiceRecord) this.m.btnVoiceRecord.disabled = busy;
    if (this.btnStop) this.btnStop.style.display = busy ? '' : 'none';
    if (this.m.btnSend) this.m.btnSend.title = busy ? 'Send after the current step (Enter)' : 'Send (Enter)';
  }

  ensureTurn() { if (!this.turn) this.beginTurn(); }

  beginTurn() {
    if (this.turn) return;
    this.setBusy(true);
    const div = document.createElement('div');
    div.className = 'chat-message assistant acp-turn';
    div.innerHTML = `<div class="chat-message-avatar">${this.m.activeAgentIcon ? this.m.activeAgentIcon.textContent : '🤖'}</div>
      <div class="chat-bubble"><div class="acp-working"><span class="chat-spinner"></span><span>${this.escape(this.agentName())} is working…</span></div></div>`;
    this.m.messagesContainer.appendChild(div);
    this.m.scrollToBottom();
    this.turn = { div, bubble: div.querySelector('.chat-bubble'), seg: null, segText: '', text: '', thought: null,
                  group: null, tools: new Map(), plan: null, renderPending: false };
  }

  workingEl() { return this.turn && this.turn.bubble.querySelector('.acp-working'); }

  append(el) {
    const w = this.workingEl();
    this.turn.bubble.insertBefore(el, w);
    this.m.scrollToBottom();
  }

  addText(text) {
    const t = this.turn;
    t.thought = null;
    t.group = null;
    if (!t.seg) {
      t.seg = document.createElement('div');
      t.seg.className = 'acp-text';
      t.segText = '';
      this.append(t.seg);
    }
    t.segText += text;
    t.text += text;
    if (!t.renderPending) {  // re-render the markdown at most once a frame
      t.renderPending = true;
      requestAnimationFrame(() => {
        t.renderPending = false;
        if (t.seg) t.seg.innerHTML = this.markdown(t.segText);
        this.m.scrollToBottom();
      });
    }
  }

  addThought(text) {
    const t = this.turn;
    t.seg = null;
    if (!t.thought) {
      t.thought = document.createElement('details');
      t.thought.className = 'acp-thought';
      t.thought.innerHTML = '<summary>💭 Thinking</summary><div class="acp-thought-text"></div>';
      this.append(t.thought);
    }
    t.thought.querySelector('.acp-thought-text').textContent += text;
  }

  updateTool(e) {
    const t = this.turn;
    t.seg = null;
    t.thought = null;
    let tool = t.tools.get(e.id);
    if (!tool) {
      if (!t.group) {
        t.group = document.createElement('div');
        t.group.className = 'acp-tool-group';
        this.append(t.group);
      }
      const el = document.createElement('details');
      el.className = 'acp-tool';
      el.innerHTML = '<summary><span class="acp-tool-status"></span><span class="acp-tool-title"></span></summary><div class="acp-tool-body"></div>';
      t.group.appendChild(el);
      tool = { el, title: '', kind: '', status: 'pending', input: null, output: null };
      t.tools.set(e.id, tool);
    }
    for (const k of ['title', 'kind', 'status', 'input', 'output']) if (e[k] != null) tool[k] = e[k];
    tool.el.className = `acp-tool acp-tool-${tool.status}`;
    tool.el.querySelector('.acp-tool-status').textContent =
      { pending: '○', in_progress: '◌', completed: '✓', failed: '✕' }[tool.status] || '○';
    tool.el.querySelector('.acp-tool-title').textContent = this.toolLabel(tool);
    const body = tool.el.querySelector('.acp-tool-body');
    body.innerHTML = '';
    if (tool.input && Object.keys(tool.input).length) {
      const pre = document.createElement('pre');
      pre.textContent = JSON.stringify(tool.input.arguments || tool.input, null, 2).slice(0, 4000);
      body.appendChild(pre);
    }
    if (tool.output) {
      const pre = document.createElement('pre');
      pre.className = 'acp-tool-output';
      pre.textContent = tool.output;
      body.appendChild(pre);
    }
  }

  /** `mcp__squirrelmap-app__mindmap_add_idea` / `squirrelmap-app_mindmap_add_idea` read as "Add idea". */
  toolLabel(tool) {
    const raw = tool.title || tool.kind || 'Tool';
    const m = raw.match(/^(?:mcp__squirrelmap-app__|squirrelmap-app_)(?:mindmap_)?([a-z0-9_]+)$/);
    if (!m) return raw;
    const words = m[1].replace(/_/g, ' ');
    let label = '🐿️ ' + words.charAt(0).toUpperCase() + words.slice(1);
    const a = tool.input && (tool.input.arguments || tool.input);
    const subject = a && (a.title || a.idea_id || a.keep_id || a.from || a.query);
    if (subject) label += `: ${String(subject).slice(0, 60)}`;
    return label;
  }

  renderPlan(entries) {
    const t = this.turn;
    if (!t.plan) {
      t.plan = document.createElement('div');
      t.plan.className = 'acp-plan';
      this.append(t.plan);
    }
    t.plan.innerHTML = '<div class="acp-plan-head">📋 Plan</div>' + entries.map(p =>
      `<div class="acp-plan-entry acp-plan-${this.escape(p.status)}"><span>${p.status === 'completed' ? '●' : p.status === 'in_progress' ? '◐' : '○'}</span> ${this.escape(p.content)}</div>`).join('');
  }

  showPermission(e) {
    const card = document.createElement('div');
    card.className = 'acp-permission';
    card.dataset.key = e.key;
    const order = { allow_once: 0, allow_always: 1, reject_once: 2, reject_always: 3 };
    const options = [...e.options].sort((a, b) => (order[a.kind] ?? 9) - (order[b.kind] ?? 9));
    card.innerHTML = `<div class="acp-permission-head">🔐 ${this.escape(this.agentName())} asks to run:</div>
      <div class="acp-permission-title">${this.escape(this.toolLabel({ title: e.title, kind: e.kind }))}</div>
      <div class="acp-permission-actions"></div>`;
    const actions = card.querySelector('.acp-permission-actions');
    options.forEach((o, i) => {
      const b = document.createElement('button');
      b.className = 'chat-error-btn' + (i === 0 && o.kind.startsWith('allow') ? ' acp-primary' : '');
      b.textContent = o.name || o.kind;
      b.title = o.kind === 'allow_always' ? 'Allow now and remember for this agent (reset in ⚙)' : '';
      b.addEventListener('click', () => this.send({ op: 'permission', key: e.key, option: o.id }));
      actions.appendChild(b);
    });
    if (!options.length) {
      const b = document.createElement('button');
      b.className = 'chat-error-btn';
      b.textContent = 'Decline';
      b.addEventListener('click', () => this.send({ op: 'permission', key: e.key, option: null }));
      actions.appendChild(b);
    }
    this.append(card);
  }

  closePermission(e) {
    const card = this.m.messagesContainer.querySelector(`.acp-permission[data-key="${e.key}"]`);
    if (!card) return;
    card.classList.add('answered');
    card.querySelector('.acp-permission-actions').innerHTML =
      `<span class="acp-permission-answer">${e.timed_out ? '⏱ Declined: no answer within 4 minutes' : e.option ? '→ ' + this.escape(e.option) : 'Declined'}</span>`;
  }

  endTurn(reason, detail = '') {
    const t = this.turn;
    this.setBusy(false);
    if (!t) return;
    this.turn = null;
    const w = t.bubble.querySelector('.acp-working');
    if (w) w.remove();
    t.bubble.querySelectorAll('.acp-permission:not(.answered) .acp-permission-actions').forEach(a => { a.innerHTML = '<span class="acp-permission-answer">Cancelled</span>'; });
    const notes = { cancelled: '⏹ Stopped.', max_tokens: '⚠️ The agent hit its output limit.', refusal: '⚠️ The agent declined to answer.',
                    max_turn_requests: '⚠️ The agent hit its step limit.' };
    const tools = [...t.tools.values()].map(x => ({ title: this.toolLabel(x), status: x.status }));
    if (reason === 'error' || reason === 'exited') {
      const msg = detail || this.lastError || 'The agent stopped with an error.';
      if (!t.text && !tools.length) t.div.remove();
      this.lastError = '';
      if (this.m.history.length && this.m.history[this.m.history.length - 1].role === 'user') this.m.history.pop();
      this.m.appendErrorCard({ provider: this.agentName(), model: this.currentModel(), errorMessage: msg, turn: this.lastTurn });
    } else if (reason === 'auth') {
      if (!t.text && !tools.length) t.div.remove();
    } else {
      if (notes[reason] || (reason && !notes[reason])) {
        const n = document.createElement('div');
        n.className = 'acp-notice';
        n.textContent = notes[reason] || `(${reason})`;
        t.bubble.appendChild(n);
      }
      if (!t.text && !tools.length && !notes[reason]) t.bubble.innerHTML = '<em>(no answer)</em>';
      else if (t.seg) t.seg.innerHTML = this.markdown(t.segText);
      if (t.text) this.m.history.push({ role: 'assistant', content: t.text });
      this.m.recordEntry({ role: 'assistant', kind: 'acp', text: t.text, tools, agent: this.agentName(), notice: notes[reason] || '' });
    }
    this.m.scrollToBottom();
  }

  /** A saved ACP answer when a chat is reopened. */
  renderSaved(e) {
    const div = this.m.appendMessage('assistant', e.text || '', true);
    const bubble = div.querySelector('.chat-bubble');
    if (e.tools && e.tools.length) {
      const g = document.createElement('details');
      g.className = 'acp-tool-group acp-saved-tools';
      g.innerHTML = `<summary>🛠 ${e.tools.length} tool call${e.tools.length === 1 ? '' : 's'}</summary>` +
        e.tools.map(x => `<div class="acp-tool acp-tool-${this.escape(x.status)}"><span class="acp-tool-status">${x.status === 'failed' ? '✕' : '✓'}</span> ${this.escape(x.title)}</div>`).join('');
      bubble.insertBefore(g, bubble.firstChild);
    }
    if (e.notice) {
      const n = document.createElement('div');
      n.className = 'acp-notice';
      n.textContent = e.notice;
      bubble.appendChild(n);
    }
  }

  // ================================================================ notices, login, exit

  notice(html, isError = false) {
    const div = document.createElement('div');
    div.className = 'chat-message assistant acp-system' + (isError ? ' acp-system-error' : '');
    div.innerHTML = `<div class="chat-message-avatar">ℹ️</div><div class="chat-bubble">${html}</div>`;
    this.m.messagesContainer.appendChild(div);
    this.m.scrollToBottom();
    return div;
  }

  showAuth(e) {
    const methods = e.methods || [];
    const argv = e.argv || [];
    const rows = methods.map(m => {
      if (m.kind === 'terminal') {
        const cmd = m.command || [argv[0] || this.agentId, ...(m.args || [])];
        const line = cmd.map(x => /\s/.test(x) ? `"${x}"` : x).join(' ');
        return `<div class="acp-auth-method"><strong>${this.escape(m.name)}</strong>${m.description ? ' – ' + this.escape(m.description) : ''}
          <div class="acp-auth-cmd"><code>${this.escape(line)}</code><button class="chat-error-btn acp-copy" data-copy="${this.escape(line)}">Copy</button></div>
          <div class="acp-hint">Run this in a terminal and sign in there.</div></div>`;
      }
      if (m.kind === 'env_var') {
        return `<div class="acp-auth-method"><strong>${this.escape(m.name)}</strong>: set ${m.vars.map(v => `<code>${this.escape(v)}</code>`).join(' or ')} in your environment and restart SquirrelMap.</div>`;
      }
      return `<div class="acp-auth-method"><button class="chat-error-btn acp-primary acp-auth-go" data-method="${this.escape(m.id)}">${this.escape(m.name)}</button>${m.description ? ' <span class="acp-hint">' + this.escape(m.description) + '</span>' : ''}</div>`;
    }).join('');
    const div = this.notice(`<div class="acp-auth"><div class="acp-permission-head">🔑 ${this.escape(this.agentName())} needs you to sign in.</div>
      ${rows || `<div class="acp-hint">${this.escape(e.message || 'Sign in with the agent\'s own command line, then connect again.')}</div>`}
      <div class="acp-permission-actions"><button class="chat-error-btn acp-reconnect">I've signed in: connect again</button></div>
      <div class="acp-hint">Your message is sent once the agent is ready. SquirrelMap never sees your credentials.</div></div>`);
    div.querySelectorAll('.acp-copy').forEach(b => b.addEventListener('click', () => {
      navigator.clipboard && navigator.clipboard.writeText(b.dataset.copy);
      b.textContent = 'Copied';
    }));
    div.querySelectorAll('.acp-auth-go').forEach(b => b.addEventListener('click', () => this.send({ op: 'authenticate', method: b.dataset.method })));
    div.querySelector('.acp-reconnect').addEventListener('click', () => this.connect({ restart: true, history: this.m.history }));
  }

  showExited(e) {
    const tail = (e.tail || []).filter(Boolean);
    const div = this.notice(`<div><strong>${e.starting ? '⚠️ ' + this.escape(this.agentName()) + ' could not start.' : '⚠️ ' + this.escape(this.agentName()) + ' stopped.'}</strong></div>
      ${tail.length ? `<pre class="chat-error-details">${this.escape(tail.join('\n'))}</pre>` : ''}
      <div class="acp-permission-actions"><button class="chat-error-btn acp-primary acp-retry">🔁 ${e.starting ? 'Retry' : 'Connect again'}</button>
      <button class="chat-error-btn acp-open-settings">⚙ Agent settings</button></div>`, true);
    div.querySelector('.acp-retry').addEventListener('click', () => this.connect({ restart: true, history: this.m.history }));
    div.querySelector('.acp-open-settings').addEventListener('click', () => this.m.toggleSettings());
  }

  // ================================================================ chat lifecycle

  newChat() {
    if (!this.active || !this.ws) return;
    this.sessionId = null;
    this.send({ op: 'new' }).catch(() => {});
  }

  /** A saved chat was opened: resume the agent's own session if it can, else start one primed with the history. */
  loadChat(sess, history) {
    if (!this.active) return;
    const same = sess.agent && sess.agent === this.agentId;
    const loadSession = same ? sess.acp_session_id : null;
    if (this.ws && this.state !== 'exited' && this.state !== 'failed' && this.state !== 'off' && same) {
      this.send({ op: 'load', session_id: loadSession, history }).catch(() => {});
    } else {
      this.connect({ restart: true, loadSession, history });
    }
  }

  currentModel() {
    const opt = this.configOptions.find(o => o.category === 'model');
    if (opt) {
      const c = opt.options.find(x => x.value === opt.currentValue);
      return c ? c.name : opt.currentValue;
    }
    if (this.models) {
      const c = this.models.available.find(x => x.id === this.models.current);
      return c ? c.name : this.models.current;
    }
    return '';
  }

  // ================================================================ the bar: status, models, modes, options

  renderBar(problem = '') {
    if (!this.bar) return;
    if (!this.active) { this.bar.style.display = 'none'; return; }
    this.bar.style.display = '';
    const s = this.state;
    const dot = { ready: 'ok', busy: 'busy', starting: 'busy', needs_auth: 'warn', exited: 'bad', failed: 'bad', off: 'off' }[s] || 'off';
    const parts = [`<span class="acp-dot acp-dot-${dot}" title="${this.escape(ACP_STATE_LABEL[s] || s)}"></span>
      <span class="acp-state" title="${this.escape(this.info || '')}">${this.escape(problem || (this.authLabel && s === 'ready' ? this.authLabel : ACP_STATE_LABEL[s] || s))}</span>`];
    if (s === 'off' || s === 'exited' || s === 'failed') parts.push('<button class="acp-bar-btn acp-connect">Connect</button>');
    const controls = [];
    if (this.configOptions.length) {
      this.configOptions.forEach(o => controls.push(o.category === 'model' ? this.modelControl(o.id, o.currentValue, o.options.map(c => ({ id: c.value, name: c.name, group: c.group })), o.name)
                                                                           : this.selectControl(o.id, o.currentValue, o.options.map(c => ({ id: c.value, name: c.name })), o.name)));
    } else {
      if (this.models && this.models.available.length) controls.push(this.modelControl('__model', this.models.current, this.models.available, 'Model'));
      if (this.modes && this.modes.available.length) controls.push(this.selectControl('__mode', this.modes.current, this.modes.available, 'Mode'));
    }
    const live = controls.length && (s === 'ready' || s === 'busy');
    if (live) {
      // One compact summary ("gemini-4-neon · High"); the controls open from it
      const summary = (this.configOptions.length
        ? this.configOptions.filter(o => o.category === 'model' || o.category === 'thought_level').map(o => o.currentValue)
        : [this.models && this.models.current]).filter(Boolean).join(' · ') || 'Options';
      parts.push(`<button class="acp-model-toggle" aria-expanded="${!!this.showControls}" title="Model and agent options">${this.escape(summary)} ${this.showControls ? '▴' : '▾'}</button>`);
    }
    let html = `<div class="acp-bar-row">${parts.join('')}</div>`;
    if (live && this.showControls) html += `<div class="acp-bar-row acp-controls">${controls.join('')}</div>`;
    if (this.queued) html += `<div class="acp-bar-row acp-queue">⏳ ${this.queued} message${this.queued === 1 ? '' : 's'} waiting <button class="acp-bar-btn acp-send-now">Send now</button></div>`;
    this.bar.innerHTML = html;

    const toggle = this.bar.querySelector('.acp-model-toggle');
    if (toggle) toggle.addEventListener('click', () => { this.showControls = !this.showControls; this.renderBar(); });
    const btn = this.bar.querySelector('.acp-connect');
    if (btn) btn.addEventListener('click', () => this.connect({ restart: true, history: this.m.history }));
    const now = this.bar.querySelector('.acp-send-now');
    if (now) now.addEventListener('click', () => this.sendQueuedNow());
    this.bar.querySelectorAll('[data-config]').forEach(el => {
      el.disabled = !!this.configPending;
      el.addEventListener('change', () => this.changeConfig(el.dataset.config, el.value.trim(), el));
    });
  }

  selectControl(id, current, options, label) {
    return `<label class="acp-control"><span>${this.escape(label)}</span><select data-config="${this.escape(id)}">${options.map(o =>
      `<option value="${this.escape(o.id)}" ${o.id === current ? 'selected' : ''}>${this.escape(o.name)}</option>`).join('')}</select></label>`;
  }

  /** The model: a searchable list that also takes a model id the agent did not list. */
  modelControl(id, current, options, label) {
    const listId = 'acpModels_' + id.replace(/[^\w]/g, '_');
    return `<label class="acp-control acp-model"><span>${this.escape(label)}</span>
      <input data-config="${this.escape(id)}" list="${listId}" value="${this.escape(current)}" spellcheck="false" title="Pick or type a model id">
      <datalist id="${listId}">${options.map(o => `<option value="${this.escape(o.id)}">${this.escape(o.group ? o.group + ' · ' + o.name : o.name)}</option>`).join('')}</datalist></label>`;
  }

  changeConfig(id, value, el) {
    if (!value) return;
    if (id === '__model') this.send({ op: 'set_model', model: value });
    else if (id === '__mode') this.send({ op: 'set_mode', mode: value });
    else {
      this.configPending = id;
      el.disabled = true;
      this.send({ op: 'set_config', id, value });
    }
    if (id === '__model' || (this.configOptions.find(o => o.id === id) || {}).category === 'model') {
      this.m.saveAgentConfig({ model: value });
    }
  }

  // ================================================================ attachments

  async addFiles(fileList) {
    for (const f of Array.from(fileList || [])) {
      if (this.attachments.length >= ACP_MAX_FILES) { this.toast(`At most ${ACP_MAX_FILES} files per message.`); break; }
      try {
        if (f.type.startsWith('image/')) {
          if (!this.caps.images) { this.toast(`${this.agentName()} does not take pictures.`); continue; }
          this.attachments.push({ kind: 'image', name: f.name, ...(await this.scaleImage(f)) });
        } else if (f.type === 'application/pdf' || /\.pdf$/i.test(f.name)) {
          if (!this.caps.documents) { this.toast(`${this.agentName()} does not take documents.`); continue; }
          if (f.size > ACP_MAX_PDF_BYTES) { this.toast(`${f.name} is larger than 12 MB.`); continue; }
          this.attachments.push({ kind: 'document', name: f.name, mime: 'application/pdf', data: await this.base64(f) });
        } else if (f.type.startsWith('text/') || ACP_TEXT_EXT.test(f.name)) {
          if (f.size > ACP_MAX_TEXT_BYTES) { this.toast(`${f.name} is larger than 256 KB.`); continue; }
          this.attachments.push({ kind: 'text', name: f.name, text: await f.text() });
        } else {
          this.toast(`${f.name}: only pictures, PDFs and text files can be attached.`);
        }
      } catch (err) {
        this.toast(`Could not read ${f.name}: ${err.message}`);
      }
    }
    this.renderAttachments();
  }

  async scaleImage(file) {
    const bmp = await createImageBitmap(file);
    let scale = Math.min(1, ACP_MAX_IMAGE_SIDE / Math.max(bmp.width, bmp.height));
    for (let attempt = 0; attempt < 6; attempt++) {
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(bmp.width * scale));
      c.height = Math.max(1, Math.round(bmp.height * scale));
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      const mime = file.type === 'image/png' && attempt === 0 ? 'image/png' : 'image/jpeg';
      const data = c.toDataURL(mime, 0.88).split(',')[1];
      if (data.length * 0.75 <= ACP_MAX_IMAGE_BYTES) return { mime, data };
      scale *= 0.75;
    }
    throw new Error('picture too large');
  }

  base64(file) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result).split(',')[1]);
      r.onerror = () => reject(r.error);
      r.readAsDataURL(file);
    });
  }

  renderAttachments() {
    if (!this.attachBox) return;
    this.attachBox.style.display = this.attachments.length ? '' : 'none';
    this.attachBox.innerHTML = this.attachments.map((a, i) =>
      `<span class="acp-chip">${a.kind === 'image' ? '🖼' : a.kind === 'document' ? '📄' : '📝'} ${this.escape(a.name)}<button data-i="${i}" title="Remove">×</button></span>`).join('');
    this.attachBox.querySelectorAll('button').forEach(b => b.addEventListener('click', () => {
      this.attachments.splice(+b.dataset.i, 1);
      this.renderAttachments();
    }));
  }

  attachmentNames() { return this.attachments.map(a => a.name); }

  takeAttachments() {
    const a = this.attachments;
    this.attachments = [];
    this.renderAttachments();
    return {
      images: a.filter(x => x.kind === 'image').map(x => ({ mime: x.mime, data: x.data })),
      documents: a.filter(x => x.kind === 'document').map(x => ({ name: x.name, mime: x.mime, data: x.data })),
      texts: a.filter(x => x.kind === 'text')
    };
  }

  // ================================================================ settings (⚙ panel)

  wireSettings() {
    const $ = id => document.getElementById(id);
    this.ui = {
      list: $('acpAgentList'), missing: $('acpMissingList'), mode: $('acpPermissionMode'), instructions: $('acpInstructions'),
      allow: $('acpAlwaysAllow'), refresh: $('btnAcpRefresh'), addName: $('acpCustomName'), addCmd: $('acpCustomCommand'),
      add: $('btnAcpAddCustom')
    };
    if (this.ui.refresh) this.ui.refresh.addEventListener('click', () => this.refreshSettings(true));
    if (this.ui.add) this.ui.add.addEventListener('click', () => this.addCustomAgent());
  }

  async refreshSettings(force = false) {
    if (!this.ui.list) return;
    if (force || !this.agents) this.ui.list.innerHTML = '<div class="acp-hint">Looking for agents…</div>';
    const [found, settings] = await Promise.all([this.discover(force), fetch('/api/acp/settings').then(r => r.json()).catch(() => null)]);
    this.settings = settings;
    if (!found || !settings) { this.ui.list.innerHTML = '<div class="acp-hint">Could not reach the backend.</div>'; return; }
    const chosen = this.m.agentConfig.agent || found.default;
    if (this.ui.mode) this.ui.mode.value = settings.permissions;
    if (this.ui.instructions && document.activeElement !== this.ui.instructions) this.ui.instructions.value = settings.instructions || '';

    this.ui.list.innerHTML = found.agents.length ? '' : '<div class="acp-hint">No ACP agent found. Install one below, then press ⟳.</div>';
    found.agents.forEach(a => {
      const row = document.createElement('div');
      row.className = 'acp-agent-row' + (a.problem ? ' acp-agent-problem' : '');
      const mode = settings.agent_permissions[a.id] || '';
      row.innerHTML = `
        <label class="acp-agent-pick"><input type="radio" name="acpAgent" value="${this.escape(a.id)}" ${a.id === chosen ? 'checked' : ''}>
          <span class="acp-agent-title">${this.escape(a.name)}${settings.agent_default === a.id ? ' <span class="acp-badge">default</span>' : ''}${a.retired ? ' <span class="acp-badge">retired</span>' : ''}</span></label>
        <div class="acp-agent-meta">${this.escape([a.version ? 'v' + a.version : '', ACP_LOGIN_LABEL[a.login] || '', a.custom ? a.command : ''].filter(Boolean).join(' · '))}</div>
        ${a.problem ? `<div class="acp-agent-error">Does not start: ${this.escape(a.problem)}${a.install ? `<br>Reinstall: <code>${this.escape(a.install)}</code>` : ''}</div>` : ''}
        <div class="acp-agent-actions">
          <select class="acp-agent-mode" title="What this agent may do without asking">
            <option value="" ${!mode ? 'selected' : ''}>Changes: as set below</option>
            <option value="ask" ${mode === 'ask' ? 'selected' : ''}>Ask every time</option>
            <option value="edits" ${mode === 'edits' ? 'selected' : ''}>Run mindmap edits</option>
            <option value="all" ${mode === 'all' ? 'selected' : ''}>Run everything</option>
          </select>
          <button class="acp-bar-btn acp-test">Test</button>
          <button class="acp-bar-btn acp-make-default" ${settings.agent_default === a.id ? 'disabled' : ''}>Make default</button>
          ${a.custom ? '<button class="acp-bar-btn acp-remove">Remove</button>' : ''}
        </div>
        <div class="acp-test-result"></div>`;
      row.querySelector('.acp-agent-mode').addEventListener('change', (ev) => {
        const map = { ...this.settings.agent_permissions };
        if (ev.target.value) map[a.id] = ev.target.value; else delete map[a.id];
        this.saveSettings({ agent_permissions: map });
      });
      row.querySelector('.acp-test').addEventListener('click', async (ev) => {
        const out = row.querySelector('.acp-test-result');
        ev.target.disabled = true;
        out.textContent = 'Starting the agent…';
        const r = await fetch('/api/acp/agents/test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agent: a.id }) })
          .then(x => x.json()).catch(err => ({ ok: false, error: err.message }));
        out.textContent = r.ok ? `✓ ${r.agent || 'answered'}` : `✕ ${r.error}`;
        out.className = 'acp-test-result ' + (r.ok ? 'ok' : 'bad');
        ev.target.disabled = false;
      });
      row.querySelector('.acp-make-default').addEventListener('click', () => this.saveSettings({ agent_default: a.id }).then(() => this.refreshSettings()));
      const rm = row.querySelector('.acp-remove');
      if (rm) rm.addEventListener('click', () => {
        if (!confirm(`Remove the agent "${a.name}"?`)) return;
        this.saveSettings({ agents: this.settings.agents.filter(c => c.id !== a.id) }).then(() => this.refreshSettings(true));
      });
      this.ui.list.appendChild(row);
    });

    if (this.ui.missing) {
      this.ui.missing.innerHTML = found.missing.map(x => `<div class="acp-missing-row"><strong>${this.escape(x.name)}</strong>
        <div class="acp-auth-cmd"><code>${this.escape(x.install)}</code><button class="acp-bar-btn" data-copy="${this.escape(x.install)}">Copy</button></div></div>`).join('')
        || '<div class="acp-hint">Every known agent is installed.</div>';
      this.ui.missing.querySelectorAll('[data-copy]').forEach(b => b.addEventListener('click', () => {
        navigator.clipboard && navigator.clipboard.writeText(b.dataset.copy);
        b.textContent = 'Copied';
      }));
    }

    if (this.ui.allow) {
      const lists = Object.entries(settings.always_allow || {}).filter(([, v]) => v.length);
      this.ui.allow.innerHTML = lists.length ? '<div class="form-label" style="margin-top:8px;">Always allowed</div>' + lists.map(([id, tools]) =>
        `<div class="acp-allow-row"><span><strong>${this.escape(this.agentName(id))}</strong>: ${tools.map(t => this.escape(this.toolLabel({ title: t }))).join(', ')}</span>
         <button class="acp-bar-btn" data-reset="${this.escape(id)}">Reset</button></div>`).join('') : '';
      this.ui.allow.querySelectorAll('[data-reset]').forEach(b => b.addEventListener('click', () => {
        const map = { ...this.settings.always_allow };
        delete map[b.dataset.reset];
        this.saveSettings({ always_allow: map }).then(() => this.refreshSettings());
      }));
    }
  }

  async saveSettings(changes) {
    const r = await fetch('/api/acp/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(changes) }).catch(() => null);
    if (r && r.ok) this.settings = await r.json();
    return this.settings;
  }

  async addCustomAgent() {
    const name = (this.ui.addName.value || '').trim();
    const command = (this.ui.addCmd.value || '').trim();
    if (!command) { this.toast('Enter the command that starts the agent in ACP mode.'); return; }
    const settings = this.settings || await this.saveSettings({});
    await this.saveSettings({ agents: [...settings.agents, { name: name || command.split(/\s+/)[0], command }] });
    this.ui.addName.value = '';
    this.ui.addCmd.value = '';
    this.refreshSettings(true);
  }

  /** The ⚙ panel's Save for the ACP section: permissions, instructions and the agent picked. */
  async saveFromForm() {
    const changes = {};
    if (this.ui.mode) changes.permissions = this.ui.mode.value;
    if (this.ui.instructions) changes.instructions = this.ui.instructions.value;
    await this.saveSettings(changes);
    const picked = document.querySelector('input[name="acpAgent"]:checked');
    return picked ? picked.value : (this.m.agentConfig.agent || (this.agents && this.agents.default) || '');
  }

  // ================================================================ helpers

  markdown(text) {
    return window.marked && typeof marked.parse === 'function' ? marked.parse(text) : this.escape(text);
  }

  escape(s) { return this.m.escapeHtml(String(s == null ? '' : s)); }

  toast(msg) {
    if (this.m.app && this.m.app.showToast) this.m.app.showToast(msg, 'warn');
  }
}

window.AcpChat = AcpChat;
