import { LitElement, html, css, nothing } from 'lit';
import { boundLamps, actionFor, mergeEffects, viewStatus, sheetModel, hotspotStyle, rgbCss, flightMs, KELVIN } from './logic.js';
import { createViewer as engineViewer } from '../../engine/src/viewer.js';

const name = (entity, b) => b?.params?.name ?? entity.split('.')[1].replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * <madori-view> props:
 *   config   {glb, quality?, bindings:{entity:{effect}}, scenes:[{name, entity}], views?, stub?,
 *            poster? (image url, shown blurred until the first frame), exterior? (engine options, see viewer.js), intro? (false: no street flight), exterior.attribution? (text shown while the exterior is on screen: open data must credit its source)}
 *   registry createRegistry(...) result
 *   createViewer  viewer factory; defaults to the real engine (stub-viewer.js is a stand-in for unit tests)
 * Fires `madori-ready` ({detail: viewer}) once the scene is up.
 */
export class MadoriView extends LitElement {
  static properties = {
    config: { attribute: false }, registry: { attribute: false }, createViewer: { attribute: false },
    _viewer: { state: true }, _error: { state: true }, _fx: { state: true }, _revealed: { state: true }, _ext: { state: true }, _progress: { state: true }, _k: { state: true }, _h: { state: true },
    _open: { state: true }, _view: { state: true }, _toast: { state: true }, _busy: { state: true },
  };

  constructor() { super(); this._fx = {}; this._busy = new Set(); this._timers = {}; this._k = 3000; this._h = 30; }

  connectedCallback() { super.connectedCallback(); this.updateComplete.then(() => this._start()); }
  disconnectedCallback() { super.disconnectedCallback(); this._stop(); }

  async _start() {
    this._stop();
    this._error = this._viewer = undefined; this._revealed = false; this._progress = 0;
    try {
      const make = this.createViewer ?? engineViewer;
      const viewer = await make({ canvas: this.renderRoot.querySelector('canvas'), glbUrl: this.config.glb, quality: this.config.quality, exterior: this.config.exterior, stub: this.config.stub, onProgress: (p) => (this._progress = p) });
      viewer.onContextLost?.((e) => { this._error = e; });
      this._offRender = viewer.onRender(() => this._follow());
      this._offReg = this.registry.subscribe((effects) => {
        for (const [entity, fx] of Object.entries(effects)) {
          for (const l of viewer.lamps) if (l.entity === entity) viewer.setLight(l.id, fx);
        }
        this._fx = mergeEffects(this._fx, effects);
      });
      Object.assign((viewer.views ??= {}), this.config.views);
      this._viewer = viewer;
      this._view = this._rooms(viewer)[0];
      this.dispatchEvent(new CustomEvent('madori-ready', { detail: viewer }));
      viewer.exteriorReady?.then((ok) => { if (this._viewer === viewer) this._ext = ok; });
      // the room is drawn already; with an exterior the poster waits for it (8 s at most), then the camera starts in the street
      const intro = this.config.exterior && this.config.intro !== false;
      if (intro) await Promise.race([viewer.exteriorReady, new Promise((r) => setTimeout(r, 8000))]);
      this._revealed = true;
      if (intro && this._viewer === viewer) viewer.intro();
    } catch (e) { this._error = e; }
  }

  // the engine's `default` view is the first named one: show rooms only
  _rooms(viewer) {
    const names = Object.keys(viewer?.views ?? {});
    return names.length > 1 ? names.filter((n) => n !== 'default') : names;
  }

  _stop() { this._offReg?.(); this._offRender?.(); this._viewer?.dispose(); this._viewer = undefined; }

  updated() { if (this._viewer) this._follow(); } // new hotspots start at the right place, not (0, 0)

  _follow() {
    for (const el of this.renderRoot.querySelectorAll('.hs')) {
      const lamp = this._viewer.lamps.find((l) => l.id === el.dataset.id);
      const s = hotspotStyle(this._viewer.project(lamp.position), 22);
      el.style.transform = `translate(${s.x}px,${s.y}px)`;
      el.hidden = !s.visible || !this._revealed || !!this._viewer.flying;
    }
  }

  get _lamps() { return this._viewer ? boundLamps(this._viewer.lamps, this.config.bindings) : []; }

