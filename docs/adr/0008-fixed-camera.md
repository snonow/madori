# 8. No free camera, a quiet exterior

The owner tried the lab on his phone: a drag turned the flat, and most of it vanished, leaving lamp dots in the void. His
verdict: leaving the camera free to the user is a serious mistake. A home control is not a 3D model viewer.

The vanishing itself was a bug of the plain render path (phones): the post-processing composer turns the renderer's `autoClear`
off, so a second draw in the same frame (an orbit step, a resize) kept the first draw's depth and most of the flat failed the
depth test. The three overview visual references had been recorded in that state. The plain path now clears before it
draws, and the visual test fails when the middle of the flat shows the sky.

- **Camera**: no orbit, pan or pinch. The viewer computes every framing itself and flies between them on taps: the overview
  (the whole flat, looking along the yaml `camera` direction from `camera.elevation` degrees up, default 55) and one framing
  per room. Tap a room to go there; tap outside, Escape, × or a swipe down on the sheet to come back. The canvas takes no
  touch gesture at all (`touch-action: none`), so a pinch neither moves the camera nor zooms the page under the 3D.
- **Exterior**: a quiet clay massing. The flat's own building and every building within 20 m of the flat are lowered, whole,
  to the flat's floor (closed volumes, computed per building on load), instead of being cut open in the fragment shader with a
  painted section: that cut left floating strips and slivers at some angles. Trees and cast shadows (bands across the roofs)
  are left out; everything fades into the horizon colour a few metres past the flat.
- **Daylight**: the sky's light maps (daylight and base) get an exposure of their own in the bake, no longer capped by the lamps'
  all-on median (a flat with many lamps was baked darker by day too), lifted up to 6 times until the daylight's median texel is
  the sample's (a deep flat lit by one window wall still reads as day), and the bake's sun comes in through the first window
  whatever wall it is on (it was fixed for a window on the low y wall). The viewer's noon is brighter: 320 times the baked dusk,
  the sky filling windowless rooms 21 times. Its noon read dark brown; it now reads as a lit room with the lamps off.

Amended by [ADR 9](0009-window-light-live-sun.md): four viewpoint stops, a swipe or a button apart; the daylight comes through the
windows only and the sun is live.

Rejected: an orbit limited to a few degrees (still a gesture that moves the view, and the owner asked for none); snapping
back after a drag (motion the user did not ask for).
