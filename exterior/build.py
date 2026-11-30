# /// script
# requires-python = ">=3.10"
# dependencies = ["numpy", "shapely>=2", "trimesh", "mapbox-earcut", "tifffile", "pillow", "pyproj", "scipy", "networkx"]
# ///
"""Build one exterior.glb (<= 3 MB) from the cache written by fetch.py. Frame: metres, +Y up, +X east, north = -Z."""
import argparse, json, re, sys
from pathlib import Path
import numpy as np, tifffile, trimesh
from PIL import Image, ImageColor
from pyproj import Transformer
from shapely import contains_xy
from shapely.geometry import Point, Polygon, shape
from scipy.ndimage import gaussian_filter, maximum_filter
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


RE = R - 4  # soft edge: circular crop radius; buildings must fit inside, a skirt closes the ground
SLOPES = {"gabled", "half-hipped", "gambrel", "hipped", "pyramidal"}
TILE_W, TILE_H = 4.0, 3.0  # facade texture covers one 4 m bay x one 3 m storey
PALETTE = [(232, 222, 200), (222, 196, 150), (222, 186, 160), (235, 215, 165), (200, 196, 188), (225, 200, 190)]
ortho = Image.open(d / "ortho.jpg")  # keep JPEG so the glb embeds it as JPEG
OA = np.asarray(ortho.convert("RGB"))
OPX = OA.shape[0]


def facade_tile():  # grayscale-ish 256 px tile: wall + one window; multiplied by the per-building tint
    im = Image.new("RGB", (256, 256), (248, 246, 242))
    px = im.load()
    for y in range(256):
        for x in range(256):
            if 80 <= x < 176 and 40 <= y < 200:  # window 1.5 x 1.9 m
                edge = x < 83 or x >= 173 or y < 43 or y >= 197 or abs(y - 120) < 2
                px[x, y] = (225, 225, 225) if edge else (58, 70, 88)
            elif 76 <= x < 180 and 200 <= y < 206:  # sill
                px[x, y] = (205, 203, 198)
    return im


def ortho_colour(p):  # median ortho colour under the footprint (None if too small)
    x0, z0_, x1, z1 = p.bounds
    c0, c1 = (np.clip(((np.array([x0, x1]) + R) / (2 * R) * OPX).astype(int), 0, OPX - 1))
    r0, r1 = (np.clip(((np.array([z0_, z1]) + R) / (2 * R) * OPX).astype(int), 0, OPX - 1))
    cc, rr = np.meshgrid(np.arange(c0, c1 + 1), np.arange(r0, r1 + 1))
    m = contains_xy(p, (cc + 0.5) / OPX * 2 * R - R, (rr + 0.5) / OPX * 2 * R - R)
    return np.median(OA[rr[m], cc[m]], axis=0) if m.sum() > 6 else None


def tag_colour(v):
    try:
        return np.array(ImageColor.getrgb(v)[:3], float)
    except (ValueError, TypeError):
        return None


W = dict(v=[], uv=[], c=[], f=[], n=0)  # walls (textured, tinted)
Rf = dict(v=[], c=[], f=[], n=0)  # roofs (tint only)


def add(acc, v, f, c, uv=None):
    acc["v"].append(v)
    acc["c"].append(np.tile(np.append(c, 255), (len(v), 1)))
    if uv is not None:
        acc["uv"].append(uv)
    acc["f"].append(f + acc["n"])
    acc["n"] += len(v)


