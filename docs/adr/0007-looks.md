# 7. One realistic look, softly graded

The owner found style A too pale ("between realistic and colours for the sake of it"), rejected a pastel palette, and preferred
the earlier Blender study with real material colours. A second, switchable look was tried and dropped: fewer buttons is a hard
goal, so there is one look and no UI control for it.

- **Colours**: every material has a realistic default (warm white walls, oak floor, honey oak furniture, grey-blue linen,
  natural wool, stone tiles); a home sets its real finishes with `style.palette` or `presets` + `finish`.
- **Detail**: the fragment shader draws a cheap procedural detail per material, in world space: plank lines and grain on floors,
  grain on wood, grout on tiles, a weave on fabrics, ribs on radiators (`style.pattern`, defaults by material name). Lines are
  antialiased with `fwidth` and fade before they get thinner than a pixel, so the overview does not shimmer. No image textures:
  the glb does not grow and the CSP stays as in ADR 6. The pattern is a per-material uniform of one shared program, so the draw
  calls do not change.
- **Grade**: soft and easy on the eye: a slight lift of the blacks, gentle contrast, a little saturation, a touch warm, on both
  render paths; the section poche is a soft warm grey instead of near black.

Rejected: photo textures (KTX2 again, size, the transcoder and `'unsafe-eval'`); two looks in one glb with a toggle (one more
control; the owner wants one good look).
