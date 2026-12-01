# /// script
# requires-python = ">=3.10"
# dependencies = ["numpy", "shapely>=2", "trimesh", "mapbox-earcut", "pyproj"]
# ///
"""Build one clay-massing exterior.glb (< 1 MB) from the cache written by fetch.py.
Frame: metres, +Y up, +X east, north = -Z. Materials (engine hook): clay, ground, road, tree."""
import argparse, json, re, struct
from pathlib import Path
import numpy as np, trimesh
from pyproj import Transformer
from shapely.geometry import LineString, Point, Polygon, shape
from shapely.ops import unary_union

BUDGET = 1_000_000
COLOURS = dict(clay="#E9E5DF", ground="#D9D4CC", road="#C8C5C0", tree="#A3B18A")  # sRGB
ROAD_W = dict(motorway=12, trunk=12, primary=10, secondary=8, tertiary=7, residential=6, unclassified=6, service=3.5,
              pedestrian=5, footway=2, path=2, steps=2, cycleway=2.5, living_street=5)
ap = argparse.ArgumentParser()
ap.add_argument("cache")
d = Path(ap.parse_args().cache).expanduser()
meta = json.loads((d / "meta.json").read_text())
cx, cy = meta["lambert93_center"]
R = meta["radius_m"] - 4
to_l93 = Transformer.from_crs(4326, 2154, always_xy=True).transform
disc = Point(0, 0).buffer(R, 64)


def local(pts):  # [(lon, lat)] -> [(east, north)] in metres from the origin
    e, n = to_l93([p[0] for p in pts], [p[1] for p in pts])
    return list(zip(np.array(e) - cx, np.array(n) - cy))


def num(s):
    m = re.match(r"[\d.]+", str(s or ""))
    return float(m.group()) if m else None


def lin(c):  # "#rrggbb" sRGB -> linear RGBA floats (glTF baseColorFactor)
    v = np.array([int(c[i:i + 2], 16) for i in (1, 3, 5)]) / 255
    return [*(((v + 0.055) / 1.055) ** 2.4).tolist(), 1.0]


def mat(name):
    return trimesh.visual.material.PBRMaterial(name=name, baseColorFactor=lin(COLOURS[name]), metallicFactor=0, roughnessFactor=1)


def flat(poly, y):  # triangulated polygon at height y, glTF frame (x, y, -north)
    v, f = trimesh.creation.triangulate_polygon(poly, engine="earcut")
    return trimesh.Trimesh(np.c_[v[:, 0], np.full(len(v), y), -v[:, 1]], f, process=False)


def polys(g):
    return [g] if g.geom_type == "Polygon" else [p for p in getattr(g, "geoms", []) if p.geom_type == "Polygon"]


osm = json.loads((d / "osm.json").read_text())["elements"] if (d / "osm.json").exists() else []
bd = []  # BD TOPO footprints with height: height fallback
if (d / "bdtopo.json").exists():
    for f in json.loads((d / "bdtopo.json").read_text())["features"]:
        h = f["properties"].get("hauteur")
        g = shape(f["geometry"])
        if h:
            bd += [(Polygon(local(list(p.exterior.coords))), float(h)) for p in (g.geoms if g.geom_type == "MultiPolygon" else [g])]


def height(p, tags):
    h = num(tags.get("height")) or (num(tags.get("building:levels")) or 0) * 3
    if h:
        return h, "osm"
    best = max(((p.intersection(q).area, hh) for q, hh in bd if p.intersects(q)), default=(0, 0))
    return (best[1], "bdtopo") if best[0] > 0.3 * p.area else (9.0, "default")


bmesh, heights, roads, trees = [], {}, [], []
for el in osm:
    t, g = el.get("tags", {}), el.get("geometry")
    if el["type"] == "node" and t.get("natural") == "tree":
        trees.append(local([(el["lon"], el["lat"])])[0])
    elif el["type"] == "way" and t.get("natural") == "tree_row" and g:
        ln = LineString(local([(q["lon"], q["lat"]) for q in g]))
        trees += [(p.x, p.y) for p in (ln.interpolate(s) for s in np.arange(0, ln.length, 7))]
    elif "highway" in t and el["type"] == "way" and g and len(g) > 1:
        w = ROAD_W.get(t["highway"])
        pts = local([(q["lon"], q["lat"]) for q in g])
        if w:
            roads.append(Polygon(pts) if t.get("area") == "yes" and len(pts) > 3 else LineString(pts).buffer(w / 2, cap_style=2))
    elif "building" in t:
        rings = [g] if el["type"] == "way" else [m["geometry"] for m in el.get("members", []) if m.get("role") == "outer" and "geometry" in m]
        for r in rings:
            if len(r) >= 4 and r[0] == r[-1]:
                p = Polygon(local([(q["lon"], q["lat"]) for q in r]))
                if p.is_valid and p.area > 4 and disc.contains(p.centroid):
                    h, hs = height(p, t)
                    heights[hs] = heights.get(hs, 0) + 1
                    # 5 cm in: two buildings sharing a wall get no coplanar faces (they would flicker where the viewer cuts them open)
                    q = p.buffer(-0.05, join_style="mitre")
                    m = trimesh.creation.extrude_polygon(q if q.geom_type == "Polygon" else p, h)  # z up, x east, y north
                    m.vertices = m.vertices[:, [0, 2, 1]] * [1, 1, -1]  # -> glTF (x, up, -north): a rotation, winding kept
                    bmesh.append(m)

