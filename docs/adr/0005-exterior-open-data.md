# 5. Exterior from open data

Optional. Buildings from OpenStreetMap, plus national open data where it exists (for France: IGN BD TOPO
heights, BD ORTHO aerial photo, LiDAR HD surface). Coordinates come from `.env`, never from the repo; data is
cached outside git. Paid or no-cache sources are out of scope.

Update (MD-S4-03): the exterior is now a clay massing model (extruded footprints, roads, instanced trees) and only OSM and BD TOPO heights are fetched. The BD ORTHO photo and LiDAR HD layers were dropped.
