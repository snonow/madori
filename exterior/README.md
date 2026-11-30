# exterior

Optional 3D surroundings for a Madori home, from open data (see ADR 0005). France only for the IGN layers.

    cp exterior/.env.example .env        # your real coordinates; .env is git-ignored
    uv run exterior/fetch.py --lat 45.7578 --lon 4.8320 --radius 150 --out ~/.cache/madori/exterior/example/
    uv run exterior/build.py ~/.cache/madori/exterior/example/    # writes exterior.glb + updates meta.json
    node --test exterior/                                          # sun.js tests

`fetch.py` reads `MADORI_LAT` / `MADORI_LON` from env or `.env` when the flags are omitted. Data is cached in `--out`
(never committed); re-runs skip files already present. A source that is down is reported in `meta.json` and skipped.

## Sources and licences
| Data | Source | Licence |
|---|---|---|
| Buildings, height, levels, roof shape | OpenStreetMap via Overpass | ODbL 1.0 |
| Building height fallback (and footprints if OSM is down) | IGN BD TOPO, Geoplateforme WFS | Etalab 2.0 |
| Ground texture | IGN BD ORTHO, Geoplateforme WMS | Etalab 2.0 |
| Terrain (MNT) and surface (MNS), 50 cm | IGN LiDAR HD, Geoplateforme WMS | Etalab 2.0 |

If LiDAR HD does not cover the area, `meta.json` has `lidar_available: false` and the glb is extruded buildings on a flat,
ortho-textured plane. Height order: OSM `height`/`building:levels`, BD TOPO `hauteur`, LiDAR (nDSM), 9 m default.

## Attribution (required)
Anything shipping or showing `exterior.glb` must display the strings in `meta.json` `attribution`:
"(c) OpenStreetMap contributors" (ODbL) and "IGN data, Licence Ouverte Etalab 2.0". Requests use the User-Agent
`madori-exterior/0.1`, wait 1 s between calls and cache; keep it that way.

## Output frame
Metres, +Y up, +X east, north = -Z, origin at lat/lon, ground at the terrain height there (`meta.json` `frame`).
Look: facades are one shared 256 px window tile (4 m x 3 m, so 3 m per storey) tinted per building from `building:colour`,
else a warm palette nudged by the ortho roof colour; roofs take `roof:colour` or the ortho median under the footprint. Flat
roofs by default, `roof:shape` gabled/hipped/pyramidal modelled. Canopy is one low-poly crown per LiDAR nDSM maximum
(no raw surface, so no shards). The scene is cropped to a circle (r - 4 m) with a ground skirt; edge buildings are trimmed.
Budget 3 MB: `build.py` fails if the glb is larger (typically about 1 MB, mostly the ortho JPEG). `meta.json` `alignment` reports the best IoU shift between
building footprints and the LiDAR surface mask (0.5 m steps). `sun.js` gives the sun direction in this frame.
