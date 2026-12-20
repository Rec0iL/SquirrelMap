/**
 * app.js - Main Application Orchestrator for Creative Idea Mindmap
 * Handles graph loading, local Markdown editor synchronization, BOM management,
 * category filtering, connection linking, and toast notifications.
 */

const RELATION_LABELS = {
  shared_bom: 'Shares parts',
  synergy: 'Synergy',
  related: 'Related',
  depends_on: 'Depends on',
  subproject: 'Sub-project'
};

function escHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

class IdeaMindmapApp {
  constructor() {
    this.graph3d = null;
    this.modals = null;
    this.mcpChat = null;

    this.allNodes = [];
    this.allEdges = [];
    this.activeCategory = 'all';
    this.selectedNode = null;

    // DOM Elements
    this.searchInput = document.getElementById('searchInput');
    this.searchResults = document.getElementById('searchResults');
    this.categoryPillsContainer = document.getElementById('categoryPillsContainer');
    this.btnCreateNewIdea = document.getElementById('btnCreateNewIdea');
    this.btnExportGraph = document.getElementById('btnExportGraph');

    // HUD Mode Selectors
    this.layoutModeSelect = document.getElementById('layoutModeSelect');
    this.nodeSizeModeSelect = document.getElementById('nodeSizeModeSelect');
    this.nodeColorModeSelect = document.getElementById('nodeColorModeSelect');

    // HUD Camera Buttons
    this.btnResetCamera = document.getElementById('btnResetCamera');
    this.btnToggleAutoRotate = document.getElementById('btnToggleAutoRotate');
    this.btnTakeSnapshot = document.getElementById('btnTakeSnapshot');
    this.btnToggleHorizon = document.getElementById('btnToggleHorizon');

    // HUD Counters
    this.statSkillsCount = document.getElementById('statSkillsCount');
    this.statEdgesCount = document.getElementById('statEdgesCount');
    this.statSharedBomCount = document.getElementById('statSharedBomCount');

    // Inspector Panel Elements
    this.inspectorPanel = document.getElementById('inspectorPanel');
    this.btnCloseInspector = document.getElementById('btnCloseInspector');
    this.inspStatusSelect = document.getElementById('inspStatusSelect');
    this.inspCategoryInput = document.getElementById('inspCategoryInput');
    this.inspTitleInput = document.getElementById('inspTitleInput');
    this.inspTagsInput = document.getElementById('inspTagsInput');

    // Inspector Tabs
    this.inspTabBtns = document.querySelectorAll('.insp-tab-btn');
    this.inspTabPanes = document.querySelectorAll('.insp-tab-pane');

    // Markdown Editor
    this.inspMarkdownTextarea = document.getElementById('inspMarkdownTextarea');
    this.inspMarkdownPreview = document.getElementById('inspMarkdownPreview');
    this.btnMdEditMode = document.getElementById('btnMdEditMode');
    this.btnMdPreviewMode = document.getElementById('btnMdPreviewMode');
    this.btnMdSplitMode = document.getElementById('btnMdSplitMode');
    this.mdEditorContainer = document.getElementById('mdEditorContainer');
    this.markdownSaveStatus = document.getElementById('markdownSaveStatus');
    this.inspectorResizeHandle = document.getElementById('inspectorResizeHandle');
    this.btnInspectorWide = document.getElementById('btnInspectorWide');
    this.inspBomCount = document.getElementById('inspBomCount');
    this.inspDescInput = document.getElementById('inspDescInput');
    this.btnInspectorMore = document.getElementById('btnInspectorMore');
    this.inspectorMoreMenu = document.getElementById('inspectorMoreMenu');
    this.btnToggleAddToSelectionText = document.getElementById('btnToggleAddToSelectionText');

    // Organize window, prompt dialog, bulk edits, legend
    this.btnOpenManager = document.getElementById('btnOpenManager');
    this.managerModalBackdrop = document.getElementById('managerModalBackdrop');
    this.managerList = document.getElementById('managerList');
    this.managerHint = document.getElementById('managerHint');
    this.managerTab = 'categories';
    this.promptModalBackdrop = document.getElementById('promptModalBackdrop');
    this.promptModalTitle = document.getElementById('promptModalTitle');
    this.promptModalLabel = document.getElementById('promptModalLabel');
    this.promptModalInput = document.getElementById('promptModalInput');
    this.promptModalPickList = document.getElementById('promptModalPickList');
    this._promptResolver = null;
    this.bulkStatusSelect = document.getElementById('bulkStatusSelect');
    this.btnBulkCategory = document.getElementById('btnBulkCategory');
    this.btnBulkTag = document.getElementById('btnBulkTag');
    this.btnBulkDelete = document.getElementById('btnBulkDelete');
    this.btnToggleLegend = document.getElementById('btnToggleLegend');
    this.graphLegend = document.getElementById('graphLegend');
    this.pendingSubprojectParent = null;
    this.inspConnCount = document.getElementById('inspConnCount');

    // Unsaved inspector edits are saved automatically shortly after typing stops
    this.inspDirty = false;
    this.inspEditVersion = 0;
    this.inspSaveTimer = null;
    this.mdMode = this.loadPref('squirrelmap_notes_mode', 'read');
    this.lastCategories = [];
    this.mdToolBtns = document.querySelectorAll('.md-tool-btn');

    // BOM
    this.newBomItemName = document.getElementById('newBomItemName');
    this.newBomItemQty = document.getElementById('newBomItemQty');
    this.newBomItemNotes = document.getElementById('newBomItemNotes');
    this.btnAddBomItem = document.getElementById('btnAddBomItem');
    this.inspBomList = document.getElementById('inspBomList');

    // Connections
    this.inspOutgoingList = document.getElementById('inspOutgoingList');
    this.targetSkillSearchInput = document.getElementById('targetSkillSearchInput');
    this.targetSearchResults = document.getElementById('targetSearchResults');
    this.selectedTargetContainer = document.getElementById('selectedTargetContainer');
    this.linkRelationTypeSelect = document.getElementById('linkRelationTypeSelect');
    this.linkDescriptionInput = document.getElementById('linkDescriptionInput');
    this.btnAiProposeLink = document.getElementById('btnAiProposeLink');
    this.btnEstablishLink = document.getElementById('btnEstablishLink');
    this.linkDirectionHint = document.getElementById('linkDirectionHint');
    this.selectedLinkTarget = null;

    // Synergies & Similarities
    this.inspSimilaritiesList = document.getElementById('inspSimilaritiesList');

    // Inspector Bottom Actions
    this.btnSaveAllChanges = document.getElementById('btnSaveAllChanges');
    this.btnFocusNode = document.getElementById('btnFocusNode');
    this.btnDeleteIdeaHeader = document.getElementById('btnDeleteIdeaHeader');

    // New Project Modal
    this.newIdeaModalBackdrop = document.getElementById('newIdeaModalBackdrop');
    this.btnCloseNewIdeaModal = document.getElementById('btnCloseNewIdeaModal');
    this.btnCancelNewIdeaModal = document.getElementById('btnCancelNewIdeaModal');
    this.btnSubmitNewIdeaModal = document.getElementById('btnSubmitNewIdeaModal');
    this.newIdeaTitleInput = document.getElementById('newIdeaTitleInput');
    this.newIdeaCategoryInput = document.getElementById('newIdeaCategoryInput');
    this.newIdeaStatusSelect = document.getElementById('newIdeaStatusSelect');
    this.newIdeaDescInput = document.getElementById('newIdeaDescInput');
    this.newIdeaTagsInput = document.getElementById('newIdeaTagsInput');
    this.categoryDatalist = document.getElementById('categoryDatalist');

    // Confirm Dialog Modal
    this.confirmModalBackdrop = document.getElementById('confirmModalBackdrop');
    this.confirmModalTitle = document.getElementById('confirmModalTitle');
    this.confirmModalMessage = document.getElementById('confirmModalMessage');
    this.btnCloseConfirmModal = document.getElementById('btnCloseConfirmModal');
    this.btnCancelConfirmModal = document.getElementById('btnCancelConfirmModal');
    this.btnAcceptConfirmModal = document.getElementById('btnAcceptConfirmModal');
    this._confirmResolver = null;

    // Toast Container
    this.toastContainer = document.getElementById('toastContainer');

    // Multi-Selection State & Controls
    this.selectedNodeIds = new Set();
    this.isMultiSelectMode = false;
    this.btnToggleMultiSelect = document.getElementById('btnToggleMultiSelect');
    this.multiSelectCountBadge = document.getElementById('multiSelectCountBadge');
    this.multiSelectBtnLabel = document.getElementById('multiSelectBtnLabel');
    this.multiSelectActionBar = document.getElementById('multiSelectActionBar');
    this.multiSelectHudCount = document.getElementById('multiSelectHudCount');
    this.btnViewSelectedBom = document.getElementById('btnViewSelectedBom');
    this.btnViewSelectedBomCount = document.getElementById('btnViewSelectedBomCount');
    this.btnDeselectAllNodes = document.getElementById('btnDeselectAllNodes');
    this.btnExitMultiSelect = document.getElementById('btnExitMultiSelect');
    this.btnToggleAddToSelection = document.getElementById('btnToggleAddToSelection');
    this.btnInspectorDeselectAll = document.getElementById('btnInspectorDeselectAll');
  }

  async start() {
    this.graph3d = new IdeaGraph3D('3d-graph');
    this.graph3d.onNodeSelectedCallback = (node) => this.onNodeSelected(node);
    this.graph3d.onModifierClick = (node) => {
      if (!this.isMultiSelectMode) {
        this.isMultiSelectMode = true;
        this.graph3d.setMultiSelectMode(true);
        if (this.selectedNode && this.selectedNodeIds.size === 0) this.graph3d.addNodeToMultiSelect(this.selectedNode.id);
      }
      this.graph3d.toggleNodeInMultiSelect(node);
    };
    this.graph3d.onMultiSelectChangeCallback = (selectedIds) => {
      this.selectedNodeIds = selectedIds;
      this.updateMultiSelectUI();
    };

    this.modals = new IdeaModalsController(this);
    this.mcpChat = new McpChatManager(this);

    this.bindEvents();
    await this.loadGraphData();
    await this.modals.loadBomSummary();
  }

