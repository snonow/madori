# Exterior

Optional 3D surroundings (buildings, terrain, aerial photo) for a home, from open data. The tools live in
[`exterior/`](../exterior/README.md) and are described there. Decision: [ADR 5](adr/0005-exterior-open-data.md).

Coverage: the IGN layers (building heights, aerial photo, LiDAR terrain) are French data. OpenStreetMap is worldwide, but
the tools have only been exercised in France; the rest of the world is untested.

## Sources and licences

| Data | Source | Licence |
|---|---|---|
| Buildings, height, levels, roof shape | OpenStreetMap through Overpass | [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) |
| Building height fallback, footprints if OSM is down | IGN BD TOPO (Geoplateforme WFS) | [Licence Ouverte Etalab 2.0](https://www.etalab.gouv.fr/licence-ouverte-open-licence/) |
| Ground texture | IGN BD ORTHO (Geoplateforme WMS) | Etalab 2.0 |
| Terrain and surface, 50 cm | IGN LiDAR HD (Geoplateforme WMS) | Etalab 2.0 |

## Attribution rule

Anything that ships or displays an `exterior.glb` must show the strings in the `attribution` field of its `meta.json`:

- "(c) OpenStreetMap contributors" (ODbL)
- "IGN data, Licence Ouverte Etalab 2.0"

ODbL is a share-alike licence for the database: a derived database you publish must stay under ODbL.
A rendered view is a produced work and needs the credit, not the share-alike. If you publish the `.glb` itself, treat it
as a derived database and keep it under ODbL. This is a summary, not legal advice.

## Good behaviour

The scripts send the user agent `madori-exterior/0.1`, wait one second between requests and cache every answer
in the output directory, which is never committed. Keep it that way: Overpass and the Geoplateforme are free public services.

## Your coordinates

The exact position of a home is personal data. `fetch.py` reads `MADORI_LAT` and `MADORI_LON` from the environment or
from a git-ignored `.env`, and the cache stays outside the repository. Do not commit an `exterior.glb`, a `meta.json` or a cache directory for a real home.
