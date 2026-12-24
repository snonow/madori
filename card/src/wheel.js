// <madori-wheel>: lamps as pins on a disc of colours. A pin says which lamp it is; dropped on another pin it joins it, and the two move as one until
// a lamp is taken out again. One file, no imports: another page can use it as it is.
//   .lamps  = [{id, name, rgb: [0..1, 0..1, 0..1]}]
//   .labels = {wheel, colour, hint, group, split}  (split: before a lamp's name)
//   'wheel-pick' {ids}: the pin in hand (none: []); 'wheel-move' {ids, hs}: while it moves; 'wheel-set' {ids, hs}: once, when it is let go
//   reset(): forget who was joined by hand (a theme just gave every lamp its own colour)

/** [r, g, b] 0..1 -> [hue 0..360, saturation 0..100], to place a lamp on the wheel. */
export function rgbToHs([r, g, b] = [1, 1, 1]) {
  const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
  if (!d) return [0, 0];
  const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [Math.round(h * 60), Math.round((d / max) * 100)];
}
/** [hue, saturation] -> [r, g, b] 0..1, full brightness. */
export const hsRgb = ([h, s]) => [5, 3, 1].map((n) => { const k = (n + h / 60) % 6; return 1 - (s / 100) * Math.max(0, Math.min(k, 4 - k, 1)); });

/** A point of the wheel, -1..1 from its centre (y down) <-> [hue, saturation]; hue 0 at the top, clockwise. */
export const wheelHs = (x, y) => [Math.round((Math.atan2(x, -y) * 180 / Math.PI + 360) % 360), Math.round(Math.min(1, Math.hypot(x, y)) * 100)];
export const wheelXY = ([h, s]) => [Math.sin(h * Math.PI / 180) * s / 100, -Math.cos(h * Math.PI / 180) * s / 100];

const SAME = 0.07; // closer than this, two lamps are the same colour: one pin
const SNAP = 0.24; // a pin let go this close to another joins it
const GAP = 0.3; // pins that are not joined stand at least this far apart, so each can be picked
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Lamps -> pins [{ids, xy}]: one per colour, plus the lamps joined by hand (`joined`: [[id]]); a lamp in `solo` (a Set) keeps its own pin. */
export function wheelPins(lamps, joined = [], solo = new Set()) {
  const pins = [];
  for (const l of lamps) {
    const xy = wheelXY(rgbToHs(l.rgb)), mates = joined.find((j) => j.includes(l.id));
    const pin = pins.find((p) => mates && p.ids.some((i) => mates.includes(i)))
      ?? (solo.has(l.id) ? null : pins.find((p) => !p.ids.some((i) => solo.has(i)) && dist(p.xy, xy) < SAME));
    if (pin) pin.ids.push(l.id); else pins.push({ ids: [l.id], xy });
  }
  return pins;
}

/** Where to draw the pins: on their colour, a little beside it when another pin already stands there. */
export function spread(pins) {
  const out = [];
  for (const { xy } of pins) {
    let at = xy;
    for (const p of out) {
      const d = dist(at, p);
      if (d >= GAP) continue;
      const a = d > 0.01 ? Math.atan2(at[1] - p[1], at[0] - p[0]) : p[0] > 0 ? Math.PI : 0;
      at = [p[0] + Math.cos(a) * GAP, p[1] + Math.sin(a) * GAP];
      const r = Math.hypot(...at);
      if (r > 1) at = at.map((v) => v / r);
    }
    out.push(at);
  }
  return out;
}

/** The pin a dragged one would join: the nearest within reach, or -1. */
export function snapTo(at, spots) {
  let best = -1;
  spots.forEach((s, i) => { if (s && dist(at, s) < (best < 0 ? SNAP : dist(at, spots[best]))) best = i; });
  return best;
}

/** Two letters that name a lamp on its pin: "Living floor" LF, "Spot" SP. */
export const initials = (name) => { const w = String(name).trim().split(/[\s_-]+/); return (w.length > 1 ? w[0][0] + w.at(-1)[0] : w[0].slice(0, 2)).toUpperCase(); };