  _tap(e) {
    if (e.target !== e.currentTarget || Math.hypot(e.clientX - this._down?.[0], e.clientY - this._down?.[1]) > 6) return; // a drag orbits, it does not tap
    const r = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top, id = this._viewer?.pick(x, y);
    if (id) this._openLamp(id);
    else if (this._viewer?.roomAt) this._fly(this._viewer.roomAt(x, y)); // a tap on a room zooms to it, off the rooms back to the overview
  }

  _openLamp(id) { this._k = 3000; this._h = 30; this._open = this._viewer.lamps.find((l) => l.id === id); this.updateComplete.then(() => this.renderRoot.querySelector('.sheet')?.focus({ preventScroll: true })); }
  _close() { const id = this._open?.id; this._open = undefined; this.updateComplete.then(() => this.renderRoot.querySelector(`.hs[data-id="${id}"]`)?.focus()); }

  async _act(entity, ...args) {
    try { await this.registry.act(entity, ...args); }
    catch (e) { this._say(`Could not reach ${name(entity)}. ${e.message ?? ''}`); }
  }
  _say(msg) { this._toast = msg; clearTimeout(this._tt); this._tt = setTimeout(() => (this._toast = undefined), 4000); }

  // sliders fire many events: debounce to the last value after 120 ms
  _slide(kind, entity, value) {
    const t = this._timers; clearTimeout(t[kind]);
    t[kind] = setTimeout(() => this._act(entity, ...actionFor(kind, value)), 120);
  }

  async _scene(s) {
    this._busy = new Set(this._busy).add(s.entity);
    await this._act(s.entity, 'turn_on');
    const next = new Set(this._busy); next.delete(s.entity); this._busy = next;
  }

  _fly(key) { this.go(key, flightMs(reduced())); }
  /** Fly to a named view (a room); ms 0 jumps. */
  go(key, ms = 0) {
    if (!this._viewer?.views[key]) return;
    this._view = key;
    this._viewer.flyTo(this._viewer.views[key], ms);
  }

