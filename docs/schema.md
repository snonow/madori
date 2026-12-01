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
| `style` | no | `{palette: {name: "#rrggbb"}}`: the colour of any material below. |
| `probe` | no | `[x, y, z]` cm of the reflection probe. Default: the centre of the first room at z = 130. |
| `name` | ignored | The output name is the YAML file name without extension. |

## `rooms[]`

| Key | Required | Meaning |
|---|---|---|
| `rect` | yes | `[x, y, width, depth]` of the floor. |
| `floor` | yes | A material name. The sample uses `parquet` and `tile`; see [`style`](#style). |
| `name` | no | The room's name in the viewer: a room button, and a tap on that floor zooms to it. Default: `id`. |
| `id` | no | For humans, and the name when `name` is absent. |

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

Doors get an architrave and a leaf ajar at 72 degrees. Windows get a frame, glass, a sill board and curtains; a window 100 cm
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
| `rot` | no | Degrees about `z`. **Models only**; parametric pieces ignore it. Default `0`. |
| `tris` | no | Triangle cap for a model, decimated above it. Default `8000`. |
| `id` | ignored | For humans. |

Parametric kinds: `sofa`, `table`, `bed`, `nightstand`, `wardrobe`, `counter`, `plant`, `rug`, `throw`, `books`,
`floorlamp`, `tablelamp`, `pendant`. Any other `kind` (the sample uses `frame`, `vase`, `basket` and `succulent`) draws something only when it has a `model`. A model is placed with its front toward -y before `rot`.

Models available out of the box: `modern_arm_chair_01`, `modern_coffee_table_01`, `side_table_01`,
`potted_plant_04`, `ceramic_vase_01`, `wicker_basket_02`, `hanging_picture_frame_01`.
Adding one means adding its Poly Haven id and its `paint` (palette material) to `assets.yaml`.

## `lamps[]`

Each lamp is one point light (radius 8 cm) with its own light map.

| Key | Required | Meaning |
|---|---|---|
| `id` | yes | Unique name. It names the light map and the glTF nodes `lamp_<id>` and `fixture_<id>`. |
| `at` | yes | `[x, y, z]` cm. |
| `kelvin` | no | Colour temperature of the baked colour. Default `3000`. |
| `level` | no | Brightness the viewer starts with (1 = full), also used for this lamp in the reflection probe. The light map itself is always baked at full power, so `level` can be changed later without a rebake only through the viewer. Default `1`. |
| `fixture` | no | The visible emissive part: `globe` (sphere, 13 cm radius), `spot` (disc in the ceiling), `none` (nothing, a model is the shade). Anything else, or absent, gives a table-lamp frustum shade. |
| `entity` | no | The Home Assistant entity the card binds this lamp to, for example `light.living_room_ceiling`. Default empty (the lamp then cannot be controlled from the card). |

## `camera` and `views`

`camera: {at: [x, y, z], look: [x, y, z]}` is the first view and the reference render.
`camera` also sets the direction of the overview: the viewer looks at the flat along `look - at`, from 50 degrees up.
`views: {Name: {position: [x, y, z], target: [x, y, z]}}` are extra named views; the card shows them next to `Overview` and the
rooms, and flies between them. Values are centimetres in the same axes as the plan.

## `style`

Style A is flat and matte: every surface is one colour, no image texture. `style.palette` maps a material name to an sRGB hex
colour; anything left out keeps its default (in `bake/madori_bake.py`).

```yaml
style:
  palette: {plaster: "#eeece8", parquet: "#d9c7aa", sofa: "#8e9cab"}
```

| Material | Default | Used for |
|---|---|---|
| `plaster`, `ceiling` | `#eeece8` | walls, ceiling |
| `trim` | `#f5f4f1` | skirting, plinths, ceiling roses |
| `frame`, `curtain`, `rail` | `#f5f4f1`, `#e8e6e1`, `#a4a4a8` | door and window frames, doors, curtains and their rails (cut with the walls) |
| `parquet`, `tile` | `#d9c7aa`, `#e6e8e8` | floors (light oak), worktops |
| `wood`, `laminate` | `#d4c2a6`, `#e4dccf` | furniture (light oak) |
| `sofa`, `bed`, `rug` | `#8e9cab`, `#eeedea`, `#dcd8d0` | fabrics |
| `ceramic`, `leaf`, `ink`, `clay` | `#f2f0ec`, `#98a998`, `#5f6266`, `#b99a86` | pots, plants, dark and terracotta accents |
| `metal`, `brass` | `#a4a4a8`, `#c2a878` | handles, lamp stands (metallic) |

Any other name (in `floor`, a block's `material`, a model's `paint`) is a material of its own with the `plaster` colour unless
the palette names it. `presets: {name: [hex, roughness, metallic]}` and `finish: {surface: name}` are older, still read; `finish` sets
the colour only, the material keeps the surface name (the viewer cuts `plaster`, `frame`, `curtain` and `rail` by name).

The bake adds two materials of its own, for what the dollhouse cut exposes: `shell`, the outside faces of the walls and window
frames (no room in front of them; the viewer lights them like the exterior clay, by the sky, since they are outside the light
maps; colour of `plaster` unless the palette names `shell`), and `cap`, furniture faces pressed against a wall (lit the same way).

## What the bake does not model

Multiple floors, slanted or curved walls, ceiling lights other than point lamps, and stairs.
