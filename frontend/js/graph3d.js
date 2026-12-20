/**
 * graph3d.js - 3D Force-Directed Graph Controller for Creative Idea Mindmap (SquirrelMap)
 * Features: OrbitControls, Auto-Rotation, BOM & Degree-based sizing, network reach of the selected project,
 * Multiple layout modes (Galaxy, Radial Burst, Pyramid Hierarchy, Inverted Tree, 2D Mindmap),
 * and Category/Status/Reach coloring.
 */

class IdeaGraph3D {
  constructor(containerId) {
    this.container = document.getElementById(containerId);
    this.graph = null;
    this.rawNodes = [];
    this.rawEdges = [];
    this.selectedNode = null;
    this.horizonMode = false;
    this.autoRotate = false;
    this._rotateAnimId = null;

    // Multi-Selection state
    this.isMultiSelectMode = false;
    this.selectedNodeIds = new Set();
    this.onMultiSelectChangeCallback = null;

    // Network reach of the selected project (connections count in both directions)
    this.reachHops = {};      // id -> hop distance from the selected project
    this.reachEdgeHops = {};  // "src->tgt" -> hop distance of the edge's farther end

    // Sizing & Coloring modes
    this.nodeSizeMode = 'degree'; // 'degree' | 'pagerank' | 'bom' | 'uniform'
    this.nodeColorMode = 'category'; // 'category' | 'status' | 'degree' | 'reach'
    this.layoutMode = 'galaxy'; // 'galaxy' | 'pyramid' | 'radial' | 'inverted' | '2d'

    // Category Color Palette
    this.categoryColors = {
      'Hardware & Electronics': '#38bdf8', // Sky Blue
      'Software & AI': '#a855f7',          // Purple
      'Workshop & Tools': '#f59e0b',       // Amber
      'Audio & Visual': '#ec4899',         // Pink
      'Mechanics & CAD': '#10b981',        // Emerald
      'General': '#94a3b8'                 // Slate
    };

    // Status Colors
    this.statusColors = {
      'concept': '#fbbf24',     // Yellow
      'prototyping': '#c084fc', // Purple
      'in-progress': '#60a5fa', // Blue
      'completed': '#34d399',   // Green
      'archived': '#94a3b8'     // Slate
    };

    // Edge Colors by relationship
    this.edgeColors = {
      'shared_bom': '#38bdf8', // Cyan for shared BOM parts
      'synergy': '#c084fc',    // Purple for synergy
      'depends_on': '#f97316', // Orange for depends_on
      'subproject': '#3b82f6', // Blue for subproject
      'related': '#64748b'     // Grey for general
    };

    this.onNodeSelectedCallback = null;
    this.palette = {
      selected: '#00f5ff', multi: '#06b6d4', hop1: '#00f5ff', hop2: '#10b981', hop3: '#a855f7',
      dimNode: 'rgba(71, 85, 105, 0.2)', dimLink: 'rgba(255, 255, 255, 0.04)', light: false,
    };
    this.init();
    this.applyTheme();
  }

