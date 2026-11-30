# exterior

Optional 3D surroundings for a Madori home, from open data (see ADR 0005), as a clay massing model: context, not detail.

    cp exterior/.env.example .env        # your real coordinates; .env is git-ignored
    uv run exterior/fetch.py --lat 45.7578 --lon 4.8320 --radius 150 --out ~/.cache/madori/exterior/example/
    uv run exterior/build.py ~/.cache/madori/exterior/example/    # writes exterior.glb + updates meta.json
    node --test exterior/                                          # sun.js tests

`fetch.py` reads `MADORI_LAT` / `MADORI_LON` from env or `.env` when the flags are omitted. Data is cached in `--out`
(never committed); re-runs skip files already present. A source that is down is reported in `meta.json` and skipped.

## Sources and licences
| Data | Source | Licence |
|---|---|---|
| Buildings (height, levels), roads, trees | OpenStreetMap via Overpass | ODbL 1.0 |
| Building height fallback | IGN BD TOPO, Geoplateforme WFS | Etalab 2.0 |

Height order: OSM `height` / `building:levels` (3 m each), BD TOPO `hauteur`, 9 m default. BD TOPO is French only; elsewhere
the default applies. No aerial photo, no LiDAR, no image texture.

## Attribution (required)
Anything shipping or showing `exterior.glb` must display the strings in `meta.json` `attribution`:
"(c) OpenStreetMap contributors" (ODbL) and "IGN data, Licence Ouverte Etalab 2.0". Requests use the User-Agent
`madori-exterior/0.1`, wait 1 s between calls and cache; keep it that way.

## Output
Metres, +Y up, +X east, north = -Z, origin at lat/lon, flat ground at y = 0 (`meta.json` `frame`), cropped to a circle of
radius - 4 m. Four meshes, one flat matte material each (the material `name` is the engine hook, see `docs/exterior.md`):
`clay` buildings (extruded footprints, off-white), `ground`, `road` (flat bands 5 cm above the ground), `tree` (one
low-poly stem + canopy prototype, placed with `EXT_mesh_gpu_instancing`). Budget 1 MB, enforced by `build.py` (typically
about 100 KB). `sun.js` gives the sun direction in this frame.
