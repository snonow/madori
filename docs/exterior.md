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

The viewer places the flat at its `floor` (metres above the street) inside the building the exterior extruded, and cuts every
building down to the flat's floor within 25 m of it: the flat sits on its own building as on a plinth, and no neighbour hides it.
The section is closed by painting the back faces seen through the cut as a roof. Without an exterior glb (or before it has
loaded) the viewer draws a plain plinth under the flat's footprint, `floor` metres deep, fading into the horizon colour.

## Good behaviour

The scripts send the user agent `madori-exterior/0.1`, wait one second between requests and cache every answer
in the output directory, which is never committed. Keep it that way: Overpass and the Geoplateforme are free public services.

## Your coordinates

The exact position of a home is personal data. `fetch.py` reads `MADORI_LAT` and `MADORI_LON` from the environment or
from a git-ignored `.env`, and the cache stays outside the repository. Do not commit an `exterior.glb`, a `meta.json` or a cache directory for a real home.
