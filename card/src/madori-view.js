import { LitElement, html, css, nothing } from 'lit';
import './wheel.js';
import { boundLamps, actionFor, mergeEffects, viewStatus, hotspotStyle, rgbCss, flightMs, KELVIN, roomOf, groupModel, sceneCalls, strings, topRoom, within, crumbs, zonesOf, tapRoom, sceneTones, WHITES, THEMES, climate, samePath } from './logic.js';
import { kelvinToRgb, hsToRgb } from '../../sources/core.js';
import { sunPosition } from '../../exterior/sun.js';
import { createViewer as engineViewer } from '../../engine/src/viewer.js';

const name = (entity, b) => b?.params?.name ?? entity.split('.')[1].replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const minutesNow = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
const atMinutes = (m) => { const d = new Date(); d.setHours(0, m, 0, 0); return d; };
const hhmm = (m, lang) => new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit' }).format(atMinutes(m));
const ICON = {
  sun: html`<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4.2"/><path d="M12 2.5v2.6M12 18.9v2.6M2.5 12h2.6M18.9 12h2.6M5.3 5.3l1.8 1.8M16.9 16.9l1.8 1.8M5.3 18.7l1.8-1.8M16.9 7.1l1.8-1.8"/></svg>`,
  camera: html`<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="7" width="13" height="10" rx="2.5"/><path d="M16 11l5-3v8l-5-3z"/></svg>`,
  fan: html`<svg viewBox="0 0 24 24" aria-hidden="true"><ellipse cx="12" cy="8" rx="5" ry="6"/><path d="M12 14v3M8 21h8l-1-4H9z"/></svg>`,
  back: html`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14.5 5.5L8 12l6.5 6.5"/></svg>`,
  turn: html`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19.5 9A8 8 0 0 0 5 7.5M5 3.5v4h4M4.5 15A8 8 0 0 0 19 16.5M19 20.5v-4h-4"/></svg>`,
  zoomIn: html`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>`,
  zoomOut: html`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14"/></svg>`,
  motion: html`<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="2.4"/><path d="M7.4 7.4a6.5 6.5 0 0 0 0 9.2M16.6 7.4a6.5 6.5 0 0 1 0 9.2"/></svg>`,
  leak: html`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.5s6 6.4 6 10.6a6 6 0 0 1-12 0C6 9.9 12 3.5 12 3.5z"/></svg>`,
  temperature: html`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14.5 13.6V6a2.5 2.5 0 0 0-5 0v7.6a4.5 4.5 0 1 0 5 0z"/></svg>`,
  remote: html`<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7.5" y="3" width="9" height="18" rx="3"/><circle cx="12" cy="8.5" r="1.6"/></svg>`,
  reading: html`<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/></svg>`,
  ask: html`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5.5h14a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5h-7L7 20v-3.5H5A1.5 1.5 0 0 1 3.5 15V7A1.5 1.5 0 0 1 5 5.5z"/></svg>`,
};

/**
 * <madori-view> props:
 *   config   {glb, quality?, lang?, bindings:{entity:{effect, params}}, scenes:[{name, entity} | {name, lights: {entity: false | turn_on params}}], views?, stub?,
 *            poster? (image url, shown blurred until the first frame), exterior? (engine options, see viewer.js), intro? (true: the street flight first),
 *            exterior.attribution? (text shown while the exterior is on screen: open data must credit its source), place? (true: a tap moves the flat on
 *            the block and shows the `offset` to copy)}
 *            A camera is a binding {effect: camera, params: {at: [x, y, z], look: [x, y], fov, range}}, a sensor {effect: presence | label,
 *            params: {at, icon?: motion | leak | temperature | remote | reading, range?}}; bindings with params.of: <it> are read in its sheet.
 *   registry createRegistry(...) result
 *   assetUrl (path) => url of a Home Assistant path (camera stills); defaults to the path itself
 *   ask       (text) => Promise<answer>, when the host has an assistant; absent, no bubble
 *   moreInfo  (entity) => void, when a host can show an entity's own page (the Home Assistant card); absent, no button
 *   createViewer  viewer factory; defaults to the real engine (stub-viewer.js is a stand-in for unit tests)
 * Rooms are the main unit: a tap on a room selects it and its sheet drives all its lights; a lamp dot drives that lamp; an empty tap, Escape or a
 * swipe down goes back to the overview, where one dock holds the time of day, all off and the scenes. The hierarchy is home -> rooms -> zones ->
 * devices (a rect with `in` in the yaml is a zone): the sheet shows the path and the zones and lights below. A horizontal swipe on the 3D, the
 * turn button or the arrow keys go to the next of four viewpoint stops (ADR 9). Fires `madori-ready` ({detail: viewer}).
 */
export class MadoriView extends LitElement {
  static properties = {
    config: { attribute: false }, registry: { attribute: false }, createViewer: { attribute: false }, assetUrl: { attribute: false }, moreInfo: { attribute: false },
    _viewer: { state: true }, _error: { state: true }, _fx: { state: true }, _revealed: { state: true }, _ext: { state: true }, _progress: { state: true },
    _sel: { state: true }, _toast: { state: true }, _busy: { state: true }, _k: { state: true }, _min: { state: true }, _live: { state: true },
    _online: { state: true }, _cam: { state: true }, _pin: { state: true }, _chat: { state: true },
  };

  constructor() { super(); this._fx = {}; this._busy = new Set(); this._timers = {}; this._k = 3000; this._live = true; this._min = minutesNow(); this._online = true; }