  bindEvents() {
    // Search Autocomplete
    if (this.searchInput) {
      this.searchInput.addEventListener('input', () => this.handleSearch());
      this.searchInput.addEventListener('focus', () => this.handleSearch());
    }
    document.addEventListener('click', (e) => {
      if (this.searchResults && !this.searchInput.contains(e.target) && !this.searchResults.contains(e.target)) {
        this.searchResults.style.display = 'none';
      }
      if (this.targetSearchResults && !this.targetSkillSearchInput.contains(e.target) && !this.targetSearchResults.contains(e.target)) {
        this.targetSearchResults.style.display = 'none';
      }
    });

    // New Project Button & Modal
    if (this.btnCreateNewIdea) {
      this.btnCreateNewIdea.addEventListener('click', () => this.openNewIdeaModal());
    }
    if (this.btnCloseNewIdeaModal) {
      this.btnCloseNewIdeaModal.addEventListener('click', () => this.closeNewIdeaModal());
    }
    if (this.btnCancelNewIdeaModal) {
      this.btnCancelNewIdeaModal.addEventListener('click', () => this.closeNewIdeaModal());
    }
    if (this.btnSubmitNewIdeaModal) {
      this.btnSubmitNewIdeaModal.addEventListener('click', () => this.submitNewIdea());
    }
    if (this.newIdeaModalBackdrop) {
      this.newIdeaModalBackdrop.addEventListener('click', (e) => {
        if (e.target === this.newIdeaModalBackdrop) this.closeNewIdeaModal();
      });
    }
    if (this.newIdeaTitleInput) {
      this.newIdeaTitleInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') this.submitNewIdea();
      });
    }

    // Inspector edits are tracked and saved automatically; status and category save right away
    if (this.inspTitleInput) {
      this.inspTitleInput.addEventListener('input', () => {
        // A title is one line: pasted line breaks become spaces, Enter finishes editing
        if (/[\r\n]/.test(this.inspTitleInput.value)) this.inspTitleInput.value = this.inspTitleInput.value.replace(/\s*[\r\n]+\s*/g, ' ');
        this.fitTitle();
      });
      if (this.inspectorPanel) new ResizeObserver(() => this.fitTitle()).observe(this.inspectorPanel);
      this.inspTitleInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); this.inspTitleInput.blur(); }
      });
    }
    [this.inspTitleInput, this.inspTagsInput, this.inspCategoryInput, this.inspDescInput, this.inspMarkdownTextarea].forEach(el => {
      if (el) el.addEventListener('input', () => this.markInspectorDirty());
    });
    [this.inspStatusSelect, this.inspCategoryInput].forEach(el => {
      if (el) el.addEventListener('change', () => {
        this.markInspectorDirty();
        this.saveCurrentNodeNotes();
      });
    });
    if (this.inspMarkdownTextarea) {
      this.inspMarkdownTextarea.addEventListener('input', () => {
        if (this.mdMode !== 'split') return;
        clearTimeout(this._previewTimer);
        this._previewTimer = setTimeout(() => this.updateMarkdownPreview(), 200);
      });
    }
    if (this.inspMarkdownPreview) {
      this.inspMarkdownPreview.addEventListener('dblclick', () => {
        if (this.mdMode === 'read') this.setMarkdownMode('edit');
        if (this.inspMarkdownTextarea) this.inspMarkdownTextarea.focus();
      });
    }
    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && this.selectedNode && this.inspectorPanel && this.inspectorPanel.classList.contains('open')) {
        e.preventDefault();
        this.saveCurrentNodeNotes();
      }
    });
    window.addEventListener('beforeunload', () => {
      // Last chance for edits typed less than a moment ago
      if (this.inspDirty && this.selectedNode) {
        this.collectInspectorEdits(this.selectedNode);
        fetch('/api/ideas', {
          method: 'POST',
          keepalive: true,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(this.ideaPayload(this.selectedNode))
        });
      }
    });
    this.setupInspectorResize();
    this.bindOrganizeEvents();

    // Export Mindmap
    if (this.btnExportGraph) {
      this.btnExportGraph.addEventListener('click', () => this.exportMindmapJson());
    }

    // Multi-Select Mode Events
    if (this.btnToggleMultiSelect) {
      this.btnToggleMultiSelect.addEventListener('click', () => this.toggleMultiSelectMode());
    }
    if (this.btnDeselectAllNodes) {
      this.btnDeselectAllNodes.addEventListener('click', () => this.deselectAllNodes());
    }
    if (this.btnInspectorDeselectAll) {
      this.btnInspectorDeselectAll.addEventListener('click', () => this.deselectAllNodes());
    }
    if (this.btnExitMultiSelect) {
      this.btnExitMultiSelect.addEventListener('click', () => this.toggleMultiSelectMode(false));
    }
    if (this.btnToggleAddToSelection) {
      this.btnToggleAddToSelection.addEventListener('click', () => this.toggleCurrentNodeInSelection());
    }
    if (this.btnViewSelectedBom) {
      this.btnViewSelectedBom.addEventListener('click', () => {
        if (this.modals) this.modals.openBomModal('selected');
      });
    }

    // Layout & Visualization Controls
    if (this.layoutModeSelect) {
      this.layoutModeSelect.addEventListener('change', (e) => this.graph3d.setLayoutMode(e.target.value));
    }
    if (this.nodeSizeModeSelect) {
      this.nodeSizeModeSelect.addEventListener('change', (e) => this.graph3d.setNodeSizeMode(e.target.value));
    }
    if (this.nodeColorModeSelect) {
      this.nodeColorModeSelect.addEventListener('change', (e) => this.graph3d.setNodeColorMode(e.target.value));
    }

    // HUD Camera Buttons
    if (this.btnResetCamera) {
      this.btnResetCamera.addEventListener('click', () => this.graph3d.resetCamera());
    }
    if (this.btnToggleAutoRotate) {
      this.btnToggleAutoRotate.addEventListener('click', () => {
        const rotating = this.graph3d.toggleAutoRotate();
        this.btnToggleAutoRotate.classList.toggle('active', rotating);
        this.btnToggleAutoRotate.setAttribute('aria-pressed', String(rotating));
      });
    }
    if (this.btnTakeSnapshot) {
      this.btnTakeSnapshot.addEventListener('click', () => this.takeSnapshot());
    }
    if (this.btnToggleHorizon) {
      this.btnToggleHorizon.addEventListener('click', () => {
        const active = this.graph3d.toggleHorizonMode();
        this.btnToggleHorizon.classList.toggle('active', active);
        this.btnToggleHorizon.setAttribute('aria-pressed', String(active));
      });
    }

    // Inspector Panel Close
    if (this.btnCloseInspector) {
      this.btnCloseInspector.addEventListener('click', () => this.closeInspector());
    }

    // Inspector Tabs Switcher
    this.inspTabBtns.forEach(btn => {
      btn.addEventListener('click', () => {
        const targetTab = btn.getAttribute('data-tab');
        this.switchInspectorTab(targetTab);
      });
    });

    // Markdown Editor Toolbar & Modes
    [this.btnMdPreviewMode, this.btnMdEditMode, this.btnMdSplitMode].forEach(btn => {
      if (btn) btn.addEventListener('click', () => this.setMarkdownMode(btn.getAttribute('data-mode')));
    });
    this.mdToolBtns.forEach(btn => {
      btn.addEventListener('click', () => {
        const insert = btn.getAttribute('data-insert') || '';
        const close = btn.getAttribute('data-close') || '';
        this.insertMarkdownSyntax(insert, close);
      });
    });

    // BOM Management
    if (this.btnAddBomItem) {
      this.btnAddBomItem.addEventListener('click', () => this.addBomItem());
    }
    if (this.newBomItemName) {
      this.newBomItemName.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') this.addBomItem();
      });
    }

    // Connection Search
    if (this.targetSkillSearchInput) {
      this.targetSkillSearchInput.addEventListener('input', () => this.handleTargetSearch());
    }
    if (this.btnAiProposeLink) {
      this.btnAiProposeLink.addEventListener('click', () => this.proposeAiLink());
    }
    if (this.btnEstablishLink) {
      this.btnEstablishLink.addEventListener('click', () => this.establishConnection());
    }
    if (this.linkRelationTypeSelect) {
      this.linkRelationTypeSelect.addEventListener('change', () => this.updateLinkDirectionHint());
    }

    // Save, Wide View, Focus & Delete
    if (this.btnSaveAllChanges) {
      this.btnSaveAllChanges.addEventListener('click', () => this.saveCurrentNodeNotes());
    }
    if (this.btnInspectorWide) {
      this.btnInspectorWide.addEventListener('click', () => this.toggleInspectorWide());
    }
    if (this.btnFocusNode) {
      this.btnFocusNode.addEventListener('click', () => {
        if (this.selectedNode) this.graph3d.focusOnNode(this.selectedNode.id);
      });
    }
    if (this.btnDeleteIdeaHeader) {
      this.btnDeleteIdeaHeader.addEventListener('click', () => this.deleteCurrentIdea());
    }

    // Confirm Modal Listeners
    if (this.btnCloseConfirmModal) {
      this.btnCloseConfirmModal.addEventListener('click', () => this.closeConfirmDialog(false));
    }
    if (this.btnCancelConfirmModal) {
      this.btnCancelConfirmModal.addEventListener('click', () => this.closeConfirmDialog(false));
    }
    if (this.btnAcceptConfirmModal) {
      this.btnAcceptConfirmModal.addEventListener('click', () => this.closeConfirmDialog(true));
    }
    if (this.confirmModalBackdrop) {
      this.confirmModalBackdrop.addEventListener('click', (e) => {
        if (e.target === this.confirmModalBackdrop) this.closeConfirmDialog(false);
      });
    }
    document.addEventListener('keydown', (e) => {
      if (e.defaultPrevented) return; // already handled, e.g. by the chat's @-mention popup
      const isOpen = el => el && (el.classList.contains('active') || el.classList.contains('open'));
      const typing = e.target && (e.target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName));
      if (e.key === 'Escape') {
        if (isOpen(this.newIdeaModalBackdrop)) return this.closeNewIdeaModal();
        if (isOpen(this.confirmModalBackdrop)) return this.closeConfirmDialog(false);
        if (isOpen(this.promptModalBackdrop)) return this.closePromptDialog(null);
        if (isOpen(this.managerModalBackdrop)) return this.closeManager();
        if (this.inspectorMoreMenu && !this.inspectorMoreMenu.hidden) return this.toggleInspectorMenu(false);
        if (typing) return e.target.blur();
        if (this.inspectorPanel && this.inspectorPanel.classList.contains('open')) this.closeInspector();
        return;
      }
      // "/" jumps to the search box
      if (e.key === '/' && !typing && !e.ctrlKey && !e.metaKey && this.searchInput) {
        e.preventDefault();
        this.searchInput.focus();
        this.searchInput.select();
      }
    });
  }

  bindOrganizeEvents() {
    // Inspector "more" menu
    if (this.btnInspectorMore) {
      this.btnInspectorMore.addEventListener('click', (e) => {
        e.stopPropagation();
        this.toggleInspectorMenu();
      });
    }
    if (this.inspectorMoreMenu) {
      this.inspectorMoreMenu.addEventListener('click', (e) => {
        const item = e.target.closest('.insp-menu-item');
        if (!item) return;
        this.toggleInspectorMenu(false);
        const action = item.getAttribute('data-action');
        if (action === 'subproject') this.createSubproject();
        if (action === 'merge') this.mergeIntoAnotherProject();
        if (action === 'open') this.openNoteExternally();
        // "select" and "delete" have their own handlers
      });
      document.addEventListener('click', (e) => {
        if (!this.inspectorMoreMenu.hidden && !e.target.closest('.insp-menu-wrap')) this.toggleInspectorMenu(false);
      });
    }

    // Organize window
    if (this.btnOpenManager) this.btnOpenManager.addEventListener('click', () => this.openManager());
    const btnCloseManager = document.getElementById('btnCloseManager');
    if (btnCloseManager) btnCloseManager.addEventListener('click', () => this.closeManager());
    if (this.managerModalBackdrop) {
      this.managerModalBackdrop.addEventListener('click', (e) => {
        if (e.target === this.managerModalBackdrop) this.closeManager();
      });
      this.managerModalBackdrop.querySelectorAll('.manager-tab').forEach(btn => {
        btn.addEventListener('click', () => this.renderManager(btn.getAttribute('data-tab')));
      });
      const filter = document.getElementById('managerFilter');
      filter.addEventListener('input', () => this.filterManagerList());
      document.getElementById('btnEmptyTrash').addEventListener('click', () => this.emptyTrash());
    }

    // Prompt dialog
    const btnClosePrompt = document.getElementById('btnClosePromptModal');
    const btnCancelPrompt = document.getElementById('btnCancelPromptModal');
    const btnAcceptPrompt = document.getElementById('btnAcceptPromptModal');
    if (btnClosePrompt) btnClosePrompt.addEventListener('click', () => this.closePromptDialog(null));
    if (btnCancelPrompt) btnCancelPrompt.addEventListener('click', () => this.closePromptDialog(null));
    if (btnAcceptPrompt) btnAcceptPrompt.addEventListener('click', () => this.acceptPromptDialog());
    if (this.promptModalInput) {
      this.promptModalInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          this.acceptPromptDialog();
        }
      });
      this.promptModalInput.addEventListener('input', () => this.renderPromptPickList());
    }

    // Bulk edits of the multi-selection
    if (this.bulkStatusSelect) {
      this.bulkStatusSelect.addEventListener('change', async () => {
        const status = this.bulkStatusSelect.value;
        this.bulkStatusSelect.value = '';
        if (status) await this.bulkUpdate(id => ({ action: 'update_idea', id, status }), `Set status to ${status}`);
      });
    }
    if (this.btnBulkCategory) {
      this.btnBulkCategory.addEventListener('click', async () => {
        const category = await this.promptDialog({ title: 'Move to category', label: `Category for ${this.selectedNodeIds.size} selected projects`, datalist: 'categoryDatalist' });
        if (category) await this.bulkUpdate(id => ({ action: 'update_idea', id, category }), `Moved to "${category}"`);
      });
    }
    if (this.btnBulkTag) {
      this.btnBulkTag.addEventListener('click', async () => {
        const tag = await this.promptDialog({ title: 'Add a tag', label: `Tag to add to ${this.selectedNodeIds.size} selected projects` });
        if (tag) await this.bulkUpdate(id => ({ action: 'update_idea', id, add_tags: [tag] }), `Tagged "${tag}"`);
      });
    }
    if (this.btnBulkDelete) this.btnBulkDelete.addEventListener('click', () => this.bulkDelete());

    // Legend
    if (this.btnToggleLegend && this.graphLegend) {
      this.btnToggleLegend.addEventListener('click', () => {
        this.graphLegend.hidden = !this.graphLegend.hidden;
        this.btnToggleLegend.setAttribute('aria-expanded', String(!this.graphLegend.hidden));
      });
    }
  }

  // ---- Shared helpers for organize features ----

  /** Runs the same commands the AI agent uses; returns the per-action results. */
  async runActions(actions) {
    const resp = await fetch('/api/actions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ actions })
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(data.detail || `HTTP ${resp.status}`);
    return data.results || [];
  }

  /** Plain-text version of an action result (the backend formats them with markdown bold). */
  actionText(result) {
    return (result && result.message ? result.message : '').replace(/\*\*/g, '').replace(/`/g, '');
  }

  isModalOpen(el) {
    return !!el && (el.classList.contains('active') || el.classList.contains('open'));
  }

  showModal(el, show) {
    if (!el) return;
    el.classList.toggle('active', show);
    el.classList.toggle('open', show);
    el.style.display = show ? 'flex' : 'none';
    el.style.opacity = show ? '1' : '0';
    el.style.pointerEvents = show ? 'auto' : 'none';
    el.setAttribute('aria-hidden', String(!show));
  }

  // ---- Prompt dialog (Electron has no window.prompt) ----

  /** Asks for a text value. With `projects`, it becomes a searchable project picker and resolves to a project id. */
  promptDialog({ title, label = '', value = '', placeholder = '', datalist = '', projects = null, okText = 'OK' }) {
    if (!this.promptModalBackdrop) return Promise.resolve(null);
    if (this._promptResolver) this.closePromptDialog(null);
    this.promptModalTitle.textContent = title;
    this.promptModalLabel.textContent = label;
    this.promptModalInput.value = value;
    this.promptModalInput.placeholder = placeholder || (projects ? 'Search projects…' : '');
    if (datalist) this.promptModalInput.setAttribute('list', datalist);
    else this.promptModalInput.removeAttribute('list');
    this.promptProjects = projects;
    this.promptPickedId = null;
    const okBtn = document.getElementById('btnAcceptPromptModal');
    if (okBtn) okBtn.textContent = okText;
    this.renderPromptPickList();
    this.showModal(this.promptModalBackdrop, true);
    setTimeout(() => { this.promptModalInput.focus(); this.promptModalInput.select(); }, 50);
    return new Promise(resolve => { this._promptResolver = resolve; });
  }

  renderPromptPickList() {
    if (!this.promptModalPickList) return;
    if (!this.promptProjects) {
      this.promptModalPickList.innerHTML = '';
      return;
    }
    const q = this.promptModalInput.value.trim().toLowerCase();
    const matches = this.promptProjects
      .filter(n => !q || (n.title || '').toLowerCase().includes(q) || (n.category || '').toLowerCase().includes(q))
      .slice(0, 40);
    if (!matches.some(n => n.id === this.promptPickedId)) this.promptPickedId = matches.length ? matches[0].id : null;
    this.promptModalPickList.innerHTML = matches.length ? matches.map(n => `
      <button class="prompt-pick-item ${n.id === this.promptPickedId ? 'active' : ''}" data-id="${escHtml(n.id)}">
        <span>${escHtml(n.title || n.id)}</span>
        <small>📁 ${escHtml(n.category || 'General')} · ${(n.bom || []).length} parts</small>
      </button>
    `).join('') : '<div class="insp-hint">No matching projects</div>';
    this.promptModalPickList.querySelectorAll('.prompt-pick-item').forEach(btn => {
      btn.addEventListener('click', () => {
        this.promptPickedId = btn.getAttribute('data-id');
        this.acceptPromptDialog();
      });
    });
  }

  acceptPromptDialog() {
    if (this.promptProjects) return this.closePromptDialog(this.promptPickedId);
    const v = this.promptModalInput.value.trim();
    this.closePromptDialog(v || null);
  }

  closePromptDialog(result) {
    this.showModal(this.promptModalBackdrop, false);
    this.promptProjects = null;
    const resolve = this._promptResolver;
    this._promptResolver = null;
    if (resolve) resolve(result);
  }

  // ---- Inspector "more" menu actions ----

  toggleInspectorMenu(force) {
    if (!this.inspectorMoreMenu) return;
    const open = force === undefined ? this.inspectorMoreMenu.hidden : force;
    this.inspectorMoreMenu.hidden = !open;
    if (this.btnInspectorMore) this.btnInspectorMore.setAttribute('aria-expanded', String(open));
  }

  createSubproject() {
    if (!this.selectedNode) return;
    this.openNewIdeaModal({ parent: this.selectedNode });
  }

  async mergeIntoAnotherProject() {
    const node = this.selectedNode;
    if (!node) return;
    const others = (await this.fetchAllIdeas()).filter(n => n.id !== node.id);
    const targetId = await this.promptDialog({
      title: `Merge "${node.title}" into…`,
      label: 'Its note, parts, tags and links move into the project you pick.',
      projects: others,
      okText: 'Choose'
    });
    if (!targetId) return;
    const target = others.find(n => n.id === targetId);
    const ok = await this.showConfirmDialog({
      title: `Merge into "${target ? target.title : targetId}"?`,
      message: `"${node.title}" is added to "${target ? target.title : targetId}" and then removed. A copy goes to "Recently deleted".`,
      confirmText: 'Merge',
      danger: false
    });
    if (!ok) return;
    if (this.inspDirty) await this.saveCurrentNodeNotes();
    this.discardInspectorEdits();
    try {
      const [result] = await this.runActions([{ action: 'merge_ideas', keep_id: targetId, remove_id: node.id }]);
      this.showToast(this.actionText(result), result && result.ok ? 'success' : 'error');
      await this.loadGraphData();
      if (result && result.ok && this.graph3d) this.graph3d.focusOnNode(targetId);
    } catch (err) {
      this.showToast(`Merge failed: ${err.message}`, 'error');
    }
  }

  async openNoteExternally() {
    if (!this.selectedNode) return;
    if (this.inspDirty) await this.saveCurrentNodeNotes();
    try {
      const resp = await fetch(`/api/ideas/${encodeURIComponent(this.selectedNode.id)}/open`, { method: 'POST' });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(data.detail || `HTTP ${resp.status}`);
      this.showToast(`Opened ${this.selectedNode.id}.md in your editor`, 'info');
    } catch (err) {
      this.showToast(`Could not open the file: ${err.message}`, 'error');
    }
  }

  /** All projects regardless of the active category filter. */
  async fetchAllIdeas() {
    try {
      const resp = await fetch('/api/ideas');
      return resp.ok ? await resp.json() : this.allNodes;
    } catch (e) {
      return this.allNodes;
    }
  }

  // ---- Organize window: categories, tags, recently deleted ----

  openManager(tab = this.managerTab) {
    this.showModal(this.managerModalBackdrop, true);
    this.renderManager(tab);
  }

  closeManager() {
    this.showModal(this.managerModalBackdrop, false);
  }

  async renderManager(tab) {
    this.managerTab = tab;
    if (!this.managerModalBackdrop || !this.managerList) return;
    this.managerModalBackdrop.querySelectorAll('.manager-tab').forEach(btn => {
      btn.classList.toggle('active', btn.getAttribute('data-tab') === tab);
    });
    this.managerList.innerHTML = '<div class="insp-hint">Loading…</div>';
    const filter = document.getElementById('managerFilter');
    if (this._managerFilterTab !== tab) filter.value = '';
    this._managerFilterTab = tab;
    filter.placeholder = { categories: 'Filter categories', tags: 'Filter tags', trash: 'Filter deleted projects' }[tab];
    document.getElementById('btnEmptyTrash').hidden = true;
    document.getElementById('managerNoMatch').hidden = true;

    if (tab === 'trash') {
      this.managerHint.textContent = 'Deleted projects are kept here. Restoring brings back the note, parts and its links to projects that still exist.';
      const items = await fetch('/api/trash').then(r => r.json()).catch(() => []);
      if (this.managerTab !== tab) return;
      this.managerList.innerHTML = items.length ? items.map(t => `
        <div class="manager-row trash-row" data-name="${escHtml(t.title)}">
          <div>
            <div class="manager-trash-title">${escHtml(t.title)}</div>
            <div class="manager-count">${escHtml(t.category || 'General')} · deleted ${escHtml(new Date(t.deleted_at).toLocaleString())}</div>
          </div>
          <button class="btn-action btn-sm" data-file="${escHtml(t.file)}">Restore</button>
        </div>
      `).join('') : '<div class="insp-hint">Nothing deleted yet.</div>';
      this.managerList.querySelectorAll('button[data-file]').forEach(btn => {
        btn.addEventListener('click', async () => {
          btn.disabled = true;
          const id = await this.restoreFromTrash(btn.getAttribute('data-file'));
          if (id) this.renderManager('trash');
          else btn.disabled = false;
        });
      });
      document.getElementById('btnEmptyTrash').hidden = !items.length;
      this.filterManagerList();
      return;
    }

    const ideas = await this.fetchAllIdeas();
    if (this.managerTab !== tab) return;
    const counts = new Map();
    ideas.forEach(i => {
      const names = tab === 'categories' ? [i.category || 'General'] : (i.tags || []);
      names.forEach(name => {
        const key = name.trim().toLowerCase();
        const entry = counts.get(key) || { name: name.trim(), count: 0 };
        entry.count++;
        counts.set(key, entry);
      });
    });
    const rows = [...counts.values()].sort((a, b) => a.name.localeCompare(b.name));
    this.managerHint.textContent = tab === 'categories'
      ? 'Rename a category for all its projects. Renaming to an existing category merges the two.'
      : 'Rename or remove a tag on every project that uses it. Renaming to an existing tag merges them.';
    if (!rows.length) {
      this.managerList.innerHTML = `<div class="insp-hint">No ${tab} yet.</div>`;
      return;
    }
    this.managerList.innerHTML = rows.map(r => `
      <div class="manager-row" data-name="${escHtml(r.name)}">
        <span class="manager-dot" style="--dot: ${tab === 'categories' && this.graph3d && this.graph3d.getCategoryColor ? this.graph3d.getCategoryColor(r.name) : '#64748b'};"></span>
        <input type="text" class="form-input" value="${escHtml(r.name)}" aria-label="New name">
        <span class="manager-count">${r.count} project${r.count === 1 ? '' : 's'}</span>
        <div class="manager-row-buttons">
          <button class="btn-action btn-sm" data-do="rename" disabled>Rename</button>
          ${tab === 'tags' ? '<button class="btn-action btn-sm bulk-danger" data-do="remove">Remove</button>' : ''}
        </div>
      </div>
    `).join('');
    this.managerList.querySelectorAll('.manager-row').forEach(row => {
      const oldName = row.getAttribute('data-name');
      const input = row.querySelector('input');
      const renameBtn = row.querySelector('[data-do="rename"]');
      const rename = () => this.renameTaxonomy(tab, oldName, input.value.trim());
      input.addEventListener('input', () => { renameBtn.disabled = !input.value.trim() || input.value.trim() === oldName; });
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !renameBtn.disabled) rename(); });
      renameBtn.addEventListener('click', rename);
      const removeBtn = row.querySelector('[data-do="remove"]');
      if (removeBtn) removeBtn.addEventListener('click', () => this.renameTaxonomy(tab, oldName, ''));
    });
    this.filterManagerList();
  }

  filterManagerList() {
    const q = document.getElementById('managerFilter').value.trim().toLowerCase();
    const rows = [...this.managerList.querySelectorAll('.manager-row')];
    rows.forEach(r => { r.hidden = !!q && !r.getAttribute('data-name').toLowerCase().includes(q); });
    document.getElementById('managerNoMatch').hidden = !rows.length || rows.some(r => !r.hidden);
  }

  async emptyTrash() {
    const count = this.managerList.querySelectorAll('.trash-row').length;
    const ok = await this.showConfirmDialog({
      title: 'Empty the trash?',
      message: `${count} deleted project${count === 1 ? '' : 's'} will be removed for good.`,
      note: 'This cannot be undone.',
      confirmText: 'Empty trash', danger: true
    });
    if (!ok) return;
    try {
      const resp = await fetch('/api/trash', { method: 'DELETE', headers: { 'X-SquirrelMap': '1' } });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const { removed } = await resp.json();
      this.showToast(`Removed ${removed} deleted project${removed === 1 ? '' : 's'} for good`, 'success');
    } catch (err) {
      this.showToast(`Could not empty the trash: ${err.message}`, 'error');
    }
    this.renderManager('trash');
  }

  async renameTaxonomy(tab, from, to) {
    if (tab === 'tags' && !to) {
      const ok = await this.showConfirmDialog({ title: `Remove tag "${from}"?`, message: `The tag is removed from every project that has it.`, confirmText: 'Remove tag', danger: true });
      if (!ok) return;
    }
    if (this.inspDirty) await this.saveCurrentNodeNotes();
    try {
      const action = tab === 'categories' ? 'rename_category' : 'rename_tag';
      const [result] = await this.runActions([{ action, from, to }]);
      this.showToast(this.actionText(result), result && result.ok ? 'success' : 'error');
      if (tab === 'categories' && this.activeCategory && this.activeCategory.toLowerCase() === from.toLowerCase()) {
        this.activeCategory = to;
      }
      await this.loadGraphData();
      this.renderManager(tab);
    } catch (err) {
      this.showToast(`Rename failed: ${err.message}`, 'error');
    }
  }

  /** Restores a trashed note; returns the restored project's id. */
  async restoreFromTrash(file) {
    try {
      const resp = await fetch('/api/trash/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ file })
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(data.detail || `HTTP ${resp.status}`);
      this.showToast(this.actionText(data), 'success');
      await this.loadGraphData();
      if (this.modals && this.modals.loadBomSummary) this.modals.loadBomSummary();
      return data.id;
    } catch (err) {
      this.showToast(`Restore failed: ${err.message}`, 'error');
      return null;
    }
  }

  // ---- Bulk edits of the multi-selection ----

  async bulkUpdate(makeAction, label) {
    const ids = [...this.selectedNodeIds];
    if (!ids.length) return;
    if (this.inspDirty) await this.saveCurrentNodeNotes();
    try {
      const results = await this.runActions(ids.map(makeAction));
      const failed = results.filter(r => !r.ok);
      this.showToast(failed.length ? `${label}: ${failed.length} of ${ids.length} failed (${this.actionText(failed[0])})` : `${label} for ${ids.length} project${ids.length === 1 ? '' : 's'}`, failed.length ? 'error' : 'success');
      await this.loadGraphData();
    } catch (err) {
      this.showToast(`${label} failed: ${err.message}`, 'error');
    }
  }

  async bulkDelete() {
    const ids = [...this.selectedNodeIds];
    if (!ids.length) return;
    // Name them: the selection can include the project that was open when multi-select started
    const titles = ids.map(id => (this.allNodes.find(n => n.id === id) || { title: id }).title);
    const listed = titles.slice(0, 8).join(', ') + (titles.length > 8 ? ` and ${titles.length - 8} more` : '');
    const ok = await this.showConfirmDialog({
      title: `Delete ${ids.length} project${ids.length === 1 ? '' : 's'}?`,
      message: `${listed}.`,
      note: 'They move to Recently deleted (More › Organize), where you can restore them.',
      confirmText: 'Delete',
      danger: true
    });
    if (!ok) return;
    if (this.selectedNode && ids.includes(this.selectedNode.id)) {
      this.discardInspectorEdits();
      this.closeInspector(false);
    }
    try {
      const results = await this.runActions(ids.map(id => ({ action: 'delete_idea', id })));
      const done = results.filter(r => r.ok).length;
      this.deselectAllNodes();
      this.showToast(`Deleted ${done} of ${ids.length} projects`, done === ids.length ? 'info' : 'error', {
        label: 'Open trash', onClick: () => this.openManager('trash')
      });
      await this.loadGraphData();
      if (this.modals && this.modals.loadBomSummary) this.modals.loadBomSummary();
    } catch (err) {
      this.showToast(`Delete failed: ${err.message}`, 'error');
    }
  }

  async loadGraphData() {
    try {
      const url = this.activeCategory && this.activeCategory !== 'all' 
        ? `/api/graph?category=${encodeURIComponent(this.activeCategory)}` 
        : '/api/graph';

      const resp = await fetch(url);
      const data = await resp.json();

      this.allNodes = data.nodes || [];
      this.allEdges = data.edges || [];

      // Update HUD stats
      if (this.statSkillsCount) this.statSkillsCount.textContent = data.total_ideas || this.allNodes.length;
      if (this.statEdgesCount) this.statEdgesCount.textContent = data.total_connections || this.allEdges.length;
      if (this.statSharedBomCount) this.statSharedBomCount.textContent = data.shared_bom_count || 0;

      // Render Categories
      this.lastCategories = data.categories || [];
      this.renderCategoryPills(this.lastCategories);

      // Part names for autocomplete, so the same part is spelled the same in every project
      const parts = document.getElementById('partsDatalist');
      if (parts) {
        const names = [...new Set(this.allNodes.flatMap(n => (n.bom || []).map(b => (b.item || '').trim())).filter(Boolean))].sort();
        parts.innerHTML = names.map(n => `<option value="${escHtml(n)}">`).join('');
      }

      // Feed into 3D graph
      const filterChanged = this._lastFilter !== this.activeCategory;
      this._lastFilter = this.activeCategory;
      this.graph3d.setData(this.allNodes, this.allEdges);
      if (filterChanged && this._graphLoadedOnce && this.graph3d.graph) setTimeout(() => this.graph3d.graph.zoomToFit(600, 60), 900);
      this._graphLoadedOnce = true;
      if (this.ui) this.ui.afterGraphLoad();

      // Refresh inspector if an idea is already selected
      if (this.selectedNode) {
        const fresh = this.allNodes.find(n => n.id === this.selectedNode.id);
        if (fresh) {
          this.onNodeSelected(fresh); // keeps unsaved edits in the editor
        } else {
          this.discardInspectorEdits(); // the project was deleted, e.g. by the agent
          this.closeInspector();
        }
      }
    } catch (err) {
      console.error('Failed to load graph data:', err);
      this.showToast('Failed to load mindmap data.', 'error');
    }
  }

  /** The title box grows to a second line for long names. */
  fitTitle() {
    const el = this.inspTitleInput;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + 2}px`;
  }

  /** Arrow-key stepping: the previous or next project by title among those shown. */
  stepProject(dir) {
    const nodes = [...this.allNodes].sort((a, b) => (a.title || '').localeCompare(b.title || ''));
    if (!nodes.length) return;
    const i = this.selectedNode ? nodes.findIndex(n => n.id === this.selectedNode.id) : -1;
    const next = nodes[i < 0 ? (dir > 0 ? 0 : nodes.length - 1) : (i + dir + nodes.length) % nodes.length];
    this.graph3d.focusOnNode(next.id);
  }

  renderCategoryPills(categories) {
    if (this.categoryDatalist) {
      this.categoryDatalist.innerHTML = categories.map(cat => `<option value="${escHtml(cat)}">`).join('');
    }
    if (!this.categoryPillsContainer) return;

    // Counts come from the unfiltered map; keep the last ones while a category is shown
    if (!this.activeCategory || this.activeCategory === 'all') {
      this.categoryCounts = {};
      this.allNodes.forEach(n => { const c = n.category || 'General'; this.categoryCounts[c] = (this.categoryCounts[c] || 0) + 1; });
      this.totalProjects = this.allNodes.length;
    }
    const counts = this.categoryCounts || {};
    const isActive = cat => this.activeCategory && this.activeCategory.toLowerCase() === cat.toLowerCase();
    const row = (cat, label, dot, count, active) => `
      <button class="layer-btn ${active ? 'active' : ''}" data-category="${escHtml(cat)}" aria-pressed="${active}" aria-label="${escHtml(label)}${count !== undefined ? `, ${count} project${count === 1 ? '' : 's'}` : ''}">
        <span class="cat-dot" style="--dot: ${dot}"></span><span class="cat-name">${escHtml(label)}</span>${count !== undefined ? `<span class="cat-count">${count}</span>` : ''}
      </button>`;
    let html = row('all', 'All projects', 'var(--text-faint)', this.totalProjects, !this.activeCategory || this.activeCategory === 'all');
    [...categories].sort((x, y) => x.localeCompare(y)).forEach(cat => {
      html += row(cat, cat, this.graph3d ? this.graph3d.getCategoryColor(cat) : 'var(--accent)', counts[cat], isActive(cat));
    });
    this.categoryPillsContainer.innerHTML = html;

    this.categoryPillsContainer.querySelectorAll('.layer-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        this.activeCategory = btn.getAttribute('data-category');
        this.loadGraphData();
      });
    });
  }

  onNodeSelected(node) {
    if (this.ui) setTimeout(() => this.ui.renderColorKey(), 0);  // "distance from selection" depends on it
    if (this.ui) setTimeout(() => this.ui.renderList(), 0);
    if (!node) {
      this.closeInspector(false);
      return;
    }

    const previous = this.selectedNode;
    const switching = !previous || previous.id !== node.id;
    if (switching) this.flushInspectorSave(); // save edits of the project being left

    this.selectedNode = node;
    this.openInspector();

    if (switching || !this.inspDirty) {
      this.inspDirty = false;
      this.fillInspectorFields(node);
      if (switching) this.setSaveStatus('All changes saved', '');
      this.renderNodeBom(node.bom || []);
    } else {
      // Refreshed data for the same project while the user is typing: keep their edits,
      // including BOM edits, and leave the BOM fields alone so focus is not lost
      this.collectInspectorEdits(node);
      if (previous !== node) node.bom = previous.bom;
      if (this.inspBomCount) this.inspBomCount.textContent = (node.bom || []).length ? String(node.bom.length) : '';
    }

    this.renderNodeConnections(node.id);
    this.renderNetworkReach(node);
    this.fetchAndRenderSimilarities(node.id);
    this.updateMultiSelectUI();

    if (switching) {
      this.selectedLinkTarget = null;
      if (this.selectedTargetContainer) this.selectedTargetContainer.style.display = 'none';
      if (this.targetSkillSearchInput) this.targetSkillSearchInput.value = '';
      if (this.btnEstablishLink) this.btnEstablishLink.disabled = true;
    }
    this.updateLinkDirectionHint();
  }

  fillInspectorFields(node) {
    if (this.inspStatusSelect) this.inspStatusSelect.value = node.status || 'concept';
    if (this.inspCategoryInput) this.inspCategoryInput.value = node.category || 'General';
    if (this.inspTitleInput) { this.inspTitleInput.value = node.title || node.name || ''; this.fitTitle(); }
    if (this.inspTagsInput) this.inspTagsInput.value = (node.tags || []).join(', ');
    if (this.inspDescInput) this.inspDescInput.value = node.description || '';
    this.toggleInspectorMenu(false);

    if (this.inspMarkdownTextarea) {
      const md = node.content_markdown || `# ${node.title}\n\n${node.description || ''}\n`;
      // Leave cursor and scroll position alone when the note did not change
      if (this.inspMarkdownTextarea.value !== md) {
        this.inspMarkdownTextarea.value = md;
        this.inspMarkdownTextarea.scrollTop = 0;
        if (this.inspMarkdownPreview) this.inspMarkdownPreview.scrollTop = 0;
      }
    }
    this.setMarkdownMode(this.mdMode);
  }

  // ---- Inspector editing & saving ----

  loadPref(key, fallback) {
    try {
      return localStorage.getItem(key) || fallback;
    } catch (e) {
      return fallback;
    }
  }

  savePref(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch (e) { /* storage unavailable */ }
  }

  setSaveStatus(text, state) {
    if (!this.markdownSaveStatus) return;
    this.markdownSaveStatus.textContent = text;
    this.markdownSaveStatus.className = 'insp-save-status' + (state ? ' ' + state : '');
    // Changes save on their own; the button is only there while something is waiting (or failed)
    if (this.btnSaveAllChanges) this.btnSaveAllChanges.hidden = !(state === 'dirty' || state === 'error');
  }

  markInspectorDirty() {
    if (!this.selectedNode) return;
    this.inspDirty = true;
    this.inspEditVersion++;
    this.setSaveStatus('Unsaved changes…', 'dirty');
    clearTimeout(this.inspSaveTimer);
    this.inspSaveTimer = setTimeout(() => this.saveCurrentNodeNotes(), 1500);
  }

  discardInspectorEdits() {
    clearTimeout(this.inspSaveTimer);
    this.inspDirty = false;
  }

  /** Copies the inspector's form values onto a project object. */
  collectInspectorEdits(node) {
    if (this.inspTitleInput) node.title = this.inspTitleInput.value.trim() || node.title;
    node.name = node.title;
    if (this.inspCategoryInput) node.category = this.inspCategoryInput.value.trim() || node.category || 'General';
    if (this.inspStatusSelect) node.status = this.inspStatusSelect.value;
    if (this.inspTagsInput) {
      const tagsStr = this.inspTagsInput.value.trim();
      node.tags = tagsStr ? tagsStr.split(',').map(t => t.trim()).filter(Boolean) : [];
    }
    if (this.inspDescInput) node.description = this.inspDescInput.value.trim();
    if (this.inspMarkdownTextarea) node.content_markdown = this.inspMarkdownTextarea.value;
  }

  /** Only the idea's own fields: graph nodes also carry positions and 3D objects that must not be sent. */
  ideaPayload(node) {
    return {
      id: node.id,
      title: node.title,
      name: node.title,
      category: node.category || 'General',
      status: node.status || 'concept',
      description: node.description || '',
      content_markdown: node.content_markdown || '',
      tags: node.tags || [],
      bom: (node.bom || []).map(b => ({ item: b.item, qty: b.qty || 1, notes: b.notes || '', link: b.link || '' })),
      created_at: node.created_at || null
    };
  }

  flushInspectorSave() {
    if (this.inspDirty && this.selectedNode) this.saveCurrentNodeNotes();
  }

  /** Applies saved fields to the graph's copies of the project so labels and colors update without a reload. */
  syncNodeToGraph(node) {
    const fields = ['title', 'name', 'category', 'status', 'description', 'tags', 'content_markdown', 'bom'];
    const copies = [this.allNodes.find(n => n.id === node.id)];
    if (this.graph3d && this.graph3d.graph) {
      copies.push(...this.graph3d.graph.graphData().nodes.filter(n => n.id === node.id));
    }
    copies.forEach(copy => {
      if (copy && copy !== node) fields.forEach(f => { copy[f] = node[f]; });
    });
    if (this.graph3d) this.graph3d.refreshStyles();
    if (node.category && !this.lastCategories.includes(node.category)) {
      this.lastCategories = [...this.lastCategories, node.category].sort();
      this.renderCategoryPills(this.lastCategories);
    }
  }

  // ---- Inspector width ----

  inspectorMaxWidth() {
    if (this.ui && this.ui.panelRoom) return this.ui.panelRoom;  // docked: what the sidebar and chat leave, keeping map room
    return Math.max(380, window.innerWidth - 32 - 96); // keep a strip of the graph visible
  }

  applyInspectorWidth(width, persist = false) {
    if (!this.inspectorPanel) return;
    this.inspectorPreferredWidth = width;
    const w = Math.round(Math.min(Math.max(width, 380), this.inspectorMaxWidth()));
    this.inspectorPanel.style.setProperty('--insp-width', `${w}px`);
    if (persist) this.savePref('squirrelmap_inspector_width', String(w));
    if (this.btnInspectorWide) this.btnInspectorWide.setAttribute('aria-pressed', String(w >= 720));
    this.updateMdModeButtons();
    this.updateInspectorReservedSpace();
  }

  setupInspectorResize() {
    if (!this.inspectorPanel) return;
    this.applyInspectorWidth(parseInt(this.loadPref('squirrelmap_inspector_width', '480'), 10) || 480);
    window.addEventListener('resize', () => this.applyInspectorWidth(this.inspectorPreferredWidth));
    if (!this.inspectorResizeHandle) return;

    this.inspectorResizeHandle.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const startX = e.clientX;
      const startWidth = this.inspectorPanel.offsetWidth;
      this.inspectorPanel.classList.add('resizing');
      const onMove = (ev) => this.applyInspectorWidth(startWidth + (startX - ev.clientX));
      const onUp = () => {
        this.inspectorPanel.classList.remove('resizing');
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        this.applyInspectorWidth(this.inspectorPanel.offsetWidth, true);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });
    this.inspectorResizeHandle.addEventListener('dblclick', () => this.toggleInspectorWide());
  }

  toggleInspectorWide() {
    if (!this.inspectorPanel) return;
    if (this.inspectorPanel.offsetWidth >= 720) {
      this.applyInspectorWidth(this.inspectorNarrowWidth || 480, true);
      if (this.mdMode === 'split') this.setMarkdownMode('edit');
    } else {
      this.inspectorNarrowWidth = this.inspectorPanel.offsetWidth;
      this.applyInspectorWidth(1100, true);
      if (this.mdMode === 'edit') this.setMarkdownMode('split');
    }
  }

  /** Projects 2-3 connections away from this one (direct connections are listed above). */
  renderNetworkReach(node) {
    const container = document.getElementById('inspCascadeContainer');
    const summary = document.getElementById('cascadeHopsSummary');
    if (!container) return;

    if (this.graph3d && this.graph3d.computeReach) this.graph3d.computeReach(node.id);
    const hops = (this.graph3d && this.graph3d.reachHops) || {};
    const groups = { 2: [], 3: [] };
    Object.entries(hops).forEach(([id, hop]) => {
      const other = groups[hop] && this.allNodes.find(n => n.id === id);
      if (other) groups[hop].push(other);
    });
    const total = groups[2].length + groups[3].length;
    if (summary) summary.textContent = total ? String(total) : '';

    if (total === 0) {
      container.innerHTML = '<div class="insp-hint">No projects 2–3 connections away.</div>';
      return;
    }

    container.innerHTML = [2, 3].filter(h => groups[h].length).map(h => `
      <div class="cascade-hop-group">
        <div class="cascade-hop-header hop-${h}">
          <span>${h} connections away</span>
          <span>${groups[h].length} project${groups[h].length === 1 ? '' : 's'}</span>
        </div>
        <div class="cascade-cards-grid">
          ${groups[h].map(n => `
            <div class="cascade-node-card" data-id="${escHtml(n.id)}" title="${escHtml(n.title || n.name)}">
              <span class="cascade-node-name">${escHtml(n.title || n.name)}</span>
            </div>
          `).join('')}
        </div>
      </div>
    `).join('');
    container.querySelectorAll('.cascade-node-card').forEach(card => {
      card.addEventListener('click', () => this.graph3d.focusOnNode(card.getAttribute('data-id')));
    });
  }

  openInspector() {
    if (this.inspectorPanel) this.inspectorPanel.classList.add('open');
    this.updateInspectorReservedSpace();
  }

  /** Tells the view toolbar how much room the open inspector takes, so it wraps instead of covering it. */
  updateInspectorReservedSpace() {
    const open = this.inspectorPanel && this.inspectorPanel.classList.contains('open');
    const reserved = open ? this.inspectorPanel.offsetWidth + 32 : 0;
    document.documentElement.style.setProperty('--insp-reserved', `${reserved}px`);
  }

  closeInspector(deselectGraph = true) {
    if (this._isClosingInspector) return;
    this._isClosingInspector = true;
    try {
      this.flushInspectorSave();
      this.inspDirty = false;
      if (this.inspectorPanel) this.inspectorPanel.classList.remove('open');
      this.updateInspectorReservedSpace();
      this.selectedNode = null;
      if (deselectGraph && this.graph3d && !this.isMultiSelectMode) {
        this.graph3d.clearSelection(false);
      }
      this.updateMultiSelectUI();
    } finally {
      this._isClosingInspector = false;
    }
  }

  showConfirmDialog({ title = 'Confirm Action', message = 'Are you sure?', confirmText = 'Delete', danger = true, note = '' } = {}) {
    if (!this.confirmModalBackdrop) {
      return Promise.resolve(window.confirm(`${title}\n\n${message}`));
    }

    if (this.confirmModalTitle) this.confirmModalTitle.textContent = title;
    if (this.confirmModalMessage) this.confirmModalMessage.textContent = message;
    const callout = document.getElementById('confirmModalNote');
    if (callout) { callout.textContent = note; callout.hidden = !note; }
    if (this.btnAcceptConfirmModal) {
      this.btnAcceptConfirmModal.textContent = confirmText;
      this.btnAcceptConfirmModal.className = `btn ${danger ? 'btn-danger' : 'btn-primary'}`;
    }
    this._confirmOpener = document.activeElement;
    setTimeout(() => this.btnCancelConfirmModal && this.btnCancelConfirmModal.focus(), 30);

    this.confirmModalBackdrop.classList.add('active');
    this.confirmModalBackdrop.classList.add('open');
    this.confirmModalBackdrop.style.display = 'flex';
    this.confirmModalBackdrop.style.opacity = '1';
    this.confirmModalBackdrop.style.pointerEvents = 'auto';
    this.confirmModalBackdrop.setAttribute('aria-hidden', 'false');

    return new Promise((resolve) => {
      this._confirmResolver = resolve;
    });
  }

  closeConfirmDialog(result = false) {
    if (this._confirmOpener && this._confirmOpener.focus) setTimeout(() => this._confirmOpener.focus(), 0);
    if (this.confirmModalBackdrop) {
      this.confirmModalBackdrop.classList.remove('active');
      this.confirmModalBackdrop.classList.remove('open');
      this.confirmModalBackdrop.style.display = 'none';
      this.confirmModalBackdrop.style.opacity = '0';
      this.confirmModalBackdrop.style.pointerEvents = 'none';
      this.confirmModalBackdrop.setAttribute('aria-hidden', 'true');
    }
    if (this._confirmResolver) {
      const res = this._confirmResolver;
      this._confirmResolver = null;
      res(result);
    }
  }

  switchInspectorTab(tabId) {
    this.inspTabBtns.forEach(btn => {
      btn.classList.toggle('active', btn.getAttribute('data-tab') === tabId);
    });
    this.inspTabPanes.forEach(pane => {
      pane.classList.toggle('active', pane.id === tabId);
    });

    if (tabId === 'tabNotes') {
      this.updateMarkdownPreview();
    }
  }

  setMarkdownMode(mode) {
    if (!['read', 'edit', 'split'].includes(mode)) mode = 'read';
    this.mdMode = mode;
    this.savePref('squirrelmap_notes_mode', mode);
    if (this.mdEditorContainer) this.mdEditorContainer.className = `md-editor-container mode-${mode}`;
    if (mode !== 'edit') this.updateMarkdownPreview();
    this.updateMdModeButtons();
  }

  updateMdModeButtons() {
    // A narrow panel cannot show split view; it then works (and is shown) as edit
    const narrow = this.inspectorPanel && this.inspectorPanel.offsetWidth > 0 && this.inspectorPanel.offsetWidth < 720;
    const shown = this.mdMode === 'split' && narrow ? 'edit' : this.mdMode;
    [this.btnMdPreviewMode, this.btnMdEditMode, this.btnMdSplitMode].forEach(btn => {
      if (btn) btn.classList.toggle('active', btn.getAttribute('data-mode') === shown);
    });
  }

  updateMarkdownPreview() {
    if (!this.inspMarkdownPreview || !this.inspMarkdownTextarea) return;
    const raw = this.inspMarkdownTextarea.value || '';
    if (!raw.trim()) {
      this.inspMarkdownPreview.innerHTML = '<p class="md-preview-empty">No notes yet. Double-click here or press Edit to start writing.</p>';
      return;
    }
    if (window.marked && typeof marked.parse === 'function') {
      this.inspMarkdownPreview.innerHTML = marked.parse(raw);
      // The title is already in the header above: hide a first heading that only repeats it
      const h1 = this.inspMarkdownPreview.firstElementChild;
      const title = (this.inspTitleInput && this.inspTitleInput.value || '').trim().toLowerCase();
      if (h1 && h1.tagName === 'H1' && title && h1.textContent.trim().toLowerCase() === title) h1.hidden = true;
    } else {
      this.inspMarkdownPreview.textContent = raw;
    }
  }

  insertMarkdownSyntax(insert, close = '') {
    if (!this.inspMarkdownTextarea) return;
    const el = this.inspMarkdownTextarea;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const text = el.value;
    const sel = text.substring(start, end);

    const replacement = insert + sel + close;
    el.value = text.substring(0, start) + replacement + text.substring(end);
    el.focus();
    el.selectionStart = start + insert.length;
    el.selectionEnd = start + insert.length + sel.length;
    this.markInspectorDirty();
    if (this.mdMode === 'split') this.updateMarkdownPreview();
  }

  async saveCurrentNodeNotes() {
    const node = this.selectedNode;
    if (!node) return false;
    clearTimeout(this.inspSaveTimer);

    // Read the form now: the user may switch projects before the request finishes
    this.collectInspectorEdits(node);
    const payload = this.ideaPayload(node);
    const version = this.inspEditVersion;
    const isShown = () => this.selectedNode && this.selectedNode.id === node.id;
    this.setSaveStatus('Saving…', 'dirty');

    try {
      const resp = await fetch('/api/ideas', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const res = await resp.json().catch(() => ({}));
      if (!resp.ok || !res.success) {
        throw new Error(res.detail ? JSON.stringify(res.detail).slice(0, 160) : `HTTP ${resp.status}`);
      }

      if (isShown()) {
        if (this.inspEditVersion === version) {
          this.inspDirty = false;
          const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
          this.setSaveStatus(`Saved to ${node.id}.md · ${time}`, 'saved');
        } else {
          this.setSaveStatus('Unsaved changes…', 'dirty');
        }
      }
      this.syncNodeToGraph(node);
      if (this.modals && this.modals.loadBomSummary) this.modals.loadBomSummary();
      return true;
    } catch (err) {
      if (isShown()) this.setSaveStatus(`Save failed: ${err.message}`, 'error');
      this.showToast(`Could not save "${node.title}": ${err.message}`, 'error');
      return false;
    }
  }

  renderNodeBom(bomItems) {
    if (!this.inspBomList) return;
    if (this.inspBomCount) this.inspBomCount.textContent = (bomItems && bomItems.length) ? String(bomItems.length) : '';

    if (!bomItems || bomItems.length === 0) {
      this.inspBomList.innerHTML = '<div class="insp-hint">No components listed yet.</div>';
      return;
    }

    // Parts used by other projects too (bulk-buy candidates): name -> those projects
    const sharedIn = new Map();
    this.allNodes.forEach(n => {
      if (!this.selectedNode || n.id === this.selectedNode.id) return;
      (n.bom || []).forEach(x => {
        const k = (x.item || '').trim().toLowerCase();
        if (!sharedIn.has(k)) sharedIn.set(k, []);
        if (!sharedIn.get(k).includes(n.title)) sharedIn.get(k).push(n.title);
      });
    });

    this.inspBomList.innerHTML = bomItems.map((b, idx) => {
      const others = sharedIn.get((b.item || '').trim().toLowerCase()) || [];
      const shared = others.length > 0;
      return `
        <div class="bom-edit-row ${shared ? 'is-shared' : ''}" data-idx="${idx}">
          <input type="number" class="bom-edit-qty" data-field="qty" min="1" value="${b.qty || 1}" aria-label="Quantity" title="Quantity">
          <input type="text" class="bom-edit-item" data-field="item" value="${escHtml(b.item)}" aria-label="Part name" list="partsDatalist">
          <button class="panel-icon-btn btn-delete-bom" title="Remove part">
            <svg style="width: 14px; height: 14px; fill: currentColor;" viewBox="0 0 24 24"><path d="M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>
          </button>
          <input type="text" class="bom-edit-notes" data-field="notes" value="${escHtml(b.notes || '')}" placeholder="Notes or supplier link" aria-label="Notes">
          ${shared ? `<div class="bom-shared-note">Also used in ${escHtml(others.slice(0, 3).join(', '))}${others.length > 3 ? ` and ${others.length - 3} more` : ''}</div>` : ''}
        </div>
      `;
    }).join('');

    this.inspBomList.querySelectorAll('.bom-edit-row').forEach(row => {
      const idx = parseInt(row.getAttribute('data-idx'), 10);
      row.querySelectorAll('input').forEach(input => {
        input.addEventListener('input', () => {
          const item = this.selectedNode && this.selectedNode.bom[idx];
          if (!item) return;
          const field = input.getAttribute('data-field');
          if (field === 'qty') item.qty = Math.max(1, parseInt(input.value, 10) || 1);
          else if (field === 'item') {
            if (!input.value.trim()) return; // keep the old name while the field is empty
            item.item = input.value.trim();
          } else item.notes = input.value;
          this.markInspectorDirty();
        });
      });
      row.querySelector('.btn-delete-bom').addEventListener('click', () => {
        this.selectedNode.bom.splice(idx, 1);
        this.renderNodeBom(this.selectedNode.bom);
        this.markInspectorDirty();
        this.saveCurrentNodeNotes();
      });
    });
  }

  addBomItem() {
    if (!this.selectedNode) return;
    const name = this.newBomItemName.value.trim();
    if (!name) return;

    const qty = parseInt(this.newBomItemQty.value, 10) || 1;
    const notes = this.newBomItemNotes.value.trim();

    if (!this.selectedNode.bom) this.selectedNode.bom = [];
    this.selectedNode.bom.push({ item: name, qty: qty, notes: notes });

    this.newBomItemName.value = '';
    this.newBomItemNotes.value = '';
    this.newBomItemQty.value = '1';

    this.renderNodeBom(this.selectedNode.bom);
    this.saveCurrentNodeNotes();
    this.modals.loadBomSummary();
  }

  renderNodeConnections(nodeId) {
    if (!this.inspOutgoingList) return;

    // One card per connected project: links stored in both directions (A->B and B->A) are one connection
    const endId = end => (typeof end === 'object' ? end.id : end);
    const byProject = new Map();
    this.allEdges.forEach(e => {
      const src = endId(e.source);
      const tgt = endId(e.target);
      if (src !== nodeId && tgt !== nodeId) return;
      const otherId = src === nodeId ? tgt : src;
      if (!byProject.has(otherId)) byProject.set(otherId, []);
      byProject.get(otherId).push({ e, isSource: src === nodeId });
    });
    if (this.inspConnCount) this.inspConnCount.textContent = byProject.size ? String(byProject.size) : '';

    if (byProject.size === 0) {
      this.inspOutgoingList.innerHTML = '<div class="insp-hint">No links yet. Link a project below, or look in the Similar tab for candidates.</div>';
      return;
    }

    const colors = (this.graph3d && this.graph3d.edgeColors) || {};
    const unique = list => [...new Set(list.filter(Boolean))];
    this.inspOutgoingList.innerHTML = [...byProject.entries()].map(([otherId, links]) => {
      const other = this.allNodes.find(n => n.id === otherId);
      const otherTitle = other ? (other.title || other.name) : otherId;
      const types = unique(links.map(l => l.e.relation_type || 'related'));

      // Direction only means something for these two relations
      const directions = unique(links.map(({ e, isSource }) => {
        if (e.relation_type === 'depends_on') return isSource ? 'this project depends on it' : 'it depends on this project';
        if (e.relation_type === 'subproject') return isSource ? 'it is a sub-project of this one' : 'this is a sub-project of it';
        return '';
      }));
      const descriptions = unique(links.map(l => l.e.description));
      const parts = unique(links.flatMap(l => l.e.shared_parts || [])).join(', ');

      return `
        <div class="conn-item" style="--conn-color: ${colors[types[0]] || '#64748b'};">
          <span class="conn-item-stripe"></span>
          <div class="conn-item-main">
            <button class="conn-item-title conn-jump" data-target="${escHtml(otherId)}" title="Open this project">${escHtml(otherTitle)}</button>
            <div class="conn-item-meta">
              ${types.map(t => `<span class="conn-type-badge" style="--conn-color: ${colors[t] || '#64748b'};">${RELATION_LABELS[t] || escHtml(t)}</span>`).join('')}
              ${directions.map(d => `<span>${d}</span>`).join('')}
            </div>
            ${descriptions.map(d => `<div class="conn-item-desc">${escHtml(d)}</div>`).join('')}
            ${parts ? `<div class="conn-item-parts">⚡ Shared: ${escHtml(parts)}</div>` : ''}
          </div>
          <div class="conn-item-actions">
            <button class="panel-icon-btn btn-edit-edge" data-other="${escHtml(otherId)}" title="Edit this connection">
              <svg style="width: 14px; height: 14px; fill: currentColor;" viewBox="0 0 24 24"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a.996.996 0 0 0 0-1.41l-2.34-2.34a.996.996 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg>
            </button>
            <button class="panel-icon-btn btn-delete-edge" data-other="${escHtml(otherId)}" title="Remove this connection">
              <svg style="width: 14px; height: 14px; fill: currentColor;" viewBox="0 0 24 24"><path d="M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>
            </button>
          </div>
        </div>
      `;
    }).join('');

    this.inspOutgoingList.querySelectorAll('.conn-jump').forEach(elem => {
      elem.addEventListener('click', () => this.graph3d.focusOnNode(elem.getAttribute('data-target')));
    });
    this.inspOutgoingList.querySelectorAll('.btn-edit-edge').forEach(btn => {
      btn.addEventListener('click', () => {
        const otherId = btn.getAttribute('data-other');
        this.openConnectionEditor(btn.closest('.conn-item'), nodeId, otherId, byProject.get(otherId));
      });
    });
    this.inspOutgoingList.querySelectorAll('.btn-delete-edge').forEach(btn => {
      // The backend removes the link in both directions
      btn.addEventListener('click', async () => {
        await this.deleteConnection(nodeId, btn.getAttribute('data-other'));
      });
    });
  }

  /** Inline editor for a connection: relationship (with direction where it matters) and notes. */
  openConnectionEditor(card, nodeId, otherId, links) {
    if (!card || card.querySelector('.conn-edit-form')) return;
    const first = links[0];
    const type = first.e.relation_type || 'related';
    const current = (type === 'depends_on' || type === 'subproject') ? `${type}:${first.isSource ? 'out' : 'in'}` : type;
    const notes = [...new Set(links.map(l => l.e.description).filter(Boolean))].join(' · ');
    const form = document.createElement('div');
    form.className = 'conn-edit-form';
    form.innerHTML = `
      <select class="form-select" aria-label="Relationship">
        <option value="shared_bom">Shares parts</option>
        <option value="synergy">✨ Synergy &amp; integration</option>
        <option value="related">💡 Related concept</option>
        <option value="depends_on:out">🔗 This project depends on it</option>
        <option value="depends_on:in">🔗 It depends on this project</option>
        <option value="subproject:out">📂 It is a sub-project of this one</option>
        <option value="subproject:in">📂 This is a sub-project of it</option>
      </select>
      <input type="text" class="form-input" placeholder="Notes / shared hardware" aria-label="Connection notes">
      <div class="conn-edit-buttons">
        <button class="btn-action btn-sm" data-do="cancel">Cancel</button>
        <button class="btn-action btn-primary btn-sm" data-do="save">Save</button>
      </div>
    `;
    const select = form.querySelector('select');
    const input = form.querySelector('input');
    select.value = current;
    input.value = notes;
    card.querySelector('.conn-item-main').appendChild(form);
    input.focus();

    form.querySelector('[data-do="cancel"]').addEventListener('click', () => form.remove());
    const save = async () => {
      const [rel, dir] = select.value.split(':');
      const outgoing = dir !== 'in';
      const parts = [...new Set(links.flatMap(l => l.e.shared_parts || []))];
      const weight = Math.max(...links.map(l => l.e.weight || 0.5));
      try {
        // Replace both stored directions with a single link
        const results = await this.runActions([
          { action: 'remove_connection', source: nodeId, target: otherId },
          { action: 'add_connection', source: outgoing ? nodeId : otherId, target: outgoing ? otherId : nodeId,
            relation_type: rel, description: input.value.trim(), weight, shared_parts: parts }
        ]);
        const failed = results.find(r => !r.ok);
        this.showToast(failed ? this.actionText(failed) : 'Connection updated', failed ? 'error' : 'success');
        await this.loadGraphData();
      } catch (err) {
        this.showToast(`Could not update the connection: ${err.message}`, 'error');
      }
    };
    form.querySelector('[data-do="save"]').addEventListener('click', save);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); });
  }

  updateLinkDirectionHint() {
    if (!this.linkDirectionHint || !this.linkRelationTypeSelect) return;
    const here = this.selectedNode ? `"${this.selectedNode.title}"` : 'This project';
    const target = this.selectedLinkTarget ? `"${this.selectedLinkTarget.title}"` : 'the target';
    const type = this.linkRelationTypeSelect.value;
    if (type === 'depends_on') {
      this.linkDirectionHint.textContent = `${here} depends on ${target}. The graph shows an arrow towards ${target}.`;
    } else if (type === 'subproject') {
      this.linkDirectionHint.textContent = `${target} becomes a sub-project of ${here}. The graph shows an arrow towards ${target}.`;
    } else {
      this.linkDirectionHint.textContent = 'Works both ways, no direction.';
    }
  }

  async fetchAndRenderSimilarities(nodeId) {
    if (!this.inspSimilaritiesList) return;
    this.inspSimilaritiesList.innerHTML = '<div style="font-size: 0.78rem; color: var(--text-muted);">Scanning for hardware similarities...</div>';

    try {
      const resp = await fetch(`/api/similarity/${nodeId}`);
      const sims = await resp.json();

      if (!sims || sims.length === 0) {
        this.inspSimilaritiesList.innerHTML = '<div class="insp-hint">No similar projects found yet.</div>';
        return;
      }

      const html = sims.map(s => {
        const connectBtn = s.already_connected 
          ? '<span class="sim-linked">Linked</span>'
          : `<button class="btn btn-secondary btn-xs btn-quick-link" data-id="${escHtml(s.idea_id)}" data-parts="${escHtml((s.shared_parts || []).join(','))}">Link</button>`;

        return `
          <div class="similarity-card">
            <div class="sim-header">
              <span class="sim-title">${escHtml(s.title)}</span>
              ${connectBtn}
            </div>
            <div class="sim-meta">${escHtml(s.category)}</div>
            <div class="sim-reason">${escHtml((s.reasons || []).join(' · '))}</div>
          </div>
        `;
      }).join('');

      this.inspSimilaritiesList.innerHTML = html;

      this.inspSimilaritiesList.querySelectorAll('.btn-quick-link').forEach(btn => {
        btn.addEventListener('click', async () => {
          const targetId = btn.getAttribute('data-id');
          const partsStr = btn.getAttribute('data-parts');
          const parts = partsStr ? partsStr.split(',').filter(Boolean) : [];
          await this.quickLinkIdeas(nodeId, targetId, parts);
        });
      });
    } catch (err) {
      this.inspSimilaritiesList.innerHTML = '<div style="font-size: 0.78rem; color: var(--text-muted);">Error detecting similarities.</div>';
    }
  }

  async quickLinkIdeas(sourceId, targetId, sharedParts) {
    try {
      const relType = sharedParts.length > 0 ? 'shared_bom' : 'synergy';
      const desc = sharedParts.length > 0 ? `Shared components: ${sharedParts.join(', ')}` : 'Synergy detected';

      const resp = await fetch('/api/edges', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source: sourceId,
          target: targetId,
          weight: 0.75,
          relation_type: relType,
          description: desc,
          shared_parts: sharedParts
        })
      });
      const res = await resp.json();

      if (res.success) {
        this.showToast('Projects connected!', 'success');
        await this.loadGraphData();
      }
    } catch (err) {
      this.showToast(err.message, 'error');
    }
  }

  handleTargetSearch() {
    const q = this.targetSkillSearchInput.value.trim().toLowerCase();
    if (!q) {
      this.targetSearchResults.style.display = 'none';
      return;
    }

    const matches = this.allNodes.filter(n => {
      if (this.selectedNode && n.id === this.selectedNode.id) return false;
      return n.title.toLowerCase().includes(q) || (n.tags || []).some(t => t.toLowerCase().includes(q));
    }).slice(0, 5);

    if (matches.length === 0) {
      this.targetSearchResults.innerHTML = '<div class="search-empty">No matching projects</div>';
      this.targetSearchResults.style.display = 'block';
      return;
    }

    this.targetSearchResults.innerHTML = matches.map(m => `
      <button type="button" class="search-result-item" data-id="${escHtml(m.id)}">
        <span class="result-dot" style="--dot: ${this.graph3d.getCategoryColor(m.category)}"></span>
        <span class="result-main"><span class="result-title">${escHtml(m.title)}</span><span class="result-sub">${escHtml(m.category)}</span></span>
      </button>
    `).join('');
    this.targetSearchResults.style.display = 'block';

    this.targetSearchResults.querySelectorAll('.search-result-item').forEach(item => {
      item.addEventListener('click', () => {
        const id = item.getAttribute('data-id');
        this.selectTargetProject(id);
      });
    });
  }

  selectTargetProject(targetId) {
    const target = this.allNodes.find(n => n.id === targetId);
    if (!target) return;

    this.selectedLinkTarget = target;
    this.targetSearchResults.style.display = 'none';
    this.targetSkillSearchInput.value = '';

    if (this.selectedTargetContainer) {
      this.selectedTargetContainer.style.display = 'block';
      this.selectedTargetContainer.innerHTML = `
        <div class="target-chip">
          <span>${escHtml(target.title)}</span>
          <button class="panel-close-btn" id="btnClearTarget" aria-label="Choose another project" title="Choose another project"><svg class="icon"><use href="#i-x"/></svg></button>
        </div>
      `;
      document.getElementById('btnClearTarget').addEventListener('click', () => {
        this.selectedLinkTarget = null;
        this.selectedTargetContainer.style.display = 'none';
        this.btnEstablishLink.disabled = true;
        this.updateLinkDirectionHint();
      });
    }

    if (this.btnEstablishLink) this.btnEstablishLink.disabled = false;
    this.updateLinkDirectionHint();
  }

  async proposeAiLink() {
    if (!this.selectedNode || !this.selectedLinkTarget) {
      this.showToast('Please pick a target project to link with.', 'error');
      return;
    }

    this.btnAiProposeLink.disabled = true;
    this.btnAiProposeLink.textContent = '✨ Proposing...';

    try {
      const resp = await fetch('/api/ai/propose-link', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source: this.selectedNode.id,
          target: this.selectedLinkTarget.id,
          use_ai: true
        })
      });
      const data = await resp.json();

      if (data.relation_type) this.linkRelationTypeSelect.value = data.relation_type;
      this.updateLinkDirectionHint();
      if (data.description) this.linkDescriptionInput.value = data.description;
      this.showToast('AI proposed connection details!', 'success');
    } catch (err) {
      this.showToast(err.message, 'error');
    } finally {
      this.btnAiProposeLink.disabled = false;
      this.btnAiProposeLink.textContent = '✨ AI Propose';
    }
  }

  async establishConnection() {
    if (!this.selectedNode || !this.selectedLinkTarget) return;

    const relType = this.linkRelationTypeSelect.value;
    const desc = this.linkDescriptionInput.value.trim();

    try {
      const resp = await fetch('/api/edges', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source: this.selectedNode.id,
          target: this.selectedLinkTarget.id,
          weight: 0.75,
          relation_type: relType,
          description: desc
        })
      });
      const res = await resp.json();

      if (res.success) {
        this.showToast('Connection established!', 'success');
        this.linkDescriptionInput.value = '';
        this.selectedLinkTarget = null;
        if (this.selectedTargetContainer) this.selectedTargetContainer.style.display = 'none';
        await this.loadGraphData();
      }
    } catch (err) {
      this.showToast(err.message, 'error');
    }
  }

  async deleteConnection(source, target) {
    try {
      // Optimistic edge removal
      this.allEdges = this.allEdges.filter(e => {
        const s = typeof e.source === 'object' ? e.source.id : e.source;
        const t = typeof e.target === 'object' ? e.target.id : e.target;
        return !((s === source && t === target) || (s === target && t === source));
      });
      if (this.graph3d) {
        this.graph3d.setData(this.allNodes, this.allEdges);
      }
      if (this.selectedNode) {
        this.renderNodeConnections(this.selectedNode.id);
        this.renderNetworkReach(this.selectedNode);
      }

      const resp = await fetch(`/api/edges?source=${encodeURIComponent(source)}&target=${encodeURIComponent(target)}`, {
        method: 'DELETE'
      });
      const res = await resp.json();
      if (res.success) {
        this.showToast('Connection deleted.', 'info');
        await this.loadGraphData();
      } else {
        this.showToast('Failed to delete connection.', 'error');
        await this.loadGraphData();
      }
    } catch (err) {
      console.error('Delete connection error:', err);
      this.showToast(err.message, 'error');
      await this.loadGraphData();
    }
  }

  async deleteCurrentIdea() {
    if (!this.selectedNode) {
      this.showToast('Please select a project idea first to delete it.', 'info');
      return;
    }
    const idea = this.selectedNode;
    const ideaId = idea.id;
    const ideaTitle = idea.title || idea.name || ideaId;

    const confirmed = await this.showConfirmDialog({
      title: `Delete '${ideaTitle}'?`,
      message: `“${(this.selectedNode && this.selectedNode.title) || ideaId}” and its links to other projects will be removed.`,
      note: 'The note moves to Recently deleted (More › Organize), where you can restore it with its links.',
      confirmText: 'Delete Idea',
      danger: true
    });

    if (!confirmed) return;
    this.discardInspectorEdits();

    try {
      // 1. Optimistic removal from 3D scene & state
      this.allNodes = this.allNodes.filter(n => n.id !== ideaId);
      this.allEdges = this.allEdges.filter(e => {
        const s = typeof e.source === 'object' ? e.source.id : e.source;
        const t = typeof e.target === 'object' ? e.target.id : e.target;
        return s !== ideaId && t !== ideaId;
      });
      if (this.graph3d) {
        this.graph3d.setData(this.allNodes, this.allEdges);
        this.graph3d.clearSelection(false);
      }
      this.closeInspector(false);

      // 2. Call backend delete API
      const resp = await fetch(`/api/ideas/${encodeURIComponent(ideaId)}`, { method: 'DELETE' });
      const res = await resp.json();

      if (res.success) {
        this.showToast(`Deleted '${ideaTitle}'.`, 'info', {
          label: 'Undo',
          onClick: async () => {
            const items = await fetch('/api/trash').then(r => r.json()).catch(() => []);
            const entry = items.find(t => t.id === ideaId);
            const restoredId = entry ? await this.restoreFromTrash(entry.file) : null;
            if (restoredId && this.graph3d) this.graph3d.focusOnNode(restoredId);
          }
        });
        await this.loadGraphData();
        if (this.modals && this.modals.loadBomSummary) {
          await this.modals.loadBomSummary();
        }
      } else {
        this.showToast(res.detail || 'Failed to delete idea.', 'error');
        await this.loadGraphData();
      }
    } catch (err) {
      console.error('Delete idea error:', err);
      this.showToast('Error deleting idea: ' + err.message, 'error');
      await this.loadGraphData();
    }
  }

  openNewIdeaModal({ parent = null } = {}) {
    if (!this.newIdeaModalBackdrop) return;
    // A sub-project is created as a normal project, then linked to its parent
    this.pendingSubprojectParent = parent;
    const modalTitle = this.newIdeaModalBackdrop.querySelector('.modal-title');
    if (modalTitle) {
      if (!this._newIdeaModalTitle) this._newIdeaModalTitle = modalTitle.textContent;
      modalTitle.textContent = parent ? `New sub-project of "${parent.title}"` : this._newIdeaModalTitle;
    }
    if (this.newIdeaTitleInput) this.newIdeaTitleInput.value = '';
    if (this.newIdeaDescInput) this.newIdeaDescInput.value = '';
    if (this.newIdeaTagsInput) this.newIdeaTagsInput.value = '';
    if (this.newIdeaCategoryInput) {
      this.newIdeaCategoryInput.value = parent ? (parent.category || '') : ((this.activeCategory && this.activeCategory !== 'all') ? this.activeCategory : '');
    }
    if (this.newIdeaStatusSelect) this.newIdeaStatusSelect.value = 'concept';

    this.newIdeaModalBackdrop.classList.add('active', 'open');
    this.newIdeaModalBackdrop.style.display = 'flex';
    this.newIdeaModalBackdrop.style.opacity = '1';
    this.newIdeaModalBackdrop.style.pointerEvents = 'auto';
    this.newIdeaModalBackdrop.setAttribute('aria-hidden', 'false');

    setTimeout(() => {
      if (this.newIdeaTitleInput) this.newIdeaTitleInput.focus();
    }, 60);
  }

  closeNewIdeaModal() {
    if (!this.newIdeaModalBackdrop) return;
    this.newIdeaModalBackdrop.classList.remove('active', 'open');
    this.newIdeaModalBackdrop.style.display = 'none';
    this.newIdeaModalBackdrop.style.opacity = '0';
    this.newIdeaModalBackdrop.style.pointerEvents = 'none';
    this.newIdeaModalBackdrop.setAttribute('aria-hidden', 'true');
  }

  async submitNewIdea() {
    const title = this.newIdeaTitleInput ? this.newIdeaTitleInput.value.trim() : '';
    if (!title) {
      this.showToast('Please enter a project title.', 'error');
      if (this.newIdeaTitleInput) this.newIdeaTitleInput.focus();
      return;
    }

    const category = (this.newIdeaCategoryInput && this.newIdeaCategoryInput.value.trim()) || 'General';
    const status = (this.newIdeaStatusSelect && this.newIdeaStatusSelect.value) || 'concept';
    const desc = (this.newIdeaDescInput && this.newIdeaDescInput.value.trim()) || '';
    const tagsRaw = (this.newIdeaTagsInput && this.newIdeaTagsInput.value.trim()) || '';
    const tags = tagsRaw ? tagsRaw.split(',').map(t => t.trim()).filter(Boolean) : [];

    // Never reuse an existing id: saving would overwrite that project
    const base = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || `project-${Date.now()}`;
    const taken = new Set((await this.fetchAllIdeas()).map(n => n.id));
    let slug = base;
    for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`;
    const parent = this.pendingSubprojectParent;

    const newIdea = {
      id: slug,
      title: title,
      name: title,
      category: category,
      status: status,
      description: desc,
      content_markdown: `# ${title}\n\n${desc ? desc + '\n\n' : ''}## Goals & Notes\n- Requirements\n- Hardware ideas\n`,
      tags: tags,
      bom: []
    };

    try {
      const resp = await fetch('/api/ideas', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(newIdea)
      });
      const res = await resp.json();

      if (res.success) {
        this.closeNewIdeaModal();
        this.pendingSubprojectParent = null;
        if (parent) {
          await this.runActions([{ action: 'add_connection', source: parent.id, target: slug, relation_type: 'subproject', weight: 0.9, description: `Part of ${parent.title}` }]);
        }
        this.showToast(parent ? `Created sub-project '${title}' of '${parent.title}'` : `Created project '${title}' in '${category}'!`, 'success');
        await this.loadGraphData();
        const created = this.allNodes.find(n => n.id === slug);
        if (created) {
          this.onNodeSelected(created);
          if (this.graph3d) this.graph3d.focusOnNode(slug);
        }
      } else {
        this.showToast('Failed to create project: ' + (res.detail || 'Server error'), 'error');
      }
    } catch (err) {
      this.showToast('Error: ' + err.message, 'error');
    }
  }

  /** The search box is also a command palette: matching projects first, then matching commands. */
  handleSearch() {
    const raw = this.searchInput.value.trim();
    const q = raw.toLowerCase();
    const box = this.searchResults;
    const commands = this.ui ? this.ui.matchCommands(raw) : [];
    const matches = !q ? [] : this.allNodes.map(n => {
      const title = (n.title || '').toLowerCase();
      const part = (n.bom || []).find(b => (b.item || '').toLowerCase().includes(q));
      const tag = (n.tags || []).find(t => t.toLowerCase().includes(q));
      const score = title.startsWith(q) ? 0 : title.includes(q) ? 1 : tag ? 2 : part ? 3 : (n.description || '').toLowerCase().includes(q) ? 4 : -1;
      return { n, score, why: score === 2 ? `tag ${tag}` : score === 3 ? `part ${part.item}` : '' };
    }).filter(m => m.score >= 0).sort((a, b) => a.score - b.score).slice(0, 8);
    const cats = !q ? [] : (this.lastCategories || []).filter(c => c.toLowerCase().includes(q)).slice(0, 4);

    let html = '';
    if (matches.length) {
      html += '<div class="search-group-label">Projects</div>' + matches.map(({ n, why }) => `
        <button type="button" class="search-result-item" data-id="${escHtml(n.id)}" role="option">
          <span class="result-dot" style="--dot: ${this.graph3d.getCategoryColor(n.category)}"></span>
          <span class="result-main"><span class="result-title">${escHtml(n.title)}</span>
          <span class="result-sub">${escHtml(n.category)}${why ? ' · ' + escHtml(why) : ''} · ${(n.bom && n.bom.length) || 0} parts</span></span>
        </button>`).join('');
    }
    if (cats.length) {
      html += '<div class="search-group-label">Categories</div>' + cats.map(c => `
        <button type="button" class="search-result-item" data-category="${escHtml(c)}" role="option">
          <span class="result-dot" style="--dot: ${this.graph3d.getCategoryColor(c)}"></span>
          <span class="result-main"><span class="result-title">Show ${escHtml(c)}</span></span>
        </button>`).join('');
    }
    if (commands.length) {
      html += '<div class="search-group-label">Commands</div>' + commands.slice(0, q ? 6 : 12).map(c => `
        <button type="button" class="search-result-item" data-run="${c.id}" role="option">
          <svg class="icon"><use href="#${c.icon}"/></svg>
          <span class="result-main"><span class="result-title">${escHtml(c.label)}</span></span>${c.hint ? `<kbd>${escHtml(c.hint)}</kbd>` : ''}
        </button>`).join('');
    }
    if (!html) html = `<div class="search-empty">Nothing matches “${escHtml(raw)}”.</div>`;
    box.innerHTML = html;
    box.style.display = 'block';
    this.searchInput.setAttribute('aria-expanded', 'true');

    box.querySelectorAll('.search-result-item').forEach(item => {
      item.addEventListener('mousedown', e => e.preventDefault()); // keep focus in the box until the click lands
      item.addEventListener('click', () => {
        if (this.ui) this.ui.closeSearch();
        if (item.dataset.run) return this.ui.run(item.dataset.run);
        if (item.dataset.category) {
          this.activeCategory = item.dataset.category;
          return this.loadGraphData();
        }
        const node = this.allNodes.find(n => n.id === item.dataset.id);
        this.graph3d.focusOnNode(item.dataset.id);
        if (node) this.onNodeSelected(node);
      });
    });
  }

  takeSnapshot() {
    if (!this.graph3d || !this.graph3d.graph) return;
    const renderer = this.graph3d.graph.renderer();
    if (!renderer) return;

    // The graph canvas is transparent: put it on the map's own background
    const src = renderer.domElement;
    const out = document.createElement('canvas');
    out.width = src.width;
    out.height = src.height;
    const ctx = out.getContext('2d');
    const css = getComputedStyle(document.documentElement);
    const stillEl = document.getElementById('shaderStill');
    const stillImg = stillEl && !stillEl.hidden && this.ui && this.ui.shader && this.ui.shader.stillImage;
    if (this.ui && this.ui.shader && this.ui.shader.drawInto(ctx, out.width, out.height)) {
      // the plugin's animated background, rendered for this picture
    } else if (stillImg && stillImg.complete && stillImg.naturalWidth) {
      const scale = Math.max(out.width / stillImg.naturalWidth, out.height / stillImg.naturalHeight);
      const w = stillImg.naturalWidth * scale, h = stillImg.naturalHeight * scale;
      ctx.drawImage(stillImg, (out.width - w) / 2, (out.height - h) / 2, w, h);
    } else {
      const grad = ctx.createLinearGradient(0, 0, 0, out.height);
      grad.addColorStop(0, css.getPropertyValue('--canvas-top').trim() || '#2e3440');
      grad.addColorStop(1, css.getPropertyValue('--canvas-bottom').trim() || '#2e3440');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, out.width, out.height);
    }
    ctx.drawImage(src, 0, 0);
    const dataUrl = out.toDataURL('image/png');
    const link = document.createElement('a');
    link.download = `squirrelmap-${new Date().toISOString().slice(0, 10)}.png`;
    link.href = dataUrl;
    link.click();
    this.showToast('Picture of the map saved', 'success');
  }

  exportMindmapJson() {
    const payload = {
      version: '2.0.0',
      exported_at: new Date().toISOString(),
      ideas: this.allNodes,
      connections: this.allEdges
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.download = `idea-mindmap-export-${Date.now()}.json`;
    link.href = url;
    link.click();
    URL.revokeObjectURL(url);
    this.showToast('Mindmap exported as JSON!', 'success');
  }

  showToast(message, type = 'info', action = null) {
    if (!this.toastContainer) return;
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    const text = document.createElement('span');
    text.textContent = message;
    toast.appendChild(text);
    if (action) {
      const btn = document.createElement('button');
      btn.className = 'toast-action';
      btn.textContent = action.label;
      btn.addEventListener('click', () => {
        toast.remove();
        action.onClick();
      });
      toast.appendChild(btn);
    }

    this.toastContainer.appendChild(toast);
    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transform = 'translateY(10px)';
      setTimeout(() => toast.remove(), 300);
    }, action ? 7000 : 3500);
  }

  toggleMultiSelectMode(forcedState = null) {
    this.isMultiSelectMode = (forcedState !== null) ? forcedState : !this.isMultiSelectMode;
    if (this.graph3d) {
      this.graph3d.setMultiSelectMode(this.isMultiSelectMode);
    }
    if (this.isMultiSelectMode) {
      if (this.selectedNode && this.selectedNodeIds.size === 0) {
        this.selectedNodeIds.add(this.selectedNode.id);
        if (this.graph3d) this.graph3d.addNodeToMultiSelect(this.selectedNode.id);
      }
      this.showToast('Selection mode: click projects to select them (or Shift-click any time).', 'info');
    } else {
      this.showToast('Selection mode off.', 'info');
    }
    this.updateMultiSelectUI();
  }

  toggleCurrentNodeInSelection() {
    if (!this.selectedNode) return;
    const nodeId = this.selectedNode.id;

    if (this.selectedNodeIds.has(nodeId)) {
      this.selectedNodeIds.delete(nodeId);
      if (this.graph3d) this.graph3d.removeNodeFromMultiSelect(nodeId);
      this.showToast(`Removed '${this.selectedNode.title || this.selectedNode.name}' from selection.`, 'info');
    } else {
      this.isMultiSelectMode = true;
      if (this.graph3d) this.graph3d.setMultiSelectMode(true);

      this.selectedNodeIds.add(nodeId);
      if (this.graph3d) this.graph3d.addNodeToMultiSelect(nodeId);
      this.showToast(`Added '${this.selectedNode.title || this.selectedNode.name}' to selection (${this.selectedNodeIds.size} selected).`, 'success');
    }
    this.updateMultiSelectUI();
  }

  deselectAllNodes() {
    this.selectedNodeIds.clear();
    if (this.graph3d) {
      this.graph3d.clearMultiSelection();
    }
    this.updateMultiSelectUI();
    this.showToast('Cleared all selected projects.', 'info');
  }

  updateMultiSelectUI() {
    if (this.ui) this.ui.renderList();
    const count = this.selectedNodeIds.size;

    // Navbar toggle button
    if (this.btnToggleMultiSelect) {
      this.btnToggleMultiSelect.classList.toggle('active-cyan', this.isMultiSelectMode);
    }
    if (this.multiSelectCountBadge) {
      if (count > 0) {
        this.multiSelectCountBadge.textContent = count;
        this.multiSelectCountBadge.style.display = 'inline-block';
      } else {
        this.multiSelectCountBadge.style.display = 'none';
      }
    }

    // Floating HUD Action Bar
    if (this.multiSelectActionBar) {
      if (this.isMultiSelectMode || count > 0) {
        this.multiSelectActionBar.style.display = 'flex';
      } else {
        this.multiSelectActionBar.style.display = 'none';
      }
    }
    if (this.multiSelectHudCount) {
      this.multiSelectHudCount.textContent = `${count} project${count === 1 ? '' : 's'} selected`;
    }
    if (this.btnViewSelectedBomCount) {
      this.btnViewSelectedBomCount.textContent = count;
    }
    if (this.btnViewSelectedBom) {
      this.btnViewSelectedBom.disabled = (count === 0);
    }

    // Inspector Add to Selection button
    if (this.btnToggleAddToSelection) {
      const inSelection = !!(this.selectedNode && this.selectedNodeIds.has(this.selectedNode.id));
      this.btnToggleAddToSelection.setAttribute('aria-pressed', String(inSelection));
      this.btnToggleAddToSelection.title = inSelection ? 'Remove from selection' : 'Add to selection';
      if (this.btnToggleAddToSelectionText) this.btnToggleAddToSelectionText.textContent = this.btnToggleAddToSelection.title;
    }
    if (this.btnInspectorDeselectAll) {
      this.btnInspectorDeselectAll.style.display = (count > 0) ? 'inline-flex' : 'none';
    }

    // Update BOM modal badges if open
    if (this.modals && this.modals.updateBomScopeButtons) {
      this.modals.updateBomScopeButtons();
    }
  }

}

// Auto-launch on DOM ready
document.addEventListener('DOMContentLoaded', () => {
  window.app = new IdeaMindmapApp();
  window.app.start();
});
