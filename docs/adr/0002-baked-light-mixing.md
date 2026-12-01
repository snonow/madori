# 2. Baked light maps, mixed live

Cycles bakes a base map, a daylight map and one white map per lamp. The shader computes
`albedo × (base + d·daylight + Σ map_i · rgb_i · intensity_i)` from live lamp states. Meshopt geometry, WebP
light maps (KTX2 textures until [ADR 6](0006-style-a.md)), render on demand. Budgets: ≤ 10 MB download, 60 fps on a mid-range phone, bake ≤ 45 min on a 4 GB GPU.
Moving furniture needs a rebake. Since [ADR 9](0009-window-light-live-sun.md): no base map, the daylight map is the sky through the
windows, and the sun is a live shadowed light.
