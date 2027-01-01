// Stand-in for engine/src/viewer.js until it lands: same API, draws a 2D floor plan in perspective.
// Swap by passing the real `createViewer` to <madori-view .createViewer=...>.
const sub = (a, b) => a.map((v, i) => v - b[i]);
const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);
const norm = (a) => { const l = Math.hypot(...a) || 1; return a.map((v) => v / l); };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

export async function createViewer({ canvas, stub = {} }) {
  const lamps = (stub.lamps ?? []).map((l) => ({ ...l }));
  const views = stub.views ?? { overview: { position: [0, 6, 7], target: [0, 0, 0] } };
  const lights = new Map();
  const cbs = new Set();
  let cam = structuredClone(Object.values(views)[0]);
  let raf = 0;
  const ctx = canvas.getContext('2d');

  const project = (p) => {
    const w = canvas.clientWidth || 300, h = canvas.clientHeight || 150;
    const f = norm(sub(cam.target, cam.position));
    const r = norm(cross(f, [0, 1, 0]));
    const u = cross(r, f);
    const d = sub(p, cam.position);
    const z = dot(d, f);
    if (z <= 0.1) return { x: 0, y: 0, visible: false };
    const s = Math.min(w, h) * 0.9;
    return { x: w / 2 + (dot(d, r) / z) * s, y: h / 2 - (dot(d, u) / z) * s, visible: true };
  };

  function draw() {
    const w = canvas.clientWidth, h = canvas.clientHeight, dpr = devicePixelRatio || 1;
    if (canvas.width !== w * dpr) { canvas.width = w * dpr; canvas.height = h * dpr; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#0b0d12'; ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = '#232837';
    for (let x = -6; x <= 6; x += 1) for (const [a, b] of [[[x, 0, -6], [x, 0, 6]], [[-6, 0, x], [6, 0, x]]]) {
      const pa = project(a), pb = project(b);
      if (pa.visible && pb.visible) { ctx.beginPath(); ctx.moveTo(pa.x, pa.y); ctx.lineTo(pb.x, pb.y); ctx.stroke(); }
    }
    for (const l of lamps) {
      const p = project(l.position), s = lights.get(l.id);
      if (!p.visible || !s?.on) continue;
      const rad = 30 + 90 * s.intensity;
      const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, rad);
      const c = s.rgb.map((v) => Math.round(v * 255)).join(',');
      g.addColorStop(0, `rgba(${c},${0.55 * s.intensity})`); g.addColorStop(1, `rgba(${c},0)`);
      ctx.fillStyle = g; ctx.fillRect(p.x - rad, p.y - rad, rad * 2, rad * 2);
    }
    cbs.forEach((cb) => cb());
  }
  const loop = () => { draw(); raf = requestAnimationFrame(loop); };
  loop();

  return {
    lamps, views,
    setLight: (id, s) => lights.set(id, s),
    pick(x, y) {
      let best = null, bd = 28;
      for (const l of lamps) { const p = project(l.position); const d = p.visible ? Math.hypot(p.x - x, p.y - y) : 1e9; if (d < bd) { bd = d; best = l.id; } }
      return best;
    },
    project,
    flyTo(to, ms = 900) {
      const from = structuredClone(cam), t0 = performance.now();
      const step = (t) => {
        const k = ms ? Math.min(1, (t - t0) / ms) : 1, e = k * k * (3 - 2 * k);
        cam = { position: from.position.map((v, i) => v + (to.position[i] - v) * e), target: from.target.map((v, i) => v + (to.target[i] - v) * e) };
        if (k < 1) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    },
    onRender(cb) { cbs.add(cb); return () => cbs.delete(cb); },
    dispose() { cancelAnimationFrame(raf); cbs.clear(); },
  };
}