  init() {
    this.graph = ForceGraph3D()(this.container)
      .backgroundColor('rgba(0,0,0,0)')
      .showNavInfo(false)
      .nodeLabel(node => {
        const esc = v => String(v == null ? '' : v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
        const parts = (node.bom && node.bom.length) ? `${node.bom.length} parts` : 'No parts';
        const status = { 'in-progress': 'In progress' }[node.status] || (node.status || 'concept').replace(/^./, c => c.toUpperCase());
        return `<div class="graph-tip"><div class="graph-tip-title">${esc(node.title || node.name)}</div>
          <div class="graph-tip-sub">${esc(node.category || 'General')} · ${esc(status)} · ${parts}</div>
          ${node.description ? `<div class="graph-tip-desc">${esc(node.description)}</div>` : ''}</div>`;
      })
      .nodeVal(node => this.getNodeVal(node))
      .nodeColor(node => this.getNodeColor(node))
      .nodeResolution(20)
      // Projects often link in loops; the tree layouts should still draw them instead of giving up
      .onDagError(() => {})
      .linkSource('source')
      .linkTarget('target')
      .linkColor(link => this.getLinkColor(link))
      .linkWidth(link => this.getLinkWidth(link))
      // Only "depends on" and "sub-project" links have a direction; they get a static arrowhead at the target
      .linkDirectionalArrowLength(link => this.isDirectedLink(link) ? 6 : 0)
      .linkDirectionalArrowRelPos(1)
      .linkDirectionalArrowColor(link => this.getLinkColor(link))
      .linkLabel(link => {
        const esc = v => String(v == null ? '' : v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
        const names = { shared_bom: 'Shares parts', synergy: 'Synergy', related: 'Related', depends_on: 'Depends on', subproject: 'Sub-project' };
        const title = end => (typeof end === 'object' ? (end.title || end.name || end.id) : end);
        const direction = this.isDirectedLink(link)
          ? `<div class="graph-tip-sub">${esc(title(link.source))} ${link.relation_type === 'depends_on' ? 'depends on' : 'has sub-project'} ${esc(title(link.target))}</div>` : '';
        const parts = (link.shared_parts && link.shared_parts.length) ? `<div class="graph-tip-sub">Parts: ${esc(link.shared_parts.join(', '))}</div>` : '';
        return `<div class="graph-tip"><div class="graph-tip-title">${names[link.relation_type] || esc(link.relation_type || 'Related')}</div>${direction}${parts}
          ${link.description ? `<div class="graph-tip-desc">${esc(link.description)}</div>` : ''}</div>`;
      })
      .onNodeClick((node, event) => {
        // Shift/Ctrl/Cmd-click selects several projects without switching modes first
        if (!this.isMultiSelectMode && event && (event.shiftKey || event.ctrlKey || event.metaKey) && this.onModifierClick) {
          this.onModifierClick(node);
          return;
        }
        if (this.isMultiSelectMode) {
          this.toggleNodeInMultiSelect(node);
          this.selectNode(node, true);
        } else {
          this.selectNode(node);
        }
      })
      .onBackgroundClick(() => {
        if (!this.isMultiSelectMode) {
          this.clearSelection(true);
        }
      });

    this.setupWindowResize();
  }

  /** Colours from the theme engine (js/theme.js): selection, reach hops, link types, dimmed items. */
  applyTheme() {
    const r = window.Theme && Theme.resolved;
    if (!r) return;
    const t = r.tokens;
    const light = Theme.current && Theme.current.base === 'light';
    const rgba = (hex, a) => {
      const c = Theme.parseColor(hex) || [128, 128, 128, 1];
      return `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${a})`;
    };
    this.palette = {
      selected: t.accent, multi: t.chip || t.accent, hop1: t.accent, hop2: t.agent_ok, hop3: t.form_accent,
      dimNode: rgba(t.text_dim, 0.18), dimLink: rgba(t.text, light ? 0.08 : 0.05), light,
    };
    this.edgeColors = {
      shared_bom: t.accent, synergy: t.form_accent, depends_on: t.warning, subproject: t.axis_z, related: t.text_dim,
    };
    this.categoryColors = {};  // recomputed for this theme's lightness
    this.refreshStyles();
  }

  // Hop distance from the selected project over its connections. Links are followed both ways:
  // for most relation types the stored direction only records which project was open when linking.
  computeReach(rootId) {
    this.reachHops = {};
    this.reachEdgeHops = {};
    if (!rootId) return;

    const MAX_HOPS = 3;
    const adjacency = {};
    const ends = this.rawEdges.map(e => [
      typeof e.source === 'object' ? e.source.id : e.source,
      typeof e.target === 'object' ? e.target.id : e.target
    ]);
    ends.forEach(([s, t]) => {
      (adjacency[s] = adjacency[s] || []).push(t);
      (adjacency[t] = adjacency[t] || []).push(s);
    });

    this.reachHops[rootId] = 0;
    const queue = [rootId];
    while (queue.length > 0) {
      const id = queue.shift();
      const hop = this.reachHops[id];
      if (hop >= MAX_HOPS) continue;
      for (const other of adjacency[id] || []) {
        if (this.reachHops[other] === undefined) {
          this.reachHops[other] = hop + 1;
          queue.push(other);
        }
      }
    }

    ends.forEach(([s, t]) => {
      if (this.reachHops[s] !== undefined && this.reachHops[t] !== undefined) {
        this.reachEdgeHops[`${s}->${t}`] = Math.max(this.reachHops[s], this.reachHops[t]);
      }
    });
  }

  // Only these relations read one way: "A depends on B" and "A has sub-project B"
  isDirectedLink(link) {
    return link.relation_type === 'depends_on' || link.relation_type === 'subproject';
  }

  getCategoryColor(category) {
    if (!category) return '#94a3b8';
    if (this.categoryColors[category]) return this.categoryColors[category];
    let hash = 0;
    for (let i = 0; i < category.length; i++) {
      hash = category.charCodeAt(i) + ((hash << 5) - hash);
    }
    const h = Math.abs(hash) % 360;
    const color = this.palette && this.palette.light ? `hsl(${h}, 65%, 42%)` : `hsl(${h}, 75%, 62%)`;
    this.categoryColors[category] = color;
    return color;
  }

  getNodeColor(node) {
    if (this.selectedNode && this.selectedNode.id === node.id) {
      return this.palette.selected;
    }

    if (this.selectedNodeIds && this.selectedNodeIds.has(node.id)) {
      return this.palette.multi;
    }

    if (this.nodeColorMode === 'reach' && this.selectedNode) {
      const hop = this.reachHops[node.id];
      if (hop === 1) return this.palette.hop1;
      if (hop === 2) return this.palette.hop2;
      if (hop === 3) return this.palette.hop3;
      return this.palette.dimNode;
    }

    if (this.horizonMode && this.selectedNode) {
      const isNeighbor = this.isNeighbor(this.selectedNode.id, node.id);
      if (!isNeighbor && this.selectedNode.id !== node.id) {
        return this.palette.dimNode;
      }
    }

    if (this.nodeColorMode === 'status') {
      return this.statusColors[node.status] || '#60a5fa';
    } else if (this.nodeColorMode === 'degree') {
      const deg = node.degree || 1;
      const hue = Math.min(280, 200 + deg * 15);
      return `hsl(${hue}, 80%, 55%)`;
    }

    // Default: category cluster
    return this.getCategoryColor(node.category);
  }

  getNodeVal(node) {
    let base = 3.5;
    if (this.nodeSizeMode === 'uniform') {
      return 3.5;
    } else if (this.nodeSizeMode === 'pagerank') {
      return base + (node.pagerank || 0) * 120.0;
    } else if (this.nodeSizeMode === 'bom') {
      const count = (node.bom && node.bom.length) || 0;
      return base + (count * 1.5);
    }
    // Default: Degree
    const deg = (node.degree || 0);
    let finalVal = base + (deg * 1.2);
    if ((this.selectedNode && this.selectedNode.id === node.id) || (this.selectedNodeIds && this.selectedNodeIds.has(node.id))) {
      finalVal *= 1.35;
    }
    return finalVal;
  }

  getLinkColor(link) {
    const srcId = typeof link.source === 'object' ? link.source.id : link.source;
    const tgtId = typeof link.target === 'object' ? link.target.id : link.target;
    const edgeKey = `${srcId}->${tgtId}`;

    if (this.selectedNode) {
      const hop = this.reachEdgeHops[edgeKey];
      if (hop !== undefined) {
        if (hop <= 1) return this.palette.hop1;
        if (hop === 2) return this.palette.hop2;
        return this.palette.hop3;
      }
      return this.palette.dimLink;
    }

    if (this.horizonMode && this.selectedNode) {
      if (srcId !== this.selectedNode.id && tgtId !== this.selectedNode.id) {
        return this.palette.dimLink;
      }
    }

    const type = link.relation_type || 'synergy';
    return this.edgeColors[type] || 'rgba(148, 163, 184, 0.4)';
  }

  getLinkWidth(link) {
    const srcId = typeof link.source === 'object' ? link.source.id : link.source;
    const tgtId = typeof link.target === 'object' ? link.target.id : link.target;
    const edgeKey = `${srcId}->${tgtId}`;

    if (this.selectedNode) {
      const hop = this.reachEdgeHops[edgeKey];
      if (hop !== undefined) {
        if (hop <= 1) return 3.2;
        if (hop === 2) return 2.2;
        return 1.8;
      }
      return 0.6;
    }

    return link.relation_type === 'shared_bom' ? 2.5 : 1.5;
  }

  isNeighbor(nodeAId, nodeBId) {
    return this.rawEdges.some(e => {
      const src = typeof e.source === 'object' ? e.source.id : e.source;
      const tgt = typeof e.target === 'object' ? e.target.id : e.target;
      return (src === nodeAId && tgt === nodeBId) || (src === nodeBId && tgt === nodeAId);
    });
  }

  setData(nodes, edges) {
    this.rawNodes = nodes;
    this.rawEdges = edges;

    const data = {
      nodes: nodes.map(n => ({ ...n })),
      links: edges.map(e => ({ ...e }))
    };

    this.graph.graphData(data);
    this.applyLayoutMode(this.layoutMode);
  }

  selectNode(node, notify = true) {
    if (this._isSelecting) return;
    this._isSelecting = true;
    try {
      this.selectedNode = node;
      this.computeReach(node ? node.id : null);
      this.refreshStyles();

      if (notify && this.onNodeSelectedCallback) {
        this.onNodeSelectedCallback(node);
      }
    } finally {
      this._isSelecting = false;
    }
  }

  clearSelection(notify = false) {
    if (this._isClearing) return;
    this._isClearing = true;
    try {
      if (this.isMultiSelectMode) {
        return; // In multi-select mode, clicking background preserves selection!
      }
      this.selectedNode = null;
      this.computeReach(null);
      this.refreshStyles();

      if (notify && this.onNodeSelectedCallback) {
        this.onNodeSelectedCallback(null);
      }
    } finally {
      this._isClearing = false;
    }
  }

  setMultiSelectMode(enabled) {
    this.isMultiSelectMode = !!enabled;
    this.refreshStyles();
  }

  toggleNodeInMultiSelect(node) {
    if (!node) return;
    if (this.selectedNodeIds.has(node.id)) {
      this.selectedNodeIds.delete(node.id);
    } else {
      this.selectedNodeIds.add(node.id);
    }
    this.refreshStyles();
    if (this.onMultiSelectChangeCallback) {
      this.onMultiSelectChangeCallback(this.selectedNodeIds);
    }
  }

  addNodeToMultiSelect(nodeId) {
    this.selectedNodeIds.add(nodeId);
    this.refreshStyles();
    if (this.onMultiSelectChangeCallback) {
      this.onMultiSelectChangeCallback(this.selectedNodeIds);
    }
  }

  removeNodeFromMultiSelect(nodeId) {
    this.selectedNodeIds.delete(nodeId);
    this.refreshStyles();
    if (this.onMultiSelectChangeCallback) {
      this.onMultiSelectChangeCallback(this.selectedNodeIds);
    }
  }

  clearMultiSelection() {
    this.selectedNodeIds.clear();
    this.refreshStyles();
    if (this.onMultiSelectChangeCallback) {
      this.onMultiSelectChangeCallback(this.selectedNodeIds);
    }
  }

  refreshStyles() {
    if (!this.graph) return;
    this.graph.nodeColor(this.graph.nodeColor());
    this.graph.nodeVal(this.graph.nodeVal());
    this.graph.linkColor(this.graph.linkColor());
    this.graph.linkWidth(this.graph.linkWidth());
    this.graph.linkDirectionalArrowColor(this.graph.linkDirectionalArrowColor());
  }

  focusNodeById(nodeId) {
    this.focusOnNode(nodeId);
  }

  focusOnNode(nodeId) {
    // The graph's own copy carries the layout position (x, y, z); rawNodes does not
    const node = this.graph.graphData().nodes.find(n => n.id === nodeId);
    if (!node) return;

    this.selectNode(node);

    // Fly to the node from the side the camera already looks from, far enough to see its neighbours
    const c = this.graph.cameraPosition();
    const p = { x: node.x || 0, y: node.y || 0, z: node.z || 0 };
    const d = [c.x - p.x, c.y - p.y, c.z - p.z];
    const len = Math.hypot(...d) || 1;
    const distance = 260;
    this.graph.cameraPosition(
      { x: p.x + d[0] / len * distance, y: p.y + d[1] / len * distance, z: p.z + d[2] / len * distance },
      p,
      1200
    );
  }

  resetCamera() {
    this.graph.cameraPosition({ x: 0, y: 0, z: 380 }, { x: 0, y: 0, z: 0 }, 1200);
  }

  toggleAutoRotate() {
    this.autoRotate = !this.autoRotate;
    if (this.autoRotate) {
      let angle = 0;
      const rotate = () => {
        if (!this.autoRotate) return;
        angle += Math.PI / 1200;
        const distance = 380;
        this.graph.cameraPosition({
          x: distance * Math.sin(angle),
          z: distance * Math.cos(angle)
        });
        this._rotateAnimId = requestAnimationFrame(rotate);
      };
      this._rotateAnimId = requestAnimationFrame(rotate);
    } else if (this._rotateAnimId) {
      cancelAnimationFrame(this._rotateAnimId);
    }
    return this.autoRotate;
  }

  toggleHorizonMode() {
    this.horizonMode = !this.horizonMode;
    this.refreshStyles();
    return this.horizonMode;
  }

  setLayoutMode(mode) {
    this.layoutMode = mode;
    this.applyLayoutMode(mode);
  }

  applyLayoutMode(mode) {
    if (!this.graph) return;

    if (mode === '2d') {
      this.graph.numDimensions(2);
      this.graph.dagMode(null);
    } else if (mode === 'radial') {
      this.graph.numDimensions(3);
      this.graph.dagMode('radialout');
    } else if (mode === 'pyramid') {
      this.graph.numDimensions(3);
      this.graph.dagMode('td');
    } else if (mode === 'inverted') {
      this.graph.numDimensions(3);
      this.graph.dagMode('bu');
    } else {
      // Galaxy 3D force default
      this.graph.numDimensions(3);
      this.graph.dagMode(null);
    }

    this.graph.d3ReheatSimulation();
  }

  setNodeSizeMode(mode) {
    this.nodeSizeMode = mode;
    this.graph.nodeVal(node => this.getNodeVal(node));
  }

  /** Project names as text next to every node (an HTML layer kept in step with the camera). */
  setShowLabels(on) {
    this.showLabels = on;
    if (!this.labelLayer) {
      this.labelLayer = document.createElement('div');
      this.labelLayer.className = 'node-labels';
      this.labelLayer.setAttribute('aria-hidden', 'true');
      this.container.appendChild(this.labelLayer);
      this.labelEls = new Map();
    }
    this.labelLayer.hidden = !on;
    if (on && !this._labelFrame) this.drawLabels();
  }

  drawLabels() {
    if (!this.showLabels) { this._labelFrame = null; return; }
    this._labelFrame = requestAnimationFrame(() => this.drawLabels());
    if (document.hidden || !this.graph) return;
    const nodes = this.graph.graphData().nodes;
    const m = this.graph.camera().matrixWorldInverse.elements;
    const w = this.container.clientWidth, h = this.container.clientHeight;
    const seen = new Set();
    for (const node of nodes) {
      if (node.x === undefined) continue;
      seen.add(node.id);
      let el = this.labelEls.get(node.id);
      if (!el) {
        el = document.createElement('div');
        el.className = 'node-label';
        this.labelLayer.appendChild(el);
        this.labelEls.set(node.id, el);
      }
      const title = node.title || node.name || '';
      if (el.textContent !== title) el.textContent = title;
      // Camera-space depth: negative is in front of the camera
      const depth = m[2] * node.x + m[6] * node.y + m[10] * (node.z || 0) + m[14];
      const p = this.graph.graph2ScreenCoords(node.x, node.y, node.z || 0);
      const visible = depth < 0 && p.x > -100 && p.x < w + 100 && p.y > -40 && p.y < h + 40;
      el.style.display = visible ? '' : 'none';
      if (!visible) continue;
      el.style.transform = `translate(${Math.round(p.x)}px, ${Math.round(p.y + 10)}px) translateX(-50%)`;
      const dim = this.getNodeColor(node) === this.palette.dimNode;
      const picked = (this.selectedNode && this.selectedNode.id === node.id) || this.selectedNodeIds.has(node.id);
      el.classList.toggle('dim', dim);
      el.classList.toggle('picked', !!picked);
    }
    for (const [id, el] of this.labelEls) {
      if (!seen.has(id)) { el.remove(); this.labelEls.delete(id); }
    }
  }

  setNodeColorMode(mode) {
    this.nodeColorMode = mode;
    this.refreshStyles();
  }

  setupWindowResize() {
    // Keep the WebGL canvas in sync with its container. A ResizeObserver also catches
    // maximize/restore and DPI changes that do not always deliver a timely window "resize" event.
    const fit = () => {
      if (!this.graph || !this.container) return;
      const w = this.container.clientWidth;
      const h = this.container.clientHeight;
      if (w > 0 && h > 0 && (w !== this._fitW || h !== this._fitH)) {
        this._fitW = w;
        this._fitH = h;
        this.graph.width(w);
        this.graph.height(h);
      }
    };
    const scheduleFit = () => requestAnimationFrame(fit);

    window.addEventListener('resize', scheduleFit);
    if (typeof ResizeObserver !== 'undefined' && this.container) {
      new ResizeObserver(scheduleFit).observe(this.container);
    }
    // Window may still be settling (e.g. maximized right after launch)
    window.addEventListener('load', () => { scheduleFit(); setTimeout(fit, 500); setTimeout(fit, 1500); });
    scheduleFit();
  }
}

window.IdeaGraph3D = IdeaGraph3D;
