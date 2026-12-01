"""python3 bake/test_bake.py: the bake's pure helpers (no Blender)."""
from madori_bake import inside

WALL = [(-5, -5, 5, 555)]  # the 10 cm wall x = 0 of the sample, cm
# the wall's outer face lies on the box side; after the weld its centre is -5 plus float noise: it must not count as inside
# (it did, so the face was deleted as an internal one and the wall had no outside)
assert not inside((-4.9999999, 275), WALL, 0.5)
assert inside((-4.9999999, 275), WALL)  # what the strict test said
assert inside((0, 275), WALL, 0.5)      # a face left in the middle of the wall is internal
assert not inside((-5.1, 275), WALL)
print("bake ok")
