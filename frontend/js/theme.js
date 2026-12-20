/**
 * theme.js - SolidCraft's theme engine for SquirrelMap (port of crates/ui-kit/src/theme_files.rs).
 *
 * A theme file ("solidcraft-theme/1") names a base palette (the built-in Dark or Light, js/theme_base.js) and
 * overrides any of its tokens by name, plus optional radii, options (range / bool / choice; reserved `opacity` and
 * `blur`) and overlays applied when an option matches. The resolved tokens become CSS custom properties, so every
 * SolidCraft theme (and every plugin theme) styles SquirrelMap. Listeners get a `themechange` event on window.
 */
(function () {
  const FORMAT = 'solidcraft-theme/1';
  const MAX_BYTES = 256 * 1024;
  const MAX_COLORS = 512;
  const MAX_NAME = 80;
  const MAX_CUSTOM = 64;
  const MAX_OPTIONS = 16;
  const MAX_OVERLAYS = 64;
  const MAX_RADIUS = 24;
  const REQUIREMENTS_LEVEL = 2;
  const RADIUS_KEYS = ['radius_sm', 'radius_md', 'radius_lg', 'radius_xl', 'control_radius', 'sketch_mode_radius'];
  const DEFAULT_RADII = { radius_sm: 4, radius_md: 6, radius_lg: 8, radius_xl: 10, control_radius: 6 };
  const RESERVED = { opacity: [40, 100, '%', 100], blur: [0, 60, 'px', 0], tab_fade_ms: [0, 600, 'ms', 0] };  // tab_* have no effect here
  const STORE = 'squirrelmap_theme';
  const STORE_CUSTOM = 'squirrelmap_custom_themes';

  const BASE = window.SC_THEME_BASE;
  const KNOWN = new Set(Object.keys(BASE.dark));

  // ------------------------------------------------------------------ colour helpers

  function parseColor(s) {
    if (typeof s !== 'string') return null;
    const h = s.trim().replace(/^#/, '');
    if (!/^[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(h) || !s.trim().startsWith('#')) return null;
    const n = i => parseInt(h.slice(i, i + 2), 16);
    return [n(0), n(2), n(4), h.length === 8 ? n(6) / 255 : 1];
  }
  const css = c => c[3] >= 1 ? `rgb(${c[0]} ${c[1]} ${c[2]})` : `rgb(${c[0]} ${c[1]} ${c[2]} / ${+c[3].toFixed(3)})`;
  const mix = (a, b, t) => [0, 1, 2].map(i => Math.round(a[i] * (1 - t) + b[i] * t)).concat([a[3] * (1 - t) + b[3] * t]);
  const alpha = (c, a) => [c[0], c[1], c[2], a];
  function luminance(c) {
    const ch = c.slice(0, 3).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  }
  function contrast(a, b) {
    const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
    return (x + 0.05) / (y + 0.05);
  }
  /** `fg`, moved toward black or white until it reaches `ratio` against `bg` (keeps themes readable). */
  function readable(fg, bg, ratio) {
    let c = fg;
    const target = luminance(bg) > 0.4 ? [0, 0, 0, 1] : [255, 255, 255, 1];
    for (let i = 0; i < 10 && contrast(c, bg) < ratio; i++) c = mix(c, target, 0.15);
    return c;
  }

  // ------------------------------------------------------------------ parsing (theme_files.rs)

  const slug = name => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'theme';
  const validId = id => typeof id === 'string' && /^[a-z][a-z0-9_]{0,31}$/.test(id);

  function parseLayer(v) {
    const colors = v.colors === undefined ? {} : v.colors;
    if (typeof colors !== 'object' || Array.isArray(colors) || colors === null) throw new Error('`colors` must be an object of colour names and values');
    if (Object.keys(colors).length > MAX_COLORS) throw new Error(`\`colors\` has more than ${MAX_COLORS} entries`);
    const out = {};
    const bad = [];
    for (const [k, c] of Object.entries(colors)) {
      if (Array.isArray(c)) {  // list slots (icon ramps, axis triads, continuity): no UI counterpart, but must be colours
        if (!c.every(x => parseColor(x))) bad.push(`\`${k}\` must be a list of colours`);
        if (k === 'axes' && c.length === 3) ['axis_x', 'axis_y', 'axis_z'].forEach((a, i) => { out[a] = c[i]; });
        continue;
      }
      if (!parseColor(c)) { bad.push(`\`${k}\` \`${c}\` is not a colour such as "#282828"`); continue; }
      if (KNOWN.has(k)) out[k] = c;  // tokens this version doesn't know are SolidCraft-only (CAD) tokens: ignored
    }
    const radii = {};
    if (v.radii !== undefined) {
      if (typeof v.radii !== 'object' || Array.isArray(v.radii)) throw new Error('`radii` must be an object of radius names and values');
      for (const [k, n] of Object.entries(v.radii)) {
        if (!RADIUS_KEYS.includes(k)) bad.push(`\`radii.${k}\` is not a theme radius`);
        else if (!Number.isInteger(n) || n < 0 || n > MAX_RADIUS) bad.push(`\`radii.${k}\` must be an integer from 0 to ${MAX_RADIUS}`);
        else radii[k] = n;
      }
    }
    if (bad.length) throw new Error(bad.slice(0, 8).join('; '));
    return { colors: out, radii };
  }

  function parseOption(v) {
    if (!validId(v.id)) throw new Error('`id` must match [a-z][a-z0-9_]{0,31}');
    const reserved = RESERVED[v.id];
    const label = v.label && typeof v.label === 'object' ? v.label : {};
    const help = v.help && typeof v.help === 'object' ? v.help : {};
    if (reserved || v.type === 'range') {
      if (v.type !== 'range') throw new Error(`\`${v.id}.type\` must be range`);
      const [floor, ceiling, unit, dflt] = reserved || [0, 0, null, 0];
      const min = reserved && v.min === undefined ? floor : Number(v.min);
      const max = reserved && v.max === undefined ? ceiling : Number(v.max);
      if (!isFinite(min) || !isFinite(max) || min > max) throw new Error('`min` must not exceed `max`');
      if (reserved && (min < floor || max > ceiling)) throw new Error(`\`min\` / \`max\` for ${v.id} must stay inside ${floor} to ${ceiling}`);
      const step = v.id === 'tab_fade_ms' ? 20 : reserved ? 1 : Number(v.step);
      if (!(step > 0)) throw new Error('`step` must be greater than zero');
      let def = v.default === undefined && reserved ? dflt : Number(v.default);
      if (!isFinite(def)) throw new Error('`default` must be a number');
      def = reserved ? Math.min(max, Math.max(min, def)) : def;
      if (!reserved && (def < min || def > max)) throw new Error('`default` must be inside `min` / `max`');
      const effect = v.effect === 'surface_brightness' && !reserved ? 'surface_brightness' : null;
      if (v.effect !== undefined && !effect) throw new Error('`effect` must be surface_brightness on a custom range option');
      return { id: v.id, type: 'range', effect, min, max, step, default: def, unit: reserved ? unit : (typeof v.unit === 'string' ? v.unit.slice(0, 4) : ''), label, help, hidden: v.id === 'tab_fade_ms' };
    }
    if (v.type === 'bool' || v.id === 'tab_colours') {
      if (v.type !== 'bool') throw new Error(`\`${v.id}.type\` must be bool`);
      if (typeof v.default !== 'boolean') throw new Error('`default` must be bool');
      return { id: v.id, type: 'bool', default: v.default, label, help, parent: v.parent, hidden: v.id === 'tab_colours' };
    }
    if (v.type === 'choice') {
      const values = Array.isArray(v.values) ? v.values : [];
      if (values.length < 2 || values.length > 12) throw new Error('`values` must have 2 to 12 choices');
      const ids = values.map(x => x && x.id);
      if (!ids.every(validId) || new Set(ids).size !== ids.length) throw new Error('`values.id` must be unique option ids');
      if (!ids.includes(v.default)) throw new Error('`default` must name an id in `values`');
      return { id: v.id, type: 'choice', default: v.default, values: values.map(x => ({ id: x.id, label: x.label || {} })), label, help };
    }
    throw new Error('`type` must be bool, choice or range');
  }

  function parseOverlays(list, options) {
    if (list === undefined) return [];
    if (!Array.isArray(list) || list.length > MAX_OVERLAYS) throw new Error(`\`overlays\` must be an array of at most ${MAX_OVERLAYS} entries`);
    return list.map((o, i) => {
      const w = o && o.when;
      if (!w || typeof w !== 'object') throw new Error(`\`overlays[${i + 1}]\`: \`when\` is required`);
      const opt = options.find(x => x.id === w.opt);
      if (!opt) throw new Error(`\`overlays[${i + 1}]\`: \`when.opt\` names unknown option ${w.opt}`);
      return { when: { opt: w.opt, eq: w.eq, gte: w.gte, lte: w.lte }, ...parseLayer(o) };
    });
  }

  /** A theme file, checked. `id`/`name` may come from the host (built-in files carry no name). */
  function parseTheme(v, { id, name, source = 'import', requireFormat = true } = {}) {
    if (!v || typeof v !== 'object') throw new Error('not a theme file');
    if (requireFormat && v.format !== FORMAT) throw new Error(`not a theme file: \`format\` must be "${FORMAT}"`);
    const n = String(v.name || name || '').trim();
    if (!n || n.length > MAX_NAME) throw new Error(`\`name\` must be 1 to ${MAX_NAME} characters`);
    if (v.base !== 'dark' && v.base !== 'light') throw new Error('`base` must be "dark" or "light"');
    const requires = v.requires === undefined ? 1 : v.requires;
    if (!Number.isInteger(requires) || requires < 0) throw new Error('`requires` must be a nonnegative integer');
    const layer = parseLayer(v);
    let options = [];
    let overlays = [];
    if (requires <= REQUIREMENTS_LEVEL) {
      if (v.options !== undefined) {
        if (!Array.isArray(v.options) || v.options.length > MAX_OPTIONS) throw new Error(`\`options\` must be an array of at most ${MAX_OPTIONS} entries`);
        options = v.options.map((o, i) => { try { return parseOption(o || {}); } catch (e) { throw new Error(`\`options[${i + 1}]\`: ${e.message}`); } });
        if (new Set(options.map(o => o.id)).size !== options.length) throw new Error('`options.id` has duplicates');
      }
      overlays = parseOverlays(v.overlays, options);
    }
    return { id: id || v.id || slug(n), name: n, base: v.base, provenance: v.provenance || '', order: v.order ?? 999,
             colors: layer.colors, radii: layer.radii, options, overlays, source, raw: v };
  }

  // ------------------------------------------------------------------ resolving

  function optionValues(theme, saved = {}) {
    const values = {};
    for (const o of theme.options) {
      const s = saved[o.id];
      if (o.type === 'range') values[o.id] = typeof s === 'number' && isFinite(s) ? Math.min(o.max, Math.max(o.min, s)) : o.default;
      else if (o.type === 'bool') values[o.id] = typeof s === 'boolean' ? s : o.default;
      else values[o.id] = o.values.some(x => x.id === s) ? s : o.default;
    }
    // A bool option's child only counts while its parent is on
    for (const o of theme.options) if (o.parent && values[o.parent] === false) values[o.id] = undefined;
    return values;
  }

  function matches(when, values) {
    const v = values[when.opt];
    if (v === undefined) return false;
    if (when.eq !== undefined) return v === when.eq;
    if (when.gte !== undefined && !(v >= when.gte)) return false;
    if (when.lte !== undefined && !(v <= when.lte)) return false;
    return true;
  }

  /** The theme's tokens (hex strings by SolidCraft name), radii, and its reserved opacity / blur. */
  function resolve(theme, saved = {}) {
    const tokens = { ...BASE[theme.base], ...theme.colors };
    const radii = { ...DEFAULT_RADII, ...theme.radii };
    const values = optionValues(theme, saved);
    for (const o of theme.overlays) {
      if (matches(o.when, values)) { Object.assign(tokens, o.colors); Object.assign(radii, o.radii); }
    }
    // `surface_brightness`: the surfaces scaled by a percentage (SolidCraft's Tokens::apply_surface_brightness)
    for (const o of theme.options) {
      if (o.effect !== 'surface_brightness' || typeof values[o.id] !== 'number' || values[o.id] === 100) continue;
      const f = values[o.id] / 100;
      for (const k of ['panel', 'panel_header', 'toolbar', 'field', 'control_fill', 'dialog_bg', 'dialog_body', 'dialog_footer', 'app_bar', 'viewport_top', 'viewport_bottom']) {
        const c = parseColor(tokens[k]);
        if (!c) continue;
        const ch = c.slice(0, 3).map(x => Math.max(0, Math.min(255, Math.round(f > 1 ? x + (255 - x) * (f - 1) : x * f))));
        tokens[k] = '#' + ch.map(x => x.toString(16).padStart(2, '0')).join('');
      }
    }
    return { tokens, radii, values, opacity: values.opacity ?? 100, blur: values.blur ?? 0 };
  }

  // ------------------------------------------------------------------ tokens → CSS

  function cssVars(theme, resolved) {
    const t = {};
    for (const [k, v] of Object.entries(resolved.tokens)) t[k] = parseColor(v);
    const dark = theme.base === 'dark';
    const panel = t.panel;
    const a = Math.max(0.4, Math.min(1, resolved.opacity / 100));
    const text = t.text;
    const muted = readable(t.text_dim, panel, 4.5);
    const v = {
      '--app-bar': css(alpha(t.app_bar, Math.min(1, a + 0.05))),
      '--app-bar-text': css(t.app_bar_text),
      '--app-bar-muted': css(readable(mix(t.app_bar_text, t.app_bar, 0.35), t.app_bar, 4.5)),
      '--app-bar-hover': css(alpha(t.app_bar_text, 0.1)),
      '--app-bar-active': css(t.app_bar_tab_active),
      '--app-bar-sep': css(alpha(t.app_bar_separator, 0.45)),
      '--canvas-top': css(t.viewport_top),
      '--canvas-bottom': css(t.viewport_bottom),
      '--surface': css(alpha(panel, a)),
      '--surface-solid': css(panel),
      '--surface-2': css(alpha(t.panel_header, a)),
      '--surface-raised': css(alpha(t.dialog_bg, Math.min(1, a + 0.08))),
      '--surface-footer': css(t.dialog_footer),
      '--field': css(t.field),
      '--control': css(t.control_fill),
      '--control-border': css(readable(t.control_border, t.field, 3)),  // WCAG 1.4.11: control edges 3:1
      '--border': css(t.border),
      '--border-soft': css(alpha(t.border, 0.6)),
      '--text': css(readable(text, panel, 4.5)),
      '--text-muted': css(muted),
      '--text-faint': css(readable(mix(muted, panel, 0.3), panel, 4.5)),
      '--decor': css(mix(muted, panel, 0.35)),  // dots and rules only, never text
      '--accent': css(t.accent),
      '--accent-text': css(readable(t.accent, panel, 4.5)),
      '--accent-soft': css(t.accent_soft),
      '--on-accent': css(t.on_accent),
      // Filled buttons: the accent darkened (or lightened) until its label reaches 4.5:1
      '--accent-fill': css(readable(t.accent, t.on_accent, 4.5)),
      '--hover': css(alpha(t.hover, 0.9)),
      '--selected': css(t.selected_bg),
      '--selected-ink': css(readable(t.selected_ink, t.selected_bg, 4.5)),
      '--focus': css(alpha(t.accent, 0.35)),
      '--focus-ring': css(readable(t.accent, panel, 3)),
      '--danger': css(readable(t.error, panel, 4.5)),
      '--danger-solid': css(t.error),
      '--danger-soft': css(mix(panel, t.error, dark ? 0.2 : 0.1)),
      '--warning': css(readable(t.warning, panel, 3)),
      '--warning-soft': css(mix(panel, t.warning, dark ? 0.2 : 0.14)),
      '--success': css(readable(t.pref_ok, panel, 4.5)),
      '--success-soft': css(mix(panel, t.pref_ok, dark ? 0.2 : 0.12)),
      '--chip': css(t.chip),
      '--tooltip': css(t.nav_tip),
      '--tooltip-ink': css(t.nav_tip_ink),
      '--agent-ok': css(t.agent_ok),
      '--agent-busy': css(t.agent_busy),
      '--icon': css(t.icon),
      '--scrim': dark ? 'rgb(0 0 0 / 0.55)' : 'rgb(15 23 42 / 0.35)',
      '--shadow-color': dark ? '0 0 0' : '15 23 42',
      '--surface-blur': `${resolved.blur}px`,
      '--radius-sm': `${resolved.radii.radius_sm}px`,
      '--radius-md': `${resolved.radii.radius_md}px`,
      '--radius-lg': `${resolved.radii.radius_lg}px`,
      '--radius-xl': `${resolved.radii.radius_xl}px`,
      '--radius-control': `${resolved.radii.control_radius}px`,
      // The graph: link types, reach hops, dimmed links
      '--graph-shared': css(t.accent),
      '--graph-synergy': css(t.form_accent),
      '--graph-related': css(t.text_dim),
      '--graph-depends': css(t.warning),
      '--graph-subproject': css(t.axis_z),
      '--graph-hop1': css(t.accent),
      '--graph-hop2': css(t.agent_ok),
      '--graph-hop3': css(t.form_accent),
      '--graph-dim': css(alpha(t.text, 0.06)),
    };
    return v;
  }

  // ------------------------------------------------------------------ the theme registry

  const SYSTEM = { id: 'system', name: 'System', base: 'dark', colors: {}, radii: {}, options: [], overlays: [], source: 'builtin', order: -10 };
  const DARK = { id: 'dark', name: 'SolidCraft Dark', base: 'dark', colors: {}, radii: {}, options: [], overlays: [], source: 'builtin', order: -9 };
  const LIGHT = { id: 'light', name: 'SolidCraft Light', base: 'light', colors: {}, radii: {}, options: [], overlays: [], source: 'builtin', order: -8 };

  const Theme = {
    FORMAT,
    themes: new Map([[SYSTEM.id, SYSTEM], [DARK.id, DARK], [LIGHT.id, LIGHT]]),
    current: null,
    resolved: null,
    vars: null,
    choice: { id: 'system', options: {} },
    media: window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null,

    parse: parseTheme,
    resolve,
    parseColor,

    async init() {
      try { Object.assign(this.choice, JSON.parse(localStorage.getItem(STORE) || '{}')); } catch (_) { /* default */ }
      this.loadCustom();
      this.apply(this.choice.id, this.choice.options, { save: false });  // custom/builtin colour at once, no flash
      if (this.media) this.media.addEventListener('change', () => { if (this.choice.id === 'system') this.apply('system', {}, { save: false }); });
      try {
        const list = await fetch('themes/index.json').then(r => r.json());
        await Promise.all(list.map(async entry => {
          try {
            const raw = await fetch('themes/' + entry.file).then(r => r.json());
            this.add(parseTheme(raw, { id: entry.id, name: entry.name, source: 'builtin', requireFormat: false }));
          } catch (e) { console.warn('Theme', entry.file, 'is not valid:', e.message); }
        }));
      } catch (e) { console.warn('Could not load the theme list', e); }
      if (this.themes.has(this.choice.id) && this.current && this.current.id !== this.choice.id) this.apply(this.choice.id, this.choice.options, { save: false });
      window.dispatchEvent(new CustomEvent('themelistchange'));
    },

    add(theme) { this.themes.set(theme.id, theme); },

    list() { return [...this.themes.values()].sort((a, b) => (a.order - b.order) || a.name.localeCompare(b.name)); },

    /** The theme `id` resolves to ("system" follows the OS between Dark and Light). */
    effective(id) {
      if (id === 'system') return this.media && !this.media.matches ? LIGHT : DARK;
      return this.themes.get(id) || DARK;
    },

    apply(id, options = {}, { save = true, preview = false } = {}) {
      const theme = this.effective(id);
      const resolved = resolve(theme, options);
      const vars = cssVars(theme, resolved);
      const root = document.documentElement;
      for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v);
      root.dataset.themeBase = theme.base;
      root.dataset.translucent = resolved.opacity < 100 ? 'true' : 'false';
      root.style.colorScheme = theme.base;
      this.current = theme;
      this.resolved = resolved;
      this.vars = vars;
      if (!preview) {
        this.choice = { id, options: { ...options } };
        if (save) localStorage.setItem(STORE, JSON.stringify(this.choice));
      }
      window.dispatchEvent(new CustomEvent('themechange', { detail: { theme, resolved, vars, preview } }));
    },

    /** Back to the saved choice after a preview. */
    restore() { this.apply(this.choice.id, this.choice.options, { save: false }); },

    /** A CSS variable's current value (for the graph, which draws with plain colours). */
    color(name) { return (this.vars && this.vars[name]) || getComputedStyle(document.documentElement).getPropertyValue(name).trim(); },

    // -------------------------------------------------- imported themes (kept in this browser, like SolidCraft's prefs)

    loadCustom() {
      let list = [];
      try { list = JSON.parse(localStorage.getItem(STORE_CUSTOM) || '[]'); } catch (_) { list = []; }
      for (const raw of list.slice(0, MAX_CUSTOM)) {
        try { this.add(parseTheme(raw, { source: 'import' })); } catch (e) { console.warn('Imported theme dropped:', e.message); }
      }
    },

    saveCustom() {
      const raws = this.list().filter(t => t.source === 'import').map(t => t.raw);
      localStorage.setItem(STORE_CUSTOM, JSON.stringify(raws.slice(0, MAX_CUSTOM)));
    },

    /** Import a theme file's text; returns the theme. Throws with a message naming what is wrong. */
    importText(text) {
      if (text.length > MAX_BYTES) throw new Error(`a theme file is at most ${MAX_BYTES / 1024} KiB`);
      let raw;
      try { raw = JSON.parse(text); } catch (e) { throw new Error('not a theme file: ' + e.message); }
      const theme = parseTheme(raw, { source: 'import' });
      if (this.themes.has(theme.id) && this.themes.get(theme.id).source !== 'import') theme.id += '-imported';
      if (this.list().filter(t => t.source === 'import').length >= MAX_CUSTOM && !this.themes.has(theme.id)) {
        throw new Error(`at most ${MAX_CUSTOM} imported themes; remove one first`);
      }
      this.add(theme);
      this.saveCustom();
      window.dispatchEvent(new CustomEvent('themelistchange'));
      return theme;
    },

    remove(id) {
      const t = this.themes.get(id);
      if (!t || t.source !== 'import') return;
      this.themes.delete(id);
      this.saveCustom();
      if (this.choice.id === id) this.apply('system', {});
      window.dispatchEvent(new CustomEvent('themelistchange'));
    },

    /** The current theme as a theme file (its overrides, options and overlays). */
    exportCurrent() {
      const t = this.effective(this.choice.id);
      const out = { format: FORMAT, name: t.id === 'system' ? 'System' : t.name, base: t.base, colors: { ...t.colors } };
      if (Object.keys(t.radii).length) out.radii = { ...t.radii };
      if (t.raw && t.raw.options) out.options = t.raw.options;
      if (t.raw && t.raw.overlays) out.overlays = t.raw.overlays;
      if (t.provenance) out.provenance = t.provenance;
      return out;
    },

    /** Swatches for a picker: background, bar, accent, text. */
    swatch(theme) {
      const tk = { ...BASE[theme.base], ...theme.colors };
      return [tk.panel, tk.app_bar, tk.accent, tk.text];
    },
  };

  window.Theme = Theme;
})();
