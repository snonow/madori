# /// script
# requires-python = ">=3.10"
# dependencies = ["numpy", "shapely>=2", "trimesh", "mapbox-earcut", "tifffile", "pillow", "pyproj", "scipy", "networkx"]
# ///
"""Build one exterior.glb (<= 3 MB) from the cache written by fetch.py. Frame: metres, +Y up, +X east, north = -Z."""
import argparse, json, re, sys
from pathlib import Path
import numpy as np, tifffile, trimesh
from PIL import Image
from pyproj import Transformer
from shapely import contains_xy
from shapely.geometry import Polygon, shape
import shapely

BUDGET = 3_000_000
PX = 0.5  # LiDAR grid, metres
MIN_H = 2.5  # nDSM threshold for "building or tree"
ap = argparse.ArgumentParser()
ap.add_argument("cache")
a = ap.parse_args()
d = Path(a.cache).expanduser()
meta = json.loads((d / "meta.json").read_text())
cx, cy = meta["lambert93_center"]
R = meta["radius_m"]
to_l93 = Transformer.from_crs(4326, 2154, always_xy=True).transform
loc = lambda x, y: (x - cx, -(y - cy))  # L93 -> local (east, south); vectorised-safe
lidar = meta["lidar_available"]

if lidar:
    mns, mnt = (tifffile.imread(d / f).astype(np.float64) for f in ("mns.tif", "mnt.tif"))
    n = mns.shape[0]
    ndsm = np.clip(mns - mnt, 0, None)
    z0 = mnt[n // 2, n // 2]
    # pixel centres in local coords (row 0 = north)
    ix = (np.arange(n) + 0.5) * PX - R
    X, Z = np.meshgrid(ix, ix)  # Z grows with row = southward = +Z, matches north=-Z


def ground(x, z):  # terrain height (relative to z0) at local x,z
    if not lidar:
        return 0.0
    c = np.clip(((np.asarray(x) + R) / PX).astype(int), 0, n - 1)
    r = np.clip(((np.asarray(z) + R) / PX).astype(int), 0, n - 1)
    return mnt[r, c] - z0


def poly_local(pts):  # [(lon, lat)] -> shapely polygon in local frame
    e, nn = to_l93([p[0] for p in pts], [p[1] for p in pts])
    return Polygon(list(zip(np.array(e) - cx, -(np.array(nn) - cy))))


# footprints: (polygon, tags)
bd = []
if (d / "bdtopo.json").exists():
    for f in json.loads((d / "bdtopo.json").read_text())["features"]:
        for g in shape(f["geometry"]).geoms if f["geometry"]["type"] == "MultiPolygon" else [shape(f["geometry"])]:
            bd.append((shapely.transform(g, lambda c: np.c_[to_l93(c[:, 0], c[:, 1])[0] - cx, -(np.array(to_l93(c[:, 0], c[:, 1])[1]) - cy)]), f["properties"]))
foot = []
if (d / "osm.json").exists():
    for el in json.loads((d / "osm.json").read_text())["elements"]:
        rings = [el["geometry"]] if el["type"] == "way" else [m["geometry"] for m in el.get("members", []) if m.get("role") == "outer" and "geometry" in m]
        for g in rings:
            if len(g) >= 4 and g[0] == g[-1]:  # closed rings only
                p = poly_local([(q["lon"], q["lat"]) for q in g])
                if p.is_valid and p.area > 4:
                    foot.append((p, el.get("tags", {}), "osm"))
    src = "osm"
if not foot:  # fallback: BD TOPO footprints
    foot = [(p, {}, "bdtopo") for p, _ in bd if p.is_valid and p.area > 4]
    src = "bdtopo"
foot = [f for f in foot if abs(f[0].centroid.x) < R and abs(f[0].centroid.y) < R]


def num(s):
    m = re.match(r"[\d.]+", str(s or ""))
    return float(m.group()) if m else None


def height(p, tags):
    h = num(tags.get("height")) or (num(tags.get("building:levels")) or 0) * 3 or None
    if h:
        return h, "osm"
    best = max(((p.intersection(q).area, pr) for q, pr in bd if p.intersects(q)), default=(0, None), key=lambda t: t[0])
    if best[1] and best[0] > 0.3 * p.area and best[1].get("hauteur"):
        return float(best[1]["hauteur"]), "bdtopo"
    if lidar:
        m = contains_xy(p, X, Z)
        if m.sum() > 8 and np.median(ndsm[m]) > 2:
            return float(np.percentile(ndsm[m], 90)), "lidar"
    return 9.0, "default"


def building(p, tags):
    h, hs = height(p, tags)
    base = float(np.min(ground([p.centroid.x], [p.centroid.y])))
    shape_ = tags.get("roof:shape")
    rh = num(tags.get("roof:height")) or 3.0
    rect = p.minimum_rotated_rectangle
    pitched = shape_ in ("gabled", "hipped", "half-hipped", "gambrel") and rect.area > 0 and p.area > 0.8 * rect.area
    eave = max(h - rh, 2.0) if pitched else h
    pp = p if p.exterior.is_ccw else Polygon(p.exterior.coords[::-1])
    m = trimesh.creation.extrude_polygon(pp, eave)  # extrudes along +Z (local polygon x,y)
    parts = [m]
    if pitched:
        c = np.array(rect.exterior.coords)[:4]
        s0, s1 = np.linalg.norm(c[1] - c[0]), np.linalg.norm(c[2] - c[1])
        # ridge along the long side, joining the midpoints of the two short sides
        a0, a1, b0, b1 = (c[0], c[1], c[3], c[2]) if s0 < s1 else (c[1], c[2], c[0], c[3])
        r0, r1 = (a0 + a1) / 2, (b0 + b1) / 2
        v = np.array([[*a0, eave], [*a1, eave], [*b1, eave], [*b0, eave], [*r0, eave + rh], [*r1, eave + rh]])
        f = [[0, 1, 4], [2, 3, 5], [1, 2, 5], [1, 5, 4], [3, 0, 4], [3, 4, 5], [0, 2, 1], [0, 3, 2]]
        parts.append(trimesh.Trimesh(v, f, process=False))
    m = trimesh.util.concatenate(parts)
    # polygon (x, y=south) with extrusion +Z  ->  glTF: x=x, y=up=Z, z=y
    m.vertices = np.c_[m.vertices[:, 0], m.vertices[:, 2] + base, m.vertices[:, 1]]
    m.faces = m.faces[:, ::-1]  # axis swap flips winding
    m.fix_normals()
    return m, hs


def grid_mesh(stride, mask_fn=None):
    """Regular-grid mesh from MNT (ground) sampled every `stride` px, with ortho UVs."""
    idx = np.arange(0, n, stride)
    if idx[-1] != n - 1:
        idx = np.append(idx, n - 1)
    gx, gz = X[np.ix_(idx, idx)], Z[np.ix_(idx, idx)]
    return idx, gx, gz


def surface(stride, field, keep=None):
    idx, gx, gz = grid_mesh(stride)
    h = field[np.ix_(idx, idx)] - z0
    k = len(idx)
    v = np.c_[gx.ravel(), h.ravel(), gz.ravel()]
    uv = np.c_[(gx.ravel() + R) / (2 * R), 1 - (gz.ravel() + R) / (2 * R)]  # v up = north; trimesh flips on export
    i = np.arange(k * k).reshape(k, k)
    q = np.stack([i[:-1, :-1], i[1:, :-1], i[1:, 1:], i[:-1, 1:]], -1).reshape(-1, 4)
    if keep is not None:  # keep a quad only if all four corners pass
        kk = keep[np.ix_(idx, idx)].ravel()
        q = q[kk[q].all(1) & (np.ptp(v[q][:, :, 1], axis=1) < 3)]  # drop cliffs (building walls seen by the DSM)
    f = np.r_[q[:, [0, 2, 1]], q[:, [0, 3, 2]]]  # CCW seen from above (+Y)
    m = trimesh.Trimesh(v, f, process=False)
    m.visual = trimesh.visual.TextureVisuals(uv=uv)
    return m


def assemble(stride):
    scene = trimesh.Scene()
    ortho = Image.open(d / "ortho.jpg").convert("RGB")
    mat = trimesh.visual.material.PBRMaterial(baseColorTexture=ortho, metallicFactor=0, roughnessFactor=1)
    if lidar:
        g = surface(stride, mnt)
        g.visual.material = mat
        scene.add_geometry(g, node_name="ground", geom_name="ground")
        inb = np.zeros((n, n), bool)
        for p, _, _ in foot:
            inb |= contains_xy(p.buffer(3), X, Z)
        trees = surface(stride, mns, keep=(ndsm > MIN_H) & ~inb)  # vegetation / non-footprint structures
        if len(trees.faces):
            trees.visual = trimesh.visual.ColorVisuals(vertex_colors=np.tile([60, 110, 60, 255], (len(trees.vertices), 1)))
            scene.add_geometry(trees, node_name="canopy", geom_name="canopy")
    else:  # flat ground plane
        s = np.array([[-R, 0, -R], [R, 0, -R], [R, 0, R], [-R, 0, R]])
        g = trimesh.Trimesh(s, [[0, 2, 1], [0, 3, 2]], process=False)
        g.visual = trimesh.visual.TextureVisuals(uv=[[0, 1], [1, 1], [1, 0], [0, 0]], material=mat)
        scene.add_geometry(g, node_name="ground", geom_name="ground")
    return scene


heights = {}
bm = []
for p, tags, _ in foot:
    try:
        m, hs = building(p, tags)
    except Exception as ex:
        print("skip building:", ex, file=sys.stderr)
        continue
    bm.append(m)
    heights[hs] = heights.get(hs, 0) + 1
stride = 4
while True:
    scene = assemble(stride)
    if bm:
        b = trimesh.util.concatenate(bm)
        b.visual = trimesh.visual.ColorVisuals(vertex_colors=np.tile([205, 195, 180, 255], (len(b.vertices), 1)))
        scene.add_geometry(b, node_name="buildings", geom_name="buildings")
    glb = scene.export(file_type="glb")
    if len(glb) <= BUDGET or stride >= 16 or not lidar:
        break
    stride += 2
(d / "exterior.glb").write_bytes(glb)

# alignment: shift the rasterised footprint mask against the LiDAR nDSM>MIN_H mask, find best IoU offset
align = None
if lidar and foot:
    M = np.zeros((n, n), bool)
    for p, _, _ in foot:
        M |= contains_xy(p, X, Z)
    L = ndsm > MIN_H
    best = None
    for dr in range(-8, 9):
        for dc in range(-8, 9):
            S = np.roll(M, (dr, dc), (0, 1))
            iou = (S & L).sum() / max((S | L).sum(), 1)
            if best is None or iou > best[0]:
                best = (iou, dr, dc)
    iou0 = (M & L).sum() / max((M | L).sum(), 1)
    # shifting the footprint mask by (dr,dc) px aligns it to LiDAR; report that shift in metres (east, north)
    align = dict(iou_unshifted=round(float(iou0), 3), iou_best=round(float(best[0]), 3),
                 best_shift_m_east=best[2] * PX, best_shift_m_north=-best[1] * PX,
                 within_1m=bool(max(abs(best[1]), abs(best[2])) * PX <= 1.0))
meta.update(footprint_source=src, buildings=len(bm), height_sources=heights, glb_bytes=len(glb), grid_stride=stride,
            alignment=align, ground_height_m_asl=float(z0) if lidar else None)
(d / "meta.json").write_text(json.dumps(meta, indent=1))
print(json.dumps(dict(glb=str(d / "exterior.glb"), bytes=len(glb), buildings=len(bm), footprints=src,
                      heights=heights, stride=stride, alignment=align), indent=1))
