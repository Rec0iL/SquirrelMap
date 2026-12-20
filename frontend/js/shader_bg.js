/**
 * shader_bg.js - Background shaders from appearance plugins (SolidCraft's `shaders@0.2` contract), drawn with
 * WebGPU behind the 3D graph.
 *
 * A plugin's WGSL defines `fn background(px: ScPixel) -> vec4<f32>` and gets from the host:
 *   px.uv (0..1, top-left origin), px.position (device pixels),
 *   sc.time (s), sc.scale (device pixel ratio), sc.size (device pixels), sc.settings (its up to four sliders),
 *   sc.forward (the camera's forward direction, z up), sc.mouse (xy in 0..1, z = 1 while over the canvas),
 *   samplers sc_clamp / sc_repeat, and one sRGB-decoded, mipmapped texture_2d<f32> per manifest texture.
 * Its result is linear colour, written to an sRGB view. Without WebGPU (or when the shader fails) the first texture
 * is shown as a still picture instead.
 */
(function () {
  const PRELUDE_HEAD = `
struct ScUniforms { time: f32, scale: f32, size: vec2<f32>, settings: vec4<f32>, forward: vec4<f32>, mouse: vec4<f32> };
struct ScPixel { uv: vec2<f32>, position: vec2<f32> };
@group(0) @binding(0) var<uniform> sc: ScUniforms;
@group(0) @binding(1) var sc_clamp: sampler;
@group(0) @binding(2) var sc_repeat: sampler;
`;
  const ENTRY = `
@vertex fn sc_vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
  let p = vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4<f32>(p * 2.0 - 1.0, 0.0, 1.0);
}
@fragment fn sc_fs(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
  var px: ScPixel;
  px.position = pos.xy;
  px.uv = pos.xy / max(sc.size, vec2<f32>(1.0));
  return background(px);
}
`;
  const MIP_SHADER = `
@group(0) @binding(0) var s: sampler;
@group(0) @binding(1) var t: texture_2d<f32>;
struct V { @builtin(position) p: vec4<f32>, @location(0) uv: vec2<f32> };
@vertex fn vs(@builtin(vertex_index) i: u32) -> V {
  let q = vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u));
  var o: V; o.p = vec4<f32>(q * 2.0 - 1.0, 0.0, 1.0); o.uv = vec2<f32>(q.x, 1.0 - q.y); return o;
}
@fragment fn fs(v: V) -> @location(0) vec4<f32> { return textureSample(t, s, v.uv); }
`;

  class ShaderBackground {
    constructor(canvas, fallback) {
      this.canvas = canvas;
      this.fallback = fallback;  // an element that shows the still picture
      this.running = false;
      this.settings = [1, 1, 1, 1];
      this.forward = [0.7, -0.7, -0.2];
      this.mouse = [0.5, 0.5, 0];
      this.fpsCap = 30;
      this.animate = true;
      this.onerror = null;
      this.t0 = performance.now();
      this.frame = this.frame.bind(this);
      document.addEventListener('visibilitychange', () => { if (!document.hidden && this.running) this.kick(); });
      window.addEventListener('resize', () => this.kick());
      window.addEventListener('pointermove', (e) => { this.mouse = [e.clientX / innerWidth, e.clientY / innerHeight, 1]; });
    }

    static supported() { return !!navigator.gpu; }

    /** Shows `shader` of `plugin` (its manifest from /api/plugins). Resolves to null or an error message. */
    async load(plugin, shader, values) {
      this.stop();
      const ticket = this.ticket = (this.ticket || 0) + 1;
      const stale = () => ticket !== this.ticket;  // another load or stop() came in meanwhile
      this.plugin = plugin;
      this.shader = shader;
      this.setSettings(values);
      const base = plugin.base_url;
      const firstTexture = (shader.textures || [])[0];
      this.showStill(firstTexture ? base + firstTexture.file : null);
      if (!ShaderBackground.supported()) return 'WebGPU is not available here, so a still picture is shown.';
      let scoped = false;
      try {
        if (!this.device) {
          const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'low-power' });
          if (!adapter) return 'No WebGPU adapter, so a still picture is shown.';
          this.device = await adapter.requestDevice();
          this.device.lost.then(() => {
            // Everything made on the old device is gone with it; the next load starts over
            this.device = null; this.mipPipeline = null; this.samplers = null; this.pipeline = null; this.running = false;
          });
          this.context = this.canvas.getContext('webgpu');
          this.format = navigator.gpu.getPreferredCanvasFormat();
          this.srgb = this.format + '-srgb';
          this.context.configure({ device: this.device, format: this.format, viewFormats: [this.srgb], alphaMode: 'opaque' });
          this.samplers = [
            this.device.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' }),
            this.device.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', addressModeU: 'repeat', addressModeV: 'repeat' }),
          ];
        }
        const dev = this.device;
        const [source, textures] = await Promise.all([
          fetch(base + shader.source).then(r => { if (!r.ok) throw new Error(`${shader.source}: HTTP ${r.status}`); return r.text(); }),
          Promise.all((shader.textures || []).map(t => this.loadTexture(base + t.file))),
        ]);
        if (stale()) return null;
        const decl = (shader.textures || []).map((t, i) => `@group(0) @binding(${3 + i}) var ${t.name}: texture_2d<f32>;`).join('\n');
        const code = PRELUDE_HEAD + decl + '\n' + source + '\n' + ENTRY;
        dev.pushErrorScope('validation');
        scoped = true;
        const module = dev.createShaderModule({ code });
        const info = await module.getCompilationInfo();
        const errors = info.messages.filter(m => m.type === 'error');
        if (errors.length) {
          scoped = false;
          await dev.popErrorScope();
          const prelude = (PRELUDE_HEAD + decl).split('\n').length;
          return 'The shader does not compile: ' + errors.slice(0, 3).map(m => `line ${m.lineNum - prelude}: ${m.message}`).join('; ');
        }
        this.uniform = dev.createBuffer({ size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
        this.pipeline = await dev.createRenderPipelineAsync({
          layout: 'auto',
          vertex: { module, entryPoint: 'sc_vs' },
          fragment: { module, entryPoint: 'sc_fs', targets: [{ format: this.srgb }] },
          primitive: { topology: 'triangle-list' },
        });
        this.bindGroup = dev.createBindGroup({
          layout: this.pipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: this.uniform } },
            // 'auto' layouts drop bindings the shader never uses; keep only those it declares
            ...this.usedBindings(source, textures),
          ],
        });
        scoped = false;
        const err = await dev.popErrorScope();
        if (err) return 'The shader cannot run: ' + err.message;
      } catch (e) {
        if (scoped && this.device) await this.device.popErrorScope().catch(() => null);
        this.pipeline = null;
        return 'The shader cannot run: ' + (e.message || e);
      }
      if (stale()) { this.pipeline = null; return null; }
      this.animate = shader.animated !== false && this.animate;
      this.canvas.hidden = false;
      if (this.fallback) this.fallback.hidden = true;
      this.running = true;
      this.t0 = performance.now();
      this.kick();
      return null;
    }

    usedBindings(source, textures) {
      const out = [];
      if (/\bsc_clamp\b/.test(source)) out.push({ binding: 1, resource: this.samplers[0] });
      if (/\bsc_repeat\b/.test(source)) out.push({ binding: 2, resource: this.samplers[1] });
      (this.shader.textures || []).forEach((t, i) => {
        if (new RegExp('\\b' + t.name + '\\b').test(source)) out.push({ binding: 3 + i, resource: textures[i].createView() });
      });
      return out;
    }

    async loadTexture(url) {
      const blob = await fetch(url).then(r => { if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`); return r.blob(); });
      const bmp = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
      const dev = this.device;
      const levels = Math.floor(Math.log2(Math.max(bmp.width, bmp.height))) + 1;
      const tex = dev.createTexture({
        size: [bmp.width, bmp.height], format: 'rgba8unorm-srgb', mipLevelCount: levels,
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
      });
      dev.queue.copyExternalImageToTexture({ source: bmp }, { texture: tex }, [bmp.width, bmp.height]);
      this.makeMips(tex, levels);
      return tex;
    }

    makeMips(tex, levels) {
      const dev = this.device;
      if (!this.mipPipeline) {
        const module = dev.createShaderModule({ code: MIP_SHADER });
        this.mipPipeline = dev.createRenderPipeline({
          layout: 'auto', vertex: { module, entryPoint: 'vs' },
          fragment: { module, entryPoint: 'fs', targets: [{ format: 'rgba8unorm-srgb' }] },
        });
      }
      const enc = dev.createCommandEncoder();
      for (let l = 1; l < levels; l++) {
        const bg = dev.createBindGroup({
          layout: this.mipPipeline.getBindGroupLayout(0),
          entries: [{ binding: 0, resource: this.samplers[0] },
                    { binding: 1, resource: tex.createView({ baseMipLevel: l - 1, mipLevelCount: 1 }) }],
        });
        const pass = enc.beginRenderPass({ colorAttachments: [{ view: tex.createView({ baseMipLevel: l, mipLevelCount: 1 }), loadOp: 'clear', storeOp: 'store' }] });
        pass.setPipeline(this.mipPipeline);
        pass.setBindGroup(0, bg);
        pass.draw(3);
        pass.end();
      }
      dev.queue.submit([enc.finish()]);
    }

    showStill(url) {
      this.canvas.hidden = true;
      if (!this.fallback) return;
      this.fallback.hidden = !url;
      this.fallback.style.backgroundImage = url ? `url(${JSON.stringify(url)})` : '';
      this.stillImage = null;
      if (url) { this.stillImage = new Image(); this.stillImage.src = url; }
    }

    setSettings(values) {
      const defs = (this.shader && this.shader.settings) || [];
      this.settings = [0, 1, 2, 3].map(i => {
        const d = defs[i];
        if (!d) return 1;
        const v = values && typeof values[d.id] === 'number' ? values[d.id] : d.default;
        return Math.min(d.max ?? v, Math.max(d.min ?? v, v));
      });
      this.kick();
    }

    /** The graph camera's forward direction (three.js, y up), given as SolidCraft's z-up direction. */
    setForward(x, y, z) {
      this.forward = [x, -z, y];
      this.moved = true;  // drawn on the next display frame, past the fps cap, so the parallax keeps up with the graph
      this.kick();
    }

    setAnimate(on) { this.animate = on && (!this.shader || this.shader.animated !== false); this.kick(); }

    kick() {
      if (!this.running || this.raf) return;
      this.raf = requestAnimationFrame(this.frame);
    }

    frame(now) {
      this.raf = null;
      if (!this.running || !this.pipeline || !this.device || document.hidden) return;
      if (this.animate && !this.moved && this.last && now - this.last < 1000 / this.fpsCap - 2) { this.raf = requestAnimationFrame(this.frame); return; }
      this.last = now;
      this.moved = false;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(1, Math.round(this.canvas.clientWidth * dpr));
      const h = Math.max(1, Math.round(this.canvas.clientHeight * dpr));
      if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
      const t = this.animate ? (now - this.t0) / 1000 : 0;
      this.device.queue.writeBuffer(this.uniform, 0, new Float32Array([t, dpr, w, h, ...this.settings, ...this.forward, 0, ...this.mouse, 0]));
      const enc = this.device.createCommandEncoder();
      const pass = enc.beginRenderPass({ colorAttachments: [{
        view: this.context.getCurrentTexture().createView({ format: this.srgb }), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1],
      }] });
      pass.setPipeline(this.pipeline);
      pass.setBindGroup(0, this.bindGroup);
      pass.draw(3);
      pass.end();
      this.device.queue.submit([enc.finish()]);
      if (this.animate) this.raf = requestAnimationFrame(this.frame);
    }

    /** Draws the current background onto a 2D canvas context (for "Save picture"). False if there is none. */
    drawInto(ctx, w, h) {
      if (this.running && this.pipeline) {
        this.raf = null;
        this.frame(performance.now() + 1000);  // render now: a WebGPU canvas can be read only in the task that drew it
        ctx.drawImage(this.canvas, 0, 0, w, h);
        return true;
      }
      return false;
    }

    stop() {
      this.ticket = (this.ticket || 0) + 1;
      this.running = false;
      if (this.raf) cancelAnimationFrame(this.raf);
      this.raf = null;
      this.pipeline = null;
      this.canvas.hidden = true;
      if (this.fallback) { this.fallback.hidden = true; this.fallback.style.backgroundImage = ''; }
    }
  }

  window.ShaderBackground = ShaderBackground;
})();
