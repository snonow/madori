// Pure helpers of the viewer (no three, no DOM), unit-tested in card/test/logic.test.js. Positions are the yaml's: cm, x right, y forward, z up.

export const smoothstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/**
 * Street -> window -> room: four keyframes {position, target} for a Catmull-Rom flight.
 * street/room are views; win is the window centre. The camera stops 2.5 m outside the window on the line to the street,
 * looks through it, then lands on the room view.
 */
export function introKeys(street, win, room) {
  const d = [street.position[0] - win[0], street.position[1] - win[1]], l = Math.hypot(...d) || 1, o = [d[0] / l, d[1] / l];
  const at = (k, z = win[2]) => [win[0] + o[0] * k, win[1] + o[1] * k, z];
  return [
    { position: street.position, target: win },
    { position: at(250, win[2] + 10), target: win },
    { position: at(-40), target: room.target },
    room,
  ];
}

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
