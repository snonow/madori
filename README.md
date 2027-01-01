# Madori

間取り (*madori*, "floor plan"): a detailed 3D twin of your home for Home Assistant, built from a short YAML description.
Blender bakes the light of every lamp once; your browser mixes those light maps live from the states in Home Assistant.
Turn a lamp on and the room lights up. No GPU server, no streaming.

![The sample flat as a dollhouse at dusk, lit by its lamps](docs/img/hero.png)

**[Live demo](https://snonow.github.io/madori/)**: a fictional flat on an in-memory source, no Home Assistant needed.

## Features

- A Lovelace card (`custom:madori-card`) and a standalone page, both Lit web components in one file.
- Baked global illumination: each lamp has its own light map, mixed per frame by brightness and colour. Dimming and
  colour temperature are exact, not faked.
- Tap a room to drive all its lights at once (on/off, brightness, warm to cool, colour), or a lamp dot for that lamp. One dock: the time of day (the sun moves), all off, scenes. Cameras and motion sensors show where they are and what they see.
- Style A: a clean matte "clay" dollhouse seen from above, near walls cut down to 1 m, a sky that follows the sun and a dark
  night style after sunset where the lamps carry the scene. Real material colours (set in the YAML)
  with a cheap procedural wood, tile and fabric detail, under a soft grade.
- Runs on phones: a low quality mode (no post-processing, half-size light maps) is picked automatically. The sample is a 1.5 MB glb.
- The card reuses the Home Assistant connection it is given. It never asks for, receives or stores a token.
- Optional 3D surroundings from open data ([exterior](docs/exterior.md)).

## Quick start

1. In HACS, open the menu, **Custom repositories**, add `https://github.com/snonow/madori` as type **Dashboard**,
   then install **Madori**. HACS installs `madori-card.js` from the latest GitHub release.
2. Bake your home ([below](#describe-your-flat-in-yaml)) and copy the `.glb` to `/config/www/home.glb`
   (served as `/local/home.glb`).
3. Add the card:

```yaml
type: custom:madori-card
glb: /local/home.glb
bindings:
  light.living_room_ceiling: light
  light.bedside: light
scenes:
  - {name: Evening, entity: scene.evening}
```

Each binding key must match the `entity` of a lamp in your YAML. All options: [docs/card.md](docs/card.md).

## Describe your flat in YAML

Rooms, walls, doors, windows, furniture and lamps, in centimetres. A complete example is
[`examples/sample-flat.yaml`](examples/sample-flat.yaml); every field is in [docs/schema.md](docs/schema.md).

```yaml
height: 250
wall: 10
rooms:
  - {id: living, name: Living room, rect: [0, 0, 400, 300], floor: parquet}
walls:
  - [0, 0, 400, 0]
  - [400, 0, 400, 300]
  - [400, 300, 0, 300]
  - [0, 300, 0, 0]
lamps:
  - {id: ceiling, at: [200, 150, 205], kelvin: 2700, fixture: globe, entity: light.living_room_ceiling}
camera: {at: [30, 25, 140], look: [230, 200, 65]}
```

## Bake

```sh
uv run bake/madori_bake.py my-home.yaml out/    # writes out/my-home.glb
```

Needs Blender 4.5, `uv` and Node. The script is written for a CUDA GPU; see [docs/bake.md](docs/bake.md) for what
is verified on GPU and CPU, the CC0 asset cache and the licences.

## Exterior from open data

`exterior/` builds the buildings, terrain and aerial photo around your home from OpenStreetMap (ODbL) and IGN
(Etalab 2.0, France only for the IGN layers). Anything that shows it must credit the sources:
[docs/exterior.md](docs/exterior.md).

## Architecture

```mermaid
flowchart LR
  Y[home.yaml] --> B[bake/ Blender + glTF-Transform]
  B --> G[home.glb: meshes + one light map per lamp]
  HA[(Home Assistant)] --> S[sources/ states and commands]
  G --> E[engine/ three.js mixes the light maps]
  S --> E
  E --> C[card/ Lovelace card and lab page]
```

| Folder | Role |
|---|---|
| `bake/` | YAML to GLB: geometry, palette colours, Poly Haven (CC0) models, Cycles light maps (WebP), Meshopt |
| `engine/` | The viewer (three.js): mixes light maps, dollhouse cut, sky and night style, picking, camera flights |
| `sources/` | Where states come from (Home Assistant, mock) and how commands go back |
| `card/` | The HACS card and the lab page `app/` |
| `exterior/` | Optional open-data surroundings |

Decisions are recorded in [docs/adr](docs/adr/).

## Limits and roadmap

- One floor per YAML file, axis-aligned walls, point lamps only.
- `climate`, `cover`, `media_player` and `vacuum` are not drawn yet.
- The bake needs an NVIDIA CUDA GPU for a practical bake time; no Metal, HIP or OptiX path.
- Importing from Sweet Home 3D is planned, not implemented ([docs/sweet-home-3d.md](docs/sweet-home-3d.md)).
- Cameras (icon, field of view, stream) are tested on a mock only, never on a real camera.

Security: see [SECURITY.md](SECURITY.md) and the [review checklist](docs/security-review.md). Contributing:
[CONTRIBUTING.md](CONTRIBUTING.md). MIT licence; the bundled libraries keep theirs: [THIRD_PARTY.md](THIRD_PARTY.md).