trees = [t for t in trees if disc.contains(Point(t))]
rd = unary_union(roads).intersection(disc) if roads else None


def tree_proto():  # unit tree: thin stem + low-poly canopy, ~6 m tall at scale 1
    stem = trimesh.creation.cylinder(radius=0.12, height=2.2, sections=6, transform=trimesh.transformations.translation_matrix([0, 1.1, 0]))
    crown = trimesh.creation.icosphere(subdivisions=1, radius=1.6)
    crown.apply_translation([0, 3.6, 0])
    return trimesh.util.concatenate([stem, crown])


def instance(glb, pts):  # add EXT_mesh_gpu_instancing (translation + scale) to the node named "trees"
    n = struct.unpack("<I", glb[12:16])[0]
    j, bn = glb[20:20 + n], glb[28 + n:]
    bn = bn[:struct.unpack("<I", glb[20 + n:24 + n])[0]]
    j = json.loads(j)
    h = np.array([0.75 + 0.5 * ((round(x * 7) + round(y * 13)) % 10) / 10 for x, y in pts], np.float32)  # size variety
    tr = np.array([(x, 0, -y) for x, y in pts], np.float32)
    sc = np.repeat(h[:, None], 3, 1)
    bn += b"\0" * (-len(bn) % 4)
    attrs = {}
    for k, a in (("TRANSLATION", tr), ("SCALE", sc)):
        j["bufferViews"].append(dict(buffer=0, byteOffset=len(bn), byteLength=a.nbytes))
        j["accessors"].append(dict(bufferView=len(j["bufferViews"]) - 1, componentType=5126, count=len(a), type="VEC3",
                                   **({"min": a.min(0).tolist(), "max": a.max(0).tolist()} if k == "TRANSLATION" else {})))
        attrs[k] = len(j["accessors"]) - 1
        bn += a.tobytes()
    next(n for n in j["nodes"] if n.get("name") == "trees")["extensions"] = {"EXT_mesh_gpu_instancing": {"attributes": attrs}}
    j["extensionsUsed"] = [*j.get("extensionsUsed", []), "EXT_mesh_gpu_instancing"]
    j["buffers"][0]["byteLength"] = len(bn)
    js = json.dumps(j, separators=(",", ":")).encode()
    js += b" " * (-len(js) % 4)
    return struct.pack("<III", 0x46546C67, 2, 28 + len(js) + len(bn)) + struct.pack("<II", len(js), 0x4E4F534A) + js + struct.pack("<II", len(bn), 0x004E4942) + bn


scene = trimesh.Scene()


def put(name, geom, material):
    geom.visual = trimesh.visual.TextureVisuals(material=material)
    scene.add_geometry(geom, node_name=name, geom_name=name)


put("ground", flat(disc, 0), mat("ground"))
if rd is not None and not rd.is_empty:
    put("roads", trimesh.util.concatenate([flat(p, 0.05) for p in polys(rd)]), mat("road"))
if bmesh:
    put("buildings", trimesh.util.concatenate(bmesh), mat("clay"))
if trees:
    put("trees", tree_proto(), mat("tree"))
glb = scene.export(file_type="glb")
if trees:
    glb = instance(glb, trees)
assert len(glb) <= BUDGET, f"exterior.glb is {len(glb)} bytes, over the {BUDGET} budget"
(d / "exterior.glb").write_bytes(glb)
meta.update(footprint_source="osm", buildings=len(bmesh), trees=len(trees), height_sources=heights, glb_bytes=len(glb))
(d / "meta.json").write_text(json.dumps(meta, indent=1))
print(json.dumps(dict(glb=str(d / "exterior.glb"), bytes=len(glb), buildings=len(bmesh), trees=len(trees), heights=heights), indent=1))
