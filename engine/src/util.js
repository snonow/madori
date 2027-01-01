// Pure helpers of the viewer (no three, no DOM), unit-tested in card/test/logic.test.js. Positions are the yaml's: cm, x right, y forward, z up.

export const smoothstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/**
 * Frame a set of points (cm, yaml axes) so they fill a screen region: the camera looks along the plan direction `dir` [dx, dy] from
 * `el` degrees up (vertical `fov` deg, `aspect` w/h); `region` [x0, y0, x1, y1] is the part of the screen to fill, in NDC (-1..1, y up),
 * so a sheet over the bottom of the screen is left out. Iterates: centre the points' screen box on the region, then dolly by the ratio of
 * the sizes (perspective makes one step inexact). Returns {position, target} (cm), the target at the depth of the points' centre.
 */
export function frame(points, dir, {fov = 45, aspect = 1, el = 55, region = [-1, -1, 1, 1], min = 250} = {}) {
  const l = Math.hypot(...dir) || 1, e = el * Math.PI / 180, ty = Math.tan(fov * Math.PI / 360), tx = ty * aspect;
  const f = [dir[0] / l * Math.cos(e), dir[1] / l * Math.cos(e), -Math.sin(e)], r = [f[1], -f[0], 0].map((v) => v / Math.hypot(f[0], f[1]));
  const u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], c = [0, 1, 2].map((i) => points.reduce((s, p) => s + p[i], 0) / points.length);
  let C = c.map((v, i) => v - f[i] * 1000), depth = 1000;
  for (let k = 0; k < 12; k++) {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const p of points) {
      const d = [p[0] - C[0], p[1] - C[1], p[2] - C[2]], z = dot(d, f), x = dot(d, r) / (z * tx), y = dot(d, u) / (z * ty);
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
    depth = dot([c[0] - C[0], c[1] - C[1], c[2] - C[2]], f);
    const s = Math.max((x1 - x0) / (region[2] - region[0]), (y1 - y0) / (region[3] - region[1]));
    const dx = ((x0 + x1) - (region[0] + region[2])) / 2 * depth * tx, dy = ((y0 + y1) - (region[1] + region[3])) / 2 * depth * ty;
    const next = Math.max(min, depth * s);
    C = C.map((v, i) => v + r[i] * dx + u[i] * dy + f[i] * (depth - next));
  }
  depth = dot([c[0] - C[0], c[1] - C[1], c[2] - C[2]], f);
  return {position: C, target: C.map((v, i) => v + f[i] * depth)};
}

export const ZOOM = [0.6, 2.5]; // how far out and in the owner may zoom: a little, the house stays whole and readable
/** A framing seen `zoom` times closer to its target (clamped to ZOOM): same direction, same target. */
export function zoomed({position, target}, zoom) {
  const k = Math.min(ZOOM[1], Math.max(ZOOM[0], zoom));
  return {target, position: position.map((p, i) => target[i] + (p - target[i]) / k)};
}

/**
 * The dollhouse section, also done per pixel in the viewer's shader: a point p (three metres: x, y up, z) is cut away when it is above
 * `y` and the flat is still behind it, i.e. p moved 0.6 m away from the camera (`dir`: unit horizontal view direction [x, z]) is inside
 * `box` [x0, z0, x1, z1] (the flat, shrunk by 0.2 m so the far walls stay).
 */
export const isCut = (p, {dir, box, y}) => {
  const x = p[0] + dir[0] * 0.6, z = p[2] + dir[1] * 0.6;
  return p[1] > y && x > box[0] && x < box[2] && z > box[1] && z < box[3];
};

/**
 * Cut height (m) for a camera at height camY: 1 m above the floor for any camera looking down from above head height (every framing,
 * even a close one just under the ceiling), full walls for a camera at eye level or lower (a yaml eye-level view, the street).
 */
export const cutHeight = (camY, floor, top) => top + 0.1 + (floor + 1 - top - 0.1) * smoothstep(floor + 1.7, floor + 2.2, camY);

/** The mood for a sun elevation (deg): day 0..1 (blue sky), night 0..1 (dark style). Between both is the dusk of style A. */
export const mood = el => ({day: smoothstep(2, 15, el), night: 1 - smoothstep(-9, -3, el)});

/**
 * Quality governor: feed it every drawn frame's timestamp (ms). When the smoothed frame time stays above 1000/minFps
 * for `hold` ms of continuous drawing, it calls onSlow() once and starts over. The viewer renders on demand, so a gap
 * longer than `idle` ms (1.2 s: a 1 fps device still counts as drawing) is nobody looking: it resets.
 */
export function governor(onSlow, {minFps = 30, hold = 2000, idle = 1200} = {}) {
  let last = 0, ema = 0, slow = 0, primed = false;
  return {
    get fps() {return ema ? 1000 / ema : 0;},
    tick(now) {
      const dt = now - last; last = now;
      if (dt > idle || dt <= 0) {ema = slow = 0; primed = false; return;}
      if (!primed) {primed = true; return;} // the first frame after a pause measures the pause, not the scene
      ema = ema ? ema * 0.9 + dt * 0.1 : dt;
      slow = ema > 1000 / minFps ? slow + dt : 0;
      if (slow >= hold) {slow = 0; ema = 0; onSlow();}
    },
  };
}

/** One step down the quality ladder: post-processing first, then the pixel ratio (to 1, then 0.75). Returns the new {post, dpr} or null at the bottom. */
export function stepDown({post, dpr}) {
  if (post) return {post: false, dpr};
  if (dpr > 1) return {post, dpr: Math.max(1, +(dpr * 0.75).toFixed(2))};
  if (dpr > 0.75) return {post, dpr: 0.75};
  return null;
}

/**
 * How a furniture model stands in its place: `model` [x, z] is its footprint (m, glTF axes), `place` [w, d] the place's (cm, plan x and y).
 * Its longer side goes along the place's longer one, then `turn` more quarter turns (which way a model faces is unknown); it is scaled,
 * proportions kept, to fit the place (a model in other units still fits). Returns {angle: radians about the up axis, scale}.
 */
export function fitPiece([mx, mz], [w, d], turn = 0) {
  const q = ((mx >= mz) === (w >= d) ? 0 : 1) + turn, [fx, fz] = q % 2 ? [mz, mx] : [mx, mz];
  return {angle: q * Math.PI / 2, scale: Math.min(w / 100 / fx, d / 100 / fz)};
}