const css = `
  :host { display: grid; grid-template-columns: minmax(0, 1fr); justify-items: center; gap: 0; }
  .disc { position: relative; width: min(224px, 62vw); aspect-ratio: 1; margin: 40px 0 10px; border-radius: 50%; touch-action: none; cursor: default; -webkit-user-select: none; user-select: none; -webkit-touch-callout: none;
    background: radial-gradient(circle closest-side, #fff, rgba(255,255,255,0)), conic-gradient(red, #ff0, lime, cyan, blue, #f0f, red); }
  .pin { position: absolute; width: 44px; height: 54px; margin: -54px 0 0 -22px; padding: 0; border: 0; background: none; color: #15161c; font: inherit; font-size: 13px; font-weight: 650; line-height: 1;
    touch-action: none; cursor: grab; transform-origin: 50% 100%; transition: transform 180ms cubic-bezier(.2,.9,.3,1), left 180ms cubic-bezier(.2,.9,.3,1), top 180ms cubic-bezier(.2,.9,.3,1); -webkit-tap-highlight-color: transparent; }
  .pin i { position: absolute; left: 4px; top: 6px; width: 36px; height: 36px; box-sizing: border-box; border: 3px solid #fff; border-radius: 50% 50% 0 50%; transform: rotate(45deg); background: var(--c); box-shadow: 2px 2px 8px rgba(0,0,0,.4); }
  .pin b { position: absolute; left: 4px; top: 6px; width: 36px; height: 36px; display: grid; place-items: center; font-weight: inherit; }
  .pin[data-dark] { color: #fff; }
  .pin[data-on] { transform: scale(1.2); z-index: 2; } .pin[data-drag] { transition: transform 180ms; z-index: 3; cursor: grabbing; }
  .pin[data-on] i { box-shadow: 0 0 0 2px #15161c, 2px 2px 8px rgba(0,0,0,.4); }
  .pin[data-near] { transform: scale(1.4); z-index: 1; } .pin[data-join] { transform: scale(.85); }
  .pin:focus-visible { outline: 2px solid #b6a0fb; outline-offset: 2px; border-radius: 12px; }
  .who { height: 40px; max-width: 100%; display: flex; justify-content: safe center; overflow-x: auto; scrollbar-width: none; white-space: nowrap; /* one line, whatever is in it: the wheel must not move under the finger */ align-items: center; gap: 6px; font-size: 14px; text-align: center; }
  .who span { opacity: .75; } .who strong { font-weight: 650; }
  .who button { flex: none; min-height: 40px; padding: 0 12px; border: 0; border-radius: 999px; font: inherit; color: inherit; background: color-mix(in srgb, currentColor 12%, transparent); cursor: pointer; }
  @media (prefers-reduced-motion: reduce) { .pin { transition: none !important; } }`;

