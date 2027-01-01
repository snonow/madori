# /// script
# dependencies = ["pyyaml~=6.0"]
# ///
"""uv run bake/madori_bake.py examples/sample-flat.yaml out/   ->  out/<name>.glb (+ maps, reference render).

Run by uv it parses the yaml, fetches the CC0 models of bake/assets.yaml and calls `blender -b -P` on itself;
run by Blender it builds the flat, bakes the light maps and exports.
Look (ADR 7): real material colours, matte, no image textures; `style.palette` recolours any material, `style.pattern` picks the
procedural detail the viewer draws on it.
Optional yaml keys for real homes (all default to the old behaviour):
  walls[]     a 5th item is that wall's thickness in cm (default `wall`)
  furniture[] rot (deg about z, around the footprint centre) turns parametric pieces too; kind `block` is a plain box with
              `material:` (a palette name), for sinks, mats, curtains; on a model, `material:` paints the whole model
  lamps[]     lumens (default 800; 800 lm = 200 Blender watts), beam (deg: a spot cone, the lumens are focused into it)
  furniture[] wall: true hangs a `tv` on the wall; kind `noren` takes panels (default 2), kind `closet` is a built-in wardrobe
  doors[]     open (deg, default 72; 0 = closed), hinge (start | end: the jamb at the low or high end along the wall), swing (1 | -1:
              the leaf opens toward +y / +x across the wall, or the other side), leaf (false: an empty opening, no leaf drawn)
  windows[]   curtain (false: none; put your own with kind `curtain`)
  lamps[]     fixture bar (a light bar on a wall: length cm, facing [dx, dy] the way it shines), dome (a flush ceiling light);
              size: the diameter of a globe (cm, default 26) or of a shade (default 22)
  presets     name: [sRGB hex, roughness, metallic?] materials of your own (style.palette sets the colour only)
  style.cut   material names the dollhouse cuts with the walls (what clads them: wall tiles)
  finish      logical surface (plaster, ceiling, trim, wood, tile, sofa...) -> another palette name (a preset: its real finish)
  exposure    multiplier on the lamps' automatic exposure (the all-on median is capped so a bright flat is not blown out)
  rooms[]     in: the id of the room this rect is a zone of (home -> rooms -> zones -> devices; the viewer groups them)
Output glb: flat materials (colour, roughness), one light map UV (TEXCOORD_0), named lamp/fixture nodes, and the light
maps (the daylight in colour, one grey map per lamp) and the reflection probe as embedded WebP images indexed in asset.extras.madori.
The daylight is the sky through the windows only; the sun is not baked (the viewer draws it live, with shadows).
"""
import json
import os
import sys

try:
    import bpy
except ImportError:
    bpy = None

# lightmap px, Cycles samples (MADORI_SIZE / MADORI_SAMPLES shrink a bake for quick layout checks), sky colour, the sky's level in the
# reference render and the probe (a dusk)
SIZE, SAMPLES = int(os.environ.get("MADORI_SIZE", 2048)), int(os.environ.get("MADORI_SAMPLES", 512))
SKY, DUSK = (0.5, 0.6, 0.9), 0.02
EXPOSURE, MAX_MEDIAN = 2.6, 0.6  # radiance -> display, calibrated on examples/sample-flat.yaml (four 800 lm lamps); brightest median allowed
                                 # (of the texels the viewer shows: the outside of the walls and the ceiling hardly count since DENSITY)
ROOM_DAY = 0.5  # the daylight map is scaled so that the floor of the brightest window-lit room has this median (level 1, a clear noon): one
                # exposure for the whole flat, so a room no window sees stays dark (ADR 9)
AO_REACH = 0.7  # m: how far the ambient occlusion map looks
WATTS_800 = 200  # Blender watts of an 800 lm lamp
# light map island scale before packing: furniture is seen close and has small shadows, big walls and floors are smooth, what the viewer
# never shows from its bake (the outside of the walls, faces against a wall, the ceiling seen from above) gets almost nothing
DENSITY = {"shell": 0.12, "cap": 0.12, "ceiling": 0.2, "plaster": 0.9, "trim": 1, "frame": 1}
FURNITURE_DENSITY = 1.6
LM_FMT, LM_Q, LM_EXT = "WEBP", 92, "webp"  # light map image format, quality, extension


def inside(p, boxes, m=0.0):
    """p (x, y cm) strictly inside one of the boxes (x0, y0, x1, y1 cm) shrunk by m cm: m > 0 keeps a face lying on a box's side
    (float noise puts its centre a hair inside) out."""
    return any(a + m < p[0] < c - m and b + m < p[1] < d - m for a, b, c, d in boxes)


def wall_ends(walls, i, t0):
    """(lo, hi) cm: where wall i's box ends along its axis. Half a thickness past its end points, so corners close; but a wall along x that
    ends on a wall along y at least as thick stops 1 cm inside it: two walls filling the same corner have coplanar faces, and one of
    the two bakes black."""
    th = lambda w: w[4] if len(w) > 4 else t0
    ax, ay, bx, by, *_ = walls[i]
    t, horiz = th(walls[i]), ay == by
    ends = []
    for e, sg in zip(sorted((ax, bx) if horiz else (ay, by)), (-1, 1)):
        d = t / 2
        for w in walls if horiz else []:
            if w[0] == w[2] and w[1] != w[3] and abs(w[0] - e) < 1 and th(w) >= t \
                    and min(w[1], w[3]) - th(w) / 2 <= ay - t / 2 and max(w[1], w[3]) + th(w) / 2 >= ay + t / 2:
                d = 1 - th(w) / 2
        ends.append(e + sg * d)
    return ends


def boxes(cfg):
    """(name, (x0, y0, z0, x1, y1, z1) cm, assembly key) of every furniture footprint (rot in steps of 90 degrees swaps w and d) and wall, for clashes()."""
    out = []
    for i, f in enumerate(cfg.get("furniture", [])):
        if f["kind"] in ("rug", "throw"):  # meant to lie under or over other pieces
            continue
        (x, y), (w, d, h), z = f["at"], f["size"], f.get("z", 0)
        if round(f.get("rot", 0)) % 180 == 90:
            w, d = d, w
        key = f["material"] if f["kind"] == "block" else None  # blocks of one material are one assembly (posts and shelves)
        out.append((f.get("id", f"furniture {i}"), (x - w / 2, y - d / 2, z, x + w / 2, y + d / 2, z + h), key))
    for i, (ax, ay, bx, by, *t) in enumerate(cfg["walls"]):
        t = (t[0] if t else cfg["wall"]) / 2
        out.append((f"wall {i}", (min(ax, bx) - t, min(ay, by) - t, 0, max(ax, bx) + t, max(ay, by) + t, cfg["height"]), "wall"))
    return out


def clashes(cfg, tol=1.0):
    """Pairs of boxes (furniture, walls) that go more than tol cm into each other on every axis, except inside a door or window
    opening (a rod across a doorway), wall against wall, blocks of one material (an assembly) and rugs and throws.
    Printed by the bake: a clash is drawn as one object through another."""
    air = [(o["at"][0] - o["w"] / 2, o["at"][1] - o["w"] / 2, o.get("sill", 0 if k == "doors" else 90), o["at"][0] + o["w"] / 2,
            o["at"][1] + o["w"] / 2, o.get("sill", 0 if k == "doors" else 90) + o["h"]) for k in ("doors", "windows") for o in cfg.get(k, [])]
    bs, out = boxes(cfg), []
    for i, (na, a, ka) in enumerate(bs):
        for nb, b, kb in bs[i + 1:]:
            lo, hi = [max(a[k], b[k]) for k in range(3)], [min(a[k + 3], b[k + 3]) for k in range(3)]
            if any(h - l <= tol for l, h in zip(lo, hi)) or (ka is not None and ka == kb):
                continue
            if nb.startswith("wall ") and any(all(o[k] - tol <= lo[k] and hi[k] <= o[k + 3] + tol for k in (0, 1, 2)) for o in air):
                continue
            out.append((na, nb))
    return out


def kelvin(t):
    """Linear rgb of a lamp colour temperature (Tanner Helland), halfway to white so 2700 K is a warm white, max 1."""
    import math
    t /= 100
    c = [329.7 * (t - 60) ** -0.1332 if t > 66 else 255, 99.47 * math.log(t) - 161.12 if t <= 66 else 288.12 * (t - 60) ** -0.0755,
         255 if t >= 66 else 0 if t <= 19 else 138.52 * math.log(t - 10) - 305.04]
    c = [0.5 + 0.5 * min(255, max(0, x)) / 255 for x in c]
    return [(x / max(c)) ** 2.2 for x in c]  # ~sRGB -> linear


def fetch_model(mid):
    """Poly Haven 1k glTF (+ its textures) by id; returns the .gltf path."""
    import pathlib
    import urllib.request
    d = pathlib.Path.home() / ".cache" / "madori" / mid
    if not (d / f"{mid}.gltf").exists():
        def get(url):
            return urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "madori-bake"}), timeout=120).read()
        g = json.loads(get(f"https://api.polyhaven.com/files/{mid}"))["gltf"]["1k"]["gltf"]
        for rel, i in g["include"].items():
            (d / rel).parent.mkdir(parents=True, exist_ok=True)
            (d / rel).write_bytes(get(i["url"]))
        (d / f"{mid}.gltf").write_bytes(get(g["url"]))
    return str(d / f"{mid}.gltf")