  connectedCallback() {
    super.connectedCallback();
    this.updateComplete.then(() => this._start());
    this._ro = new ResizeObserver(() => { cancelAnimationFrame(this._rf); this._rf = requestAnimationFrame(() => this._frame(0)); });
    this._ro.observe(this);
    this._clock = setInterval(() => { if (this._live) this._min = minutesNow(); }, 60000);
    this._keys ??= (e) => { // a keyboard: the arrows turn, + and - zoom, Escape goes back up (a dialog answers its own Escape)
      const on = e.composedPath()[0], act = { ArrowLeft: () => this.turn(-1), ArrowRight: () => this.turn(1), '+': () => this.zoom(1.25), '=': () => this.zoom(1.25), '-': () => this.zoom(0.8), Escape: () => this._sel && !on.closest?.('[role=dialog]') && this._back() }[e.key];
      if (act && on?.tagName !== 'INPUT' && !e.ctrlKey && !e.metaKey && !e.altKey) act();
    };
    this.addEventListener('keydown', this._keys);
    // a second finger anywhere (on a dot or a label too) makes it a pinch, never a swipe
    this.shadowRoot.addEventListener('pointerdown', (this._second ??= (e) => { if (!e.isPrimary) this._multi = true; }), true);
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) this.shadowRoot.addEventListener(type, (this._onDot ??= (e) => this._finger(e)), true);
  }
  disconnectedCallback() { super.disconnectedCallback(); this._stop(); this._ro?.disconnect(); clearInterval(this._clock); this.removeEventListener('keydown', this._keys); }

  get _t() { return strings(this.config?.lang ?? navigator.language); }

  async _start() {
    this._stop();
    this._error = this._viewer = undefined; this._revealed = false; this._progress = 0;
    try {
      const make = this.createViewer ?? engineViewer;
      const viewer = await make({ canvas: this.renderRoot.querySelector('canvas'), glbUrl: this.config.glb, quality: this.config.quality, exterior: this.config.exterior, stub: this.config.stub, onProgress: (p) => (this._progress = p) });
      viewer.onContextLost?.((e) => { this._error = e; });
      this._offRender = viewer.onRender(() => this._follow());
      const areas = Object.fromEntries(this._devices.filter((d) => d.kind === 'camera' || d.icon === 'motion').map((d) => [d.entity, viewer.addArea?.({ at: d.at, range: d.range, look: d.look, fov: d.fov, rgb: d.kind === 'camera' ? [0.55, 0.75, 1] : [1, 0.7, 0.3] })]));
      this._fans = Object.fromEntries(this._devices.filter((d) => d.kind === 'fan').map((d) => [d.entity, viewer.addFan?.({ at: d.at, height: d.height, face: d.face })]));
      this._offReg = this.registry.subscribe((effects) => {
        for (const [entity, fx] of Object.entries(effects)) {
          for (const l of viewer.lamps) if (l.entity === entity) viewer.setLight(l.id, fx);
          areas[entity]?.set(!!fx.present);
        }
        this._fx = mergeEffects(this._fx, effects);
      });
      this._offStatus = this.registry.onStatus?.((s) => (this._online = s !== 'offline'));
      Object.assign((viewer.views ??= {}), this.config.views);
      this._viewer = viewer;
      this._gradient = this._dayGradient();
      const fixed = this.config.exterior?.time && new Date(this.config.exterior.time); // a fixed sun (links, tests): the clock shows it
      if (fixed) { this._live = false; this._min = fixed.getHours() * 60 + fixed.getMinutes(); }
      await this.updateComplete;
      this._frame(0); // before madori-ready: a page's own ?view= or ?cam= comes after
      this.dispatchEvent(new CustomEvent('madori-ready', { detail: viewer }));
      viewer.exteriorReady?.then((ok) => { if (this._viewer === viewer) this._ext = ok; });
      // the street flight is opt-in: the home is the point. With it, the poster waits for the exterior (8 s at most).
      const intro = this.config.exterior && this.config.intro === true;
      if (intro) await Promise.race([viewer.exteriorReady, new Promise((r) => setTimeout(r, 8000))]);
      this._revealed = true;
      if (intro && this._viewer === viewer) await viewer.intro();
    } catch (e) { this._error = e; }
  }

  _stop() { this._offReg?.(); this._offRender?.(); this._offStatus?.(); for (const f of Object.values(this._fans ?? {})) f?.dispose(); this._fans = {}; this._viewer?.dispose(); this._viewer = undefined; }

  updated() {
    if (!this._viewer) return;
    this._follow();
    for (const [entity, fan] of Object.entries(this._fans ?? {})) fan?.set(this._fx[entity], { animate: this._sel?.device === entity && !reduced() }); // it moves while its sheet is open
  } // new hotspots start at the right place, not (0, 0)

  // ---- what is on the plan
  get _lamps() { return this._viewer ? boundLamps(this._viewer.lamps, this.config.bindings) : []; }
  get _rooms() { return this._viewer?.rooms ?? []; }
  get _devices() {
    return Object.entries(this.config?.bindings ?? {}).filter(([, b]) => b.params?.at && (['camera', 'presence', 'fan'].includes(b.effect) || (b.effect === 'label' && !b.params.of)))
      .map(([entity, b]) => ({ entity, kind: ['presence', 'label'].includes(b.effect) ? 'sensor' : b.effect, icon: b.params.icon ?? b.params.measure ?? (b.effect === 'presence' ? 'motion' : 'reading'), at: b.params.at, look: b.params.look, fov: b.params.fov ?? (b.effect === 'camera' ? 90 : 360), range: b.params.range ?? 300, height: b.params.height, face: b.params.face }));
  }
  _roomOf(pos) { return roomOf(pos, this._rooms); }
  /** Lamps the selection drives: one lamp, or every bound lamp of the room. */
  get _selLamps() {
    const s = this._sel;
    if (s?.lamp) return this._lamps.filter((l) => l.id === s.lamp);
    if (s?.room) return this._lamps.filter((l) => within(this._roomOf(l.position), s.room, this._rooms));
    return [];
  }
  /** Fixtures of an area with no Home Assistant entity (not controllable yet). */
  _unbound(area) { return (this._viewer?.lamps ?? []).filter((l) => !this.config.bindings[l.entity] && within(this._roomOf(l.position), area, this._rooms)).length; }
  _top(name) { return topRoom(name, this._rooms); }
  /** The room labels on the plan: the rooms in the overview, the zones of the selected room. */
  get _labels() {
    const s = this._sel?.room;
    return s ? zonesOf(this._top(s), this._rooms) : this._rooms.filter((r) => !r.parent).map((r) => r.name);
  }
  _centre(name) {
    const rs = this._rooms.filter((r) => r.name === name || r.parent === name).map((r) => r.rect);
    const x0 = Math.min(...rs.map((q) => q[0])), y0 = Math.min(...rs.map((q) => q[1])), x1 = Math.max(...rs.map((q) => q[0] + q[2])), y1 = Math.max(...rs.map((q) => q[1] + q[3]));
    return [(x0 + x1) / 2, (y0 + y1) / 2, 90];
  }

  _follow() {
    const v = this._viewer;
    if (!v) return; // the engine draws while it starts
    const at = new Map([...v.lamps.map((l) => ['l:' + l.id, l.position]), ...this._devices.map((d) => ['d:' + d.entity, [d.at[0], d.at[1], d.at[2] ?? 120]]),
      ...this._labels.map((n) => ['r:' + n, this._centre(n)])]);
    for (const el of this.renderRoot.querySelectorAll('.hs')) {
      const p = v.project(at.get(el.dataset.key)), sensor = el.classList.contains('sensor'); // sensors sit on walls and under sinks: shown through, fainter
      const s = hotspotStyle(sensor ? { ...p, visible: p.inside ?? p.visible } : p, 22);
      if (sensor) el.toggleAttribute('data-behind', !p.visible);
      el.style.transform = `translate(${s.x}px,${s.y}px)`;
      el.hidden = !s.visible || !this._revealed || !!v.flying;
    }
  }

  // ---- selection and camera
  /** The part of the screen the dock or the sheet covers, kept clear when framing. */
  _insets() {
    const p = this.renderRoot.querySelector('.sheet, .dock'), w = this.clientWidth, i = { top: 16, right: 16, bottom: 16, left: 16 };
    if (!p || !w) return i; // layout boxes, not the on-screen ones: the sheet may still be sliding in
    // a panel across the bottom keeps the bottom clear, one docked to the side (a computer, a tablet or a phone on its side) the right
    if (p.offsetLeft > w * 0.4) i.right = w - p.offsetLeft + 12; else i.bottom = this.clientHeight - p.offsetTop + 12;
    return i;
  }
  _frame(ms) {
    const v = this._viewer;
    if (!v?.focus || v.flying) return;
    const room = this._sel?.room ?? (this._sel?.lamp ? this._roomOf(v.lamps.find((l) => l.id === this._sel.lamp).position) : this._sel?.device ? this._roomOf(this._devices.find((d) => d.entity === this._sel.device).at) : null);
    v.highlight(room); v.highlight(null, { hover: true });
    const fan = this._sel?.device && this._devices.find((d) => d.entity === this._sel.device && d.kind === 'fan');
    return v.focus(fan ? [fan.at[0] - 70, fan.at[1] - 70, 140, 140] : room, { insets: this._insets(), ms }); // a fan is looked at closely
  }
  /** To the next viewpoint stop (d = 1 or -1): the overview, or the selected room, seen a quarter turn further round. */
  turn(d) {
    if (!this._viewer?.turn || this._viewer.flying) return;
    this._viewer.turn(d);
    this._frame(flightMs(reduced(), 700));
  }
  async _select(sel) {
    this._sel = sel; this._pin = []; this._cam = sel?.device ? 'loading' : undefined;
    await this.updateComplete;
    this._frame(flightMs(reduced()));
    const sheet = this.renderRoot.querySelector('.sheet');
    if (sel) { sheet.scrollTop = 0; sheet.focus({ preventScroll: true }); }
  }
  _back() { const from = this._sel; this._select(null).then(() => from?.lamp && this.renderRoot.querySelector(`.hs[data-key="l:${from.lamp}"]`)?.focus()); }

  _press(e) { // a press tints the room under the finger at once: the zones read as touchable. Two fingers at once are neither a tap nor a swipe.
    const p = (this._ptrs ??= new Map());
    if (!p.size) this._multi = !e.isPrimary; // the first finger may be on a dot, where the canvas never hears it
    p.set(e.pointerId, [e.clientX, e.clientY]);
    if (p.size > 1) this._multi = true;
    if (p.size === 2 && this._viewer) this._pinch = { at: this._spread(), zoom: this._viewer.zoom ?? 1 };
    this._hover(e);
  }
  /** A finger that lands on a dot or a label counts for a pinch too (the canvas never hears it); its tap stays the dot's own. */
  _finger(e) {
    if (e.pointerType !== 'touch' || !e.target.closest?.('.hs')) return;
    const p = (this._ptrs ??= new Map());
    if (e.type === 'pointerdown') {
      p.set(e.pointerId, [e.clientX, e.clientY]);
      if (p.size === 2 && this._viewer) this._pinch = { at: this._spread(), zoom: this._viewer.zoom ?? 1 };
    } else if (e.type === 'pointermove') {
      if (this._pinch && p.has(e.pointerId)) { p.set(e.pointerId, [e.clientX, e.clientY]); this.zoom(this._spread() / this._pinch.at, this._pinch.zoom); }
    } else { p.delete(e.pointerId); if (p.size < 2) this._pinch = null; }
  }
  _spread() { const [a, b] = [...this._ptrs.values()]; return Math.hypot(a[0] - b[0], a[1] - b[1]) || 1; }
  /** Zoom a little in or out (k > 1 is closer), from the buttons, a pinch or the wheel; the camera stays where the view put it (ADR 8). */
  zoom(k, from = this._viewer?.zoom ?? 1) {
    const v = this._viewer;
    if (!v || v.zoom == null || v.flying) return;
    v.zoom = from * k;
    this._frame(0);
  }
  _move(e) {
    if (this._pinch && this._ptrs?.has(e.pointerId)) { this._ptrs.set(e.pointerId, [e.clientX, e.clientY]); return this.zoom(this._spread() / this._pinch.at, this._pinch.zoom); }
    this._hover(e);
  }
  _hover(e) { // the room under the pointer, softly tinted (a mouse hovering, or a press); one look-up per frame
    if (e.type === 'pointermove' && (e.pointerType !== 'mouse' || e.buttons)) return;
    const r = e.currentTarget.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    cancelAnimationFrame(this._hf);
    this._hf = requestAnimationFrame(() => {
      const v = this._viewer, hit = v?.roomAt?.(x, y), name = hit && hit !== 'Overview' ? tapRoom(hit, this._sel?.room, this._rooms) : null;
      if (v && name !== this._hovered) { this._hovered = name; v.highlight(name === this._sel?.room ? null : name, { hover: true }); }
    });
  }
  _tap(e) {
    const down = this._ptrs?.get(e.pointerId), dx = e.clientX - down?.[0], dy = e.clientY - down?.[1];
    this._ptrs?.delete(e.pointerId);
    if (this._ptrs?.size < 2) this._pinch = null;
    cancelAnimationFrame(this._hf); this._hovered = undefined; this._viewer?.highlight?.(null, { hover: true });
    if (e.target !== e.currentTarget || !down || this._multi) return;
    if (Math.abs(dx) > 50 && Math.abs(dx) > 1.5 * Math.abs(dy)) return this.turn(dx < 0 ? 1 : -1); // a horizontal swipe: the next stop (ADR 9)
    if (Math.hypot(dx, dy) > 6) return; // any other drag is not a tap, and moves nothing: the camera is not free (ADR 8)
    const r = e.currentTarget.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, v = this._viewer;
    if (!v) return;
    if (this.config.place && v.placeAt) { const o = v.placeAt(x, y); if (o) this._say(`${this._t.place}\n"offset": [${o.join(', ')}]`, 60000); return; }
    const id = v.pick(x, y);
    if (id && this._lamps.some((l) => l.id === id)) return this._select({ lamp: id });
    const room = v.roomAt?.(x, y);
    this._select(room && room !== 'Overview' ? { room: tapRoom(room, this._sel?.room, this._rooms) } : null);
  }

  /** Fly to a named view: a room (selected, with its sheet), 'Overview', or one of the yaml's views. ms 0 jumps. */
  go(key, ms = 0) {
    const v = this._viewer;
    if (!v || !key) return;
    if (this._rooms.some((r) => r.name === key)) { this._sel = { room: key }; this.updateComplete.then(() => this._frame(ms)); } else if (key === 'Overview') { this._sel = null; this.updateComplete.then(() => this._frame(ms)); } else if (v.views[key]) v.flyTo(v.views[key], ms);
  }

  // ---- actions: the 3D answers at once (optimistic), Home Assistant is told after 120 ms of quiet; a failed call comes back as the old state
  _say(msg, ms = 4000) { this._toast = msg; clearTimeout(this._tt); this._tt = setTimeout(() => (this._toast = undefined), ms); }
  async _send(calls) {
    const res = await Promise.allSettled(calls.map(async ([e, ...a]) => this.registry.act(e, ...a)));
    const bad = res.filter((r) => r.status === 'rejected').length;
    if (bad) this._say(this._t.noReply(bad));
  }
  _preview(lamps, patch) {
    const fx = { ...this._fx };
    for (const l of lamps) { fx[l.entity] = { ...fx[l.entity], ...patch }; this._viewer.setLight(l.id, fx[l.entity]); }
    this._fx = fx;
  }
  _set(kind, value, group = this._selLamps, key = '') {
    const lamps = group.filter((l) => this._fx[l.entity]?.available !== false);
    if (kind === 'on' || kind === 'off') {
      this._preview(lamps, kind === 'on' ? { on: true, intensity: 1 } : { on: false, intensity: 0 });
      return this._send(lamps.map((l) => [l.entity, ...actionFor(kind)]));
    }
    this._preview(lamps, { on: true, ...(kind === 'brightness' ? { intensity: value / 100 } : { rgb: kind === 'kelvin' ? kelvinToRgb(value) : hsToRgb([value, 100]) }) });
    const t = this._timers, k = kind + key; clearTimeout(t[k]);
    t[k] = setTimeout(() => this._send(lamps.map((l) => [l.entity, ...actionFor(kind, value)])), kind === 'hue' ? 0 : 120);
  }
  _extra(entity, kind, value) { // a switch, a select or a number that belongs to a device (params.of)
    const before = this._fx[entity];
    this._fx = { ...this._fx, [entity]: { ...before, ...(kind === 'on' || kind === 'off' ? { on: kind === 'on' } : { value: String(value) }) } };
    return this._send([[entity, ...(kind === 'on' || kind === 'off' ? actionFor(kind) : actionFor(kind, value))]]);
  }
  _preset(entity, preset) { this._fx = { ...this._fx, [entity]: { ...this._fx[entity], preset, on: true } }; return this._send([[entity, ...actionFor('preset', preset)]]); }

  /** Everything of a fan beyond on/off and speed: its modes, then the bindings that name it (params.of): switches, choices, readings. */
  _fanExtras(entity, fx) {
    const t = this._t, b = this.config.bindings, mine = Object.entries(b).filter(([, x]) => x.params?.of === entity);
    const of = (effect) => mine.filter(([e, x]) => x.effect === effect && this._fx[e] && this._fx[e].available !== false);
    const word = (v) => t.values[v] ?? v;
    const toggles = of('tint'), choices = of('choice'), readings = of('label');
    return html`
      ${fx.presets ? html`<div class="chips" role="group" aria-label=${t.mode}>${fx.presets.map((p) => html`<button class="chip" aria-pressed=${fx.preset === p} @click=${() => this._preset(entity, p)}>${word(p)}</button>`)}</div>` : nothing}
      <div class="chips">${fx.oscillating == null ? nothing : html`<button class="chip" aria-pressed=${fx.oscillating} @click=${() => this._fan(entity, 'oscillate', !fx.oscillating)}>${t.oscillate}</button>`}
        ${toggles.map(([e, x]) => html`<button class="chip" aria-pressed=${this._fx[e].on} @click=${() => this._extra(e, this._fx[e].on ? 'off' : 'on')}>${name(e, x)}</button>`)}</div>
      ${choices.map(([e, x]) => html`<div class="choice"><span>${name(e, x)}</span><div class="chips" role="group" aria-label=${name(e, x)}>${this._fx[e].options.filter((o) => o === this._fx[e].value || !x.params.hide?.includes(o)).map((o) => html`<button class="chip" aria-pressed=${o === this._fx[e].value} @click=${() => this._extra(e, e.startsWith('number.') ? 'number' : 'select', o)}>${x.params.labels?.[o] ?? o}</button>`)}</div></div>`)}
      ${readings.length ? html`<div class="readings" role="group" aria-label=${t.air}>${readings.map(([e, x]) => html`<div><b>${word(this._fx[e].text)}</b><span>${name(e, x)}</span></div>`)}</div>` : nothing}`;
  }
  _bubble() {
    const t = this._t;
    return html`<section class="glass bubble" role="dialog" aria-label=${t.ask} @keydown=${(e) => e.key === 'Escape' && (this._chat = null)}>
      <div class="said" aria-live="polite">${this._chat.map((m) => html`<p data-me=${m.me ? '' : nothing} ?data-wait=${m.wait}>${m.text}</p>`)}</div>
      <form @submit=${(e) => this._say2(e)}><input name="q" autocomplete="off" enterkeyhint="send" aria-label=${t.ask} placeholder=${t.askHint}><button class="chip" type="submit">${t.send}</button></form>
    </section>`;
  }
  async _say2(e) {
    e.preventDefault();
    const field = e.target.elements.q, text = field.value.trim();
    if (!text) return;
    field.value = '';
    // the answer can take a while (Home Assistant still connecting, a slow agent): it shows at once that it is asked, then that it waits
    const wait = { wait: true, text: this._t.askWait };
    this._chat = [...this._chat, { me: true, text }, wait];
    const slow = setTimeout(() => { if (this._chat?.includes(wait)) this._chat = this._chat.map((m) => (m === wait ? { ...wait, text: this._t.askSlow } : m)); }, 8000);
    const reply = await this.ask(text).catch(() => null);
    clearTimeout(slow);
    if (this._chat) this._chat = [...this._chat.filter((m) => !m.wait), { text: reply || this._t.askFail }];
  }
  _air(where) {
    const t = this._t, c = climate(this.config.bindings, this._fx, where);
    const parts = [c.temperature && `${c.temperature.value} ${c.temperature.unit}`, c.humidity && `${c.humidity.value} ${c.humidity.unit}`, c.air && `${t.air_in} ${(t.values[c.air] ?? c.air).toLowerCase()}`].filter(Boolean);
    return parts.length ? html`<div class="climate">${parts.map((p) => html`<span>${p}</span>`)}</div>` : nothing;
  }
  _theme(theme, lamps) {
    this.renderRoot.querySelector('madori-wheel')?.reset();
    this._preview(lamps, { on: true, intensity: theme.brightness / 100 });
    lamps.forEach((l, i) => this._paint(l.entity, theme.hs[i % theme.hs.length], theme.brightness));
  }
  _paint(entity, hs, brightness) {
    this._fx = { ...this._fx, [entity]: { ...this._fx[entity], on: true, rgb: hsToRgb(hs) } };
    return this._send([[entity, 'turn_on', { hs_color: hs, ...(brightness ? { brightness_pct: brightness } : {}) }]]);
  }
  /** The lit lamps of the selection on the colour wheel (all of them when none is lit); a pin in hand is the one the brightness drives. */
  _wheel(lamps) {
    const up = [...new Map(lamps.map((l) => [l.entity, l])).values()].filter((l) => this._fx[l.entity] && this._fx[l.entity].available !== false), lit = up.filter((l) => this._fx[l.entity].on);
    const t = this._t, of = (ids) => lamps.filter((l) => ids.includes(l.entity));
    return html`<madori-wheel .labels=${{ wheel: t.wheel, colour: t.colour, hint: t.wheelHint, group: t.wheelGroup, split: t.wheelSplit }}
      .lamps=${(lit.length ? lit : up).map((l) => ({ id: l.entity, name: name(l.entity, this.config.bindings[l.entity]), rgb: this._fx[l.entity].rgb }))}
      @wheel-pick=${(e) => (this._pin = e.detail.ids)}
      @wheel-move=${(e) => { for (const l of of(e.detail.ids)) this._preview([l], { on: true, rgb: hsToRgb(e.detail.hs), intensity: this._fx[l.entity].intensity || 1 }); }}
      @wheel-set=${(e) => { for (const id of e.detail.ids) { this._preview(of([id]), { on: true, rgb: hsToRgb(e.detail.hs), intensity: this._fx[id].intensity || 1 }); this._paint(id, e.detail.hs); } }}></madori-wheel>`;
  }
  _white(w) { this._k = w.kelvin; this._set('kelvin', w.kelvin); this._set('brightness', w.brightness); }
  _fan(entity, kind, value) {
    const before = this._fx[entity];
    this._fx = { ...this._fx, [entity]: { ...before, ...(kind === 'speed' ? { on: value > 0, speed: value } : kind === 'oscillate' ? { oscillating: value } : { on: kind === 'on', speed: kind === 'on' ? before?.speed || 40 : 0 }) } };
    clearTimeout(this._timers[entity]);
    this._timers[entity] = setTimeout(() => this._send([[entity, ...actionFor(kind, value)]]), kind === 'speed' ? 250 : 0);
  }
  async _scene(s, key) {
    this._busy = new Set(this._busy).add(key);
    await this._send(sceneCalls(s, this._lamps.map((l) => l.entity)));
    const next = new Set(this._busy); next.delete(key); this._busy = next;
  }

  // ---- time of day
  _dayGradient() { // the slider's track is the day itself: night, dawn, day, dusk at the right hours for this place
    const { lat, lon } = this.config.exterior ?? {};
    if (lat == null) return '';
    const stops = Array.from({ length: 25 }, (_, h) => {
      const el = sunPosition(atMinutes(h * 60), lat, lon).elevation;
      return `${el < -6 ? '#1d2440' : el < 0 ? '#5d5476' : el < 8 ? '#f2a86a' : '#a9cdf0'} ${(h / 24 * 100).toFixed(1)}%`;
    });
    return `linear-gradient(90deg, ${stops.join(', ')})`;
  }
  _time(m) {
    this._live = m == null; this._min = m ?? minutesNow();
    this._viewer?.setTime(this._live ? null : atMinutes(this._min));
  }

  render() {
    const t = this._t, { status, message } = viewStatus({ viewer: this._viewer, error: this._error, lamps: this._lamps });
    return html`
      <canvas @pointerdown=${this._press} @pointermove=${this._move} @pointerup=${this._tap} @pointercancel=${(e) => { this._ptrs?.delete(e.pointerId); this._pinch = null; }}
        @wheel=${(e) => { e.preventDefault(); this.zoom(Math.exp(-Math.max(-60, Math.min(60, e.deltaY)) / 300)); }} @pointerleave=${() => { this._hovered = undefined; this._viewer?.highlight?.(null, { hover: true }); }}></canvas>
      ${this.config?.poster && status !== 'error' ? html`<img class="poster" ?data-gone=${this._revealed} src=${this.config.poster} alt="" aria-hidden="true">` : nothing}
      ${status === 'loading' ? html`<div class="state" role="status"><div class="spin"></div>${t.loading}${this._progress > 0 && this._progress < 1 ? ` ${Math.round(this._progress * 100)} %` : ''}</div>` : nothing}
      ${status === 'error' ? html`<div class="state" role="alert"><b>${t.startError}</b><span>${message}</span><button class="pill" @click=${() => this._start()}>${t.retry}</button></div>` : nothing}
      ${status === 'empty' ? html`<div class="state" role="status"><b>${t.empty}</b><span>${t.emptyHint}</span></div>` : nothing}
      ${status === 'ready' || status === 'empty' ? this._hotspots() : nothing}
      ${status === 'ready' && !this._online ? html`<div class="banner glass" role="status">${t.offline}</div>` : nothing}
      ${status === 'ready' ? html`<div class="tools">
        ${this.config.home ? html`<a class="tool glass" href=${samePath(this.config.home, '/')} aria-label=${t.homeLink} title=${t.homeLink}>${ICON.back}</a>` : nothing}
        ${this._viewer.turn ? html`<button class="tool turn glass" title=${t.turn} @click=${() => this.turn(1)}>${ICON.turn}<span>${t.turn}</span></button>` : nothing}
        ${this.ask ? html`<button class="tool glass" aria-label=${t.ask} title=${t.ask} aria-expanded=${!!this._chat} @click=${() => (this._chat = this._chat ? null : [])}>${ICON.ask}</button>` : nothing}
      </div>${this._viewer.zoom != null ? html`<div class="zoom glass" role="group" aria-label=${t.zoom}>
        <button class="tool" aria-label=${t.zoomIn} title=${t.zoomIn} @click=${() => this.zoom(1.25)}>${ICON.zoomIn}</button>
        <button class="tool" aria-label=${t.zoomOut} title=${t.zoomOut} @click=${() => this.zoom(0.8)}>${ICON.zoomOut}</button></div>` : nothing}` : nothing}
      ${this._chat ? this._bubble() : nothing}
      ${status === 'ready' ? (this._sel ? this._sheet() : this._dock()) : nothing}
      ${this._ext && this.config.exterior?.attribution ? html`<small class="attr">${this.config.exterior.attribution}</small>` : nothing}
      ${this._toast ? html`<div class="toast glass" role="status">${this._toast}</div>` : nothing}`;
  }

  /** What a sensor says, in words. */
  _reading(d, fx) {
    const t = this._t;
    if (!fx || fx.available === false) return t.unavailable;
    return fx.present == null ? (t.values[fx.text] ?? fx.text) : d.icon === 'leak' ? (fx.present ? t.leak : t.dry) : fx.present ? t.seen : t.clear;
  }

  _hotspots() {
    const b = this.config.bindings, sel = new Set(this._selLamps.map((l) => l.id));
    return html`${this._labels.map((n) => html`<button class="hs lbl" data-key="r:${n}" @click=${() => this._select({ room: n })}><span>${n}</span></button>`)}${this._lamps.map((l) => {
      const fx = this._fx[l.entity], state = fx?.available === false || !fx ? 'unavailable' : fx.on ? 'on' : 'off';
      return html`<button class="hs lamp" data-key="l:${l.id}" data-state=${state} ?data-sel=${sel.has(l.id)} ?data-pin=${this._pin?.includes(l.entity)} style="--c:${rgbCss(fx?.rgb)}"
        aria-label="${name(l.entity, b[l.entity])}, ${state === 'on' ? this._t.on : state === 'off' ? this._t.off : this._t.unavailable}" aria-haspopup="dialog" title=${name(l.entity, b[l.entity])}
        @click=${() => this._select({ lamp: l.id })}><i></i>${this._pin?.includes(l.entity) ? html`<em aria-hidden="true">${name(l.entity, b[l.entity])}</em>` : nothing}</button>`;
    })}${this._devices.map((d) => {
      const fx = this._fx[d.entity], n = name(d.entity, b[d.entity]);
      if (d.kind === 'fan') return html`<button class="hs cam fan" data-key="d:${d.entity}" ?data-on=${fx?.on} ?data-off=${!fx || fx.available === false} aria-label="${this._t.fan}, ${n}" aria-haspopup="dialog" @click=${() => this._select({ device: d.entity })}>${ICON.fan}</button>`;
      return d.kind === 'camera'
        ? html`<button class="hs cam" data-key="d:${d.entity}" ?data-off=${fx?.available === false} aria-label="${this._t.camera}, ${n}" aria-haspopup="dialog" @click=${() => this._select({ device: d.entity })}>${ICON.camera}</button>`
        : html`<button class="hs sensor" data-key="d:${d.entity}" data-icon=${d.icon} ?data-on=${fx?.present} ?data-off=${!fx || fx.available === false} aria-label="${n}, ${this._reading(d, fx)}" aria-haspopup="dialog" @click=${() => this._select({ device: d.entity })}><i>${ICON[d.icon] ?? ICON.reading}</i></button>`;
    })}`;
  }

  _dock() {
    const t = this._t, v = this._viewer, scenes = this.config.scenes ?? [];
    return html`<div class="dock glass" role="toolbar" aria-label="Home">
      ${v.sunOn ? html`<div class="time">
        <span class="ic">${ICON.sun}</span>
        <input class="strip day" type="range" min="0" max="1435" step="5" aria-label=${t.time} aria-valuetext=${hhmm(this._min, this.config.lang)} style="--g:${this._gradient}"
          .value=${String(this._min)} @input=${(e) => this._time(+e.target.value)}>
        <button class="clock" ?data-live=${this._live} aria-label=${t.now} title=${t.now} @click=${() => this._time(null)}>${hhmm(this._min, this.config.lang)}</button>
      </div>` : nothing}
      ${this._air()}
      ${this._cards()}
      <div class="scenes" role="group">
        <button class="pill" ?disabled=${this._busy.has('off')} @click=${() => this._scene({ off: true }, 'off')}>${t.allOff}</button>
        ${scenes.map((s, i) => html`<button class="pill" ?disabled=${this._busy.has(i)} @click=${() => this._scene(s, i)}>${this._tone(s)}${s.name}</button>`)}
      </div>
    </div>`;
  }

  _tone(scene) {
    const c = sceneTones(scene).map((x) => rgbCss(x.hue == null ? kelvinToRgb(x.kelvin) : hsToRgb([x.hue, 100])));
    return c.length ? html`<i class="tone" aria-hidden="true" style="background:linear-gradient(135deg, ${(c.length > 1 ? c : [c[0], c[0]]).join(', ')})"></i>` : nothing;
  }

  /** One card per room that has lamps: switch and brightness without opening anything; the card takes the colour of its light. */
  _cards() {
    const t = this._t;
    const cards = this._rooms.filter((r) => !r.parent).map((r) => ({ room: r.name, lamps: this._lamps.filter((l) => within(this._roomOf(l.position), r.name, this._rooms)) })).filter((c) => c.lamps.length);
    if (cards.length < 2) return nothing;
    return html`<div class="cards" role="group" aria-label=${t.rooms}>${cards.map(({ room, lamps }) => {
      const m = groupModel(lamps.map((l) => this._fx[l.entity]));
      const lit = lamps.map((l) => this._fx[l.entity]).filter((fx) => fx?.on).map((fx) => rgbCss(fx.rgb));
      return html`<div class="card" ?data-on=${m.on} style=${lit.length ? `--tint:linear-gradient(135deg, ${[...lit, lit[0]].join(', ')});--a:${0.2 + 0.4 * m.brightness / 100}` : ''}>
        <button class="name" @click=${() => this._select({ room })}><b>${room}</b><span>${!m.available ? t.unavailable : m.on ? `${m.brightness} %` : t.off}</span></button>
        <button class="switch small" role="switch" aria-checked=${m.on} aria-label=${room} ?disabled=${!m.available} @click=${() => this._set(m.on ? 'off' : 'on', undefined, lamps, room)}><i></i></button>
        <input class="strip level" type="range" min="1" max="100" aria-label="${t.brightness}, ${room}" ?disabled=${!m.available} .value=${String(m.brightness || 1)}
          @input=${(e) => this._set('brightness', +e.target.value, lamps, room)}>
      </div>`;
    })}</div>`;
  }

  _sheet() {
    const t = this._t, s = this._sel, b = this.config.bindings;
    let title, sub, body, group;
    let fan;
    if (s.device && b[s.device].effect === 'fan') {
      const fx = this._fx[s.device], live = fx && fx.available !== false;
      title = name(s.device, b[s.device]); sub = !live ? t.unavailable : fx.on ? `${fx.speed} %` : t.off;
      if (live) fan = fx;
      body = !live ? nothing : html`<label><span>${t.speed} <output>${fx.speed} %</output></span><input class="strip level" type="range" min="0" max="100" step="10" .value=${String(fx.speed)}
          @input=${(e) => this._fan(s.device, 'speed', +e.target.value)}></label>
        ${this._fanExtras(s.device, fx)}`;
    } else if (s.device && this._devices.find((d) => d.entity === s.device)?.kind === 'sensor') { // a sensor: what it says, then the readings that name it
      const d = this._devices.find((x) => x.entity === s.device), of = Object.entries(b).filter(([e, x]) => x.params?.of === s.device && this._fx[e]?.text != null && this._fx[e].available !== false);
      title = name(s.device, b[s.device]); sub = [this._roomOf(d.at), b[s.device].params.note].filter(Boolean).join(' · ');
      body = html`<div class="readings"><div><b>${this._reading(d, this._fx[s.device])}</b><span>${b[s.device].params.reads ?? (b[s.device].effect === 'presence' ? t.sensor : title)}</span></div>
        ${of.map(([e, x]) => html`<div><b>${t.values[this._fx[e].text] ?? this._fx[e].text}</b><span>${name(e, x)}</span></div>`)}</div>`;
    } else if (s.device) {
      const fx = this._fx[s.device], pic = fx?.picture, url = pic && (this.assetUrl ?? ((p) => p))(pic.replace('/api/camera_proxy/', '/api/camera_proxy_stream/'));
      title = name(s.device, b[s.device]); sub = pic?.includes('/api/camera_proxy/') ? t.live : t.still;
      body = fx?.available === false || !pic ? html`<p class="muted">${t.unavailable}</p>` : html`<div class="feed" data-state=${this._cam}>
        <img width="16" height="9" src=${url + (this._camTry ? `${url.includes('?') ? '&' : '?'}r=${this._camTry}` : '')} alt=${title} @load=${() => (this._cam = 'ok')} @error=${() => (this._cam = 'error')}>
        ${this._cam === 'loading' ? html`<div class="spin"></div>` : nothing}
        ${this._cam === 'error' ? html`<div class="err" role="alert"><span>${t.streamError}</span><button class="pill" @click=${() => { this._camTry = Date.now(); this._cam = 'loading'; }}>${t.retry}</button></div>` : nothing}
      </div>`;
    } else {
      const lamps = this._selLamps, m = (group = groupModel(lamps.map((l) => this._fx[l.entity]))), live = m.available > 0;
      const room = s.room ?? this._roomOf(lamps[0]?.position ?? [0, 0]), free = s.room ? this._unbound(s.room) : 0;
      title = s.room ?? name(lamps[0]?.entity ?? '', b[lamps[0]?.entity]);
      // the path from the home: Home > room (> zone) above a room; the room (and zone) above a lamp
      const path = s.lamp ? crumbs(room, this._rooms) : [this._t.home, ...crumbs(s.room, this._rooms).slice(0, -1)];
      sub = html`<nav class="crumbs" aria-label="${t.home}">${path.map((c, i) => html`<button class="up" @click=${() => this._select(!s.lamp && i === 0 ? null : { room: c })}>${i === 0 ? ICON.back : ''}${c}</button>`)}</nav>
        ${s.room ? html`<span>${[m.count ? t.lights(m.count, m.lit) : '', free ? t.fixtures(free) : ''].filter(Boolean).join(' · ')}</span>` : nothing}`;
      const below = s.room ? [...zonesOf(s.room, this._rooms).map((z) => html`<button class="chip" @click=${() => this._select({ room: z })}>${z}</button>`),
        ...(lamps.length > 1 ? lamps.map((l) => { const fx = this._fx[l.entity], label = name(l.entity, b[l.entity]); return html`<span class="chip lamp-chip" ?data-on=${fx?.on}>
          <button class="bulb" role="switch" aria-checked=${!!fx?.on} aria-label=${label} style="--c:${rgbCss(fx?.rgb)}" ?disabled=${!fx || fx.available === false} @click=${() => this._set(fx.on ? 'off' : 'on', undefined, [l], l.entity)}><i></i></button>
          <button class="lamp-name" @click=${() => this._select({ lamp: l.id })}>${label}</button></span>`; }) : [])] : [];
      const chips = html`${s.room ? this._air((p) => p && within(this._roomOf(p), s.room, this._rooms)) : nothing}${below.length ? html`<div class="chips">${below}</div>` : nothing}`;
      // a pin in hand on the wheel: the brightness is that lamp's, and says so
      const held = lamps.filter((l) => this._pin?.includes(l.entity)), dim = held.length && held.length < lamps.length ? held : lamps, dm = groupModel(dim.map((l) => this._fx[l.entity]));
      const whose = dim === lamps ? '' : ` · ${dim.length > 1 ? t.lights(dim.length, dm.lit) : name(dim[0].entity, b[dim[0].entity])}`;
      body = !m.count ? chips : !live ? html`${chips}<p class="muted">${t.unavailable}</p>` : html`${chips}
        ${this._wheel(lamps)}
        <label><span>${t.brightness}${whose} <output>${dm.brightness} %</output></span><input class="strip level" type="range" min="1" max="100" .value=${String(dm.brightness || 1)}
          @input=${(e) => this._set('brightness', +e.target.value, dim, whose)}></label>
        <div class="chips wrap" role="group" aria-label=${t.white}>${WHITES.map((w) => html`<button class="chip" @click=${() => this._white(w)}><i class="tone" style="background:${rgbCss(kelvinToRgb(w.kelvin))}"></i>${t.whites[w.id]}</button>`)}
          ${THEMES.map((th) => html`<button class="chip" @click=${() => this._theme(th, lamps)}><i class="tone" style="background:linear-gradient(135deg, ${th.hs.slice(0, 3).map((hs) => rgbCss(hsToRgb(hs))).join(', ')})"></i>${t.themes[th.id]}</button>`)}</div>`;
    }
    const m = fan ? { on: fan.on } : group, toggle = fan || group?.available > 0;
    const entity = s.device ?? (s.lamp ? this._selLamps[0]?.entity : null);
    return html`<section class="glass sheet" ?data-short=${!s.device || b[s.device].effect !== 'camera'} role="dialog" aria-label=${title} tabindex="-1" @keydown=${(e) => e.key === 'Escape' && this._back()}>
      <header @pointerdown=${this._grab} @pointermove=${this._drag} @pointerup=${this._drop} @pointercancel=${this._drop}>
        <i class="grabber" aria-hidden="true"></i>
        <div class="title"><h2>${title}</h2><div class="sub">${sub}</div></div>
        ${toggle ? html`<button class="switch" role="switch" aria-checked=${m.on} aria-label=${m.on ? t.on : t.off} @click=${() => (fan ? this._fan(s.device, m.on ? 'off' : 'on') : this._set(m.on ? 'off' : 'on'))}><i></i></button>` : nothing}
        <button class="x" aria-label=${t.close} @click=${this._back}>×</button>
      </header>
      ${body}
      ${this.moreInfo && entity ? html`<button class="pill" @click=${() => this.moreInfo(entity)}>${t.more}</button>` : nothing}
    </section>`;
  }

  // swipe the sheet down to close it: it follows the finger, a short flick or half a sheet dismisses
  _grab(e) { if (e.target.closest('button') || !this.renderRoot.querySelector('.grabber').offsetParent) return; // a side panel has no grabber
    this._g = { y: e.clientY, t: performance.now(), dy: 0 }; e.currentTarget.setPointerCapture(e.pointerId); }
  _drag(e) {
    if (!this._g) return;
    this._g.dy = Math.max(0, e.clientY - this._g.y);
    const s = this.renderRoot.querySelector('.sheet'); s.style.transition = 'none'; s.style.translate = `0 ${this._g.dy}px`;
  }
  _drop() {
    const g = this._g; this._g = null;
    if (!g) return;
    const s = this.renderRoot.querySelector('.sheet'); s.style.transition = ''; s.style.translate = '';
    if (g.dy > 90 || g.dy / (performance.now() - g.t) > 0.6) this._back();
  }

  static styles = css`
    :host { display: block; position: relative; overflow: hidden; outline: none; container-type: size; /* laid out by its own size: a page or a card in a dashboard */ min-height: 320px; height: 100%; background: #0b0d12; color: #f5f5f7;
      font: 15px/1.4 system-ui, -apple-system, sans-serif; letter-spacing: 0; touch-action: manipulation; -webkit-user-select: none; user-select: none; }
    canvas { position: absolute; inset: 0; width: 100%; height: 100%; display: block; touch-action: none; } /* no pan or pinch over the 3D */
    .glass { background: rgba(26,28,36,.62); backdrop-filter: blur(24px) saturate(180%); -webkit-backdrop-filter: blur(24px) saturate(180%);
      border: 1px solid rgba(255,255,255,.1); border-top-color: rgba(255,255,255,.22); box-shadow: 0 12px 40px rgba(0,0,0,.4); }
    @media (prefers-reduced-transparency: reduce), (prefers-contrast: more) { .glass { background: #1c1e26; backdrop-filter: none; -webkit-backdrop-filter: none; border-color: #fff6; } }
    button { font: inherit; color: inherit; cursor: pointer; -webkit-tap-highlight-color: transparent; touch-action: manipulation; }
    :focus-visible { outline: 2px solid #b6a0fb; outline-offset: 2px; }
    svg { width: 20px; height: 20px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
    .pill { min-height: 44px; padding: 0 16px; border-radius: 999px; border: 0; background: rgba(255,255,255,.1); white-space: nowrap; flex: none;
      transition: transform 100ms ease-out, background 150ms; }
    .pill:active { transform: scale(.96); background: rgba(255,255,255,.2); }
    @media (hover: hover) { .pill:hover, .x:hover { background: rgba(255,255,255,.16); } .lamp:hover i { transform: scale(1.25); } }
    .pill:disabled { opacity: .55; cursor: progress; }

    /* hotspots: a 44 px target around a small dot */
    .hs { position: absolute; left: 0; top: 0; width: 44px; height: 44px; border: 0; padding: 0; background: none; will-change: transform; display: grid; place-items: center; touch-action: none; } /* as the canvas: a pinch is ours, not the browser's */
    .hs[hidden] { display: none; }
    .lamp i { width: 14px; height: 14px; border-radius: 50%; border: 2px solid rgba(255,255,255,.75); background: rgba(20,22,28,.55); transition: transform 150ms, background 200ms, box-shadow 200ms; }
    .lamp[data-state=on] i { background: var(--c); border-color: #fff; box-shadow: 0 0 14px var(--c); }
    .lamp[data-state=unavailable] i { border-style: dashed; border-color: rgba(255,255,255,.45); background: none; }
    .lamp[data-sel] i { transform: scale(1.3); }
    .lamp:active i { transform: scale(.9); }
    .cam { color: #fff; } .cam svg { width: 26px; height: 26px; padding: 5px; border-radius: 50%; background: rgba(30,60,110,.75); box-shadow: 0 2px 10px rgba(0,0,0,.4); }
    .cam[data-off] svg { opacity: .5; }
    .lbl span { padding: 3px 8px; border-radius: 999px; background: rgba(20,22,28,.38); -webkit-backdrop-filter: blur(6px); backdrop-filter: blur(6px);
      font-size: 11px; line-height: 1.2; white-space: nowrap; color: #f5f5f7; box-shadow: 0 1px 3px rgba(0,0,0,.2); }
    .lbl:active span { background: rgba(255,255,255,.22); }
    .turn:active { transform: scale(.92); }
    /* sensors: smaller and quieter than the lamps, amber while one sees something, red for water */
    .sensor i { width: 22px; height: 22px; border-radius: 50%; display: grid; place-items: center; background: rgba(20,22,28,.6); color: #dfe1e8; transition: background 200ms; }
    .sensor[data-behind]:not([data-on]) i { opacity: .7; }
    .sensor svg { width: 13px; height: 13px; } .sensor[data-off] i { opacity: .5; }
    .sensor[data-on] i { background: #ffb45a; color: #15161c; animation: pulse 1.6s ease-out infinite; } .sensor[data-icon=leak][data-on] i { background: #ff453a; color: #fff; }
    .lamp[data-pin] { z-index: 1; } .lamp[data-pin] i { transform: scale(1.5); outline: 2px solid #fff; outline-offset: 3px; }
    .lamp em { position: absolute; left: 50%; bottom: 40px; transform: translateX(-50%); padding: 4px 10px; border-radius: 999px; background: #fff; color: #15161c; font: 600 12px/1.3 system-ui, -apple-system, sans-serif; white-space: nowrap; pointer-events: none; }

    /* the dock: the time of day, all off and the scenes */
    .dock { position: absolute; left: 0; right: 0; margin-inline: auto; bottom: calc(12px + env(safe-area-inset-bottom)); width: min(calc(100% - 24px), 460px);
      box-sizing: border-box; padding: 8px; border-radius: 26px; display: grid; gap: 4px; }
    .time { display: flex; align-items: center; gap: 8px; padding: 0 4px 0 8px; }
    .ic { display: grid; color: #ffd27a; }
    .clock { min-width: 64px; min-height: 44px; border: 0; background: none; font-variant-numeric: tabular-nums; font-weight: 600; text-align: right; padding: 0 6px; }
    .clock:not([data-live])::after { content: ' ↺'; color: #b6a0fb; }
    .scenes { display: flex; gap: 6px; overflow-x: auto; scrollbar-width: none; overscroll-behavior: contain; touch-action: pan-x; }
    .scenes::-webkit-scrollbar { display: none; }

    .cards { display: flex; gap: 8px; overflow-x: auto; scroll-snap-type: x proximity; scrollbar-width: none; overscroll-behavior: contain; touch-action: pan-x; border-radius: 18px; }
    .cards::-webkit-scrollbar { display: none; }
    .card { position: relative; isolation: isolate; box-sizing: border-box; flex: 1 0 calc(50% - 14px); min-width: 0; scroll-snap-align: start; display: grid; grid-template-columns: 1fr auto; align-items: center; gap: 0 6px; padding: 6px 10px 2px 12px;
      border-radius: 18px; background: rgba(255,255,255,.08); touch-action: pan-x; }
    .card::before { content: ''; position: absolute; inset: 0; border-radius: inherit; background: var(--tint); opacity: var(--a, 0); z-index: -1; transition: opacity 200ms; }
    .card .name { display: grid; justify-items: start; min-width: 0; min-height: 44px; align-content: center; border: 0; background: none; padding: 0; text-align: left; text-shadow: 0 1px 4px rgba(0,0,0,.5); }
    .card b { font-size: 14px; font-weight: 650; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .card span { font-size: 12px; color: #e4e5ea; font-variant-numeric: tabular-nums; }
    .card .strip { grid-column: 1 / -1; touch-action: none; }
    .card input:disabled, .card .switch:disabled { opacity: .4; }
    .switch.small { width: 44px; height: 26px; } .switch.small i { width: 22px; height: 22px; } .switch.small[aria-checked=true] i { transform: translateX(18px); }
    .tone { width: 12px; height: 12px; border-radius: 50%; display: inline-block; flex: none; box-shadow: 0 0 0 1px rgba(255,255,255,.35); }
    .pill .tone { margin-right: 8px; vertical-align: -1px; }
    .chip i.tone { width: 12px; height: 12px; border: 0; }
    .pill[aria-pressed=true], .chip[aria-pressed=true] { background: #8555e7; }
    .choice { display: grid; gap: 6px; font-size: 13px; color: #c7c9d1; }
    .readings { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; }
    .readings div { display: grid; gap: 2px; padding: 10px 8px; border-radius: 16px; background: rgba(255,255,255,.08); text-align: center; min-width: 0; }
    .readings b { font-size: 16px; font-weight: 650; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
    .readings span { font-size: 11px; line-height: 1.25; color: #c7c9d1; }
    .fan[data-on] svg { background: #8555e7; }

    /* the sheet: one room, one lamp or one camera */
    .sheet { position: absolute; left: 0; right: 0; margin-inline: auto; bottom: 0; width: min(100%, 460px); box-sizing: border-box; max-height: 75%; overflow-y: auto;
      padding: 6px 20px calc(20px + env(safe-area-inset-bottom)); border-radius: 28px 28px 0 0; display: grid; gap: 14px; outline: none; overscroll-behavior: contain;
      animation: rise 380ms cubic-bezier(.2,.9,.3,1); transition: translate 300ms cubic-bezier(.2,.9,.3,1); }
    .sheet header { display: flex; align-items: center; gap: 10px; padding-top: 16px; position: relative; touch-action: none; cursor: grab; }
    .grabber { position: absolute; top: 2px; left: 50%; width: 36px; height: 5px; margin-left: -18px; border-radius: 3px; background: rgba(255,255,255,.3); }
    .title { flex: 1; min-width: 0; } h2 { margin: 0; font-size: 21px; line-height: 1.2; letter-spacing: -.02em; font-weight: 650; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .sub { color: #c7c9d1; font-size: 13px; margin-top: 2px; display: grid; gap: 2px; justify-items: start; }
    .crumbs { display: flex; flex-wrap: wrap; gap: 0 12px; }
    .chips { display: flex; gap: 6px; overflow-x: auto; scrollbar-width: none; overscroll-behavior: contain; touch-action: pan-x; margin: 0 -4px; padding: 0 4px; }
    .chips::-webkit-scrollbar { display: none; }
    .chip { min-height: 40px; padding: 0 14px; border-radius: 999px; border: 0; background: rgba(255,255,255,.1); white-space: nowrap; flex: none;
      display: inline-flex; align-items: center; gap: 7px; font-size: 14px; transition: transform 100ms ease-out; }
    .chip:active { transform: scale(.96); }
    .chip i { width: 8px; height: 8px; border-radius: 50%; border: 1.5px solid rgba(255,255,255,.55); }
    .chip[data-on] i { background: #ffd27a; border-color: #ffd27a; box-shadow: 0 0 6px #ffd27a; }
    .up { display: inline-flex; align-items: center; gap: 2px; border: 0; background: none; padding: 6px 8px 6px 0; margin: -6px 0; color: #b6a0fb; font-size: 14px; }
    .up svg { width: 16px; height: 16px; }
    .x { width: 36px; height: 36px; border: 0; border-radius: 50%; background: rgba(255,255,255,.1); font-size: 20px; line-height: 1; flex: none; }
    .switch { width: 54px; height: 32px; border: 0; padding: 2px; border-radius: 16px; background: rgba(255,255,255,.18); flex: none; transition: background 200ms; position: relative; }
    .switch::before { content: ''; position: absolute; inset: -6px; } /* 44 px target */
    .switch i { display: block; width: 28px; height: 28px; border-radius: 50%; background: #fff; box-shadow: 0 2px 6px rgba(0,0,0,.35); transition: transform 220ms cubic-bezier(.2,.9,.3,1); }
    .switch[aria-checked=true] { background: #34c759; } .switch[aria-checked=true] i { transform: translateX(22px); }
    label { display: grid; gap: 6px; font-size: 13px; letter-spacing: .01em; color: #c7c9d1; }
    label span { display: flex; justify-content: space-between; align-items: center; } output { color: #f5f5f7; font-variant-numeric: tabular-nums; }
    .chips.wrap { flex-wrap: wrap; overflow: visible; margin-inline: 0; padding-inline: 0; }
    .lamp-chip { display: inline-flex; align-items: center; gap: 0; padding: 0; }
    .lamp-chip button { border: 0; background: none; color: inherit; font: inherit; }
    .bulb { display: grid; place-items: center; width: 40px; height: 40px; padding: 0; }
    .lamp-chip .bulb i { width: 16px; height: 16px; transition: background 250ms, box-shadow 250ms, transform 250ms cubic-bezier(.2,1.8,.4,1); }
    .lamp-chip[data-on] .bulb i { background: var(--c); border-color: #fff; box-shadow: 0 0 10px var(--c); transform: scale(1.15); }
    .bulb:active i { transform: scale(.8); }
    .lamp-name { padding: 10px 14px 10px 0; }
    .climate { display: flex; justify-content: center; flex-wrap: wrap; gap: 2px 14px; font-size: 12px; color: #c7c9d1; font-variant-numeric: tabular-nums; }
    .tools { position: absolute; left: 12px; top: calc(12px + env(safe-area-inset-top)); display: flex; gap: 8px; }
    .tool { display: grid; place-items: center; width: 44px; height: 44px; border-radius: 50%; padding: 0; color: #f5f5f7; }
    .tool.turn { width: auto; padding: 0 14px 0 12px; gap: 6px; display: inline-flex; border-radius: 22px; font-size: 14px; font-weight: 500; }
    .zoom { position: absolute; left: 12px; top: calc(64px + env(safe-area-inset-top)); display: grid; border-radius: 22px; overflow: hidden; }
    .zoom .tool { border: 0; background: none; border-radius: 0; }
    .said p[data-wait] { opacity: .7; font-style: italic; }
    .tool svg { width: 20px; height: 20px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
    .bubble { position: absolute; left: 12px; right: 12px; max-width: 380px; top: calc(64px + env(safe-area-inset-top)); padding: 12px; border-radius: 20px; display: grid; gap: 8px; z-index: 3; }
    .said { display: grid; gap: 6px; max-height: 30vh; overflow-y: auto; font-size: 14px; }
    .said p { margin: 0; padding: 8px 12px; border-radius: 14px; background: rgba(255,255,255,.1); justify-self: start; }
    .said p[data-me] { justify-self: end; background: #8555e7; }
    .bubble form { display: flex; gap: 8px; }
    .bubble input { flex: 1; min-width: 0; border: 0; border-radius: 16px; padding: 10px 14px; background: rgba(255,255,255,.12); color: inherit; font: inherit; font-size: 16px; }
    .feed { position: relative; aspect-ratio: 16 / 9; border-radius: 14px; overflow: hidden; background: #000; display: grid; place-items: center; }
    .feed img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; } .feed[data-state=error] img { visibility: hidden; }
    .err { position: relative; display: grid; gap: 10px; justify-items: center; padding: 16px; text-align: center; color: #c7c9d1; }

    /* the track is the scale: a gradient you can read without a label */
    .strip { -webkit-appearance: none; appearance: none; width: 100%; height: 32px; margin: 0; background: transparent; touch-action: pan-y; }
    .strip::-webkit-slider-runnable-track { height: 10px; border-radius: 5px; background: var(--g); box-shadow: inset 0 0 0 1px rgba(255,255,255,.12); }
    .strip::-moz-range-track { height: 10px; border-radius: 5px; background: var(--g); box-shadow: inset 0 0 0 1px rgba(255,255,255,.12); }
    .strip::-webkit-slider-thumb { -webkit-appearance: none; width: 26px; height: 26px; margin-top: -8px; border-radius: 50%; background: #fff; border: 0; box-shadow: 0 1px 6px rgba(0,0,0,.5); }
    .strip::-moz-range-thumb { width: 26px; height: 26px; border-radius: 50%; background: #fff; border: 0; box-shadow: 0 1px 6px rgba(0,0,0,.5); }
    .day { flex: 1; touch-action: pan-x; }
    .level { --g: linear-gradient(90deg, #3a3d48, #f5f5f7); }
    .kelvin { --g: linear-gradient(90deg, #ff9a3c, #ffc58a 30%, #fff1e0 55%, #d6e4ff 78%, #9dbcff); }

    .attr { position: absolute; right: 12px; top: calc(6px + env(safe-area-inset-top)); max-width: 60%; font-size: 9px; line-height: 1.3; text-align: right; color: rgba(255,255,255,.5); pointer-events: none; }
    .poster { position: absolute; inset: -4%; width: 108%; height: 108%; object-fit: cover; filter: blur(18px) saturate(1.1); transition: opacity 500ms ease; }
    .poster[data-gone] { opacity: 0; pointer-events: none; }
    .state { position: absolute; inset: 0; display: grid; place-content: center; justify-items: center; gap: 10px; text-align: center; padding: 24px; color: #c7c9d1; }
    .state b { color: #f5f5f7; font-size: 17px; }
    .spin { width: 22px; height: 22px; border-radius: 50%; border: 2px solid #fff3; border-top-color: #fff; animation: spin 900ms linear infinite; }
    .banner, .toast { position: absolute; left: 50%; transform: translateX(-50%); width: max-content; max-width: calc(100% - 32px); box-sizing: border-box; padding: 10px 16px; border-radius: 16px; font-size: 14px; white-space: pre-wrap; }
    .banner { top: calc(28px + env(safe-area-inset-top)); color: #ffd9a0; } .toast { top: calc(76px + env(safe-area-inset-top)); -webkit-user-select: text; user-select: text; }
    .muted { margin: 0; color: #c7c9d1; }

    .sheet[data-short] { max-height: 56%; align-content: start; } /* the device stays in sight above its own sheet; the rest scrolls */

    /* a tablet held upright: the rooms and the scenes use the width */
    @container (min-width: 600px) { .dock { width: min(calc(100% - 48px), 680px); } .sheet { width: min(100%, 560px); } .card { flex-basis: 180px; } }
    /* a phone on its side, a tablet on its side, a computer: the panel docks to the right, the flat keeps the rest */
    @container (orientation: landscape) and (max-height: 540px), (min-width: 900px) {
      .dock, .sheet { left: auto; right: calc(12px + env(safe-area-inset-right)); margin: 0; width: min(46%, 380px); max-height: calc(100% - 24px); }
      .sheet, .sheet[data-short] { max-height: calc(100% - 24px); top: 12px; bottom: auto; border-radius: 26px; align-content: start; padding-bottom: 20px; animation-name: slide; }
      .dock { overflow-y: auto; scrollbar-width: none; }
      .sheet header { touch-action: auto; cursor: default; }
      .grabber { display: none; }
      .tools, .zoom, .bubble { left: calc(12px + env(safe-area-inset-left)); }
      .attr { right: auto; left: calc(12px + env(safe-area-inset-left)); top: auto; bottom: 6px; text-align: left; max-width: 45%; }
      .toast, .banner { left: 27%; max-width: 50%; }
    }
    @container (orientation: landscape) and (max-height: 540px) { .zoom { grid-auto-flow: column; } }
    /* room enough: every room and scene in sight, nothing to swipe */
    @container (min-width: 900px) and (min-height: 541px) {
      .dock { padding: 12px; gap: 10px; top: 12px; bottom: auto; }
      .cards { display: grid; gap: 8px; border-radius: 0; }
      .scenes { flex-wrap: wrap; }
      .chips { flex-wrap: wrap; }
    }
    @keyframes rise { from { translate: 0 60px; opacity: 0; } }
    @keyframes slide { from { translate: 40px 0; opacity: 0; } }
    @keyframes fade { from { opacity: 0; } } @keyframes spin { to { transform: rotate(1turn); } }
    @keyframes pulse { 0% { box-shadow: 0 0 0 0 rgba(255,180,90,.7); } 100% { box-shadow: 0 0 0 14px rgba(255,180,90,0); } }
    @media (prefers-reduced-motion: reduce) {
      * { transition: none !important; }
      .sheet { animation: fade 150ms; } .spin { animation-duration: 3s; } .sensor[data-on] i { animation: none; box-shadow: 0 0 0 4px rgba(255,180,90,.4); }
    }`;
}
customElements.define('madori-view', MadoriView);
