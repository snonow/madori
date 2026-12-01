# Exterior

Optional 3D surroundings for a home, from open data, as a clay massing model: extruded buildings, roads and low-poly trees in flat matte colours. They are context, like the surroundings of a car in a dashboard, and the engine fades them into fog. The tools live in
[`exterior/`](../exterior/README.md) and are described there. Decision: [ADR 5](adr/0005-exterior-open-data.md).

Coverage: the IGN layer (building height fallback) is French data. OpenStreetMap is worldwide, but
the tools have only been exercised in France; the rest of the world is untested.

## Sources and licences

| Data | Source | Licence |
|---|---|---|
| Buildings (height, levels), roads, trees | OpenStreetMap through Overpass | [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) |
| Building height fallback | IGN BD TOPO (Geoplateforme WFS) | [Licence Ouverte Etalab 2.0](https://www.etalab.gouv.fr/licence-ouverte-open-licence/) |

## Attribution rule

Anything that ships or displays an `exterior.glb` must show the strings in the `attribution` field of its `meta.json`:

- "(c) OpenStreetMap contributors" (ODbL)
- "IGN data, Licence Ouverte Etalab 2.0"

ODbL is a share-alike licence for the database: a derived database you publish must stay under ODbL.
A rendered view is a produced work and needs the credit, not the share-alike. If you publish the `.glb` itself, treat it
as a derived database and keep it under ODbL. This is a summary, not legal advice.

## Engine hook

`exterior.glb` has four nodes, each with one material whose `name` identifies its role: `clay` (buildings), `ground`,
`road` and `tree` (instanced with `EXT_mesh_gpu_instancing`, which three.js `GLTFLoader` reads). The materials are plain
`MeshStandardMaterial` colours with no texture and roughness 1, so the engine can swap or tint them by name, for example to
fade towards the fog colour with distance or to turn `tree` into a darker green in summer. The ground is flat at y = 0.

The viewer places the flat at its `floor` (metres above the street) inside the building the exterior extruded, and lowers every
building within 20 m of the flat, whole, to the flat's floor: the flat sits on its own building as on a plinth, and no neighbour
hides it. The volumes stay closed (no section, nothing floating at any angle) and no tree is drawn, so the context stays a quiet
massing ([ADR 8](adr/0008-fixed-camera.md)). The sun's shadow map still sees them as they are ([ADR 9](adr/0009-window-light-live-sun.md)):
every building but the flat's own at its real height, and the trees, cast their shadow on the windows; nothing is shadowed outside.

`exterior.neighbours` (`[[x, y, w, d], ...]`, cm in the flat's plan) are the units beside the flat in its building, which the open data
does not split: closed clay volumes at the flat's level, as high as the cut walls (so they never hide the flat), full height for the sun.
Without an exterior glb (or before it has
loaded) the viewer draws a plain plinth under the flat's footprint, `floor` metres deep, fading into the horizon colour.

## Good behaviour

The scripts send the user agent `madori-exterior/0.1`, wait one second between requests and cache every answer
in the output directory, which is never committed. Keep it that way: Overpass and the Geoplateforme are free public services.

## Your coordinates

The exact position of a home is personal data. `fetch.py` reads `MADORI_LAT` and `MADORI_LON` from the environment or
from a git-ignored `.env`, and the cache stays outside the repository. Do not commit an `exterior.glb`, a `meta.json` or a cache directory for a real home.

## Picking your flat on the block

`exterior.offset` says where the exterior's origin (the `lat`/`lon` it was fetched around) sits in your flat's plan, in cm; `floor`
is your floor's height above the street (m) and `rotation` turns the plan to the map (degrees clockwise from north to your plan's
+y). A rough `lat`/`lon` puts the flat somewhere on the right block, rarely in the right unit. To fix it:

1. Set `rotation` and `floor` first (the compass bearing your window wall faces, minus the facade's angle on the map if they differ).
2. Open the lab page with `?place` (for example `/lab/home/?place`).
3. Tap your unit on the building: the point you tap goes under the middle of the flat, and the page shows `"offset": [x, y]`.
   Tap again until the window wall sits on the right facade, between the right neighbours.
4. Copy the line into `exterior.offset` in your `madori.json` (or card config).

The tap moves the exterior only in the page: nothing is saved. Counting units helps: a unit is as wide as your flat along the
facade, so "second from the street" is one flat width from the end of the building.