export class MadoriWheel extends (globalThis.HTMLElement ?? Object) {
  constructor() {
    super();
    this._lamps = []; this._labels = {}; this._joined = []; this._solo = new Set(); this._pick = [];
    const root = this.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>${css}</style><div class="who" aria-live="polite"></div><div class="disc" role="group"></div>`;
    this._disc = root.querySelector('.disc'); this._who = root.querySelector('.who');
    this._disc.addEventListener('pointerdown', (e) => this._down(e));
    this._disc.addEventListener('pointermove', (e) => this._move(e));
    this._disc.addEventListener('pointerup', () => this._up(true));
    this._disc.addEventListener('pointercancel', () => this._up(false));
    this._disc.addEventListener('keydown', (e) => this._key(e));
  }
  set labels(l) { this._labels = l; this._disc.setAttribute('aria-label', l.wheel ?? ''); if (!this._drag) this._draw(); } // never under the finger: the pins would be sorted again
  set lamps(list) {
    const ids = (l) => l.map((x) => x.id).join();
    if (ids(list) !== ids(this._lamps)) { // other lamps: what was joined or picked no longer holds for those that left
      const has = new Set(list.map((x) => x.id));
      this._joined = this._joined.map((j) => j.filter((i) => has.has(i))).filter((j) => j.length > 1);
      this._solo = new Set([...this._solo].filter((i) => has.has(i)));
      if (this._pick.some((i) => !has.has(i))) this._choose([]);
      if (this._drag?.ids.some((i) => !has.has(i))) this._drag = null;
    }
    this._lamps = list;
    if (!this._drag) this._draw();
  }
  get lamps() { return this._lamps; }
  reset() { this._joined = []; this._solo.clear(); this._choose([]); this._draw(); }

  _fire(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail, bubbles: true, composed: true })); }
  _choose(ids) { if (ids.join() !== this._pick.join()) { this._pick = ids; this._fire('wheel-pick', { ids }); } }
  _name(id) { return this._lamps.find((l) => l.id === id)?.name ?? id; }
  _paint(ids, hs) { const rgb = hsRgb(hs); this._lamps = this._lamps.map((l) => (ids.includes(l.id) ? { ...l, rgb } : l)); }

  _draw() {
    const pins = wheelPins(this._lamps, this._joined, this._solo);
    // the pin in hand follows its lamps when a colour change elsewhere makes them meet others
    if (this._pick.length) { const p = pins.find((x) => x.ids.includes(this._pick[0])); if (p && p.ids.join() !== this._pick.join()) this._choose(p.ids); }
    this._pins = pins; this._spots = spread(pins);
    const old = new Map([...this._disc.children].map((el) => [el.dataset.key, el])), focus = this.shadowRoot.activeElement?.dataset.key;
    pins.forEach((p, i) => {
      const key = p.ids.join(' '), el = old.get(key) ?? Object.assign(document.createElement('button'), { className: 'pin', type: 'button', innerHTML: '<i></i><b></b>' });
      if (!old.delete(key)) { el.dataset.key = key; this._disc.append(el); }
      const rgb = this._lamps.find((l) => l.id === p.ids[0]).rgb ?? [1, 1, 1], names = p.ids.map((id) => this._name(id));
      el.lastChild.textContent = names.length > 1 ? names.length : initials(names[0]);
      el.setAttribute('aria-label', `${this._labels.colour ?? ''}, ${names.join(', ')}`);
      el.setAttribute('aria-pressed', key === this._pick.join(' '));
      el.toggleAttribute('data-on', key === this._pick.join(' '));
      this._place(el, this._spots[i], rgb);
    });
    for (const el of old.values()) el.remove();
    if (focus && !old.has(focus)) [...this._disc.children].find((el) => el.dataset.key === focus)?.focus({ preventScroll: true });
    this._caption();
  }
  _place(el, [x, y], rgb) {
    el.style.left = `${50 + x * 50}%`; el.style.top = `${50 + y * 50}%`;
    el.style.setProperty('--c', `rgb(${rgb.map((v) => Math.round(v * 255)).join(' ')})`);
    el.toggleAttribute('data-dark', 0.3 * rgb[0] + 0.59 * rgb[1] + 0.11 * rgb[2] < 0.5);
  }
  _caption() { // which lamp is in hand; a joined pin lists its lamps, a tap takes one out
    const ids = this._pick, t = this._labels, key = JSON.stringify([ids.map((i) => this._name(i)), t.hint, this._pins.length > 1]);
    if (key === this._said) return;
    this._said = key;
    const el = (tag, text) => Object.assign(document.createElement(tag), { textContent: text });
    if (!ids.length) return this._who.replaceChildren(...(this._lamps.length ? [el('span', this._lamps.length > 1 ? t.hint ?? '' : this._name(this._lamps[0].id))] : []));
    if (ids.length === 1) return this._who.replaceChildren(el('strong', this._name(ids[0])));
    this._who.replaceChildren(el('span', t.group ?? ''), ...ids.map((id) => {
      const b = el('button', `${this._name(id)} ×`);
      b.type = 'button'; b.dataset.id = id; b.setAttribute('aria-label', `${t.split ?? ''} ${this._name(id)}`);
      b.onclick = () => this.split(id);
      return b;
    }));
  }
  /** Take a lamp out of its pin: it gets its own, beside, ready to be moved. */
  split(id) {
    this._joined = this._joined.map((j) => j.filter((i) => i !== id)).filter((j) => j.length > 1);
    this._solo.add(id); this._choose([id]); this._draw();
    [...this._disc.children].find((el) => el.dataset.key === id)?.focus({ preventScroll: true }); // the button that had the focus is gone
  }

  _at(e) { const r = this._disc.getBoundingClientRect(); return [(e.clientX - r.left) / r.width * 2 - 1, (e.clientY - r.top) / r.height * 2 - 1]; }
  _down(e) {
    if (this._drag || !e.isPrimary) return;
    const el = e.target.closest('.pin');
    if (!el) { this._choose([]); this._draw(); return; }
    const i = this._pins.findIndex((p) => p.ids.join(' ') === el.dataset.key), at = this._at(e), s = this._spots[i];
    this._drag = { i, el, ids: this._pins[i].ids, from: at, off: [at[0] - s[0], at[1] - s[1]], join: -1, moved: false };
    this._disc.setPointerCapture(e.pointerId);
  }
  _move(e) {
    const g = this._drag;
    if (!g) return;
    const at = this._at(e);
    if (!g.moved) {
      if (dist(at, g.from) < 0.05) return; // a tap that trembles is still a tap
      g.moved = true; this._choose(g.ids);
      for (const el of this._disc.children) el.toggleAttribute('data-on', el === g.el);
      g.el.toggleAttribute('data-drag', true); this._caption();
    }
    let xy = [at[0] - g.off[0], at[1] - g.off[1]]; const r = Math.hypot(...xy);
    if (r > 1) xy = xy.map((v) => v / r);
    const join = snapTo(xy, this._spots.map((s, i) => (i === g.i ? null : s)));
    if (join !== g.join) {
      g.join = join; g.el.toggleAttribute('data-join', join >= 0);
      const key = this._pins[join]?.ids.join(' ');
      for (const el of this._disc.children) el.toggleAttribute('data-near', el.dataset.key === key);
    }
    g.hs = join >= 0 ? rgbToHs(this._lamps.find((l) => l.id === this._pins[join].ids[0]).rgb) : wheelHs(...xy);
    this._place(g.el, xy, hsRgb(g.hs)); // the pin stays under the finger, in the colour it would get
    this._paint(g.ids, g.hs); this._fire('wheel-move', { ids: g.ids, hs: g.hs });
  }
  _up(ok) {
    const g = this._drag;
    if (!g) return;
    this._drag = null;
    for (const el of this._disc.children) for (const a of ['data-near', 'data-join', 'data-drag']) el.removeAttribute(a);
    if (!g.moved) { if (ok) this._choose(this._pick.join() === g.ids.join() ? [] : g.ids); return this._draw(); }
    if (g.join >= 0 && ok) {
      const all = [...this._pins[g.join].ids, ...g.ids];
      this._joined = [...this._joined.filter((j) => !j.some((i) => all.includes(i))), all];
      for (const id of all) this._solo.delete(id);
    }
    this._draw();
    this._fire('wheel-set', { ids: g.ids, hs: g.hs }); // cancelled too: the lamps already show it
  }
  _key(e) {
    const step = { ArrowLeft: [-10, 0], ArrowRight: [10, 0], ArrowUp: [0, 10], ArrowDown: [0, -10] }[e.key], el = e.target.closest('.pin');
    if (!el) return;
    const ids = this._pins.find((p) => p.ids.join(' ') === el.dataset.key).ids;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); this._choose(this._pick.join() === ids.join() ? [] : ids); return this._draw(); }
    if (!step) return;
    e.preventDefault(); e.stopPropagation();
    const [h, s] = rgbToHs(this._lamps.find((l) => l.id === ids[0]).rgb), hs = [(h + step[0] + 360) % 360, Math.max(0, Math.min(100, s + step[1]))];
    this._choose(ids); this._paint(ids, hs); this._draw();
    this._fire('wheel-set', { ids, hs });
  }
}
if (globalThis.customElements && !customElements.get('madori-wheel')) customElements.define('madori-wheel', MadoriWheel);
