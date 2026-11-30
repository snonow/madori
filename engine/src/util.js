// Pure helpers of the viewer (no three, no DOM), unit-tested in card/test/logic.test.js. Positions are the yaml's: cm, x right, y forward, z up.

export const smoothstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/**
 * Dollhouse view of a plan rectangle [x, y, w, d] (cm): looks at its centre from `el` degrees up, along the plan direction `dir` [dx, dy],
 * far enough for the rectangle's circle to fit a camera of vertical `fov` (deg) and `aspect`, and never closer than `min` cm.
 */
export function dollhouse([x, y, w, d], dir, {fov = 45, aspect = 16 / 9, el = 50, min = 450} = {}) {
  const half = Math.atan(Math.tan(fov * Math.PI / 360) * Math.min(1, aspect)), dist = Math.max(min, Math.hypot(w, d) / 2 / Math.sin(half));
  const l = Math.hypot(...dir) || 1, e = el * Math.PI / 180, h = dist * Math.cos(e) / l;
  return {position: [x + w / 2 - dir[0] * h, y + d / 2 - dir[1] * h, dist * Math.sin(e)], target: [x + w / 2, y + d / 2, 0]};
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

/** Cut height (m) for a camera at height camY: 1 m above the floor from above the ceiling, rising back to full walls as the camera comes down. */
export const cutHeight = (camY, floor, top) => top + 0.1 + (floor + 1 - top - 0.1) * smoothstep(top - 0.3, top + 1.2, camY);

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