def building(p, tags):
    h, hs = height(p, tags)
    pp = p if p.exterior.is_ccw else Polygon(p.exterior.coords[::-1])
    ring = np.array(pp.exterior.coords)[:-1]
    gc = float(ground([p.centroid.x], [p.centroid.y])[0])
    bot = float(np.min(ground(ring[:, 0], ring[:, 1]))) - 0.5
    rect = pp.minimum_rotated_rectangle
    shp = tags.get("roof:shape")
    rh = num(tags.get("roof:height")) or 3.0
    pitched = shp in SLOPES and rect.area > 0 and pp.area > 0.8 * rect.area
    eave = gc + (max(h - rh, 2.0) if pitched else h)
    oc = ortho_colour(pp)
    roof = tag_colour(tags.get("roof:colour")) if tags.get("roof:colour") else None
    if roof is None:
        roof = oc if oc is not None else np.array([150.0, 110, 95])
    wall = tag_colour(tags.get("building:colour")) if tags.get("building:colour") else None
    if wall is None:
        pal = np.array(PALETTE[hash((round(p.centroid.x), round(p.centroid.y))) % len(PALETTE)], float)
        wall = 0.8 * pal + 0.2 * (0.5 * roof + 127)
    # walls: one quad per exterior edge, UV in metres / tile so the windows keep real size
    nxt = np.roll(ring, -1, axis=0)
    seg = np.linalg.norm(nxt - ring, axis=1)
    u0 = np.r_[0, np.cumsum(seg)[:-1]] / TILE_W
    k = len(ring)
    wv = np.r_[np.c_[ring, np.full(k, bot)], np.c_[nxt, np.full(k, bot)], np.c_[nxt, np.full(k, eave)], np.c_[ring, np.full(k, eave)]]
    wuv = np.r_[np.c_[u0, np.full(k, 0.0)], np.c_[u0 + seg / TILE_W, np.full(k, 0.0)],
                np.c_[u0 + seg / TILE_W, np.full(k, (eave - bot) / TILE_H)], np.c_[u0, np.full(k, (eave - bot) / TILE_H)]]
    i = np.arange(k)
    wf = np.r_[np.c_[i, i + k, i + 2 * k], np.c_[i, i + 2 * k, i + 3 * k]]
    add(W, wv, wf, wall, wuv)
    # roof
    if pitched:
        c = np.array(rect.exterior.coords)[:4]
        s0, s1 = np.linalg.norm(c[1] - c[0]), np.linalg.norm(c[2] - c[1])
        cen = c.mean(0)
        u = (c[1] - c[0]) / s0 if s0 >= s1 else (c[2] - c[1]) / s1  # long axis
        w = np.array([-u[1], u[0]])
        hl, hw = max(s0, s1) / 2, min(s0, s1) / 2
        cor = [cen + u * hl + w * hw, cen - u * hl + w * hw, cen - u * hl - w * hw, cen + u * hl - w * hw]
        e = {"hipped": hl - hw, "pyramidal": 0.0}.get(shp, hl)
        if shp == "hipped" and hl - hw < 0.5:
            e = 0.0
        rp, rm = cen + u * e, cen - u * e  # ridge ends; equal for pyramidal
        v = np.array([[*q, eave] for q in cor] + [[*rp, eave + rh], [*rm, eave + rh]])
        f = np.array([[0, 1, 5], [0, 5, 4], [2, 3, 4], [2, 4, 5], [1, 2, 5], [3, 0, 4]])
        f = f[np.linalg.norm(np.cross(v[f[:, 1]] - v[f[:, 0]], v[f[:, 2]] - v[f[:, 0]]), axis=1) > 1e-6]
    else:
        v2, f = trimesh.creation.triangulate_polygon(pp, engine="earcut")
        v = np.c_[v2, np.full(len(v2), eave)]
    ctr = v.mean(0)
    n = np.cross(v[f[:, 1]] - v[f[:, 0]], v[f[:, 2]] - v[f[:, 0]])
    out = (n * (v[f].mean(1) - ctr)).sum(1) < 0 if pitched else n[:, 2] < 0  # outward / up
    f = np.where(out[:, None], f[:, ::-1], f)
    add(Rf, v, f, roof * 0.9)
    return hs


def to_gltf(v, f):  # polygon frame (x, south, up) -> glTF (x, up, south); a reflection, so flip winding
    return np.c_[v[:, 0], v[:, 2], v[:, 1]], f[:, ::-1]


def ground_mesh():  # polar disc: exact circular edge, heights from the MNT, ortho UVs
    rs = np.r_[0, np.arange(3, RE, 3), RE]
    th = np.linspace(0, 2 * np.pi, 180, endpoint=False)
    gx, gz = (rs[:, None] * np.cos(th)).ravel(), (rs[:, None] * np.sin(th)).ravel()
    gy = ground(gx, gz) if lidar else np.zeros_like(gx)
    fade = np.clip(1 - (np.repeat(rs, len(th)) - (RE - 15)) / 15 * 0.35, 0.65, 1)  # darken the last 15 m
    m = len(th)
    j = np.arange(m)
    q = []
    for r in range(len(rs) - 1):
        a, b = r * m + j, r * m + (j + 1) % m
        q += [np.c_[a, a + m, b + m], np.c_[a, b + m, b]]
    f = np.concatenate(q)[:, ::-1]
    v = np.c_[gx, gy, gz]
    # skirt at the rim: falls 10 m below ground, earth colour
    rim = v[-m:]
    sk = np.r_[rim, rim - [0, 10, 0]]
    sf = np.r_[np.c_[j, j + m, (j + 1) % m + m], np.c_[j, (j + 1) % m + m, (j + 1) % m]][:, ::-1] + len(v)
    return v, f, np.c_[(gx + R) / (2 * R), 1 - (gz + R) / (2 * R)], fade, sk, sf