def drive():
    import pathlib
    import subprocess
    import yaml
    src, out = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
    out.mkdir(parents=True, exist_ok=True)
    models = yaml.safe_load(pathlib.Path(__file__).with_name("assets.yaml").read_text())["models"]
    cfg = yaml.safe_load(src.read_text())
    for a, b in clashes(cfg):
        print(f"warning: {a} and {b} go into each other", flush=True)
    cfg |= {"name": src.stem, "paint": models,
            "models": {f["model"]: fetch_model(f["model"]) for f in cfg.get("furniture", []) if f.get("model") in models}}
    (out / "scene.json").write_text(json.dumps(cfg))
    subprocess.run(["blender", "-b", "-P", __file__, "--", str(out / "scene.json"), str(out)], check=True)
    pack(out, cfg["name"], ["daylight", *[l["id"] for l in cfg["lamps"]], "ao", "env"])


def pack(out, name, maps):
    """raw.glb -> Meshopt -> <name>.glb with the light maps (WebP: no transcoder in the browser) appended to the BIN chunk."""
    import struct
    import subprocess
    glb = out / f"{name}.glb"
    subprocess.run(["npx", "--yes", "@gltf-transform/cli@4.5.1", "meshopt", str(out / "raw.glb"), str(glb), "--quantize-texcoord", "14"], check=True)
    (out / "raw.glb").unlink()
    b = glb.read_bytes()
    jl = struct.unpack("<I", b[12:16])[0]
    j = json.loads(b[20:20 + jl])
    bl = struct.unpack("<I", b[20 + jl:24 + jl])[0]
    binc = bytearray(b[28 + jl:28 + jl + bl])
    tex_of = {}
    for n in maps:
        data = (out / f"{n}.{LM_EXT}").read_bytes()
        binc += b"\0" * (-len(binc) % 4)
        j.setdefault("bufferViews", []).append({"buffer": 0, "byteOffset": len(binc), "byteLength": len(data)})
        binc += data
        j.setdefault("images", []).append({"name": n, "mimeType": f"image/{LM_EXT}", "bufferView": len(j["bufferViews"]) - 1})
        j.setdefault("textures", []).append({"name": n, "source": len(j["images"]) - 1})
        tex_of[n] = len(j["textures"]) - 1
    binc += b"\0" * (-len(binc) % 4)
    j["buffers"][0]["byteLength"] = len(binc)
    ex = json.loads((out / "extras.json").read_text())
    for d in [ex["madori"]["daylight"], ex["madori"]["ao"], ex["madori"]["env"], *ex["madori"]["lamps"].values()]:
        d["texture"] = tex_of[d["texture"]]
    j["asset"]["extras"] = ex
    js = json.dumps(j, separators=(",", ":")).encode()
    js += b" " * (-len(js) % 4)
    glb.write_bytes(b"glTF" + struct.pack("<III", 2, 28 + len(js) + len(binc), len(js)) + b"JSON" + js
                    + struct.pack("<I", len(binc)) + b"BIN\0" + binc)
    print(f"glb {glb.stat().st_size / 1e6:.2f} MB; light maps " + ", ".join(f"{n} {(out / f'{n}.{LM_EXT}').stat().st_size // 1024} KB" for n in maps), flush=True)


