/**
 * ui.js - The app shell around the mindmap: menus and popovers, the command palette in the search box, the sidebar
 * (a drawer on small screens), phone navigation and sheets, keyboard shortcuts, the empty state and the Appearance
 * dialog (SolidCraft themes, plugin themes and plugin background shaders).
 */
(function () {
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const BG_STORE = 'squirrelmap_background';
  const SIDEBAR_STORE = 'squirrelmap_sidebar_collapsed';
  const store = {
    get(k, d = null) { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch (_) { return d; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (_) { /* storage blocked: the choice lasts this session */ } },
  };
  const num = (v, d) => (typeof v === 'number' && isFinite(v) ? v : d);
  const headers = { 'X-SquirrelMap': '1' };
  const mobile = () => window.matchMedia('(max-width: 639px)').matches;
  const drawerMode = () => window.matchMedia('(max-width: 1023px)').matches;

  class UI {
    constructor(app) {
      this.app = app;
      this.openMenu = null;
      this.plugins = [];
      this.background = { id: 'theme', settings: {}, animate: true };
      try { Object.assign(this.background, JSON.parse(store.get(BG_STORE, '{}'))); } catch (_) { /* default */ }
      this.shader = window.ShaderBackground ? new ShaderBackground($('shaderCanvas'), $('shaderStill')) : null;
      this.commands = this.buildCommands();
      this.bindMenus();
      this.bindCommands();
      this.bindSidebar();
      this.bindSearch();
      this.bindKeys();
      this.bindCategoryKeys();
      this.bindPanels();
      this.bindAppearance();
      this.followCamera();
      window.addEventListener('themechange', () => this.onThemeChange());
      window.addEventListener('themelistchange', () => { if (this.isOpen('appearanceModalBackdrop')) this.renderThemes(); });
      this.syncTabs();
      this.bindViewChip();
      this.bindList();
      this.bindUpdates();
      this.mirrorPartsBadge();
      this.loadPlugins();
    }

    bindViewChip() {
      const labels = $('showLabelsToggle');
      labels.checked = store.get('squirrelmap_labels') === '1';
      const applyLabels = () => { this.app.graph3d.setShowLabels(labels.checked); store.set('squirrelmap_labels', labels.checked ? '1' : '0'); };
      labels.addEventListener('change', applyLabels);
      if (labels.checked) applyLabels();
      const sel = $('layoutModeSelect');
      const show = () => { $('viewChipLabel').textContent = (sel.selectedOptions[0] || {}).textContent.replace(/ \(.*\)$/, '') || ''; };
      sel.addEventListener('change', show);
      show();
      $('nodeColorModeSelect').addEventListener('change', () => this.renderColorKey());
      document.querySelectorAll('[data-command="auto-rotate"]').forEach(b => b.addEventListener('click', () => this.closeMenus()));
    }

    /** What node colours mean when they don't mean the category (the sidebar shows those). */
    renderColorKey() {
      let key = $('colorKey');
      const mode = $('nodeColorModeSelect').value;
      if (mode === 'category') { if (key) key.remove(); return; }
      if (!key) {
        key = document.createElement('div');
        key.id = 'colorKey';
        key.className = 'color-key';
        key.setAttribute('aria-label', 'Node colours');
        $('canvasArea').appendChild(key);
      }
      const g = this.app.graph3d;
      const item = (c, label) => `<span><i style="--c:${c}"></i>${esc(label)}</span>`;
      if (mode === 'status') {
        key.innerHTML = Object.entries(g.statusColors).map(([k, c]) => item(c, { 'in-progress': 'In progress' }[k] || k[0].toUpperCase() + k.slice(1))).join('');
      } else if (mode === 'reach') {
        key.innerHTML = item(g.palette.hop1, '1 link away') + item(g.palette.hop2, '2 links') + item(g.palette.hop3, '3 links') + item(g.palette.dimNode, 'further')
          + (g.selectedNode ? '' : '<span>Select a project first</span>');
      } else {
        key.innerHTML = '<span>Few links</span><span class="ramp"></span><span>Many links</span>';
      }
    }

    mirrorPartsBadge() {
      const src = $('sharedBomBadge'), dst = $('bottomNavPartsBadge');
      const sync = () => { const n = parseInt(src.textContent, 10) || 0; dst.textContent = n; dst.hidden = !n; };
      new MutationObserver(sync).observe(src, { childList: true, characterData: true, subtree: true });
      sync();
    }

    /** role="tab" buttons get aria-selected from the .active class app.js sets. */
    syncTabs() {
      const sync = () => document.querySelectorAll('[role="tab"]').forEach(t => t.setAttribute('aria-selected', String(t.classList.contains('active'))));
      sync();
      new MutationObserver(sync).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['class'] });
    }

    // ----------------------------------------------------------- commands (palette, menus, bottom nav)

    buildCommands() {
      const a = this.app;
      return [
        { id: 'new-project', label: 'New project', hint: 'N', icon: 'i-plus', run: () => a.openNewIdeaModal() },
        { id: 'brainstorm', label: 'Brainstorm with AI', hint: 'B', icon: 'i-sparkles', run: () => a.modals && a.modals.openBrainstormModal() },
        { id: 'agent', label: 'Open the agent chat', hint: 'A', icon: 'i-bot', run: () => this.toggleChat(true) },
        { id: 'parts', label: 'Parts across projects', hint: 'P', icon: 'i-cart', run: () => a.modals && a.modals.openBomModal() },
        { id: 'organize', label: 'Organize categories, tags & trash', icon: 'i-folder', run: () => a.openManager() },
        { id: 'select', label: 'Select several projects', icon: 'i-check-square', run: () => a.toggleMultiSelectMode() },
        { id: 'appearance', label: 'Appearance: theme & background', icon: 'i-palette', run: () => this.openAppearance() },
        { id: 'export', label: 'Export mindmap (JSON)', icon: 'i-download', run: () => a.exportMindmapJson() },
        { id: 'snapshot', label: 'Save picture of the map (PNG)', icon: 'i-camera', run: () => a.takeSnapshot() },
        { id: 'reset-view', label: 'Reset the view', hint: 'R', icon: 'i-home', run: () => a.graph3d && a.graph3d.resetCamera() },
        { id: 'auto-rotate', label: 'Rotate the map slowly (on/off)', icon: 'i-play', run: () => $('btnToggleAutoRotate').click() },
        { id: 'focus-network', label: "Show only the selected project's network (on/off)", icon: 'i-focus', run: () => $('btnToggleHorizon').click() },
        { id: 'legend', label: 'What the link colours mean', icon: 'i-info', run: () => { this.toggleSidebar(true); const l = $('graphLegend'); if (l.hidden) $('btnToggleLegend').click(); } },
        { id: 'toggle-list', label: 'Switch between map and list', hint: 'L', icon: 'i-list', run: () => this.setListMode(!this.listMode) },
        { id: 'toggle-labels', label: 'Show project names on the map (on/off)', icon: 'i-layers', run: () => $('showLabelsToggle').click() },
        { id: 'sidebar', label: 'Show or hide the sidebar', hint: '[', icon: 'i-sidebar', run: () => this.toggleSidebar() },
        { id: 'shortcuts', label: 'Keyboard shortcuts', hint: '?', icon: 'i-keyboard', run: () => this.showDialog('shortcutsModalBackdrop', true) },
        { id: 'filters', label: 'Filters', icon: 'i-sidebar', hidden: true, run: () => this.toggleSidebar(true) },
        { id: 'search', label: 'Search', icon: 'i-search', hidden: true, run: () => this.openSearch() },
        { id: 'add-sheet', label: 'Add', icon: 'i-plus', hidden: true, run: () => this.showSheet(true) },
        { id: 'more', label: 'More', icon: 'i-more-v', hidden: true, run: () => this.toggleMenu($('btnAppMenu')) },
      ];
    }

    /** Commands for every view mode and theme, so the palette reaches what the popover and dialog hold. */
    dynamicCommands() {
      const out = [];
      for (const [sel, what] of [['layoutModeSelect', 'Layout'], ['nodeSizeModeSelect', 'Node size'], ['nodeColorModeSelect', 'Node colour']]) {
        for (const o of $(sel).options) {
          out.push({ id: `view:${sel}:${o.value}`, label: `${what}: ${o.textContent}`, icon: 'i-layers',
                     run: () => { $(sel).value = o.value; $(sel).dispatchEvent(new Event('change')); } });
        }
      }
      if (window.Theme) for (const t of Theme.list()) out.push({ id: `theme:${t.id}`, label: `Theme: ${t.name}`, icon: 'i-palette', run: () => Theme.apply(t.id, {}) });
      return out;
    }

    run(id) {
      const c = this.commands.concat(this.dynamicCommands()).find(x => x.id === id);
      if (!c) return;
      this.closeMenus();
      this.showSheet(false);
      c.run();
    }

    bindCommands() {
      document.addEventListener('click', (e) => {
        const el = e.target.closest('[data-command]');
        if (!el) return;
        e.preventDefault();
        this.run(el.dataset.command);
      });
      $('btnOpenAppearance').addEventListener('click', () => { this.closeMenus(); this.openAppearance(); });
      $('btnShowShortcuts').addEventListener('click', () => { this.closeMenus(); this.showDialog('shortcutsModalBackdrop', true); });
      $('btnCloseShortcuts').addEventListener('click', () => this.showDialog('shortcutsModalBackdrop', false));
      $('addSheet').addEventListener('click', (e) => { if (e.target.id === 'addSheet') this.showSheet(false); });
      // Menu items that run app actions also close their menu
      ['btnOpenManager', 'btnToggleMultiSelect', 'btnExportGraph', 'btnOpenAiModal'].forEach(id => {
        const el = $(id);
        if (el) el.addEventListener('click', () => this.closeMenus());
      });
      for (const id of ['shortcutsModalBackdrop', 'appearanceModalBackdrop']) {
        $(id).addEventListener('click', (e) => { if (e.target.id === id) this.showDialog(id, false); });
      }
    }

    showSheet(show) { $('addSheet').hidden = !show; }

    // ----------------------------------------------------------- menus & popovers

    bindMenus() {
      document.querySelectorAll('[data-menu]').forEach(btn => {
        btn.addEventListener('click', (e) => { e.stopPropagation(); this.toggleMenu(btn); });
      });
      document.addEventListener('click', (e) => {
        if (this.openMenu && !this.openMenu.menu.contains(e.target) && !this.openMenu.btn.contains(e.target)) this.closeMenus(false);
      });
      document.addEventListener('keydown', (e) => {
        if (!this.openMenu || this.openMenu.menu.getAttribute('role') !== 'menu') return;
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
        const items = [...this.openMenu.menu.querySelectorAll('.menu-item:not([disabled])')].filter(i => i.offsetParent);
        if (!items.length) return;
        e.preventDefault();
        const i = items.indexOf(document.activeElement);
        const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : (i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
        items[next].focus();
      });
    }

    toggleMenu(btn) {
      const menu = $(btn.dataset.menu);
      if (!menu) return;
      const wasOpen = this.openMenu && this.openMenu.menu === menu;
      this.closeMenus(false);
      if (wasOpen) return;
      menu.hidden = false;
      btn.setAttribute('aria-expanded', 'true');
      this.openMenu = { btn, menu };
      const first = menu.querySelector('.menu-item, select, input, button');
      if (first && menu.getAttribute('role') === 'menu') first.focus();
    }

    closeMenus(returnFocus = false) {
      if (!this.openMenu) return false;
      const { btn, menu } = this.openMenu;
      menu.hidden = true;
      btn.setAttribute('aria-expanded', 'false');
      this.openMenu = null;
      if (returnFocus) btn.focus();
      return true;
    }

    // ----------------------------------------------------------- sidebar (collapsible; a drawer on small screens)

    bindSidebar() {
      if (store.get(SIDEBAR_STORE) === '1') document.body.classList.add('sidebar-collapsed');
      this.syncSidebarButton();
      $('btnToggleSidebar').addEventListener('click', () => this.toggleSidebar());
      $('btnCloseSidebar').addEventListener('click', () => this.toggleSidebar(false));
      $('sidebarScrim').addEventListener('click', () => this.toggleSidebar(false));
      // Picking a category in the drawer closes it
      $('categoryPillsContainer').addEventListener('click', (e) => {
        if (e.target.closest('.layer-btn') && drawerMode()) this.toggleSidebar(false);
      });
      $('btnClearFilter').addEventListener('click', () => {
        const all = document.querySelector('.layer-btn[data-category="all"]');
        if (all) all.click();
      });
      window.matchMedia('(max-width: 1023px)').addEventListener('change', () => { document.body.classList.remove('sidebar-open'); $('sidebarScrim').hidden = true; this.syncSidebarButton(); });
    }

    toggleSidebar(show) {
      if (drawerMode()) {
        const open = show ?? !document.body.classList.contains('sidebar-open');
        document.body.classList.toggle('sidebar-open', open);
        $('sidebarScrim').hidden = !open;
        if (open) setTimeout(() => { const a = document.querySelector('.layer-btn.active'); if (a) a.focus(); }, 50);
      } else {
        const collapsed = show === undefined ? !document.body.classList.contains('sidebar-collapsed') : !show;
        document.body.classList.toggle('sidebar-collapsed', collapsed);
        store.set(SIDEBAR_STORE, collapsed ? '1' : '0');
      }
      this.syncSidebarButton();
    }

    syncSidebarButton() {
      const open = drawerMode() ? document.body.classList.contains('sidebar-open') : !document.body.classList.contains('sidebar-collapsed');
      $('btnToggleSidebar').setAttribute('aria-expanded', String(open));
    }

    /** After every graph load: the active filter chip and the empty state. */
    // ----------------------------------------------------------- new releases (notice only, nothing installs)

    bindUpdates() {
      $('btnUpdateCheck').addEventListener('click', async () => {
        const on = $('btnUpdateCheck').getAttribute('aria-checked') !== 'true';
        const r = await fetch('/api/update', { method: 'PUT', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: on }) });
        if (r.ok) this.showUpdate(await r.json());
      });
      $('btnUpdateAvailable').addEventListener('click', () => { this.closeMenus(); window.open(this.update.url, '_blank', 'noopener'); });
      fetch('/api/update').then(r => r.ok ? r.json() : null).then(u => u && this.showUpdate(u, true)).catch(() => {});
    }

    showUpdate(u, atStart = false) {
      this.update = u;
      $('btnUpdateCheck').setAttribute('aria-checked', String(u.enabled));
      $('appVersion').hidden = !u.current;
      $('appVersion').textContent = `SquirrelMap ${u.current || ''}`;
      const newer = u.enabled && u.newer;
      $('btnUpdateAvailable').hidden = !newer;
      document.querySelector('#btnAppMenu .update-dot').hidden = !newer;
      if (!newer) return;
      const latest = String(u.latest).replace(/^v/, '');
      $('updateAvailableLabel').textContent = `Update available: ${latest}`;
      // The notice pops up once per release; the menu entry stays until it is installed
      if (atStart && store.get('squirrelmap_update_seen') !== u.latest) {
        store.set('squirrelmap_update_seen', u.latest);
        this.app.showToast(`SquirrelMap ${latest} is out (you have ${u.current}).`, 'info',
          { label: "What's new", onClick: () => window.open(u.url, '_blank', 'noopener') });
      }
    }

    // ----------------------------------------------------------- list view (Map | List)

    bindList() {
      this.listSort = { key: 'title', dir: 1 };
      document.querySelectorAll('.view-switch [data-view]').forEach(b => b.addEventListener('click', () => this.setListMode(b.dataset.view === 'list')));
      $('projectListFilter').addEventListener('input', () => this.renderList());
      document.querySelectorAll('.project-table th[data-sort] button').forEach(btn => btn.addEventListener('click', () => {
        const key = btn.parentElement.dataset.sort;
        this.listSort = { key, dir: this.listSort.key === key ? -this.listSort.dir : (key === 'parts' || key === 'links' ? -1 : 1) };
        this.renderList();
      }));
      const body = $('projectListBody');
      body.addEventListener('click', (e) => { const tr = e.target.closest('tr[data-id]'); if (tr) this.pickFromList(tr.dataset.id, e); });
      body.addEventListener('keydown', (e) => {
        const tr = e.target.closest('tr[data-id]');
        if (!tr) return;
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); this.pickFromList(tr.dataset.id, e); return; }
        const rows = [...body.querySelectorAll('tr[data-id]')];
        const i = rows.indexOf(tr);
        const next = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: rows.length - 1 }[e.key];
        if (next === undefined || !rows[next]) return;
        e.preventDefault();
        this.focusRow(rows[next]);
      });
      if (store.get('squirrelmap_view') === 'list') this.setListMode(true);
    }

    setListMode(on) {
      this.listMode = on;
      store.set('squirrelmap_view', on ? 'list' : 'map');
      document.body.classList.toggle('list-mode', on);
      $('projectList').hidden = !on;
      document.querySelectorAll('.view-switch [data-view]').forEach(b => b.setAttribute('aria-pressed', String((b.dataset.view === 'list') === on)));
      const g = this.app.graph3d && this.app.graph3d.graph;
      // The hidden map doesn't need to keep drawing
      if (g) on ? g.pauseAnimation() : g.resumeAnimation();
      if (this.app.graph3d) this.app.graph3d.setShowLabels(!on && $('showLabelsToggle').checked);
      if (on) this.renderList();
    }

    renderList() {
      if (!this.listMode) return;
      const a = this.app;
      const q = $('projectListFilter').value.trim().toLowerCase();
      const links = {};
      (a.allEdges || []).forEach(e => {
        [e.source, e.target].forEach(end => { const id = typeof end === 'object' ? end.id : end; links[id] = (links[id] || 0) + 1; });
      });
      const statusOrder = ['concept', 'prototyping', 'in-progress', 'completed', 'archived'];
      const val = (n, key) => key === 'parts' ? (n.bom || []).length : key === 'links' ? (links[n.id] || 0)
        : key === 'status' ? statusOrder.indexOf(n.status || 'concept') : String(n[key] || (key === 'category' ? 'General' : '')).toLowerCase();
      const { key, dir } = this.listSort;
      const rows = (a.allNodes || []).filter(n => !q || [n.title, n.description, ...(n.tags || []), ...(n.bom || []).map(b => b.item)]
        .some(v => String(v || '').toLowerCase().includes(q)))
        .sort((x, y) => { const p = val(x, key), r = val(y, key); return (p < r ? -1 : p > r ? 1 : 0) * dir || (x.title || '').localeCompare(y.title || ''); });
      document.querySelectorAll('.project-table th[data-sort]').forEach(th => {
        if (th.dataset.sort === key) th.setAttribute('aria-sort', dir > 0 ? 'ascending' : 'descending');
        else th.removeAttribute('aria-sort');
      });
      const g = a.graph3d;
      const picked = id => (a.selectedNode && a.selectedNode.id === id) || (a.selectedNodeIds && a.selectedNodeIds.has(id));
      const statusName = s => ({ 'in-progress': 'In progress' }[s] || (s || 'concept').replace(/^./, c => c.toUpperCase()));
      const focusedId = document.activeElement && document.activeElement.closest && document.activeElement.closest('#projectListBody tr[data-id]')
        ? document.activeElement.dataset.id : null;
      $('projectListBody').innerHTML = rows.map(n => `
        <tr data-id="${esc(n.id)}" tabindex="-1" aria-selected="${picked(n.id)}">
          <td><div class="pl-title"><span class="cat-dot" style="--dot: ${g.getCategoryColor(n.category)}"></span>${esc(n.title || n.id)}</div>
            ${n.description ? `<div class="pl-sub">${esc(n.description.length > 110 ? n.description.slice(0, 110) + '…' : n.description)}</div>` : ''}</td>
          <td class="col-cat">${esc(n.category || 'General')}</td>
          <td class="col-status"><span class="pl-status"><i style="--c: ${g.statusColors[n.status || 'concept'] || 'var(--decor)'}"></i>${esc(statusName(n.status))}</span></td>
          <td class="col-num">${(n.bom || []).length}</td>
          <td class="col-num col-links">${links[n.id] || 0}</td>
        </tr>`).join('');
      const total = (a.allNodes || []).length;
      $('projectListCount').textContent = rows.length === total ? `${total} project${total === 1 ? '' : 's'}` : `${rows.length} of ${total}`;
      $('projectListEmpty').hidden = !!rows.length || !total;
      // One row is reachable with Tab; arrows move from there
      const all = [...$('projectListBody').querySelectorAll('tr')];
      const keep = all.find(r => r.dataset.id === focusedId) || all.find(r => r.getAttribute('aria-selected') === 'true') || all[0];
      if (keep) keep.tabIndex = 0;
      if (focusedId && keep && keep.dataset.id === focusedId) keep.focus({ preventScroll: true });
    }

    focusRow(tr) {
      $('projectListBody').querySelectorAll('tr[tabindex="0"]').forEach(r => { r.tabIndex = -1; });
      tr.tabIndex = 0;
      tr.focus();
    }

    /** A row click does what a click on the node does, Shift/Ctrl-click and select mode included. */
    pickFromList(id, e) {
      const g = this.app.graph3d;
      const node = g.graph.graphData().nodes.find(n => n.id === id);
      if (!node) return;
      if (!g.isMultiSelectMode && (e.shiftKey || e.ctrlKey || e.metaKey) && g.onModifierClick) g.onModifierClick(node);
      else if (g.isMultiSelectMode) { g.toggleNodeInMultiSelect(node); g.selectNode(node, true); }
      else g.selectNode(node);
      this.renderList();
    }

    afterGraphLoad() {
      this.renderList();
      const a = this.app;
      const cat = a.activeCategory && a.activeCategory !== 'all' ? a.activeCategory : null;
      $('activeFilterChip').hidden = !cat;
      if (cat) {
        $('activeFilterLabel').textContent = cat;
        $('activeFilterDot').style.setProperty('--dot', a.graph3d.getCategoryColor(cat));
      }
      const empty = !(a.allNodes && a.allNodes.length);
      $('emptyState').hidden = !empty;
      $('emptyStateText').textContent = cat
        ? `No projects in “${cat}” yet.`
        : 'Add your first project, or let the AI turn a rough idea into one.';
    }

    // ----------------------------------------------------------- search & command palette

    bindSearch() {
      const input = $('searchInput');
      input.addEventListener('keydown', (e) => {
        const items = [...$('searchResults').querySelectorAll('.search-result-item')];
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          if (!items.length) return;
          e.preventDefault();
          let i = items.findIndex(x => x.classList.contains('is-active'));
          items.forEach(x => x.classList.remove('is-active'));
          i = e.key === 'ArrowDown' ? (i + 1) % items.length : (i - 1 + items.length) % items.length;
          items[i].classList.add('is-active');
          items[i].id = items[i].id || `sr-${i}`;
          input.setAttribute('aria-activedescendant', items[i].id);
          items[i].scrollIntoView({ block: 'nearest' });
        } else if (e.key === 'Enter') {
          const active = items.find(x => x.classList.contains('is-active')) || items[0];
          if (active) { e.preventDefault(); active.click(); }
        } else if (e.key === 'Escape') {
          e.preventDefault();
          this.closeSearch();
        }
      });
      input.addEventListener('focus', () => { if (!input.value) this.app.handleSearch(); });
      input.addEventListener('blur', () => setTimeout(() => {
        if (!$('searchBox').contains(document.activeElement)) this.closeSearch(false);
      }, 150));
      $('btnMobileSearch').addEventListener('click', () => this.openSearch());
      document.addEventListener('click', (e) => {
        if (document.body.classList.contains('search-open') && !$('searchBox').contains(e.target) && !e.target.closest('[data-command="search"], #btnMobileSearch')) this.closeSearch(false);
      });
    }

    openSearch() {
      document.body.classList.add('search-open');
      const input = $('searchInput');
      input.focus();
      input.select();
      this.app.handleSearch();
    }

    closeSearch(clear = true) {
      document.body.classList.remove('search-open');
      $('searchResults').style.display = 'none';
      $('searchInput').setAttribute('aria-expanded', 'false');
      if (clear) { $('searchInput').value = ''; $('searchInput').blur(); }
    }

    /** Commands that match the search text, for the palette (all of them when it is empty). */
    matchCommands(q) {
      const words = q.toLowerCase().split(/\s+/).filter(Boolean);
      const pool = words.length ? this.commands.concat(this.dynamicCommands()) : this.commands;
      return pool.filter(c => !c.hidden && words.every(w => c.label.toLowerCase().includes(w)));
    }

    // ----------------------------------------------------------- keyboard

    bindKeys() {
      this.bindFocusTrap();
      // Capture phase: runs before app.js, which skips events this one handled (defaultPrevented)
      document.addEventListener('keydown', (e) => {
        const typing = e.target && (e.target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName));
        if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
          e.preventDefault();
          this.openSearch();
          return;
        }
        if (e.key === 'Escape') {
          if (this.closeMenus(true)) { e.preventDefault(); return; }
          if (!$('addSheet').hidden) { e.preventDefault(); this.showSheet(false); return; }
          for (const id of ['shortcutsModalBackdrop', 'appearanceModalBackdrop']) {
            if (this.isOpen(id)) { e.preventDefault(); this.showDialog(id, false); return; }
          }
          if (this.app.modals && this.isOpen('aiModalBackdrop')) { e.preventDefault(); this.app.modals.closeBrainstormModal(); return; }
          if (this.app.modals && this.isOpen('bomModalBackdrop')) { e.preventDefault(); this.app.modals.closeBomModal(); return; }
          if (document.body.classList.contains('sidebar-open')) { e.preventDefault(); this.toggleSidebar(false); return; }
          const chat = $('mcpChatDrawer');
          if (!typing && chat.classList.contains('open') && chat.contains(document.activeElement)) { e.preventDefault(); this.toggleChat(false); return; }
          if (document.body.classList.contains('search-open')) { e.preventDefault(); this.closeSearch(); return; }
          if (!typing && this.app.isMultiSelectMode && !$('inspectorPanel').classList.contains('open')) { e.preventDefault(); this.app.toggleMultiSelectMode(false); }
          return;
        }
        const altGr = e.getModifierState && e.getModifierState('AltGraph');
        if (typing || ((e.ctrlKey || e.metaKey || e.altKey) && !altGr) || this.anyDialogOpen()) return;
        if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && this.onMap(e.target) && !this.listMode) {
          e.preventDefault();
          this.app.stepProject(e.key === 'ArrowRight' ? 1 : -1);
          return;
        }
        const map = { n: 'new-project', b: 'brainstorm', p: 'parts', r: 'reset-view', '[': 'sidebar', '?': 'shortcuts', l: 'toggle-list' };
        if (e.key.toLowerCase() === 'a') { e.preventDefault(); this.toggleChat(); return; }
        const id = map[e.key.toLowerCase()] || map[e.key];
        if (id) { e.preventDefault(); this.run(id); }
      }, true);
    }

    /** Focus is on the map itself (or nowhere), not in a panel, list or control. */
    onMap(el) { return el === document.body || el === $('canvasArea') || $('3d-graph').contains(el); }

    /** Up/Down move between the categories in the sidebar list. */
    bindCategoryKeys() {
      $('categoryPillsContainer').addEventListener('keydown', (e) => {
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
        const items = [...$('categoryPillsContainer').querySelectorAll('.layer-btn')];
        const i = items.indexOf(document.activeElement);
        if (i < 0) return;
        e.preventDefault();
        const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : Math.max(0, Math.min(items.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)));
        items[next].focus();
      });
    }

    /** Modal dialogs keep Tab inside themselves. */
    bindFocusTrap() {
      document.addEventListener('keydown', (e) => {
        if (e.key !== 'Tab') return;
        const open = [...document.querySelectorAll('.modal-backdrop.open')];
        const dlg = open.find(d => d.id === 'confirmModalBackdrop' || d.id === 'promptModalBackdrop') || open.pop();  // these stack on top
        if (!dlg) return;
        const items = [...dlg.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')]
          .filter(el => !el.disabled && el.offsetParent !== null);
        if (!items.length) return;
        const first = items[0], last = items[items.length - 1];
        if (!dlg.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
        else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      });
    }

    anyDialogOpen() { return !!document.querySelector('.modal-backdrop.open, .modal-backdrop.active'); }

    // ----------------------------------------------------------- panels (chat / inspector; sheets on phones)

    bindPanels() {
      const chat = $('mcpChatDrawer');
      const chatBtn = $('btnOpenMcpChat');
      // Agent button toggles; the chat's own close button stays
      chatBtn.addEventListener('click', (e) => {
        if (chat.classList.contains('open')) { e.stopImmediatePropagation(); this.toggleChat(false); }
      }, true);
      new MutationObserver(() => {
        const open = chat.classList.contains('open');
        chatBtn.setAttribute('aria-expanded', String(open));
        document.querySelectorAll('.bottom-nav-item[data-command="agent"]').forEach(b => b.setAttribute('aria-pressed', String(open)));
        // Below 1280 px only one panel at a time: the map keeps room
        if (open && window.innerWidth < 1280 && $('inspectorPanel').classList.contains('open')) this.app.closeInspector(false);
        if (!open && this.chatOpener && document.activeElement === document.body) this.chatOpener.focus();
        if (open) this.chatOpener = document.activeElement && !chat.contains(document.activeElement) ? document.activeElement : chatBtn;
        this.fitPanels();
      }).observe(chat, { attributes: true, attributeFilter: ['class'] });
      new MutationObserver(() => {
        if ($('inspectorPanel').classList.contains('open') && window.innerWidth < 1280 && chat.classList.contains('open')) this.app.mcpChat.close();
        this.fitPanels();
      }).observe($('inspectorPanel'), { attributes: true, attributeFilter: ['class'] });
      window.addEventListener('resize', () => this.fitPanels());
      new MutationObserver(() => {
        const open = $('inspectorPanel').classList.contains('open');
        if (!open && document.activeElement === document.body && this.app.graph3d) $('canvasArea').focus({ preventScroll: true });
      }).observe($('inspectorPanel'), { attributes: true, attributeFilter: ['class'] });
      document.querySelectorAll('[data-close-panel]').forEach(b => b.addEventListener('click', () => {
        if (b.dataset.closePanel === 'inspectorPanel') this.app.closeInspector();
        else this.toggleChat(false);
      }));
      const chatW = parseInt(store.get('squirrelmap_chat_width', ''), 10);
      if (chatW) chat.style.width = `${chatW}px`;
      window.addEventListener('mouseup', () => {
        if (chat.style.width) store.set('squirrelmap_chat_width', parseInt(chat.style.width, 10));
      });
    }

    /** Keeps the map at least ~40% wide: while both panels are open below 1600 px the sidebar steps aside, and panels
     *  never grow past what the window leaves. */
    fitPanels() {
      if (drawerMode()) return;
      const both = $('inspectorPanel').classList.contains('open') && $('mcpChatDrawer').classList.contains('open');
      const auto = both && window.innerWidth < 1600;
      document.body.classList.toggle('sidebar-auto-hidden', auto);
      const chat = $('mcpChatDrawer');
      const side = document.body.classList.contains('sidebar-collapsed') || auto ? 0 : $('sidebar').offsetWidth;
      const room = window.innerWidth - side - Math.max(360, window.innerWidth * 0.35);
      const chatW = chat.classList.contains('open') ? chat.offsetWidth : 0;
      if (chat.classList.contains('open') && chat.offsetWidth > Math.max(320, room)) chat.style.width = `${Math.max(320, room)}px`;
      this.panelRoom = Math.max(340, room - chatW);
      if (this.app.inspectorPreferredWidth) this.app.applyInspectorWidth(this.app.inspectorPreferredWidth);
    }

    toggleChat(open) {
      const chat = this.app.mcpChat;
      if (!chat) return;
      const isOpen = chat.drawer.classList.contains('open');
      if (open ?? !isOpen) chat.open(); else chat.close();
    }

    // ----------------------------------------------------------- dialogs

    isOpen(id) { const el = $(id); return !!el && el.classList.contains('open'); }

    showDialog(id, show) {
      const el = $(id);
      this.app.showModal(el, show);
      if (show) {
        this.lastFocus = document.activeElement;
        const first = el.querySelector('input, select, textarea, button:not(.panel-close-btn)');
        setTimeout(() => first && first.focus(), 30);
      } else if (this.lastFocus && this.lastFocus.focus) {
        this.lastFocus.focus();
      }
    }

    // ----------------------------------------------------------- the graph follows the theme; the shader follows the camera

    onThemeChange() {
      const g = this.app.graph3d;
      if (g && g.applyTheme) g.applyTheme();
      this.renderColorKey();
      if (this.app.lastCategories) this.app.renderCategoryPills(this.app.lastCategories);  // category colours follow the theme
      if (this.background.id === 'theme') this.applyBackground();
    }

    followCamera() {
      let last = '';
      const tick = () => {
        const g = this.app.graph3d && this.app.graph3d.graph;
        if (g && this.shader && this.shader.running) {
          const m = g.camera().matrixWorld.elements;
          const key = `${m[8]},${m[9]},${m[10]}`;
          if (key !== last) { last = key; this.shader.setForward(-m[8], -m[9], -m[10]); }
        }
        requestAnimationFrame(tick);  // every display frame, like the graph itself; a slower poll makes the parallax step
      };
      tick();
    }

    // ----------------------------------------------------------- Appearance: themes, background, plugins

    bindAppearance() {
      $('btnCloseAppearance').addEventListener('click', () => this.closeAppearance());
      $('btnImportTheme').addEventListener('click', () => $('themeFileInput').click());
      $('themeFileInput').addEventListener('change', async (e) => {
        const f = e.target.files[0];
        e.target.value = '';
        if (!f) return;
        try {
          const t = Theme.importText(await f.text());
          Theme.apply(t.id, {});
          this.renderThemes();
          this.app.showToast(`Theme “${t.name}” imported`, 'success');
        } catch (err) {
          this.app.showToast(`Could not import the theme: ${err.message}`, 'error');
        }
      });
      $('btnExportTheme').addEventListener('click', () => {
        const data = Theme.exportCurrent();
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = (data.name || 'theme').toLowerCase().replace(/[^a-z0-9]+/g, '-') + '.json';
        a.click();
        URL.revokeObjectURL(a.href);
      });
      $('btnInstallPlugin').addEventListener('click', () => $('pluginFileInput').click());
      $('pluginFileInput').addEventListener('change', async (e) => {
        const f = e.target.files[0];
        e.target.value = '';
        if (!f) return;
        const body = new FormData();
        body.append('file', f);
        const r = await fetch('/api/plugins', { method: 'POST', body, headers }).catch(err => ({ ok: false, json: async () => ({ detail: err.message }) }));
        const data = await r.json().catch(() => ({}));
        if (!r.ok) { this.app.showToast(`Could not install the plugin: ${data.detail || 'unknown error'}`, 'error'); return; }
        await this.loadPlugins();
        this.renderAppearance();
        this.app.showToast(`Plugin “${data.name || data.id}” installed`, 'success');
      });
    }

    openAppearance() {
      this.renderAppearance();
      this.showDialog('appearanceModalBackdrop', true);
    }

    closeAppearance() {
      Theme.restore();
      this.showDialog('appearanceModalBackdrop', false);
    }

    renderAppearance() {
      this.renderThemes();
      this.renderBackgrounds();
      this.renderPlugins();
    }

    renderThemes() {
      const host = $('themeGrid');
      const choice = Theme.choice.id;
      host.innerHTML = '<div class="theme-group-label">Dark</div><div class="theme-grid"></div><div class="theme-group-label">Light</div><div class="theme-grid"></div>';
      const [grid, lightGrid] = host.querySelectorAll('.theme-grid');
      for (const t of Theme.list()) {
        const sw = t.id === 'system' ? null : Theme.swatch(t);
        const card = document.createElement('button');
        card.className = 'theme-card';
        card.setAttribute('role', 'radio');
        card.setAttribute('aria-checked', String(t.id === choice));
        card.dataset.id = t.id;
        const swatch = sw
          ? `<span class="theme-swatch" style="background:${sw[0]}"><span class="theme-swatch-bar" style="background:${sw[1]}"></span><span class="theme-swatch-body"><span class="theme-swatch-line" style="background:${sw[3]}"></span><span class="theme-swatch-accent" style="background:${sw[2]}"></span></span></span>`
          : '<span class="theme-swatch" style="background:linear-gradient(90deg,#272b34 50%,#fafbfc 50%)"><span class="theme-swatch-bar" style="background:linear-gradient(90deg,#1c1f26 50%,#343840 50%)"></span><span class="theme-swatch-body"><span class="theme-swatch-accent" style="background:#3a88ee"></span></span></span>';
        const source = t.source === 'import' ? 'Imported' : t.source && t.source.startsWith('plugin:') ? 'Plugin' : t.base === 'light' ? 'Light' : t.id === 'system' ? 'Follows your system' : 'Dark';
        card.innerHTML = `${swatch}<span class="theme-name">${esc(t.name)}</span><span class="theme-source">${esc(source)}</span>`;
        card.title = t.provenance || t.name;
        card.addEventListener('mouseenter', () => Theme.apply(t.id, t.id === choice ? Theme.choice.options : {}, { preview: true }));
        card.addEventListener('mouseleave', () => Theme.restore());
        card.addEventListener('click', () => {
          Theme.apply(t.id, t.id === Theme.choice.id ? Theme.choice.options : {});
          this.renderThemes();
          this.renderBackgrounds();
        });
        const cell = document.createElement('div');
        cell.className = 'theme-cell';
        cell.appendChild(card);
        if (t.source === 'import') {
          const rm = document.createElement('button');
          rm.className = 'btn btn-icon btn-ghost btn-xs theme-remove';
          rm.title = `Remove the imported theme ${t.name}`;
          rm.setAttribute('aria-label', rm.title);
          rm.innerHTML = '<svg class="icon icon-sm"><use href="#i-x"/></svg>';
          rm.addEventListener('click', () => { Theme.remove(t.id); this.renderThemes(); });
          cell.appendChild(rm);
        }
        (t.base === 'light' && t.id !== 'system' ? lightGrid : grid).appendChild(cell);
      }
      this.renderThemeOptions();
    }

    renderThemeOptions() {
      const box = $('themeOptions');
      const t = Theme.effective(Theme.choice.id);
      const values = Theme.resolved ? Theme.resolved.values : {};
      box.innerHTML = '';
      for (const o of t.options || []) {
        if (o.hidden) continue;
        const label = (o.label && (o.label.en || Object.values(o.label)[0])) || { opacity: 'Panel opacity', blur: 'Panel blur' }[o.id] || o.id.replace(/_/g, ' ');
        const row = document.createElement('div');
        row.className = 'option-row' + (o.type === 'bool' ? ' option-check' : '');
        const id = `themeOpt_${o.id}`;
        if (o.type === 'range') {
          row.innerHTML = `<label for="${id}"><span>${esc(label)}</span><span class="option-value">${values[o.id]}${esc(o.unit || '')}</span></label>
            <input type="range" id="${id}" min="${o.min}" max="${o.max}" step="${o.step}" value="${values[o.id]}">`;
          const input = row.querySelector('input');
          input.addEventListener('input', () => {
            row.querySelector('.option-value').textContent = input.value + (o.unit || '');
            Theme.apply(Theme.choice.id, { ...Theme.choice.options, [o.id]: Number(input.value) });
          });
        } else if (o.type === 'bool') {
          row.innerHTML = `<input type="checkbox" id="${id}" ${values[o.id] ? 'checked' : ''}><label for="${id}">${esc(label)}</label>`;
          row.querySelector('input').addEventListener('change', (e) => {
            Theme.apply(Theme.choice.id, { ...Theme.choice.options, [o.id]: e.target.checked });
            this.renderThemeOptions();
          });
        } else {
          row.innerHTML = `<label for="${id}">${esc(label)}</label><select id="${id}" class="form-select form-select-sm">${o.values.map(v =>
            `<option value="${esc(v.id)}" ${v.id === values[o.id] ? 'selected' : ''}>${esc((v.label && (v.label.en || Object.values(v.label)[0])) || v.id)}</option>`).join('')}</select>`;
          row.querySelector('select').addEventListener('change', (e) => Theme.apply(Theme.choice.id, { ...Theme.choice.options, [o.id]: e.target.value }));
        }
        if (o.help && (o.help.en || Object.values(o.help)[0])) row.title = o.help.en || Object.values(o.help)[0];
        box.appendChild(row);
      }
    }

    /** Every background a plugin offers, as {key, plugin, shader}. */
    shaderChoices() {
      const out = [];
      for (const p of this.plugins) for (const s of p.shaders || []) out.push({ key: `${p.id}/${s.id}`, plugin: p, shader: s });
      return out;
    }

    renderBackgrounds() {
      const box = $('backgroundChoices');
      const choices = [{ key: 'theme', name: 'Theme gradient' }, ...this.shaderChoices().map(c => {
        const first = (c.shader.textures || [])[0];
        return { key: c.key, name: c.shader.name || c.shader.id, thumb: first ? c.plugin.base_url + first.file : null };
      })];
      box.innerHTML = '';
      for (const c of choices) {
        const b = document.createElement('button');
        b.className = 'background-choice';
        b.setAttribute('role', 'radio');
        b.setAttribute('aria-checked', String(this.background.id === c.key));
        b.innerHTML = `<span class="background-thumb"></span>${esc(c.name)}`;
        if (c.thumb) b.firstChild.style.backgroundImage = `url(${JSON.stringify(c.thumb)})`;
        b.addEventListener('click', () => {
          this.background.id = c.key;
          this.saveBackground();
          this.applyBackground();
          this.renderBackgrounds();
        });
        box.appendChild(b);
      }
      this.renderBackgroundSettings();
    }

    renderBackgroundSettings() {
      const box = $('backgroundSettings');
      box.innerHTML = '';
      const c = this.shaderChoices().find(x => x.key === this.background.id);
      if (!c) return;
      const values = this.background.settings[c.key] || {};
      for (const s of (c.shader.settings || []).slice(0, 4)) {
        const lo = num(s.min, 0), hi = num(s.max, 1);
        const v = num(values[s.id], num(s.default, lo));
        const row = document.createElement('div');
        row.className = 'option-row';
        row.innerHTML = `<label><span></span><span class="option-value"></span></label><input type="range">`;
        const input = row.querySelector('input');
        input.id = `bg_${String(s.id).replace(/[^\w-]/g, '')}`;
        row.querySelector('label').htmlFor = input.id;
        row.querySelector('label span').textContent = s.name || s.id;
        row.querySelector('.option-value').textContent = v.toFixed(2);
        Object.assign(input, { min: lo, max: hi, step: (hi - lo) / 100 || 0.01, value: v });
        input.addEventListener('input', () => {
          row.querySelector('.option-value').textContent = (+input.value).toFixed(2);
          this.background.settings[c.key] = { ...(this.background.settings[c.key] || {}), [s.id]: Number(input.value) };
          this.shader && this.shader.setSettings(this.background.settings[c.key]);
          this.saveBackground();
        });
        box.appendChild(row);
      }
      const anim = document.createElement('div');
      anim.className = 'option-row option-check';
      anim.innerHTML = `<input type="checkbox" id="bgAnimate" ${this.background.animate ? 'checked' : ''}><label for="bgAnimate">Animate (uses more battery)</label>`;
      anim.querySelector('input').addEventListener('change', (e) => {
        this.background.animate = e.target.checked;
        this.saveBackground();
        this.shader && this.shader.setAnimate(this.background.animate && !this.reducedMotion());
      });
      box.appendChild(anim);
    }

    renderPlugins() {
      const box = $('pluginList');
      if (!this.plugins.length) {
        box.innerHTML = '<p class="plugin-empty">No plugins yet. A plugin is a .zip with a plugin.json (SolidCraft format) that adds themes and backgrounds.</p>';
        return;
      }
      box.innerHTML = '';
      for (const p of this.plugins) {
        const row = document.createElement('div');
        row.className = 'plugin-row';
        const parts = [(p.themes || []).length && `${p.themes.length} theme${p.themes.length === 1 ? '' : 's'}`,
                       (p.shaders || []).length && `${p.shaders.length} background${p.shaders.length === 1 ? '' : 's'}`].filter(Boolean).join(' · ');
        row.innerHTML = `<div class="plugin-row-main"><div class="plugin-name">${esc(p.name || p.id)} <span class="theme-source">${esc(p.version || '')}${p.builtin ? ' · built in' : ''}</span></div>
          <div class="plugin-desc">${esc(p.description || '')}${parts ? ` <span class="theme-source">(${esc(parts)})</span>` : ''}</div></div>`;
        if (!p.builtin) {
          const rm = document.createElement('button');
          rm.className = 'btn btn-ghost btn-sm';
          rm.textContent = 'Remove';
          rm.addEventListener('click', async () => {
            if (!confirm(`Remove the plugin “${p.name || p.id}”?`)) return;
            await fetch('/api/plugins/' + encodeURIComponent(p.id), { method: 'DELETE', headers });
            if (this.background.id.startsWith(p.id + '/')) { this.background.id = 'theme'; this.saveBackground(); this.applyBackground(); }
            await this.loadPlugins();
            this.renderAppearance();
          });
          row.appendChild(rm);
        }
        box.appendChild(row);
      }
    }

    async loadPlugins() {
      const r = await fetch('/api/plugins').catch(() => null);
      this.plugins = r && r.ok ? await r.json() : [];
      // Plugin themes join the theme list
      for (const [id, t] of [...Theme.themes]) if (t.source && t.source.startsWith('plugin:')) Theme.themes.delete(id);
      await Promise.all(this.plugins.map(p => Promise.all((p.themes || []).map(async t => {
        try {
          const raw = await fetch(p.base_url + t.source).then(x => x.json());
          Theme.add(Theme.parse(raw, { id: `${p.id}:${raw.id || t.id}`, name: raw.name || t.id, source: 'plugin:' + p.id, requireFormat: false }));
        } catch (e) { console.warn('Plugin theme', p.id, t.source, 'is not valid:', e.message); }
      }))));
      if (Theme.themes.has(Theme.choice.id) && Theme.current && Theme.current.id !== Theme.choice.id) Theme.restore();
      this.applyBackground(true);
    }

    saveBackground() { store.set(BG_STORE, JSON.stringify(this.background)); }

    reducedMotion() { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; }

    async applyBackground(force = false) {
      if (!this.shader) return;
      const c = this.shaderChoices().find(x => x.key === this.background.id);
      const status = $('backgroundStatus');
      if (!c) {
        this.shader.stop();
        if (status) status.textContent = '';
        document.documentElement.dataset.shader = 'false';
        return;
      }
      if (!force && this.shader.running && this.shaderKey === c.key) return;
      this.shaderKey = c.key;
      document.documentElement.dataset.shader = 'true';
      this.shader.animate = this.background.animate && !this.reducedMotion();
      const err = await this.shader.load(c.plugin, c.shader, this.background.settings[c.key] || {});
      if (status) status.textContent = err || '';
      if (err) console.warn('Background shader:', err);
      this.renderGpuToggle(err);
    }

    /** In the desktop app on Linux, animated backgrounds need the GPU switches, which the user turns on here. */
    async renderGpuToggle(err) {
      const box = $('backgroundSettings');
      const old = $('gpuToggleRow');
      if (old) old.remove();
      if (!box || !/Electron/.test(navigator.userAgent) || !/Linux/.test(navigator.platform)) return;
      if (!err && !(this.gpuEnabled === false)) { if (this.gpuEnabled === undefined) this.gpuEnabled = await fetch('/api/appearance/gpu').then(r => r.json()).then(d => d.enabled).catch(() => false); }
      if (!err && this.gpuEnabled) return;
      const row = document.createElement('div');
      row.id = 'gpuToggleRow';
      row.className = 'option-row option-check';
      row.innerHTML = `<input type="checkbox" id="gpuToggle" ${this.gpuEnabled ? 'checked' : ''}><label for="gpuToggle">Use the graphics card for animated backgrounds (applies after restarting SquirrelMap; turn off if the window goes blank)</label>`;
      row.querySelector('input').addEventListener('change', async (e) => {
        const r = await fetch('/api/appearance/gpu', { method: 'PUT', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: e.target.checked }) }).catch(() => null);
        this.gpuEnabled = r && r.ok ? (await r.json()).enabled : this.gpuEnabled;
        this.app.showToast(this.gpuEnabled ? 'Restart SquirrelMap to use animated backgrounds' : 'Animated backgrounds are off from the next start', 'info');
      });
      box.appendChild(row);
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    window.ui = new UI(window.app);
    window.app.ui = window.ui;
    window.ui.afterGraphLoad();
  });
})();
