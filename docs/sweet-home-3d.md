# Sweet Home 3D

**Status: planned, not implemented.**

Madori has no importer for Sweet Home 3D (`.sh3d`) files today. There is no code for it in this repository, so nothing here
has been tested against a real `.sh3d` file, and no claim is made that one converts.

What is true today:

- The plan format is the [YAML schema](schema.md). You can write it by hand, in centimetres.
- Sweet Home 3D's walls, rooms, doors and windows map conceptually to `walls`, `rooms`, `doors` and `windows`. Lamps,
  Home Assistant entities and the bake settings have no equivalent in it and would be added by hand.

What is not covered, and would need design before it is promised: furniture and its models (Madori uses CC0 Poly Haven
models or parametric pieces, not the Sweet Home 3D catalogue, whose licences differ), sloped or curved walls and
multiple levels (the bake supports neither), and textures.

If you want this, open a feature request with a small `.sh3d` file you are allowed to share.
