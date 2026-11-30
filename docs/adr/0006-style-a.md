# 6. Style A: matte dollhouse, no textures, no KTX2

The owner wants a global view of the flat to watch Home Assistant, not a walk inside. Style A is a clean matte "clay" model
seen from above: flat palette colours (`style.palette`), no image textures, so no KTX2 and no Basis transcoder (the sample glb
went from 6.2 MB to 1.4 MB and the card runs without `'unsafe-eval'`). The light maps stay 8-bit WebP with a gain per map.
The viewer opens on an orbiting overview; walls between the camera and the rooms are cut to 1 m in the fragment shader from
the camera direction (not baked), back faces seen through the cut are painted as a flat cap. The sky is a gradient that follows
the sun; after sunset a dark style (C) dims the matte colours and the ambient so the lamps carry the scene. Lamp halos are
sprites instead of a bloom pass, so phones get them too. Exterior volumes fade into the horizon with fog.