def trees():  # one low-poly crown per LiDAR canopy maximum (smoothed nDSM), outside building footprints
    if not lidar:
        return None
    inb = np.zeros((n, n), bool)
    for p, _, _ in foot:
        inb |= contains_xy(p.buffer(2), X, Z)
    sm = gaussian_filter(np.where(ndsm > MIN_H, ndsm, 0), 2)
    pk = (sm == maximum_filter(sm, 11)) & (sm > MIN_H) & ~inb & (X**2 + Z**2 < RE**2)
    ico = trimesh.creation.icosphere(subdivisions=1)
    vs, fs, cs, o = [], [], [], 0
    for r, c in zip(*np.nonzero(pk)):
        h = min(float(sm[r, c]), 30)
        rad = float(np.clip(0.22 * h + 1, 1.5, 4.5))
        cx_, cz_ = X[r, c], Z[r, c]
        v = ico.vertices * [rad, rad * 1.1, rad] + [cx_, mnt[r, c] - z0 + h - rad, cz_]
        vs.append(v)
        fs.append(ico.faces + o)
        o += len(v)
        g = 0.85 + 0.3 * ((r * 7 + c * 13) % 10) / 10
        cs.append(np.tile([int(40 * g), int(78 * g), int(38 * g), 255], (len(v), 1)))
    if not vs:
        return None
    return trimesh.Trimesh(np.concatenate(vs), np.concatenate(fs), vertex_colors=np.concatenate(cs), process=False)


circle = Point(0, 0).buffer(RE)
def clip(f):  # edge buildings are trimmed to the circle (the skirt makes the cut read as intentional); slivers dropped
    q = f[0].intersection(circle)
    return (q, f[1], f[2]) if q.geom_type == "Polygon" and q.area > max(20, 0.4 * f[0].area) else None


foot = [g for g in map(clip, foot) if g]
heights = {}
for p, tags, _ in foot:
    try:
        hs = building(p, tags)
    except Exception as ex:
        print("skip building:", ex, file=sys.stderr)
        continue
    heights[hs] = heights.get(hs, 0) + 1
nb = len(W["v"])

scene = trimesh.Scene()
gv, gf, guv, gfade, sv, sf = ground_mesh()
gm = trimesh.Trimesh(np.r_[gv, sv], np.r_[gf, sf], process=False)
guv = np.r_[guv, guv[-len(sv) // 2:], guv[-len(sv) // 2:]]  # skirt reuses rim UVs
gm.visual = trimesh.visual.TextureVisuals(uv=guv, material=trimesh.visual.material.PBRMaterial(
    baseColorTexture=ortho, metallicFactor=0, roughnessFactor=1))
col = np.ones((len(gv) + len(sv), 4)) * 255
col[: len(gv), :3] = (255 * gfade)[:, None]
col[len(gv):, :3] = 85  # skirt: ortho rim texel darkened so it reads as soil
gm.visual.vertex_attributes["color"] = col.astype(np.uint8)
scene.add_geometry(gm, node_name="ground", geom_name="ground")
if nb:
    wv, wf = to_gltf(np.concatenate(W["v"]), np.concatenate(W["f"]))
    wm = trimesh.Trimesh(wv, wf, process=False)
    wm.visual = trimesh.visual.TextureVisuals(uv=np.concatenate(W["uv"]), material=trimesh.visual.material.PBRMaterial(
        baseColorTexture=facade_tile(), metallicFactor=0, roughnessFactor=0.9))
    wm.visual.vertex_attributes["color"] = np.concatenate(W["c"]).astype(np.uint8)
    scene.add_geometry(wm, node_name="facades", geom_name="facades")
    rv, rf = to_gltf(np.concatenate(Rf["v"]), np.concatenate(Rf["f"]))
    rm_ = trimesh.Trimesh(rv, rf, process=False)
    rm_.visual = trimesh.visual.ColorVisuals(vertex_colors=np.concatenate(Rf["c"]).astype(np.uint8))
    scene.add_geometry(rm_, node_name="roofs", geom_name="roofs")
tm = trees()
if tm is not None:
    scene.add_geometry(tm, node_name="trees", geom_name="trees")
glb = scene.export(file_type="glb")
assert len(glb) <= BUDGET, f"exterior.glb is {len(glb)} bytes, over the {BUDGET} budget"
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
meta.update(footprint_source=src, buildings=nb, height_sources=heights, glb_bytes=len(glb),
            alignment=align, ground_height_m_asl=float(z0) if lidar else None)
(d / "meta.json").write_text(json.dumps(meta, indent=1))
print(json.dumps(dict(glb=str(d / "exterior.glb"), bytes=len(glb), buildings=nb, footprints=src,
                      heights=heights, alignment=align), indent=1))
