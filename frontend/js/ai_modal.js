/**
 * ai_modal.js - AI Brainstorm & Consolidated BOM Modals for Creative Idea Mindmap
 */

class IdeaModalsController {
  constructor(app) {
    this.app = app;
    this.stagedIdea = null;

    // Brainstorm Modal Elements
    this.aiModalBackdrop = document.getElementById('aiModalBackdrop');
    this.btnOpenAiModal = document.getElementById('btnOpenAiModal');
    this.btnCloseAiModal = document.getElementById('btnCloseAiModal');
    this.btnCancelAiModal = document.getElementById('btnCancelAiModal');
    this.btnTriggerAiGenerate = document.getElementById('btnTriggerAiGenerate');
    this.btnCommitMerge = document.getElementById('btnCommitMerge');
    this.aiTopicInput = document.getElementById('aiTopicInput');
    this.aiCategoryInput = document.getElementById('aiCategoryInput');
    this.aiModelSelect = document.getElementById('aiModelSelect');
    this.diffPreviewSection = document.getElementById('diffPreviewSection');
    this.brainstormPreviewCard = document.getElementById('brainstormPreviewCard');

    // Consolidated BOM Modal Elements
    this.bomModalBackdrop = document.getElementById('bomModalBackdrop');
    this.bomModalTitle = document.getElementById('bomModalTitle');
    this.bomModalSubtitle = document.getElementById('bomModalSubtitle');
    this.btnBomScopeSelected = document.getElementById('btnBomScopeSelected');
    this.btnBomScopeAll = document.getElementById('btnBomScopeAll');
    this.bomSelectedCountBadge = document.getElementById('bomSelectedCountBadge');
    this.btnOpenBomModal = document.getElementById('btnOpenBomModal');
    this.btnCloseBomModal = document.getElementById('btnCloseBomModal');
    this.bomGridContainer = document.getElementById('bomGridContainer');
    this.bomRecommendationsContainer = document.getElementById('bomRecommendationsContainer');
    this.bomSharedCount = document.getElementById('bomSharedCount');
    this.bomTotalCount = document.getElementById('bomTotalCount');
    this.sharedBomBadge = document.getElementById('sharedBomBadge');
    this.currentBomScope = 'all';

    this.initEvents();
  }