  render() {
    const { status, message } = viewStatus({ viewer: this._viewer, error: this._error, lamps: this._lamps });
    const scenes = this.config?.scenes ?? [];
    const views = this._rooms(this._viewer);
    return html`
      <canvas @pointerdown=${(e) => (this._down = [e.clientX, e.clientY])} @pointerup=${this._tap}></canvas>
      ${this.config?.poster && status !== 'error' ? html`<img class="poster" ?data-gone=${this._revealed} src=${this.config.poster} alt="" aria-hidden="true">` : nothing}
      ${status === 'loading' ? html`<div class="state" role="status"><div class="spin"></div>Loading your home${this._progress > 0 && this._progress < 1 ? ` ${Math.round(this._progress * 100)}%` : '…'}</div>` : nothing}
      ${status === 'error' ? html`<div class="state" role="alert"><b>Couldn't start the 3D view</b><span>${message}</span><button class="pill" @click=${() => this._start()}>Try again</button></div>` : nothing}
      ${status === 'empty' ? html`<div class="state" role="status"><b>No lights are connected yet</b><span>Add a binding for each lamp in the card configuration.</span></div>` : nothing}
      ${this._lamps.map((l) => {
        const fx = this._fx[l.entity];
        return html`<button class="hs" data-id=${l.id} data-on=${fx?.on ? 1 : 0} style="--c:${rgbCss(fx?.rgb)}"
          aria-label="${name(l.entity, this.config.bindings[l.entity])}, ${fx?.on ? 'on' : fx ? 'off' : 'unavailable'}" aria-haspopup="dialog"
          @click=${() => this._openLamp(l.id)}><i></i></button>`;
      })}
      ${views.length > 1 ? html`<nav class="glass rooms" aria-label="Rooms">${views.map((v) => html`
        <button class="pill" aria-pressed=${v === this._view} @click=${() => this._fly(v)}>${v}</button>`)}</nav>` : nothing}
      ${scenes.length ? html`<div class="glass scenes" role="group" aria-label="Scenes">${scenes.map((s) => html`
        <button class="pill" ?disabled=${this._busy.has(s.entity)} @click=${() => this._scene(s)}>${s.name}</button>`)}</div>` : nothing}
      ${this._ext && this.config.exterior?.attribution ? html`<small class="attr">${this.config.exterior.attribution}</small>` : nothing}
      ${this._open ? this._sheet() : nothing}
      ${this._toast ? html`<div class="toast glass" role="status">${this._toast}</div>` : nothing}`;
  }

  _sheet() {
    const e = this._open.entity, fx = this._fx[e], m = sheetModel(fx);
    return html`
      <div class="scrim" @click=${this._close}></div>
      <section class="glass sheet" role="dialog" aria-label=${name(e, this.config.bindings[e])} tabindex="-1"
        @keydown=${(ev) => ev.key === 'Escape' && this._close()}>
        <header>
          <h2>${name(e, this.config.bindings[e])}</h2>
          <button class="pill" role="switch" aria-checked=${m.on} @click=${() => this._act(e, ...actionFor(m.on ? 'off' : 'on'))}>${m.on ? 'On' : 'Off'}</button>
          <button class="x" aria-label="Close" @click=${this._close}>×</button>
        </header>
        ${fx ? html`
        <label><span>Brightness <output>${m.brightness}%</output></span><input class="strip level" type="range" min="1" max="100" .value=${String(m.brightness || 50)} ?disabled=${!m.on}
          @input=${(ev) => this._slide('brightness', e, ev.target.value)}></label>
        <label><span>Colour temperature <output>${this._k} K</output></span><input class="strip kelvin" type="range" min=${KELVIN.min} max=${KELVIN.max} step="50" .value=${String(this._k)} ?disabled=${!m.on}
          aria-valuetext="${this._k} kelvin" @input=${(ev) => { this._k = +ev.target.value; this._slide('kelvin', e, this._k); }}></label>
        <label><span>Colour <i class="dot" style="background:hsl(${this._h} 100% 50%)"></i></span><input class="strip hue" type="range" min="0" max="360" .value=${String(this._h)} ?disabled=${!m.on}
          @input=${(ev) => { this._h = +ev.target.value; this._slide('hue', e, this._h); }}></label>` : html`<p class="muted">This light is unavailable right now.</p>`}
      </section>`;
  }

  static styles = css`
    :host { display: block; position: relative; overflow: hidden; min-height: 320px; height: 100%; background: #0b0d12; color: #f5f5f7;
      font: 15px/1.4 system-ui, -apple-system, sans-serif; letter-spacing: 0; touch-action: manipulation; }
    canvas { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
    .glass { background: rgba(28,30,38,.55); backdrop-filter: blur(24px) saturate(180%); -webkit-backdrop-filter: blur(24px) saturate(180%);
      border: 1px solid rgba(255,255,255,.1); border-top-color: rgba(255,255,255,.22); box-shadow: 0 12px 40px rgba(0,0,0,.45); }
    @media (prefers-reduced-transparency: reduce), (prefers-contrast: more) { .glass { background: #1c1e26; backdrop-filter: none; -webkit-backdrop-filter: none; border-color: #fff6; } }
    button { font: inherit; color: inherit; cursor: pointer; -webkit-tap-highlight-color: transparent; }
    :focus-visible { outline: 2px solid #8ab4ff; outline-offset: 2px; }
    .pill { min-height: 44px; padding: 0 18px; border-radius: 999px; border: 0; background: rgba(255,255,255,.08); transition: transform 100ms ease-out, background 150ms; }
    .pill:active { transform: scale(.96); background: rgba(255,255,255,.18); }
    .pill[aria-pressed=true], .pill[aria-checked=true] { background: #f5f5f7; color: #111; }
    .pill:disabled { opacity: .5; cursor: progress; }
    .rooms, .scenes { position: absolute; display: flex; gap: 6px; padding: 6px; border-radius: 999px; max-width: calc(100% - 32px); overflow-x: auto; scrollbar-width: none; }
    .rooms { top: 16px; left: 16px; } .scenes { bottom: 16px; left: 50%; transform: translateX(-50%); }
    .hs { position: absolute; left: 0; top: 0; width: 44px; height: 44px; border: 0; padding: 0; background: none; will-change: transform; }
    .hs[hidden] { display: none; }
    .hs i { display: block; margin: 12px; width: 20px; height: 20px; border-radius: 50%; border: 2px solid rgba(255,255,255,.7); background: rgba(20,22,28,.6);
      backdrop-filter: blur(8px); transition: transform 150ms, background 200ms, box-shadow 200ms; }
    .hs[data-on="1"] i { background: var(--c); border-color: #fff; box-shadow: 0 0 18px var(--c); }
    .hs:hover i, .hs:focus-visible i { transform: scale(1.25); } .hs:active i { transform: scale(.9); }
    .scrim { position: absolute; inset: 0; background: rgba(0,0,0,.25); animation: fade 200ms; }
    .sheet { position: absolute; left: 50%; bottom: 0; width: min(100%, 440px); transform: translateX(-50%); padding: 20px 20px 28px; border-radius: 28px 28px 0 0;
      display: grid; gap: 16px; animation: rise 320ms cubic-bezier(.2,.9,.3,1); outline: none; }
    .sheet header { display: flex; align-items: center; gap: 10px; } h2 { flex: 1; margin: 0; font-size: 20px; letter-spacing: -.02em; }
    .x { width: 44px; height: 44px; border: 0; border-radius: 50%; background: rgba(255,255,255,.08); font-size: 22px; }
    label { display: grid; gap: 8px; font-size: 13px; letter-spacing: .01em; color: #c7c9d1; }
    label span { display: flex; justify-content: space-between; align-items: center; } output { color: #f5f5f7; font-variant-numeric: tabular-nums; }
    .dot { width: 14px; height: 14px; border-radius: 50%; border: 1px solid #fff6; }
    /* the track is the scale: a gradient you can read without a label */
    .strip { -webkit-appearance: none; appearance: none; width: 100%; height: 28px; margin: 0; background: transparent; touch-action: pan-y; }
    .strip::-webkit-slider-runnable-track { height: 12px; border-radius: 6px; background: var(--g); box-shadow: inset 0 0 0 1px rgba(255,255,255,.12); }
    .strip::-moz-range-track { height: 12px; border-radius: 6px; background: var(--g); box-shadow: inset 0 0 0 1px rgba(255,255,255,.12); }
    .strip::-webkit-slider-thumb { -webkit-appearance: none; width: 28px; height: 28px; margin-top: -8px; border-radius: 50%; background: #fff; border: 0; box-shadow: 0 1px 6px rgba(0,0,0,.5); }
    .strip::-moz-range-thumb { width: 28px; height: 28px; border-radius: 50%; background: #fff; border: 0; box-shadow: 0 1px 6px rgba(0,0,0,.5); }
    .strip:disabled { opacity: .35; }
    .level { --g: linear-gradient(90deg, #3a3d48, #f5f5f7); }
    .kelvin { --g: linear-gradient(90deg, #ff8a2b, #ffc58a 30%, #fff1e0 55%, #d6e4ff 78%, #9dbcff); }
    .hue { --g: linear-gradient(90deg, hsl(0 100% 50%), hsl(60 100% 50%), hsl(120 100% 50%), hsl(180 100% 50%), hsl(240 100% 50%), hsl(300 100% 50%), hsl(360 100% 50%)); }
    .attr { position: absolute; right: 12px; bottom: 4px; max-width: 40%; font-size: 10px; line-height: 1.3; text-align: right; color: rgba(255,255,255,.55); pointer-events: none; }
    .poster { position: absolute; inset: -4%; width: 108%; height: 108%; object-fit: cover; filter: blur(18px) saturate(1.1); transition: opacity 500ms ease; }
    .poster[data-gone] { opacity: 0; pointer-events: none; }
    .state { position: absolute; inset: 0; display: grid; place-content: center; justify-items: center; gap: 10px; text-align: center; padding: 24px; color: #c7c9d1; }
    .state b { color: #f5f5f7; font-size: 17px; }
    .spin { width: 22px; height: 22px; border-radius: 50%; border: 2px solid #fff3; border-top-color: #fff; animation: spin 900ms linear infinite; }
    .toast { position: absolute; top: 76px; left: 50%; transform: translateX(-50%); padding: 10px 16px; border-radius: 16px; max-width: calc(100% - 32px); }
    .muted { margin: 0; color: #c7c9d1; }
    @keyframes rise { from { transform: translate(-50%, 40px); opacity: 0; } }
    @keyframes fade { from { opacity: 0; } } @keyframes spin { to { transform: rotate(1turn); } }
    @media (prefers-reduced-motion: reduce) {
      * { transition: none !important; }
      .poster { transition: none; }
      .sheet { animation: fade 150ms; } .spin { animation-duration: 3s; }
    }`;
}
customElements.define('madori-view', MadoriView);
