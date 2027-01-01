# 6. Style A: matte dollhouse, no textures, no KTX2

The owner wants a global view of the flat to watch Home Assistant, not a walk inside. Style A is a clean matte "clay" model
seen from above: flat palette colours (`style.palette`), no image textures, so no KTX2 and no Basis transcoder (the sample glb
went from 6.2 MB to 1.4 MB and the card runs without `'unsafe-eval'`). The light maps stay 8-bit WebP with a gain per map.
The viewer opens on an orbiting overview; walls between the camera and the rooms are cut to 1 m in the fragment shader from
the camera direction (not baked), back faces seen through the cut are painted as a flat cap. The sky is a gradient that follows
the sun; after sunset a dark style (C) dims the matte colours and the ambient so the lamps carry the scene. Lamp halos are
sprites instead of a bloom pass, so phones get them too. Exterior volumes fade into the horizon with fog.

Polish (MD-S4-04): the outside faces of the walls are outside the light maps, so the bake tags them `shell` (and furniture faces
pressed against a wall `cap`) and the viewer lights them like the exterior clay, from the sky fill; the section cap is a dark
poche. The cut edge is antialiased with alpha to coverage (no extra pass). Lamp colours keep 55 % of their tint so warm bulbs do
not turn the matte palette orange; the default palette is off-white, light oak and blue-grey. The flat sits on its building, cut
down to its floor around it, or on a plain plinth without an exterior.

The pale palette was replaced by one realistic, softly graded look: [ADR 7](0007-looks.md).