  initEvents() {
    const copyBtn = document.getElementById('btnCopyPartsList');
    if (copyBtn) copyBtn.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(this.partsText(false)); this.app.showToast('Parts list copied', 'success'); }
      catch (_) { this.app.showToast('Could not copy: the clipboard is not available here', 'error'); }
    });
    const csvBtn = document.getElementById('btnDownloadPartsCsv');
    if (csvBtn) csvBtn.addEventListener('click', () => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([this.partsText(true)], { type: 'text/csv' }));
      a.download = `squirrelmap-parts-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(a.href);
    });
    // Open Brainstorm Modal
    if (this.btnOpenAiModal) {
      this.btnOpenAiModal.addEventListener('click', () => this.openBrainstormModal());
    }
    if (this.btnCloseAiModal) {
      this.btnCloseAiModal.addEventListener('click', () => this.closeBrainstormModal());
    }
    if (this.btnCancelAiModal) {
      this.btnCancelAiModal.addEventListener('click', () => this.closeBrainstormModal());
    }

    // Trigger AI Generation
    if (this.btnTriggerAiGenerate) {
      this.btnTriggerAiGenerate.addEventListener('click', () => this.triggerBrainstorm());
    }

    // Commit New Idea
    if (this.btnCommitMerge) {
      this.btnCommitMerge.addEventListener('click', () => this.commitStagedIdea());
    }

    // BOM Modal
    if (this.btnOpenBomModal) {
      this.btnOpenBomModal.addEventListener('click', () => this.openBomModal());
    }
    if (this.btnBomScopeSelected) {
      this.btnBomScopeSelected.addEventListener('click', () => {
        this.currentBomScope = 'selected';
        this.updateBomScopeButtons();
        this.loadBomSummary();
      });
    }
    if (this.btnBomScopeAll) {
      this.btnBomScopeAll.addEventListener('click', () => {
        this.currentBomScope = 'all';
        this.updateBomScopeButtons();
        this.loadBomSummary();
      });
    }
    if (this.btnCloseBomModal) {
      this.btnCloseBomModal.addEventListener('click', () => this.closeBomModal());
    }

    // Close on backdrop click
    window.addEventListener('click', (e) => {
      if (e.target === this.aiModalBackdrop) this.closeBrainstormModal();
      if (e.target === this.bomModalBackdrop) this.closeBomModal();
    });
  }

  openBrainstormModal() {
    this.stagedIdea = null;
    this.diffPreviewSection.style.display = 'none';
    this.btnCommitMerge.disabled = true;
    this.aiModalBackdrop.classList.add('active', 'open');
    this.aiModalBackdrop.style.display = 'flex';
    this.aiModalBackdrop.style.opacity = '1';
    this.aiModalBackdrop.style.pointerEvents = 'auto';
    this.aiModalBackdrop.setAttribute('aria-hidden', 'false');
    this.aiTopicInput.focus();
    this.loadAgentModels();
  }

  /** The chat agent's models (the agent answers itself, so the list is never stale). */
  chatAgent() {
    const chat = this.app && this.app.mcpChat;
    return chat && chat.agentConfig && chat.agentConfig.provider === 'acp' ? chat.agentConfig.agent || '' : '';
  }

  async loadAgentModels() {
    if (!this.aiModelSelect) return;
    const agent = this.chatAgent();
    this.aiModelSelect.innerHTML = '<option value="">Loading models…</option>';
    const r = await fetch('/api/acp/models' + (agent ? '?agent=' + encodeURIComponent(agent) : '')).catch(() => null);
    const data = r && r.ok ? await r.json() : null;
    if (!data || !data.available) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = (data && data.error) ? 'No agent: ' + String(data.error).slice(0, 60) : 'Agent default';
      this.aiModelSelect.replaceChildren(opt);
      return;
    }
    const pick = data.saved || data.current;
    this.aiModelSelect.innerHTML = '<option value="">Agent default</option>' + data.models.map(m => {
      const label = (m.group ? m.group + ' · ' : '') + (m.name || m.id);
      const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
      return `<option value="${esc(m.id)}" ${m.id === pick ? 'selected' : ''}>${esc(label)}</option>`;
    }).join('');
  }

  closeBrainstormModal() {
    this.aiModalBackdrop.classList.remove('active', 'open');
    this.aiModalBackdrop.style.display = 'none';
    this.aiModalBackdrop.style.opacity = '0';
    this.aiModalBackdrop.style.pointerEvents = 'none';
    this.aiModalBackdrop.setAttribute('aria-hidden', 'true');
  }

  async triggerBrainstorm() {
    const topic = this.aiTopicInput.value.trim();
    if (!topic) {
      this.app.showToast('Please enter an idea or concept to brainstorm.', 'error');
      return;
    }

    const category = this.aiCategoryInput.value.trim() || undefined;
    const model = this.aiModelSelect ? this.aiModelSelect.value : '';
    const agent = this.chatAgent();

    this.btnTriggerAiGenerate.disabled = true;
    this.btnTriggerAiGenerate.innerHTML = '✨ Brainstorming with AI...';

    try {
      const resp = await fetch('/api/ai/brainstorm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idea: topic, category: category, model: model || null, agent: agent || null })
      });
      const data = await resp.json();

      if (data.success && data.data) {
        this.stagedIdea = data.data;
        this.renderBrainstormPreview(this.stagedIdea);
        const note = data.attempts && data.attempts > 1 ? ` (self-corrected on attempt ${data.attempts})` : '';
        this.app.showToast(`Idea generated successfully!${note}`, 'success');
      } else {
        this.app.showToast(data.error || 'Failed to generate idea.', 'error');
      }
    } catch (err) {
      this.app.showToast(`AI error: ${err.message}`, 'error');
    } finally {
      this.btnTriggerAiGenerate.disabled = false;
      this.btnTriggerAiGenerate.innerHTML = '<svg class="icon"><use href="#i-sparkles"/></svg>Draft the project';
    }
  }

  renderBrainstormPreview(idea) {
    this.diffPreviewSection.style.display = 'block';
    this.btnCommitMerge.disabled = false;
    const e = v => String(v == null ? '' : v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

    const existingCats = (this.app.allNodes || []).map(n => n.category).filter(Boolean);
    const isNewCat = idea.category && !existingCats.includes(idea.category);
    const bomList = (idea.bom || []).map(b => `
      <div class="preview-bom-row"><span><strong>${e(b.item)}</strong> × ${e(b.qty || 1)}</span><span class="hint">${e(b.notes || b.specs || '')}</span></div>
    `).join('') || '<div class="hint">No parts listed</div>';

    this.brainstormPreviewCard.innerHTML = `
      <div class="preview-title">${e(idea.title)}</div>
      <div class="preview-meta">
        <label for="previewCategoryInput">Category</label>
        <input type="text" id="previewCategoryInput" class="form-input form-input-sm" list="categoryDatalist" style="width: 200px;" value="${e(idea.category || 'General')}">
        ${isNewCat ? '<span class="badge" title="This category does not exist yet">New category</span>' : ''}
        <span>Status: ${e(idea.status || 'concept')}</span>
      </div>
      <p class="preview-desc">${e(idea.description || '')}</p>
      <div class="preview-heading">Parts</div>
      <div>${bomList}</div>
    `;
  }

  async commitStagedIdea() {
    if (!this.stagedIdea) return;

    const catInput = document.getElementById('previewCategoryInput');
    const finalCategory = (catInput && catInput.value.trim()) || this.stagedIdea.category || 'General';

    this.btnCommitMerge.disabled = true;
    this.btnCommitMerge.textContent = 'Saving to Markdown...';

    try {
      const payload = {
        id: this.stagedIdea.id,
        title: this.stagedIdea.title,
        category: finalCategory,
        status: this.stagedIdea.status || 'concept',
        description: this.stagedIdea.description || '',
        content_markdown: this.stagedIdea.markdown_content || `# ${this.stagedIdea.title}\n\n${this.stagedIdea.description}\n`,
        tags: this.stagedIdea.tags || [],
        bom: this.stagedIdea.bom || []
      };

      const resp = await fetch('/api/ideas', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const res = await resp.json();

      if (res.success) {
        this.app.showToast(`Saved '${payload.title}' to ideas/${payload.id}.md!`, 'success');
        this.closeBrainstormModal();
        await this.app.loadGraphData();
        this.app.graph3d.focusOnNode(payload.id);
      } else {
        this.app.showToast('Failed to save idea.', 'error');
      }
    } catch (err) {
      this.app.showToast(`Save error: ${err.message}`, 'error');
    } finally {
      this.btnCommitMerge.disabled = false;
      this.btnCommitMerge.textContent = 'Add to map';
    }
  }

  /** The parts list as plain text ("3 × ESP32 (Project A, Project B)") or CSV. */
  partsText(csv) {
    const list = this.partsList || [];
    if (csv) {
      const q = v => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
      return ['Quantity,Part,Projects', ...list.map(i => [i.total_qty, q(i.item), q((i.projects || []).map(p => `${p.idea_title} (${p.qty})`).join('; '))].join(','))].join('\n');
    }
    return list.map(i => `${i.total_qty} × ${i.item}  (${(i.projects || []).map(p => p.idea_title).join(', ')})`).join('\n');
  }

  async openBomModal(forcedScope = null) {
    this.bomModalBackdrop.classList.add('active', 'open');
    this.bomModalBackdrop.style.display = 'flex';
    this.bomModalBackdrop.style.opacity = '1';
    this.bomModalBackdrop.style.pointerEvents = 'auto';
    this.bomModalBackdrop.setAttribute('aria-hidden', 'false');

    const hasSelection = this.app && this.app.selectedNodeIds && this.app.selectedNodeIds.size > 0;
    if (forcedScope) {
      this.currentBomScope = forcedScope;
    } else if (hasSelection) {
      this.currentBomScope = 'selected';
    } else {
      this.currentBomScope = 'all';
    }

    this.updateBomScopeButtons();
    await this.loadBomSummary();
    const body = this.bomModalBackdrop.querySelector('.modal-body');
    if (body) body.scrollTop = 0;  // a new list starts at its summary
  }

  updateBomScopeButtons() {
    const hasSelection = this.app && this.app.selectedNodeIds && this.app.selectedNodeIds.size > 0;
    const selCount = hasSelection ? this.app.selectedNodeIds.size : 0;

    if (this.bomSelectedCountBadge) {
      this.bomSelectedCountBadge.textContent = selCount;
    }

    if (this.btnBomScopeSelected) {
      this.btnBomScopeSelected.style.display = hasSelection ? 'inline-flex' : 'none';
      if (this.currentBomScope === 'selected') {
        this.btnBomScopeSelected.classList.add('active-cyan');
        if (this.btnBomScopeAll) this.btnBomScopeAll.classList.remove('active-cyan');
      } else {
        this.btnBomScopeSelected.classList.remove('active-cyan');
        if (this.btnBomScopeAll) this.btnBomScopeAll.classList.add('active-cyan');
      }
    }
  }

  closeBomModal() {
    this.bomModalBackdrop.classList.remove('active', 'open');
    this.bomModalBackdrop.style.display = 'none';
    this.bomModalBackdrop.style.opacity = '0';
    this.bomModalBackdrop.style.pointerEvents = 'none';
    this.bomModalBackdrop.setAttribute('aria-hidden', 'true');
  }

  async loadBomSummary() {
    try {
      const hasSelection = this.app && this.app.selectedNodeIds && this.app.selectedNodeIds.size > 0;
      let url = '/api/bom/summary';
      const isScopedToSelection = (this.currentBomScope === 'selected' && hasSelection);

      if (isScopedToSelection) {
        const idList = Array.from(this.app.selectedNodeIds);
        url += '?idea_ids=' + encodeURIComponent(idList.join(','));

        const selectedTitles = idList.map(id => {
          const n = (this.app.allNodes || []).find(node => node.id === id);
          return n ? (n.title || n.name) : id;
        });

        if (this.bomModalTitle) {
          this.bomModalTitle.textContent = `Parts for ${idList.length} selected project${idList.length === 1 ? '' : 's'}`;
        }
        if (this.bomModalSubtitle) {
          this.bomModalSubtitle.textContent = `Only the parts of: ${selectedTitles.join(', ')}.`;
        }
      } else {
        if (this.bomModalTitle) {
          this.bomModalTitle.textContent = 'Parts across projects';
        }
        if (this.bomModalSubtitle) {
          this.bomModalSubtitle.textContent = 'Every part your projects need, with the ones several projects share, so you can buy them together.';
        }
      }

      const resp = await fetch(url);
      const data = await resp.json();

      if (this.bomSharedCount) this.bomSharedCount.textContent = `${data.shared_items_count} part${data.shared_items_count === 1 ? '' : 's'}`;
      if (this.bomTotalCount) this.bomTotalCount.textContent = `${data.total_unique_items} part${data.total_unique_items === 1 ? '' : 's'}`;
      if (!isScopedToSelection && this.sharedBomBadge) this.sharedBomBadge.textContent = data.shared_items_count;

      // One table: part, total quantity, the projects that use it (shared parts first)
      this.partsList = (data.items || []).slice().sort((x, y) => (y.projects || []).length - (x.projects || []).length || String(x.item).localeCompare(String(y.item)));
      if (this.bomGridContainer) {
        if (!this.partsList.length) {
          this.bomGridContainer.innerHTML = isScopedToSelection
            ? `<div class="hint">These ${this.app.selectedNodeIds.size} projects have no parts yet.</div>`
            : '<div class="hint">No parts yet. Add parts to a project in its Parts tab.</div>';
          return;
        }
        const e = v => String(v == null ? '' : v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
        this.bomGridContainer.innerHTML = `<table class="parts-table">
          <thead><tr><th class="num">Qty</th><th>Part</th><th>Used in</th></tr></thead>
          <tbody>${this.partsList.map(item => `<tr>
            <td class="num">${e(item.total_qty)}</td>
            <td class="part-name">${e(item.item)}${(item.projects || []).length > 1 ? `<span class="shared-badge" title="Buy these together">${item.projects.length} projects</span>` : ''}</td>
            <td><div class="used-in">${(item.projects || []).map(p => `<button type="button" class="bulk-project-tag" data-id="${e(p.idea_id)}" title="${e(p.notes || 'Open this project')}">${e(p.idea_title)} × ${e(p.qty)}</button>`).join('')}</div></td>
          </tr>`).join('')}</tbody></table>`;
        this.bomGridContainer.querySelectorAll('.bulk-project-tag[data-id]').forEach(btn => btn.addEventListener('click', () => {
          const node = (this.app.allNodes || []).find(n => n.id === btn.dataset.id);
          if (!node) return;
          this.closeBomModal();
          this.app.graph3d.focusOnNode(node.id);
          this.app.onNodeSelected(node);
          this.app.switchInspectorTab('tabBom');
        }));
      }
    } catch (err) {
      console.error('Failed to load BOM summary:', err);
    }
  }
}

window.IdeaModalsController = IdeaModalsController;
