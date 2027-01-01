# YAML schema

What `bake/madori_bake.py` reads. Every field below was checked against the code; a key the bake does not read is
listed as ignored, so you do not rely on it. [`examples/sample-flat.yaml`](../examples/sample-flat.yaml) is a full example.

**Units and axes**: centimetres. `x` to the right, `y` forward (into the plan), `z` up, origin wherever you like (usually a
corner). Rooms, walls and openings are axis aligned.

**Silent failures to know**: an unknown key is ignored, and a furniture item whose `kind` is not parametric and has no
usable `model` is skipped without a message. Check the bake log and the reference render.

## Top level

| Key | Required | Meaning |
|---|---|---|
| `height` | yes | Room height, cm. |
| `wall` | yes | Wall thickness, cm. |
| `rooms` | yes | List of floors, see below. |
| `walls` | yes | List of wall centre lines. |
| `lamps` | yes | List of lamps. At least one is needed for the light maps to mean anything. |
| `camera` | yes | First view and the reference render. |
| `doors`, `windows`, `furniture` | no | Default to empty. |
| `views` | no | Extra named camera views, copied unchanged into the GLB. The viewer already makes an `Overview` and one view per room. |
| `style` | no | `{palette, pattern}`: material colours and their procedural detail, see [`style`](#style). |
| `exposure` | no | A multiplier on the lamps' automatic exposure. The daylight has its own: the brightest window-lit room's floor sets it. |
| `probe` | no | `[x, y, z]` cm of the reflection probe. Default: the centre of the first room at z = 130. |
| `name` | ignored | The output name is the YAML file name without extension. |

## `rooms[]`

| Key | Required | Meaning |
|---|---|---|
| `rect` | yes | `[x, y, width, depth]` of the floor. |
| `floor` | yes | A material name. The sample uses `parquet` and `tile`; see [`style`](#style). |
| `name` | no | The room's name in the viewer: a room button, and a tap on that floor zooms to it. Default: `id`. |
| `id` | no | For humans, and the name when `name` is absent. |
| `in` | no | The `id` of the room this rect is a **zone** of (a kitchen corner of a living room, a shower in a bathroom). |

The hierarchy is home, rooms, zones, devices ([ADR 9](adr/0009-window-light-live-sun.md)). A flat has one floor, so the floor level is
skipped (the bake models one floor). A room is its own rect and the rects that name it in `in`: the viewer frames and tints them together,
its sheet drives the lights of all of them and lists the zones; a lamp belongs to the rect it stands in (or the nearest one).

The ceiling is one plane over the bounding box of all walls, hidden when seen from above.

## `walls[]`

Each wall is `[x0, y0, x1, y1]`, the centre line. It must be horizontal (`y0 == y1`) or vertical; a diagonal wall is
treated as vertical and comes out wrong. Skirting and door architraves go on the room side only, so an outer wall has none outside. Walls may touch
and cross; the bake welds them.

## `doors[]` and `windows[]`

| Key | Required | Meaning |
|---|---|---|
| `at` | yes | `[x, y]` on a wall centre line (within 1 cm, and inside the wall's length). An opening that matches no wall is dropped silently. |
| `w` | yes | Width, cm. |
| `h` | yes | Height, cm. |
| `sill` | no | Height of the bottom, cm. Doors: `0`. Windows: `90`. |
| `open` | no | Doors: how far the leaf is open, degrees. `0` = closed. Default `72`. |
| `hinge` | no | Doors: `start` (the jamb at the low x or y end of the opening) or `end`. Default `start`. |
| `leaf` | no | Doors: `false` draws the frame and the opening, no leaf (a door that always stands open only hides the rooms from above). Default `true`. |
| `curtain` | no | Windows: `false` leaves the pair of curtains out, for windows side by side that share one pair (add it with kind `curtain`). Default `true`. |
| `swing` | no | Doors: `1`, the leaf opens toward +y (a wall along x) or +x (a wall along y); `-1`, the other side. Default `1`. |

Doors get an architrave and a leaf, hinged on the face of the side it opens to. Windows get a frame, glass, a sill board and pleated curtains drawn open on a rail; a window 100 cm
or wider also gets a middle mullion.

## `furniture[]`

| Key | Required | Meaning |
|---|---|---|
| `kind` | yes | Selects a parametric piece, see below. |
| `at` | yes | `[x, y]` of the footprint centre. |
| `size` | yes | `[width, depth, height]`. For a model, the box the model is stretched to fit (not uniform: it is scaled per axis). |
| `z` | no | Height of the base, cm, to stand on a surface. Default `0`. |
| `model` | no | A model id listed under `models:` in `bake/assets.yaml` (Poly Haven, CC0). It replaces the parametric piece. |
| `material` | no | A model: paint it all in this material instead of its `paint` in `assets.yaml`. Kind `block`: its material. |
| `rot` | no | Degrees about `z`, around the footprint centre; `0` = front toward -y, `90` = toward +x. Default `0`. |
| `wall` | no | Kind `tv`: `true` hangs it on the wall behind its footprint (no stand). |
| `panels` | no | Kind `noren`: how many cloths hang from the rod. Default `2`. |
| `drawers` | no | Kind `bed`: a storage bed, this many drawers on each long side; its base in `material`, its cover in `duvet`. |
| `tris` | no | Triangle cap for a model, decimated above it. Default `8000`. |
| `id` | ignored | For humans. |

Parametric kinds: `sofa`, `armchair`, `table`, `bed`, `nightstand`, `wardrobe`, `counter`, `plant`, `rug`, `throw`, `books`,
`floorlamp`, `tablelamp`, `pendant`, `tv`, `radiator`, `towel_radiator`, `curtain`, `noren`, `closet`, `cabinet`, `rack`, `chair`, `stool`, `mirror`, `wc`, `basin`, and `block` (a plain box of its
`material`).
The props, front toward -y and back against a wall on +y:

| Kind | What it draws (`size` is its box) |
|---|---|
| `table` | A top `top_h` cm thick (default 3) on four square legs of `leg` cm (default 5), in `material` (default `wood`). |
| `armchair` | A lounge chair: wood legs, a soft seat and cushion, rounded arms, a back leaning 12 degrees. |
| `tv` | A 3 cm black slab with a screen glass (`black`, `screen`) on a small foot, or hung at the back with `wall: true`. |
| `radiator` | A white panel radiator (`radiator`) 3 cm off the wall; the viewer draws its vertical ribs (pattern `ribs`). Use `z` for its height above the floor. |
| `towel_radiator` | A ladder: two rails and horizontal tubes in groups of five, 5 cm off the wall. |
| `curtain` | A sheer with soft, uneven folds that flare at the hem, on a rail along x, from `size` height down to 2 cm above the floor. Windows get a pair of these by themselves. |
| `noren` | A split curtain: a rod along x, `size` wide, at `z + size[2]`, and `panels` cloths (its `material`) hanging down to `z`. |
| `cabinet` | A box with flat fronts in a grid: `cols` and `rows` (a number, or a list of proportions; rows count from the bottom), `front` and `material` (default `laminate`), `handles: false`, `top` (a worktop's material), `base` (a recessed plinth, cm). `open: true` makes every compartment an open shelf, `open: [[col, row], ...]` some of them. |
| `rack` | An open frame: four posts and `levels` boards (default 3) in `material`, the boards in `board`. |
| `chair` | A moulded shell (`material`, default `sofa`) on four splayed wood legs. |
| `stool` | A round wood seat on three splayed legs. |
| `mirror` | An oval mirror in a thin frame (`material`, default `wood`), against the wall behind it. |
| `wc`, `basin` | A close-coupled toilet; a washbasin top with a sunken bowl and a tap (`material`, default `ceramic`), to stand on a `cabinet`. |
| `closet` | A built-in wardrobe filling a recess: two white sliding doors on offset tracks, a head track, slim pulls. Part of the walls: the dollhouse cuts it with them. |

Any other `kind` (the sample uses `frame`, `vase`, `basket` and `succulent`) draws something only when it has a `model`. A model is placed with its front toward -y before `rot`.

Models available out of the box: `modern_arm_chair_01`, `modern_coffee_table_01`, `side_table_01`,
`potted_plant_04`, `ceramic_vase_01`, `wicker_basket_02`, `hanging_picture_frame_01`.
Adding one means adding its Poly Haven id and its `paint` (palette material) to `assets.yaml`.

## `lamps[]`

Each lamp is one point light (radius 8 cm) with its own light map, grey (the viewer tints it with the lamp's colour and packs three per texture).

| Key | Required | Meaning |
|---|---|---|
| `id` | yes | Unique name. It names the light map and the glTF nodes `lamp_<id>` and `fixture_<id>`. |
| `at` | yes | `[x, y, z]` cm. |
| `kelvin` | no | Colour temperature of the baked colour. Default `3000`. |
| `level` | no | Brightness the viewer starts with (1 = full), also used for this lamp in the reflection probe. The light map itself is always baked at full power, so `level` can be changed later without a rebake only through the viewer. Default `1`. |
| `fixture` | no | The visible emissive part: `globe` (sphere, `size` cm across, default 26), `spot` (disc in the ceiling), `dome` (a flush ceiling light, 30 cm), `bar` (a light bar on a wall: `length` cm, default 20, shining along `facing` [dx, dy]; an area light), `none` (nothing, a model is the shade). Anything else, or absent, gives a table-lamp frustum shade, `size` cm wide, default 22. |
| `entity` | no | The Home Assistant entity the card binds this lamp to, for example `light.living_room_ceiling`. Default empty: the lamp cannot be controlled from the card, and its room's sheet counts it as a fixture not connected. |

The bake prints a warning for every two furniture footprints, or a footprint and a wall, that go more than 1 cm into each other
(outside door and window openings; rugs, throws and blocks of one material are exempt): something drawn through something else.

## `camera` and `views`

`camera: {at: [x, y, z], look: [x, y, z], elevation: 55}` is the first view and the reference render.
`camera` also sets the fixed angle of the dollhouse (the overview and every room framing): the viewer looks at the flat along
`look - at` in plan, from `elevation` degrees up (default 55), and from the three other viewpoint stops a quarter turn apart
([ADR 9](adr/0009-window-light-live-sun.md)). There is no free camera ([ADR 8](adr/0008-fixed-camera.md)).
`views: {Name: {position: [x, y, z], target: [x, y, z]}}` are extra named views; the card shows them next to `Overview` and the
rooms, and flies between them. Values are centimetres in the same axes as the plan.

## `style`

One look ([ADR 7](adr/0007-looks.md)): real material colours, matte, no image texture, plus a cheap procedural detail the
viewer draws per material (wood planks, grain, tile grout, fabric weave, radiator ribs) and a soft grade.

```yaml
style:
  palette: {sofa: "#7d8d99"}        # material name -> sRGB hex
  pattern: {lino: planks}           # material name -> planks | grain | tiles | weave | ribs | reed (fine streaks: woven vinyl, lino)
  cut: [wall_tile]                  # materials the dollhouse cuts with the walls (what clads them)
```

| Material | Default | pattern | Used for |
|---|---|---|---|
| `plaster`, `ceiling` | `#ebe6de`, `#efebe4` | | walls, ceiling |
| `trim`, `frame` | `#f3f0ea` | | skirting, plinths, door and window frames, doors |
| `curtain`, `rail` | `#eeebe4`, `#8c8f94` | weave, - | curtains and their rails (cut with the walls) |
| `parquet` | `#b8875a` | planks | floors (oak) |
| `tile` | `#c9c3b8` | tiles | floors, worktops, splashbacks |
| `wood`, `laminate` | `#c48a55`, `#ece8e1` | grain, - | furniture (honey oak, white) |
| `sofa`, `bed`, `rug` | `#7d8d99`, `#f3f1ec`, `#cdbb9f` | weave | fabrics |
| `ceramic`, `leaf`, `ink`, `clay` | `#f3f1ed`, `#557d4a`, `#2b2d31`, `#b4673f` | | pots, plants, dark and terracotta accents |
| `metal`, `brass` | `#8c8f94`, `#b8955a` | | handles, lamp stands (metallic) |
| `mirror` | `#cfd8da` | | mirror glass |
| `black`, `screen`, `radiator` | `#1f2023`, `#0d0e11`, `#f2f1ed` | -, -, ribs | TV body and glass, radiators |

Any other name (in `floor`, a block's `material`, a model's `paint`) is a material of its own with the `plaster` colour unless
the palette names it. `presets: {name: [hex, roughness, metallic]}` and `finish: {surface: name}` are older, still read; `finish` sets
the colour only, the material keeps the surface name (the viewer cuts `plaster`, `frame`, `curtain` and `rail` by name, and
draws the pattern of the surface name).

The bake adds two materials of its own, for what the dollhouse cut exposes: `shell`, the outside faces of the walls and window
frames (no room in front of them; the viewer lights them like the exterior clay, by the sky, since they are outside the light
maps; colour of `plaster` unless the palette names `shell`), and `cap`, furniture faces pressed against a wall (lit the same way).

## What the bake does not model

Multiple floors, slanted or curved walls, ceiling lights other than point lamps, and stairs.
