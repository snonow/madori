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

from madori_bake import clashes
FLAT = {"height": 250, "wall": 10, "walls": [[0, 0, 400, 0], [0, 0, 0, 300]], "doors": [{"at": [200, 0], "w": 90, "h": 204}],
        "furniture": [{"id": "bed", "kind": "bed", "at": [100, 105], "size": [140, 200, 50]},
                      {"id": "table", "kind": "table", "at": [215, 100], "size": [100, 60, 75]},      # 10 cm into the bed
                      {"id": "lamp", "kind": "tablelamp", "at": [215, 100], "size": [14, 14, 30], "z": 75},  # stands on the table: touching is fine
                      {"id": "shelf", "kind": "nightstand", "at": [300, 10], "size": [80, 30, 80], "rot": 90},  # 30 x 80 once turned: 10 cm into the wall
                      {"id": "post", "kind": "block", "material": "steel", "at": [300, 200], "size": [2, 2, 90]},
                      {"id": "board", "kind": "block", "material": "steel", "at": [300, 200], "size": [40, 40, 2], "z": 40},  # one assembly
                      {"id": "rug", "kind": "rug", "at": [100, 105], "size": [160, 220, 2]},     # under the bed: meant
                      {"id": "rod", "kind": "block", "material": "wood", "at": [200, 0], "size": [80, 2, 2], "z": 200}]}    # across the doorway, inside the opening
assert set(clashes(FLAT)) == {("bed", "table"), ("shelf", "wall 0")}, clashes(FLAT)
print("clashes ok")