def build():
    import math
    import time
    from pathlib import Path
    import bmesh
    from bpy_extras import bmesh_utils
    import numpy as np
    from mathutils import Matrix, Vector

    cfg = json.load(open(sys.argv[-2]))
    out = Path(sys.argv[-1])
    H, T0 = cfg["height"], cfg["wall"]
    T = max([T0] + [w[4] for w in cfg["walls"] if len(w) > 4])  # the ceiling spans the thickest walls
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bm = bmesh.new()

    def lin(h):
        c = [int(h[i:i + 2], 16) / 255 for i in (1, 3, 5)]
        return tuple(x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in c) + (1,)

    # one realistic look (ADR 7): real material colours (sRGB hex, roughness, metallic), matte, no image texture; the viewer adds a
    # cheap procedural detail per material (`pattern`: planks, grain, tiles, weave, ribs, reed) and a soft grade. frame/curtain/rail are the
    # parts of walls and openings the viewer cuts down in the dollhouse view. yaml style.palette recolours, presets add their own.
    PLAIN = {"plaster": ("#ebe6de", 0.85), "ceiling": ("#efebe4", 0.9), "trim": ("#f3f0ea", 0.6), "frame": ("#f3f0ea", 0.6),
             "parquet": ("#b8875a", 0.7), "tile": ("#c9c3b8", 0.5), "wood": ("#c48a55", 0.7), "laminate": ("#ece8e1", 0.7),
             "sofa": ("#7d8d99", 0.9), "bed": ("#f3f1ec", 0.9), "rug": ("#cdbb9f", 0.95), "curtain": ("#eeebe4", 0.9),
             "ceramic": ("#f3f1ed", 0.4), "leaf": ("#557d4a", 0.8), "ink": ("#2b2d31", 0.8), "clay": ("#b4673f", 0.8),
             "metal": ("#8c8f94", 0.4, 0.7), "rail": ("#8c8f94", 0.4, 0.7), "brass": ("#b8955a", 0.4, 1),
             "black": ("#1f2023", 0.5), "screen": ("#0d0e11", 0.3), "radiator": ("#f2f1ed", 0.4), "mirror": ("#cfd8da", 0.12, 0.9)}
    PATTERN = {"radiator": "ribs", "parquet": "planks", "wood": "grain", "tile": "tiles", "sofa": "weave", "bed": "weave", "rug": "weave", "curtain": "weave"}
    style = cfg.get("style", {})
    PATTERN |= style.get("pattern", {})
    for k, v in cfg.get("presets", {}).items():
        PLAIN[k] = tuple(v)
    for k, v in style.get("palette", {}).items():
        PLAIN[k] = (v,) + PLAIN.get(k, ("", 0.85))[1:]
    FIN = cfg.get("finish", {})  # yaml: logical surface (plaster, ceiling, trim, wood, tile...) -> another palette name, for its colour:
    # the material keeps the logical name, which the viewer reads (walls, frames and curtains are cut by name)
    slots = []

    def mat(name):
        if name not in slots:
            slots.append(name)
        return slots.index(name)

    ZO, F = [0], [{}]  # z offset (cm) of the parametric piece being built (props that stand on a surface), and its yaml item

    def box(x0, y0, z0, x1, y1, z1, m, bev=0.4, M=None, seg=2):
        """cm box, bevelled so the edges catch light; M (metres) places rotated parts such as door leaves."""
        vs = bmesh.ops.create_cube(bm, size=1)["verts"]
        for v in vs:
            v.co = Vector((x1 if v.co.x > 0 else x0, y1 if v.co.y > 0 else y0, (z1 if v.co.z > 0 else z0) + ZO[0])) / 100
        if M:
            bmesh.ops.transform(bm, matrix=M, verts=vs)
        for f in {f for v in vs for f in v.link_faces}:
            f.material_index = mat(m)
        if bev:
            for f in bmesh.ops.bevel(bm, geom=list({e for v in vs for e in v.link_edges}), offset=bev / 100, segments=seg,
                                     profile=0.5, affect="EDGES")["faces"]:
                f.material_index = mat(m)

    def solid(shape, m, M, **kw):  # cone / sphere parts (plant, fixtures)
        vs = (bmesh.ops.create_cone if shape == "cone" else bmesh.ops.create_uvsphere)(bm, **kw)["verts"]
        bmesh.ops.transform(bm, matrix=M, verts=vs)
        for f in {f for v in vs for f in v.link_faces}:
            f.material_index = mat(m)

    def quad(pts, m):
        f = bm.faces.new([bm.verts.new(Vector(p) / 100) for p in pts])
        f.material_index = mat(m)

    def drape(lo, hi, e, s, z0, z1, horiz, m="curtain"):
        """Sheer: one strip from lo to hi (cm) along x (horiz) or y, hanging z0..z1, its back at e across, soft folds toward side s:
        about 11 cm apart, each a little deeper or shallower (2 to 4.5 cm), a third deeper at the hem, where a sheer flares;
        six steps per fold, so it unwraps as one light map island and shades smooth."""
        k = max(1, round((hi - lo) / 11))
        n = k * 6
        deep = [2 + 2.5 * ((j * 7 + 3) % 5) / 4 for j in range(k)]  # a fixed irregular rhythm: no two neighbours alike
        cols = []
        for i in range(n + 1):
            t, a = lo + (hi - lo) * i / n, deep[min(i // 6, k - 1)] * (1 - math.cos(i * math.pi / 3)) / 2
            cols.append([bm.verts.new(Vector((t, e + s * a * f, z) if horiz else (e + s * a * f, t, z)) / 100 + Vector((0, 0, ZO[0] / 100)))
                         for z, f in ((z0, 1.35), (z1, 1))])
        want = Vector((0, s, 0) if horiz else (s, 0, 0))
        for (b0, t0), (b1, t1) in zip(cols, cols[1:]):
            f = bm.faces.new((b0, b1, t1, t0))
            f.normal_update()
            if f.normal.dot(want) < 0:
                f.normal_flip()
            f.material_index = mat(m)

    for r in cfg["rooms"]:
        x, y, w, d = r["rect"]
        quad([(x, y, 0), (x + w, y, 0), (x + w, y + d, 0), (x, y + d, 0)], r["floor"])
    xs = [p for w in cfg["walls"] for p in (w[0], w[2])]
    ys = [p for w in cfg["walls"] for p in (w[1], w[3])]
    x0, x1, y0, y1 = min(xs) - T / 2, max(xs) + T / 2, min(ys) - T / 2, max(ys) + T / 2
    quad([(x0, y0, H), (x0, y1, H), (x1, y1, H), (x1, y0, H)], "ceiling")  # one-sided: hidden from above

    holes = [dict(o, sill=o.get("sill", 0), door=True) for o in cfg.get("doors", [])] + \
            [dict(o, sill=o.get("sill", 90), door=False) for o in cfg.get("windows", [])]
    glass, air, skies = [], [], []  # air: the openings (cm boxes x0, y0, z0, x1, y1, z1); skies: the outer windows (sky panels)
    for wi, (ax, ay, bx, by, *tw) in enumerate(cfg["walls"]):  # optional 5th item: this wall's thickness (cm)
        T = tw[0] if tw else T0
        horiz = ay == by
        a0, a1 = sorted((ax, bx) if horiz else (ay, by))
        w0, w1 = wall_ends(cfg["walls"], wi, T0)
        p = ay if horiz else ax
        ext = (min(ys), max(ys)) if horiz else (min(xs), max(xs))
        sides = [1 if p == ext[0] else -1] if p in ext else [1, -1]  # sides that face a room

        def along(lo, hi, e0, e1, z0, z1, m, bev=0.4):  # box between lo..hi along the wall, e0..e1 across it
            if hi > lo and z1 > z0:
                (box(lo, e0, z0, hi, e1, z1, m, bev) if horiz else box(e0, lo, z0, e1, hi, z1, m, bev))

        def face(s, e0, e1):  # across-wall range e0..e1 cm away from the room face on side s
            f = p + s * T / 2
            return sorted((f + s * e0, f + s * e1))

        def piece(lo, hi, z0, z1):
            along(lo, hi, p - T / 2, p + T / 2, z0, z1, "plaster", 0)

        def lv(h):
            return {0, h["sill"], h["sill"] + h["h"], H}

        def seg(lo, hi, zs):  # split at the neighbours' levels so edges meet vertex to vertex (no T-junction cracks)
            zs = sorted(zs)
            for z0, z1 in zip(zs, zs[1:]):
                piece(lo, hi, z0, z1)

        on = sorted(((h["at"][0] if horiz else h["at"][1], h) for h in holes
                     if abs((h["at"][1] if horiz else h["at"][0]) - p) < 1 and a0 <= (h["at"][0] if horiz else h["at"][1]) <= a1),
                    key=lambda t: t[0])
        cur, prev = w0, {0, H}
        spans, l0 = [], a0 - T / 2  # skirting runs under windows, stops at doors
        for c, h in on:
            lo, hi = c - h["w"] / 2, c + h["w"] / 2
            air.append((lo, p - T / 2, h["sill"], hi, p + T / 2, h["sill"] + h["h"]) if horiz else (p - T / 2, lo, h["sill"], p + T / 2, hi, h["sill"] + h["h"]))
            seg(cur, lo, prev | lv(h))
            piece(lo, hi, 0, h["sill"])
            piece(lo, hi, h["sill"] + h["h"], H)
            cur, prev = hi, lv(h)
            top = h["sill"] + h["h"]
            if h["door"]:
                spans.append((l0, lo))
                l0 = hi
                for s in sides:  # architrave
                    e0, e1 = face(s, 0, 1.6)  # jambs run into the head: no bevel groove at the joint
                    along(lo - 7, lo, e0, e1, 0, top + 4, "frame", 0.2)
                    along(hi, hi + 7, e0, e1, 0, top + 4, "frame", 0.2)
                    e0, e1 = face(s, 0, 1.7)
                    along(lo - 7, hi + 7, e0, e1, top, top + 7, "frame", 0.2)
                # the leaf: hinged at the start (low) or end jamb, on the face of the side it opens to, `open` degrees (0: closed)
                if h.get("leaf") is False:
                    continue
                end, sw = h.get("hinge") == "end", h.get("swing", 1)
                base, sg = (0, 1) if horiz else (math.pi / 2, -1)  # along the wall; + turns toward +across
                hz = (hi - 2 if end else lo + 2, p + sw * (T / 2 - 2))
                M = Matrix.Translation(Vector((*hz, 0) if horiz else (hz[1], hz[0], 0)) / 100) @ \
                    Matrix.Rotation(base + (math.pi - sg * sw * math.radians(h.get("open", 72)) if end else sg * sw * math.radians(h.get("open", 72))), 4, "Z")
                box(0, -2, 0, h["w"] - 4.5, 2, top - 0.5, "frame", 0.4, M)
            else:
                e0, e1 = p - 2.5, p + 2.5  # window frame, mullions, sill board, curtains
                along(lo, lo + 4, e0, e1, h["sill"], top, "frame", 0.15)
                along(hi - 4, hi, e0, e1, h["sill"], top, "frame", 0.15)
                e0, e1 = p - 2.4, p + 2.4  # bars a hair thinner than the jambs: no coplanar faces
                along(lo + 2, hi - 2, e0, e1, h["sill"], h["sill"] + 4, "frame", 0.15)
                along(lo + 2, hi - 2, e0, e1, top - 4, top, "frame", 0.15)
                if h["w"] >= 100:
                    along(c - 1.5, c + 1.5, e0, e1, h["sill"], top, "frame", 0.15)
                along(lo + 2, hi - 2, e0, e1, h["sill"] + 0.62 * h["h"], h["sill"] + 0.62 * h["h"] + 3, "frame", 0.15)
                glass.append((horiz, p, lo + 3, hi - 3, h["sill"] + 4, top - 4))
                if len(sides) == 1:  # an outer wall: the sky is on the other side
                    skies.append((horiz, p - sides[0] * (T / 2 + 3), -sides[0], c, h["w"], h["sill"] + h["h"] / 2, h["h"]))
                for s in sides:
                    e0, e1 = face(s, 0, 6)
                    along(lo - 5, hi + 5, e0, e1, h["sill"] - 1, h["sill"] + 2.5, "frame", 0.4)
                    if h.get("curtain") is False:
                        continue
                    e = p + s * (T / 2 + 2)  # sheers drawn open, from the rail to 2 cm above the floor
                    drape(lo - 45, lo - 5, e, s, 2, H - 13, horiz)
                    drape(hi + 5, hi + 45, e, s, 2, H - 13, horiz)
                    e0, e1 = face(s, 4, 6)
                    along(lo - 50, hi + 50, e0, e1, H - 14, H - 12, "rail", 0.3)
        seg(cur, w1, prev)
        spans.append((l0, a1 + T / 2))
        for s in sides:  # skirting
            e0, e1 = face(s, 0, 1.2)
            for lo, hi in spans:
                along(lo, hi, e0, e1, 0, 9, "trim", 0.3)

    # ---- furniture: bevelled parametric pieces with real proportions
    def legs(x0, y0, x1, y1, h, m="wood", inset=6, s=5):
        for lx in (x0 + inset, x1 - inset - s):
            for ly in (y0 + inset, y1 - inset - s):
                box(lx, ly, 0, lx + s, ly + s, h, m, 0.3)

    def sofa(x0, y0, x1, y1, h):
        legs(x0, y0, x1, y1, 12)
        box(x0, y0, 12, x1, y1, 30, "sofa", 2)
        box(x0, y1 - 14, 30, x1, y1, h, "sofa", 3)                      # back, against the wall
        for ax0, ax1 in ((x0, x0 + 18), (x1 - 18, x1)):
            box(ax0 - 0.4, y0 - 0.4, 12, ax1 + 0.4, y1 + 0.4, h - 18, "sofa", 3)  # arms, proud of the base
        mid = (x0 + x1) / 2
        for cx0, cx1 in ((x0 + 18, mid - 0.5), (mid + 0.5, x1 - 18)):
            box(cx0, y0 + 1, 30, cx1, y1 - 14, 42, "sofa", 3)          # seat cushions
            box(cx0, y1 - 26, 42, cx1, y1 - 14, h - 6, "sofa", 4)      # back cushions

    def table(x0, y0, x1, y1, h):
        m, t, s = F[0].get("material", "wood"), F[0].get("top_h", 3), F[0].get("leg", 5)  # a heavy table: a thick top, square legs at the corners
        box(x0, y0, h - t, x1, y1, h, m, 0.6)
        legs(x0, y0, x1, y1, h - t, m, 5 if s <= 5 else 1, s)

    def bed(x0, y0, x1, y1, h):
        if F[0].get("drawers"):  # a storage bed: a closed base with drawers on both long sides, a low board at the head
            m, n, zb = F[0].get("material", "laminate"), F[0]["drawers"], h - 24
            box(x0, y0, 3, x1, y1 - 4, zb, m, 0.5)
            for i in range(n):
                a, b = y0 + 2 + (y1 - y0 - 8) * i / n, y0 + (y1 - y0 - 8) * (i + 1) / n
                for e0, e1 in ((x0 - 1.2, x0), (x1, x1 + 1.2)):
                    box(e0, a, 7, e1, b, zb - 9, m, 0.3)
            box(x0 - 1, y1 - 4, 0, x1 + 1, y1, h + 12, "wood", 0.5)
            box(x0 + 3, y0 + 2, zb, x1 - 3, y1 - 5, h - 6, "bed", 4)
            box(x0 + 1, y0 + 1, h - 10, x1 - 1, y1 - 62, h, F[0].get("duvet", "sofa"), 4)
            box(x0 + 22, y1 - 48, h - 6, x1 - 22, y1 - 10, h + 5, "bed", 5)
            return
        box(x0, y0, 10, x1, y1, 26, "wood", 0.6)                       # low oak platform
        box(x0 + 6, y0 + 6, 0, x1 - 6, y1 - 6, 10, "ink", 0.3)         # shadow gap
        box(x0 - 2, y1 - 6, 10, x1 + 2, y1, 95, "sofa", 3)             # linen headboard
        box(x0 + 2, y0 + 2, 26, x1 - 2, y1 - 6, h, "bed", 4)           # mattress
        box(x0 + 3, y0 + 3, h, x1 - 3, y1 - 70, h + 6, "sofa", 3)      # linen duvet
        box(x0 + 3, y0 + 28, h + 6, x1 - 3, y0 + 62, h + 8.5, "rug", 1)  # folded wool throw
        for px0 in (x0 + 10, (x0 + x1) / 2 + 3):
            box(px0, y1 - 46, h, px0 + (x1 - x0) / 2 - 13, y1 - 10, h + 12, "bed", 5)

    def rug(x0, y0, x1, y1, h):
        box(x0, y0, 0.1, x1, y1, h, "rug", 0.4)

    def throw(x0, y0, x1, y1, h):
        box(x0, y0, 0, x1, y1, h, "rug", 1)

    def books(x0, y0, x1, y1, h):  # h = the pile's height; three books
        for i, (m, a) in enumerate((("sofa", 0), ("ink", 1), ("clay", -1))):
            box(x0 + a, y0 + a, i * h / 3, x1 - a, y1 - a, (i + 1) * h / 3, m, 0.3)

    def floorlamp(x0, y0, x1, y1, h):  # h = the pole's top, the shade fixture sits there
        cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
        solid("cone", "brass", Matrix.Translation((cx / 100, cy / 100, 0.01)), cap_ends=True, segments=32, radius1=0.14, radius2=0.14, depth=0.02)
        box(cx - 0.6, cy - 0.6, 2, cx + 0.6, cy + 0.6, h, "brass", 0.2)

    def tablelamp(x0, y0, x1, y1, h):  # h = the body's height, the shade fixture sits above it
        solid("cone", "ceramic", Matrix.Translation(((x0 + x1) / 200, (y0 + y1) / 200, (h / 2 + ZO[0]) / 100)), cap_ends=True, segments=24,
              radius1=0.07, radius2=0.05, depth=h / 100)

    def pendant(x0, y0, x1, y1, h):  # h = z of the cord's lower end (the globe fixture hangs from it)
        cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
        box(cx - 0.25, cy - 0.25, h, cx + 0.25, cy + 0.25, H, "ink", 0)
        box(cx - 4, cy - 4, H - 2, cx + 4, cy + 4, H, "trim", 0.3)

    def nightstand(x0, y0, x1, y1, h):
        box(x0, y0, 6, x1, y1, h, "laminate", 0.5)
        box(x0 + 2, y0 - 1, h - 22, x1 - 2, y0 + 1, h - 3, "wood", 0.4)  # drawer front
        box(x0 + 14, y0 - 2.5, h - 14, x1 - 14, y0 - 1, h - 12, "metal", 0.3)
        legs(x0, y0, x1, y1, 6, "wood", 2, 3)

    def wardrobe(x0, y0, x1, y1, h):
        box(x0, y0, 6, x1, y1, h, "laminate", 0.6)
        mid = (x0 + x1) / 2
        for d0, d1 in ((x0 + 1, mid - 0.3), (mid + 0.3, x1 - 1)):
            box(d0, y0 - 1.5, 10, d1, y0, h - 3, "wood", 0.5)           # doors
        z1 = min(140, h - 10)  # handles at 100-140 cm, lower on a short cabinet
        for hx in (mid - 6, mid + 6):
            box(hx - 0.5, y0 - 4, max(6, min(100, z1 - 40)), hx + 0.5, y0 - 1.5, z1, "metal", 0.2)
        box(x0 + 2, y0 + 2, 0, x1 - 2, y1 - 2, 6, "trim", 0.2)

    def tv(x0, y0, x1, y1, h):  # a thin black slab with a screen glass on its front; on a small stand, or `wall: true` hung at the back
        cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
        yb, z0 = (y1 - 3, 0) if F[0].get("wall") else (cy - 1.5, 7)
        if not F[0].get("wall"):
            box(cx - (x1 - x0) * 0.18, y0, 0, cx + (x1 - x0) * 0.18, y1, 1.2, "black", 0.4)    # foot
            box(cx - 3, cy - 1, 1.2, cx + 3, cy + 2, z0 + 3, "black", 0.3)                  # neck
        box(x0, yb, z0, x1, yb + 3, h, "black", 0.5)
        box(x0 + 1, yb - 0.3, z0 + 1, x1 - 1, yb, h - 1, "screen", 0.1)

    def radiator(x0, y0, x1, y1, h):  # white panel radiator 3 cm off the wall; its vertical ribs are drawn by the viewer (pattern
        box(x0, y0, 0, x1, y1 - 3, h, "radiator", 0.8)  # "ribs"): rib geometry is thinner than a light map texel and bakes black

    def towel_radiator(x0, y0, x1, y1, h):  # ladder: two upright rails and horizontal tubes in groups of five, 5 cm off the wall
        c = max(y0 + 1.5, y1 - 6.5)
        for a in (x0, x1 - 3):
            box(a, c - 1.5, 0, a + 3, c + 1.5, h, "radiator", 0.8)
        z, i = 3, 0
        while z + 2.2 < h - 1:
            box(x0 + 2.5, c - 1.1, z, x1 - 2.5, c + 1.1, z + 2.2, "radiator", 0.8)
            i += 1
            z += 10 if i % 5 == 0 else 5.5  # a wider gap for a towel

    def armchair(x0, y0, x1, y1, h):  # lounge chair: wood legs, a soft seat, rounded arms, a back tilted 12 degrees
        legs(x0, y0, x1, y1, 16, "wood", 5, 3.5)
        a = min(15, (x1 - x0) * 0.2)                                    # arm width
        box(x0 + 1, y0 + 3, 16, x1 - 1, y1 - 2, 30, "sofa", 5, seg=3)   # seat frame
        box(x0 + a - 1, y0 + 1, 28, x1 - a + 1, y1 - 18, 42, "sofa", 5, seg=3)  # seat cushion, proud of the frame
        for ax0, ax1 in ((x0, x0 + a), (x1 - a, x1)):
            box(ax0, y0 + 5, 16, ax1, y1 - 2, min(62, h - 16), "sofa", 6, seg=3)
        pv = Vector(((x0 + x1) / 2, y1 - 15, 30 + ZO[0])) / 100
        M = Matrix.Translation(pv) @ Matrix.Rotation(math.radians(-12), 4, "X") @ Matrix.Translation(-pv)
        box(x0 + a - 3, y1 - 22, 26, x1 - a + 3, y1 - 9, h - 2, "sofa", 6, M, seg=3)  # back: its top leans to the footprint's edge

    def curtain(x0, y0, x1, y1, h):  # pleated sheer along x on a rail, front toward -y
        e = (y0 + y1) / 2 + 1.5
        drape(x0, x1, e, -1, 2, h - 3, True)
        box(x0 - 3, e - 0.5, h - 4, x1 + 3, e + 1.5, h - 2, "rail", 0.3)

    def noren(x0, y0, x1, y1, h):  # split curtain on a rod: `panels` cloths (default 2) hanging h cm from the rod, slits between
        n, c = F[0].get("panels", 2), (y0 + y1) / 2
        box(x0 - 3, c - 1.2, h, x1 + 3, c + 1.2, h + 2.4, "wood", 0.5)   # rod
        for i in range(n):
            a = x0 + (x1 - x0) * i / n
            box(a + 0.6, c - 0.2, 0, a + (x1 - x0) / n - 0.6, c + 0.2, h - 1, F[0].get("material", "curtain"), 0)

    def closet(x0, y0, x1, y1, h):  # built-in wardrobe filling a recess: two white sliding doors on offset tracks, a head track. Part of the
        box(x0, y0 + 4, 0.5, x1, y1, h, "plaster", 0)                  # walls: the dollhouse cuts it with them (plaster, frame); off the floor, or both flicker
        mid = (x0 + x1) / 2
        for d0, d1, e in ((x0 + 0.5, mid + 1, y0 + 2), (mid - 1, x1 - 0.5, y0)):  # the right door in front, 2 cm overlap
            box(d0, e, 1, d1, e + 2, h - 4, "frame", 0.3)
        box(x0, y0, h - 4, x1, y0 + 4, h, "frame", 0.2)
        box(x0 + 4, y0 + 1.4, 90, x0 + 5, y0 + 2, 140, "metal", 0.1)    # recessed pulls at the outer edges
        box(x1 - 5, y0 - 0.6, 90, x1 - 4, y0, 140, "metal", 0.1)

    def counter(x0, y0, x1, y1, h):
        box(x0 + 2, y0 + 2, 0, x1 - 2, y1 - 8, 8, "trim", 0.2)           # plinth
        box(x0, y0, 8, x1, y1, h - 4, "laminate", 0.5)
        n = max(2, round((x1 - x0) / 55))
        for i in range(n):
            a = x0 + (x1 - x0) * i / n
            box(a + 1, y1, 10, a + (x1 - x0) / n - 1, y1 + 2, h - 6, "wood", 0.4)  # doors
            box(a + 8, y1 + 2, h - 14, a + 24, y1 + 3.2, h - 12.5, "metal", 0.2)
        box(x0 - 1, y0, h - 4, x1 + 1, y1 + 3, h, "tile", 0.5)           # worktop
        box(x0, y0, h, x1, y0 + 1.2, h + 60, "tile", 0.3)                # splashback

    def plant(x0, y0, x1, y1, h):
        k = min(1, h / 60)  # a small plant is a small pot too
        B = Matrix.Translation(((x0 + x1) / 200, (y0 + y1) / 200, ZO[0] / 100)) @ Matrix.Scale(k, 4)
        h /= k
        solid("cone", "ceramic", B @ Matrix.Translation((0, 0, 0.15)), cap_ends=True, segments=24, radius1=0.12, radius2=0.17, depth=0.3)
        for i in range(8):
            M = B @ Matrix.Translation((0, 0, 0.3)) @ Matrix.Rotation(i * 0.785, 4, "Z") @ Matrix.Rotation(math.radians(18 + 9 * (i % 3)), 4, "X") \
                @ Matrix.Translation((0, 0, 0.28)) @ Matrix.Diagonal((1, 0.28, 0.85 + 0.15 * (i % 2), 1))
            solid("cone", "leaf", M, cap_ends=True, segments=10, radius1=0.09, radius2=0.0, depth=(h - 25) / 100 * 0.9)

    def cuts(v, lo, hi):  # n equal parts or a list of proportions -> the parts' limits between lo and hi
        v = [1] * v if isinstance(v, int) else v
        return [lo + (hi - lo) * sum(v[:i]) / sum(v) for i in range(len(v) + 1)]

    def cabinet(x0, y0, x1, y1, h):  # flat fronts in a grid (doors, drawers), or open compartments; an optional worktop
        f = F[0]
        m, front, base = f.get("material", "laminate"), f.get("front", f.get("material", "laminate")), f.get("base", 0)
        if base:
            box(x0 + 2, y0 + 5, 0, x1 - 2, y1 - 1, base, "ink", 0.2)
        if f.get("top"):
            box(x0 - 0.2, y0 - 2.5, h - 3.8, x1 + 0.2, y1, h, f["top"], 0.4)
            h -= 3.8
        t, op = 1.8, f.get("open", [])
        xs, zs = cuts(f.get("cols", 1), x0 + t / 2, x1 - t / 2), cuts(f.get("rows", 1), base + t / 2, h - t / 2)
        cells = [(i, j) for i in range(len(xs) - 1) for j in range(len(zs) - 1)]
        op = set(cells) if op is True else {tuple(c) for c in op}
        if op:  # panels; the boards a hair behind the uprights so no two faces are coplanar
            for x in xs:
                box(x - t / 2, y0, base, x + t / 2, y1, h, m, 0.2)
            for z in zs:
                box(x0 + t / 2, y0 + 0.1, z - t / 2 + 0.05, x1 - t / 2, y1 - 0.1, z + t / 2 - 0.05, m, 0.2)
            box(x0 + t / 2, y1 - 1, base + t / 2, x1 - t / 2, y1 - 0.2, h - t / 2, m, 0)
        else:
            box(x0, y0, base, x1, y1, h, m, 0.4)
        for i, j in cells:
            if (i, j) in op:
                continue
            a, b, c, d = xs[i] - t / 2 * (i == 0) + 0.2, xs[i + 1] + t / 2 * (i == len(xs) - 2) - 0.2, zs[j] + 0.2, zs[j + 1] - 0.2
            box(a, y0 - 1.8, c, b, y0, d, front, 0.3)
            if f.get("handles", True):
                w = min(b - a - 6, 32) / 2
                box((a + b) / 2 - w, y0 - 3.4, d - 5, (a + b) / 2 + w, y0 - 1.8, d - 3.8, f.get("handle", "metal"), 0.2)

    def rack(x0, y0, x1, y1, h):  # an open frame: four posts, `levels` boards
        m, n = F[0].get("material", "metal"), F[0].get("levels", 3)
        for a in (x0, x1 - 2):
            for b in (y0, y1 - 2):
                box(a, b, 0, a + 2, b + 2, h, m, 0.2)
        for i in range(n):
            z = 8 + (h - 10) * i / max(1, n - 1)
            box(x0 + 0.3, y0 + 0.3, z, x1 - 0.3, y1 - 0.3, z + 1.8, F[0].get("board", m), 0.2)

    def leg(ax, ay, bx, by, h, r=1.6, m="wood"):  # a round leg from the floor (a) to z = h (b), splayed
        a, b = Vector((ax, ay, ZO[0])) / 100, Vector((bx, by, h + ZO[0])) / 100
        solid("cone", m, Matrix.Translation((a + b) / 2) @ (b - a).to_track_quat("Z", "Y").to_matrix().to_4x4(), cap_ends=True, segments=12,
              radius1=r / 125, radius2=r / 100, depth=(b - a).length)

    def chair(x0, y0, x1, y1, h):  # a shell chair: one moulded shell on four splayed wood legs; seat at 55 % of the height
        m, z, cx, cy = F[0].get("material", "sofa"), h * 0.55, (x0 + x1) / 2, (y0 + y1) / 2
        for sx in (-1, 1):
            for sy in (-1, 1):
                leg(cx + sx * (x1 - x0) * 0.42, cy + sy * (y1 - y0) * 0.44, cx + sx * (x1 - x0) * 0.22, cy + sy * (y1 - y0) * 0.24, z - 2)
        box(x0 + 4, y0 + 2, z - 3, x1 - 4, y1 - 5, z + 1, m, 1.9, seg=3)
        pv = Vector((cx, y1 - 7, z + ZO[0])) / 100
        box(x0 + 4, y1 - 9, z - 2, x1 - 4, y1 - 6, h, m, 1.4, Matrix.Translation(pv) @ Matrix.Rotation(math.radians(-10), 4, "X") @ Matrix.Translation(-pv), seg=3)
        for sx in (-1, 1):  # the sides rise into arms
            pv = Vector((cx + sx * ((x1 - x0) / 2 - 5), cy, z + ZO[0])) / 100
            box(pv.x * 100 - 1.4, cy - (y1 - y0) * 0.2, z - 2, pv.x * 100 + 1.4, y1 - 6, z + (h - z) * 0.55, m, 1.3,
                Matrix.Translation(pv) @ Matrix.Rotation(math.radians(sx * 10), 4, "Y") @ Matrix.Translation(-pv), seg=3)

    def stool(x0, y0, x1, y1, h):  # a round seat on three splayed legs
        cx, cy, r = (x0 + x1) / 2, (y0 + y1) / 2, (x1 - x0) / 2
        solid("cone", "wood", Matrix.Translation((cx / 100, cy / 100, (h - 1.2 + ZO[0]) / 100)), cap_ends=True, segments=32, radius1=r / 100, radius2=r / 100, depth=0.024)
        for i in range(3):
            c, q = math.cos(i * 2.0944 + 0.5), math.sin(i * 2.0944 + 0.5)
            leg(cx + c * r * 0.95, cy + q * r * 0.95, cx + c * r * 0.6, cy + q * r * 0.6, h - 2.3)

    def mirror(x0, y0, x1, y1, h):  # an oval mirror in a thin frame, hung flat on the wall behind it
        for m, k, e in ((F[0].get("material", "wood"), 1, 0), ("mirror", 0.94, 0.3)):  # the glass a hair proud of the frame
            solid("cone", m, Matrix.Translation(Vector(((x0 + x1) / 2, (y0 + y1) / 2 - e, h / 2 + ZO[0])) / 100)
                  @ Matrix.Diagonal(((x1 - x0) * k / 100, (y1 - y0) / 100, h * k / 100, 1)) @ Matrix.Rotation(math.pi / 2, 4, "X"),
                  cap_ends=True, segments=48, radius1=0.5, radius2=0.5, depth=1)

    def wc(x0, y0, x1, y1, h):  # close-coupled: a foot, an oval bowl with its lid, the cistern at the back
        cx, d = (x0 + x1) / 2, y1 - y0
        def oval(w, l, y, z0, z1, k=1.0):
            solid("cone", "ceramic", Matrix.Translation(Vector((cx, y, (z0 + z1) / 2 + ZO[0])) / 100) @ Matrix.Diagonal((w / 100, l / 100, 1, 1)),
                  cap_ends=True, segments=32, radius1=0.5 * k, radius2=0.5, depth=(z1 - z0) / 100)
        box(cx - 11, y0 + d * 0.25, 0, cx + 11, y1 - 4, 30, "ceramic", 3, seg=3)
        oval((x1 - x0) * 0.96, d * 0.68, y0 + d * 0.34, 18, 40, 0.6)
        oval(x1 - x0, d * 0.7, y0 + d * 0.35, 40.4, 43.4)
        box(x0, y1 - 18, 38, x1, y1 - 1, h, "ceramic", 2, seg=3)

    def basin(x0, y0, x1, y1, h):  # a washbasin top: a rim around a sunken bowl, the tap at the back
        m, z = F[0].get("material", "ceramic"), h * 0.35
        box(x0, y0, 0, x1, y1, z, m, 0.3)
        for a, b, c, d in ((x0, y0, x1, y0 + 4), (x0, y1 - 10, x1, y1), (x0, y0 + 4, x0 + 6, y1 - 10), (x1 - 6, y0 + 4, x1, y1 - 10)):
            box(a, b, z, c, d, h, m, 0.3)
        cx = (x0 + x1) / 2
        box(cx - 1.5, y1 - 7, h, cx + 1.5, y1 - 4, h + 14, "metal", 0.5)
        box(cx - 1.2, y1 - 17, h + 11, cx + 1.2, y1 - 6, h + 13, "metal", 0.4)

    kinds = dict(cabinet=cabinet, rack=rack, chair=chair, stool=stool, mirror=mirror, wc=wc, basin=basin, rug=rug, throw=throw, books=books, floorlamp=floorlamp, tablelamp=tablelamp, pendant=pendant, sofa=sofa, table=table, bed=bed,
                 nightstand=nightstand, wardrobe=wardrobe, counter=counter, plant=plant, tv=tv, radiator=radiator, towel_radiator=towel_radiator,
                 armchair=armchair, curtain=curtain, noren=noren, closet=closet)
    kinds["block"] = None  # a plain box of f["material"]
    for f in cfg.get("furniture", []):
        if f.get("model") in cfg["models"] or f["kind"] not in kinds:
            continue  # a model is added after the walls are welded; kind "lamp" exists only as a model
        (x, y), (w, d, h) = f["at"], f["size"]
        ZO[0], F[0] = f.get("z", 0), f
        old_v = set(bm.verts)
        if f["kind"] == "block":
            box(x - w / 2, y - d / 2, 0, x + w / 2, y + d / 2, h, f.get("material", "trim"), min(0.3, h / 4))
        else:
            kinds[f["kind"]](x - w / 2, y - d / 2, x + w / 2, y + d / 2, h)
        ZO[0] = 0
        if f.get("rot"):  # degrees about z around the footprint centre; 0 = front toward -y, as for the models
            bmesh.ops.rotate(bm, verts=[v for v in bm.verts if v not in old_v], cent=Vector((x, y, 0)) / 100,
                             matrix=Matrix.Rotation(math.radians(f["rot"]), 3, "Z"))

    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)  # weld the boxes: no cracks, fewer lightmap islands
    twins = {}  # two welded boxes that touch share a face twice: drop both, so a wall cut open by the viewer is hollow, not banded
    for f in bm.faces:
        twins.setdefault(frozenset(f.verts), []).append(f)
    bmesh.ops.delete(bm, geom=[f for fs in twins.values() if len(fs) > 1 for f in fs], context="FACES_ONLY")
    # the weld also merges two touching faces into one (wall pieces stacked at the openings' levels): any plaster face left inside a wall,
    # not in an opening, is internal; the dollhouse cut would show it (its light map is black)
    walls = [(min(w[0], w[2]) - t / 2, min(w[1], w[3]) - t / 2, max(w[0], w[2]) + t / 2, max(w[1], w[3]) + t / 2)
             for w in cfg["walls"] for t in [w[4] if len(w) > 4 else T0]]

    pl = mat("plaster")
    bmesh.ops.delete(bm, geom=[f for f in bm.faces for c in [f.calc_center_median() * 100] if f.material_index == pl and 0.5 < c.z < H - 0.5
                               and inside(c, walls, 0.5) and not any(a <= c.x <= d and b <= c.y <= e and z0 <= c.z <= z1 for a, b, z0, d, e, z1 in air)],
                     context="FACES_ONLY")
    bm.normal_update()
    # bevel the wall's outer corners and opening reveals: convex edges between two plaster faces, not on the floor or ceiling.
    # Done on the welded mesh, so neighbouring pieces keep sharing vertices (no cracks); the lightmap UVs come after.
    hz = H / 100
    es = [e for e in bm.edges if len(e.link_faces) == 2 and all(f.material_index == pl for f in e.link_faces) and e.is_convex
          and e.calc_face_angle(0) > 1.0 and not all(abs(v.co.z) < 1e-4 or abs(v.co.z - hz) < 1e-4 for v in e.verts)]
    for f in bmesh.ops.bevel(bm, geom=es, offset=0.005, segments=2, profile=0.5, affect="EDGES")["faces"]:
        f.material_index = pl
    bm.normal_update()
    def model(path, mid, x0, y0, x1, y1, z, h, rot, MAXTRIS=8000, paint=None):
        """Import a Poly Haven glTF, decimate, fit it to the box (x0..x1, y0..y1, z..z+h; cm), paint it from the palette
        (assets.yaml `paint`, `parts` by material name; or the item's `material`) and append it to the home mesh."""
        before = set(bpy.data.objects)
        bpy.ops.import_scene.gltf(filepath=path)
        new = [o for o in bpy.data.objects if o not in before]
        dg = bpy.context.evaluated_depsgraph_get()
        tris = sum(len(o.data.polygons) for o in new if o.type == "MESH")  # ~ triangles: glTF meshes are triangulated
        for o in new:
            if o.type == "MESH" and tris > MAXTRIS:
                d = o.modifiers.new("dec", "DECIMATE")
                d.ratio = MAXTRIS / tris
        bpy.context.view_layer.update()
        dg = bpy.context.evaluated_depsgraph_get()
        old_v = set(bm.verts)  # bmesh reuses freed slots: new vertices are not at the end of the list
        for o in new:
            if o.type != "MESH":
                continue
            ev = bpy.data.meshes.new_from_object(o.evaluated_get(dg), preserve_all_data_layers=True, depsgraph=dg)
            ev.transform(o.matrix_world)
            p = cfg["paint"][mid]
            keys = [paint or next((v for k, v in p.get("parts", {}).items() if k in m.name), p["paint"]) for m in ev.materials]
            for pf in ev.polygons:  # flat-wide slot index, kept by from_mesh
                pf.material_index = mat(keys[pf.material_index])
            bm.from_mesh(ev)
            bpy.data.meshes.remove(ev)
        vs = [v for v in bm.verts if v not in old_v]
        lo = Vector(map(min, zip(*(v.co for v in vs))))
        hi = Vector(map(max, zip(*(v.co for v in vs))))
        box_cm = Vector(((x1 - x0) / 100, (y1 - y0) / 100, h / 100))
        k = Vector(b / max(a, 1e-6) for a, b in zip(hi - lo, box_cm))
        to = Vector(((x0 + x1) / 200, (y0 + y1) / 200, z / 100))
        for v in vs:  # centre on the footprint, feet on z
            c = v.co
            v.co = Vector(((c.x - (lo.x + hi.x) / 2) * k.x + to.x, (c.y - (lo.y + hi.y) / 2) * k.y + to.y, (c.z - lo.z) * k.z + to.z))
        bmesh.ops.rotate(bm, verts=vs, cent=to, matrix=Matrix.Rotation(math.radians(rot), 3, "Z"))  # the box is the unrotated footprint
        for o in new:
            bpy.data.objects.remove(o)
        print(f"model {mid}: span {tuple(round(x, 2) for x in hi - lo)} {len(vs)} verts, {tris} tris -> {min(tris, MAXTRIS)}, scale {tuple(round(x, 2) for x in k)}", flush=True)

    for f in cfg.get("furniture", []):
        if f.get("model") in cfg["models"]:
            (x, y), (w, d, h) = f["at"], f["size"]
            model(cfg["models"][f["model"]], f["model"], x - w / 2, y - d / 2, x + w / 2, y + d / 2, f.get("z", 0), h, f.get("rot", 0), f.get("tris", 8000),
                  f.get("material"))

    # what the dollhouse cut exposes, sorted by points in front of each upright face (cm): a wall or window frame face with no room and
    # no wall 30 cm in front is the outside of the shell ("shell": outside the bake, the viewer lights it like the exterior clay); a
    # furniture face with a wall 2 cm in front is pressed against it ("cap": its light map is black, the viewer paints it as the section)
    rooms = [(x, y, x + w, y + d) for x, y, w, d in (r["rect"] for r in cfg["rooms"])]
    wall_mats = {"plaster", "frame", "curtain", "rail", "trim"}
    for f in bm.faces:
        if abs(f.normal.z) > 0.5:
            continue
        c, name = f.calc_center_median(), slots[f.material_index]
        far, near = (c + f.normal * 0.3) * 100, (c + f.normal * 0.02) * 100
        if name in ("plaster", "frame") and not inside(far, rooms) and not inside(far, walls):
            f.material_index = mat("shell")
        elif name not in wall_mats and inside(near, walls):
            f.material_index = mat("cap")

    me = bpy.data.meshes.new("home")
    bm.to_mesh(me)
    bm.free()
    for u in list(me.uv_layers):  # the models bring their texture UVs: only the light map UV is exported
        me.uv_layers.remove(u)
    me.uv_layers.new(name="LM")
    home = bpy.data.objects.new("home", me)
    bpy.context.scene.collection.objects.link(home)
    sc = bpy.context.scene
    lights = {}

    def watts(l):  # photometric: lumens (default 800, a 60 W bulb) -> Blender watts, 800 lm = 200 W; a beam focuses them
        w = WATTS_800 * l.get("lumens", 800) / 800
        return w * 2 / (1 - math.cos(math.radians(l["beam"]) / 2)) if l.get("beam") else w
    for l in cfg["lamps"]:
        bar = l.get("fixture") == "bar"  # a light bar: a rectangle shining one way (its watts are the same for the same lumens)
        d = bpy.data.lights.new("lamp_" + l["id"], "AREA" if bar else "SPOT" if l.get("beam") else "POINT")
        d.energy, d.shadow_soft_size = 0, 0.08
        if bar:
            d.shape, d.size, d.size_y = "RECTANGLE", l.get("length", 20) / 100, 0.02
        if l.get("beam"):  # a spot looks down; its watts are those of a point light, so the lumens are focused by 4 pi / solid angle
            d.spot_size, d.spot_blend = math.radians(l["beam"]), 0.4
        o = bpy.data.objects.new("lamp_" + l["id"], d)
        o.location = Vector(l["at"]) / 100
        if bar:  # -Z (the light's front) along `facing`, Y up: its long side (X) level
            o.rotation_euler = Vector((*l.get("facing", (0, -1)), 0)).to_track_quat("-Z", "Y").to_euler()
        o["id"], o["entity"] = l["id"], l.get("entity", "")
        sc.collection.objects.link(o)
        lights[l["id"]] = d
    # daylight comes in through the windows only (ADR 9): the world is black and each outer window has a sky panel outside it, a
    # Lambertian area light of the opening's size facing in (radiance 1 per unit of `strength`: the old sky of strength 1). Leaks in the
    # shell (a floor gap, a wall end) let nothing in, and a room no window sees gets only what bounces to it. The sun is the viewer's
    # (a live shadowed light, so its patch follows the time).
    sky_lights = []
    for i, (horiz, e, sgn, c, w, zc, h) in enumerate(skies):
        d = bpy.data.lights.new(f"sky_{i}", "AREA")
        d.shape, d.size, d.size_y, d.color = "RECTANGLE", w / 100, h / 100, tuple(x / max(SKY) for x in SKY)
        o = bpy.data.objects.new(f"sky_{i}", d)
        o.location = Vector((c, e, zc) if horiz else (e, c, zc)) / 100
        o.rotation_euler = Vector((0, -sgn, 0) if horiz else (-sgn, 0, 0)).to_track_quat("-Z", "Y").to_euler()
        sc.collection.objects.link(o)
        sky_lights.append((o, d, math.pi * w * h / 1e4 * max(SKY)))  # power = pi * area * radiance

    def sky_strength(k):
        for _, d, p in sky_lights:
            d.energy = p * k

    # one light map UV for everything
    bpy.context.view_layer.objects.active = home
    home.select_set(True)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=math.radians(66), island_margin=0.005)
    bpy.ops.uv.average_islands_scale()  # one texel density to start from
    bpy.ops.object.mode_set(mode="OBJECT")
    # then each island is scaled by what it is (DENSITY), before the packing shares the atlas out: the texels go where they are seen
    floors = {r["floor"] for r in cfg["rooms"]}
    bu = bmesh.new()
    bu.from_mesh(me)
    uv = bu.loops.layers.uv.active
    isl = {i: fs for i, fs in enumerate(bmesh_utils.bmesh_linked_uv_islands(bu, uv))}  # Blender's own islands: scaled whole, never torn
    for fs in isl.values():
        name = slots[fs[0].material_index]
        k = DENSITY.get(name, 1 if name in floors else FURNITURE_DENSITY)
        ls = [l for f in fs for l in f.loops]
        c = sum((l[uv].uv for l in ls), Vector((0, 0))) / len(ls)
        for l in ls:
            l[uv].uv = c + (l[uv].uv - c) * k
    bu.to_mesh(me)
    bu.free()
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.select_all(action="SELECT")  # the packing moves the selected UVs only: after the scaling none is
    bpy.ops.uv.pack_islands(rotate=True, margin=0.004)
    bpy.ops.object.mode_set(mode="OBJECT")
    bpy.ops.object.shade_smooth_by_angle(angle=math.radians(50))

    bake_nodes = []
    for name in slots:
        m = bpy.data.materials.new(name)
        m.use_nodes, m.use_backface_culling = True, True
        nt = m.node_tree
        bsdf = nt.nodes["Principled BSDF"]
        c, r, *mt = PLAIN.get(FIN.get(name, name)) or PLAIN.get(FIN.get("plaster", "plaster"), PLAIN["plaster"])  # shell, cap: the walls' colour
        bsdf.inputs["Base Color"].default_value, bsdf.inputs["Roughness"].default_value = lin(c), r
        bsdf.inputs["Metallic"].default_value = mt[0] if mt else 0
        tgt = nt.nodes.new("ShaderNodeTexImage")
        nt.nodes.active = tgt
        bake_nodes.append(tgt)
        me.materials.append(m)

    sc.render.engine, sc.cycles.device, sc.cycles.samples = "CYCLES", "GPU", SAMPLES
    sc.cycles.diffuse_bounces = 4
    prefs = bpy.context.preferences.addons["cycles"].preferences
    prefs.compute_device_type = "CUDA"
    prefs.get_devices()
    for dev in prefs.devices:
        dev.use = dev.type == "CUDA"
    world = bpy.data.worlds.new("sky")
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs["Strength"].default_value = 0  # black: the sky comes in through the windows only
    sc.world = world

    # Cycles does not denoise a bake: run each map through the OIDN compositor node instead, guided by the baked albedo and normals, so it
    # keeps the edges between faces and does not smear one light map island into its neighbour in the atlas
    cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
    sc.collection.objects.link(cam)
    sc.camera = cam
    sc.use_nodes = True
    cn = sc.node_tree
    cn.nodes.clear()
    src, alb, nrm, dn, comp = (cn.nodes.new(t) for t in ("CompositorNodeImage", "CompositorNodeImage", "CompositorNodeImage", "CompositorNodeDenoise",
                                                           "CompositorNodeComposite"))
    dn.prefilter, dn.use_hdr = "ACCURATE", True
    cn.links.new(src.outputs["Image"], dn.inputs["Image"])
    cn.links.new(alb.outputs["Image"], dn.inputs["Albedo"])
    cn.links.new(nrm.outputs["Image"], dn.inputs["Normal"])
    cn.links.new(dn.outputs["Image"], comp.inputs["Image"])
    sc.render.resolution_percentage, sc.render.dither_intensity = 100, 0

    def render_exr(w, h, denoise_img=None):
        """Render (workbench + compositor denoise, or the Cycles scene) to a float EXR and read it back."""
        sc.render.resolution_x, sc.render.resolution_y = w, h
        sc.render.image_settings.file_format, sc.render.image_settings.color_depth = "OPEN_EXR", "32"
        sc.render.filepath = str(out / "tmp.exr")
        if denoise_img:
            src.image = denoise_img
            sc.render.engine, sc.view_settings.view_transform, sc.render.use_compositing = "BLENDER_WORKBENCH", "Raw", True
        else:
            sc.render.engine, sc.view_settings.view_transform, sc.render.use_compositing = "CYCLES", "Raw", False
        bpy.ops.render.render(write_still=True)  # Render Result has no readable pixels: go through a file
        sc.render.engine = "CYCLES"
        res = bpy.data.images.load(sc.render.filepath)
        res.colorspace_settings.name = "Non-Color"
        a = np.empty(w * h * 4, np.float32)
        res.pixels.foreach_get(a)
        bpy.data.images.remove(res)
        (out / "tmp.exr").unlink()
        return a.reshape(-1, 4)[:, :3]

    def guide(name, kind, **kw):  # a one-sample bake of the albedo or the normals, as a float image for the denoiser
        img = bpy.data.images.new(name, SIZE, SIZE, float_buffer=True)
        img.colorspace_settings.name = "Non-Color"
        for n in bake_nodes:
            n.image = img
        sc.cycles.samples = 1
        bpy.ops.object.bake(type=kind, margin=8, margin_type="EXTEND", **kw)
        sc.cycles.samples = SAMPLES
        if kind == "NORMAL":  # baked as 0..1 colours; the denoiser wants -1..1
            a = np.empty(SIZE * SIZE * 4, np.float32)
            img.pixels.foreach_get(a)
            a = a.reshape(-1, 4)
            a[:, :3] = a[:, :3] * 2 - 1
            img.pixels.foreach_set(a.ravel())
        return img
    alb.image = guide("albedo", "DIFFUSE", pass_filter={"COLOR"})
    nrm.image = guide("normal", "NORMAL", normal_space="OBJECT")

    LUM = np.array([0.2126, 0.7152, 0.0722], np.float32)
    raw, t0 = {}, time.time()
    lamp = {l["id"]: l for l in cfg["lamps"]}
    for name, lid in [("daylight", None)] + [(l["id"], l["id"]) for l in cfg["lamps"]]:
        sky_strength(1 if name == "daylight" else 0)
        for k, d in lights.items():
            d.energy = watts(lamp[k]) if k == lid else 0
        img = bpy.data.images.new("raw_" + name, SIZE, SIZE, float_buffer=True)
        for n in bake_nodes:
            n.image = img
        bpy.ops.object.bake(type="DIFFUSE", pass_filter={"DIRECT", "INDIRECT"}, margin=8, margin_type="EXTEND")
        raw[name] = render_exr(SIZE, SIZE, img)
        bpy.data.images.remove(img)
        print(f"baked {name}: {time.time() - t0:.0f} s", flush=True)
    # how open each spot is within AO_REACH (1: nothing near): the viewer's fill light follows it, so furniture stands on the floor
    img = bpy.data.images.new("raw_ao", SIZE, SIZE, float_buffer=True)
    for n in bake_nodes:
        n.image = img
    world.light_settings.distance, sc.cycles.samples = AO_REACH, max(SAMPLES, 64)
    bpy.ops.object.bake(type="AO", margin=8, margin_type="EXTEND")
    sc.cycles.samples = SAMPLES
    ao = render_exr(SIZE, SIZE, img)
    bpy.data.images.remove(img)
    print(f"bake total {SIZE}px x {SAMPLES} samples, {len(raw)} maps: {time.time() - t0:.0f} s", flush=True)

    # exposure: absolute, so lumens matter (a dim flat stays dim), but never brighter than a median of MAX_MEDIAN with everything on,
    # so a big bright flat is not blown out; yaml `exposure` scales it (EV taste knob). Each map is stored as clip(raw / p999) and
    # rescaled by gain.
    tot = sum(a for n, a in raw.items() if n != "daylight") @ LUM
    med = float(np.median(tot[tot > 1e-6]))
    k = min(EXPOSURE, MAX_MEDIAN / med) * cfg.get("exposure", 1)
    print(f"exposure {k:.3g}; everything-on median luminance {k * med:.2f} (0.55 ~ a well lit room, >1 is blown out)", flush=True)

    def floor_texels(rect, n=400):
        """Light map pixel indices of random points on the floor faces inside a room rect (cm): where its daylight is measured."""
        x, y, w, d = rect
        uvl, rng, idx = me.uv_layers["LM"].data, np.random.default_rng(0), []
        for f in me.polygons:
            c = f.center * 100
            if f.normal.z < 0.9 or abs(c.z) > 0.5 or not (x < c.x < x + w and y < c.y < y + d):
                continue
            uvs = np.array([uvl[li].uv[:] for li in f.loop_indices])
            for j in range(1, len(uvs) - 1):  # the fan's triangles
                a, b = rng.random((2, n))
                flip = a + b > 1
                a[flip], b[flip] = 1 - a[flip], 1 - b[flip]
                px = np.clip(((uvs[0] + a[:, None] * (uvs[j] - uvs[0]) + b[:, None] * (uvs[j + 1] - uvs[0])) * SIZE).astype(int), 0, SIZE - 1)
                idx.append(px[:, 1] * SIZE + px[:, 0])
        return np.concatenate(idx) if idx else np.array([], int)

    def png(name, a, w, h, fmt=LM_FMT, flip=False, gray=False):
        """8-bit sRGB image of clip(a / p999) (gray: its luminance, a lamp's map: the viewer packs three in one texture); returns the gain."""
        lum = a @ LUM
        p = float(np.percentile(lum[lum > 1e-6], 99.9)) if (lum > 1e-6).any() else 1.0
        y = np.clip((np.repeat(lum[:, None], 3, 1) if gray else a) / p, 0, 1)
        y = np.where(y <= 0.0031308, 12.92 * y, 1.055 * np.power(y, 1 / 2.4) - 0.055)
        rgba = np.concatenate([y, np.ones((len(y), 1), np.float32)], 1).astype(np.float32)
        if flip:
            rgba = rgba.reshape(h, w, 4)[::-1].reshape(-1, 4)
        im = bpy.data.images.new(name, w, h)
        im.pixels.foreach_set(rgba.ravel())
        im.file_format = fmt
        im.save(filepath=str(out / f"{name}.{LM_EXT}"), quality=LM_Q)
        return p * k

    # the daylight's exposure: the floor of the brightest window-lit room gets a median of ROOM_DAY, the same factor everywhere
    day = raw["daylight"] @ LUM
    meds = {r.get("name", r.get("id", "")): float(np.median(day[i])) for r in cfg["rooms"] for i in [floor_texels(r["rect"])] if len(i)}
    ks = ROOM_DAY / max(max(meds.values(), default=0), 1e-9)
    print("daylight floor medians (1 = the brightest room): " + ", ".join(f"{n} {v / max(meds.values()):.3f}" for n, v in meds.items()), flush=True)
    maps = {}
    for name, a in raw.items():
        maps[name] = {"gain": png(name, a, SIZE, SIZE, gray=name != "daylight") * (ks / k if name == "daylight" else 1), "texture": name}
    ao, half = ao.reshape(SIZE // 2, 2, SIZE // 2, 2, 3).mean((1, 3)).reshape(-1, 3), SIZE // 2  # soft: half the size is enough
    maps["ao"] = {"gain": png("ao", ao, half, half, gray=True) / k, "texture": "ao"}  # a ratio, not a light: no exposure
    del raw, ao

    # fixtures (emissive shades), glass: made after the bake so they do not block the lamps
    for n in bake_nodes:
        n.id_data.nodes.remove(n)

    rgbs = {l["id"]: kelvin(l.get("kelvin", 3000)) for l in cfg["lamps"]}
    g = bmesh.new()

    def emit_mat(lid):
        m = bpy.data.materials.new("emit_" + lid)
        m.use_nodes = True
        b = m.node_tree.nodes["Principled BSDF"]
        b.inputs["Base Color"].default_value = (0, 0, 0, 1)
        b.inputs["Emission Color"].default_value = tuple(rgbs[lid]) + (1,)
        b.inputs["Emission Strength"].default_value = 6
        return m

    for l in cfg["lamps"]:  # fixture_<id>: the visible, emissive part of the lamp ("none": a model is the shade)
        if l.get("fixture") == "none":
            continue
        x, y, z = l["at"]
        bg = bmesh.new()
        if l.get("fixture") == "globe":
            bmesh.ops.transform(bg, matrix=Matrix.Translation(Vector((x, y, z)) / 100),
                                verts=bmesh.ops.create_uvsphere(bg, u_segments=32, v_segments=16, radius=l.get("size", 26) / 200)["verts"])
        elif l.get("fixture") == "bar":  # a white bar along the wall, `length` cm, 3 x 3 cm
            fx, fy = l.get("facing", (0, -1))
            L = l.get("length", 20) / 200
            bmesh.ops.create_cube(bg, size=1)
            bmesh.ops.transform(bg, matrix=Matrix.Translation(Vector((x, y, z)) / 100) @ Matrix.Rotation(math.atan2(fy, fx) + math.pi / 2, 4, "Z")
                                @ Matrix.Diagonal((2 * L, 0.03, 0.03, 1)), verts=bg.verts)
        elif l.get("fixture") == "dome":  # a flush ceiling light: a flattened half globe, 30 cm across
            bmesh.ops.transform(bg, matrix=Matrix.Translation(Vector((x, y, H)) / 100) @ Matrix.Diagonal((1, 1, 0.4, 1)),
                                verts=bmesh.ops.create_uvsphere(bg, u_segments=32, v_segments=16, radius=0.15)["verts"])
        elif l.get("fixture") == "spot":
            bmesh.ops.transform(bg, matrix=Matrix.Translation(Vector((x, y, H - 1)) / 100),
                                verts=bmesh.ops.create_cone(bg, cap_ends=True, segments=32, radius1=0.08, radius2=0.08, depth=0.02)["verts"])
        else:  # table lamp: frustum shade around the light
            bmesh.ops.transform(bg, matrix=Matrix.Translation(Vector((x, y, z)) / 100),
                                verts=bmesh.ops.create_cone(bg, cap_ends=False, segments=32, radius1=l.get("size", 22) / 200, radius2=l.get("size", 22) / 275, depth=l.get("size", 22) / 110)["verts"])
        me2 = bpy.data.meshes.new("fixture_" + l["id"])
        bg.to_mesh(me2)
        bg.free()
        me2.materials.append(emit_mat(l["id"]))
        o = bpy.data.objects.new("fixture_" + l["id"], me2)
        sc.collection.objects.link(o)
        o.visible_shadow = False  # the shade must not block its own light in the probe and reference renders
        for pl in me2.polygons:
            pl.use_smooth = True
    gm = bpy.data.materials.new("glass")
    gm.use_nodes, gm.use_backface_culling = True, False
    gm.surface_render_method = "BLENDED"
    gb = gm.node_tree.nodes["Principled BSDF"]
    gb.inputs["Alpha"].default_value, gb.inputs["Roughness"].default_value = 0.12, 0.02
    gmesh = bpy.data.meshes.new("glass")
    for horiz, p, lo, hi, z0, z1 in glass:
        pts = [(lo, p, z0), (hi, p, z0), (hi, p, z1), (lo, p, z1)] if horiz else [(p, lo, z0), (p, hi, z0), (p, hi, z1), (p, lo, z1)]
        g.faces.new([g.verts.new(Vector(q) / 100) for q in pts])
    g.to_mesh(gmesh)
    g.free()
    gmesh.materials.append(gm)
    go = bpy.data.objects.new("glass", gmesh)
    go.visible_shadow = False
    sc.collection.objects.link(go)

    # reflection probe: equirect panorama from the main room, everything on at the default levels
    sky_strength(DUSK)
    for l in cfg["lamps"]:
        lights[l["id"]].energy, lights[l["id"]].color = watts(l) * l.get("level", 1), rgbs[l["id"]]
    r0 = cfg["rooms"][0]["rect"]
    cam.location = Vector(cfg.get("probe", (r0[0] + r0[2] / 2, r0[1] + r0[3] / 2, 130))) / 100
    cam.rotation_euler = (math.pi / 2, 0, -math.pi / 2)
    cam.data.type, cam.data.panorama_type = "PANO", "EQUIRECTANGULAR"
    sc.cycles.samples = 64
    env = render_exr(1024, 512)
    gain = png("env", env, 1024, 512, flip=True)
    cam.data.type = "PERSP"

    for o, d, _ in sky_lights:  # baked: not glTF lights (the viewer takes every light for a lamp)
        bpy.data.objects.remove(o)
        bpy.data.lights.remove(d)
    raw_glb = out / "raw.glb"
    bpy.ops.object.select_all(action="DESELECT")
    bpy.ops.export_scene.gltf(filepath=str(raw_glb), export_format="GLB", export_lights=True, export_extras=True,
                              export_vertex_color="NONE", export_cameras=False)
    names = {r.get("id", r.get("name")): r.get("name", r.get("id", "")) for r in cfg["rooms"]}  # rooms[].in: the id of the room a zone is part of
    # what pack() embeds next to the glb: the images are named, pack() swaps the names for texture indices
    (out / "extras.json").write_text(json.dumps({"madori": {
        "daylight": dict(maps["daylight"], level=1),
        "lamps": {l["id"]: dict(maps[l["id"]], rgb=rgbs[l["id"]], level=l.get("level", 1), at=l["at"], entity=l.get("entity", "")) for l in cfg["lamps"]},
        "ao": maps["ao"], "env": {"texture": "env", "gain": gain},
        "patterns": {n: PATTERN[n] for n in slots if n in PATTERN}, "cut": style.get("cut", []),
        "camera": cfg["camera"], "views": cfg.get("views", {}),
        "rooms": [{"name": r.get("name", r.get("id", "")), "rect": r["rect"], **({"in": names[r["in"]]} if r.get("in") else {})} for r in cfg["rooms"]]}}))

    # reference render, everything on: what the browser should look like
    cam.data.lens = 18
    cam.location = Vector(cfg["camera"]["at"]) / 100
    cam.rotation_euler = (Vector(cfg["camera"]["look"]) / 100 - cam.location).to_track_quat("-Z", "Y").to_euler()
    sc.cycles.samples, sc.cycles.use_denoising, sc.cycles.denoiser = 128, True, "OPENIMAGEDENOISE"
    sc.render.use_compositing = False
    sc.render.resolution_x, sc.render.resolution_y = 1280, 720
    sc.render.image_settings.file_format, sc.render.image_settings.color_depth = "PNG", "8"
    sc.view_settings.view_transform, sc.view_settings.exposure = "AgX", math.log2(k)
    sc.render.filepath = str(out / "reference.png")
    bpy.ops.render.render(write_still=True)


if bpy:
    build()
elif __name__ == "__main__":
    drive()
