# 9. Light through the windows, a live sun, viewpoint stops

The owner found the idea of ADR 8 good but the light wrong and the maps poor: at noon with the lamps off every room was bright, the
entrance and the bathroom too, which no window sees; the sun slider only made the same picture brighter or darker; the light maps were
blotchy on the fridge and the cabinets, worst on a phone; a room framing could leave the bathroom half off screen; the rooms did not read
as touchable.

- **Daylight through the windows only.** The bake's world is black. Each outer window gets a sky panel just outside it, a Lambertian area
  light the size of the opening facing in (radiance 1 per unit, the old sky of strength 1), so a gap in the shell lets nothing in and a
  room no window sees gets only what bounces to it. The daylight map is scaled so the floor of the brightest window-lit room has a median
  of `ROOM_DAY` at level 1: one exposure for the whole flat, measured on the room that deserves it, never lifted for the dark ones. The
  base map (a weak sky everywhere) is gone; the viewer sets the sky's level from the sun's height (a city glow at night).
- **The sun is live.** One directional light with a shadow map (2048 px, 1024 on phones), drawn again only when the sun or the exterior
  moves. The flat casts it, so it comes in through the windows only, with its patch where the date and time put it (`exterior/sun.js`).
  The buildings around cast it at their real height (BD TOPO, from a copy that is not lowered; the flat's own building is left out) and so
  do the trees, on a layer only the shadow camera sees: what is drawn stays the quiet massing of ADR 8. The interior takes the light at
  its own strength (`uSun`) against the baked sky.
- **Neighbouring units.** `exterior.neighbours` lists the flats beside this one in its building (rects, cm): closed clay volumes at the
  flat's level, as high as the cut walls so they never hide it, full height for the sun.
- **Quality.** 512 samples; the OIDN pass is guided by baked albedo and normals, so it keeps edges and does not smear one island into its
  neighbour in the atlas; before packing each island is scaled by what it is (furniture 1.6, walls 0.9, the outside of the walls, faces
  against a wall and the ceiling about a tenth: the viewer never shows their bake). A lamp's map is grey: the viewer packs three per
  texture, one per channel, so phones keep every map at full size for a third of the memory. A lamp's light no longer carries the colour
  of what it bounced off (the daylight map does).
- **Viewpoint stops.** Still no free camera: four stops a quarter turn apart around the overview. A horizontal swipe on the 3D, the turn
  button or the arrow keys go to the next; the camera swings around its target (angle, distance, height) instead of cutting across the
  flat. Every framing (the overview, a room) is computed for the current stop, and the section follows the camera, so it holds at each.
  A room is framed with 30 cm around it (was 60).
- **Hierarchy and hints.** Home, rooms, zones, devices (the one floor of a flat is skipped): a yaml rect with `in: <room id>` is a zone of
  that room. A tap in the overview selects the whole room, a tap inside it a zone. The sheet shows the path (Home > room > zone), the
  zones and the lights below as chips, and fixtures with no entity as "not connected" instead of a count of 0. The rooms (the zones of the
  selected room) carry a small label; the floor under the pointer is tinted softly on hover and on press.

Rejected: sun-only maps baked at a few hours and blended by the slider (the sun's path changes with the date, so it needs a grid of
directions, several maps more and a longer bake; still wrong between two); a portal light with the world sky (the world still lights
every gap); an exposure lifted until the median texel is bright (it brightens the dark rooms with the rest); a free orbit (ADR 8).
