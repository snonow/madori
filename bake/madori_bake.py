# /// script
# dependencies = ["pyyaml"]
# ///
"""uv run bake/madori_bake.py examples/sample-flat.yaml out/   ->  out/<name>.glb (+ maps, reference render).

Run by uv it parses the yaml, fetches the CC0 textures of bake/assets.yaml and calls `blender -b -P` on itself;
run by Blender it builds the flat, bakes the light maps and exports.
Optional yaml keys for real homes (all default to the old behaviour):
  walls[]     a 5th item is that wall's thickness in cm (default `wall`)
  furniture[] rot (deg about z, around the footprint centre) turns parametric pieces too; kind `block` is a plain box with
              `material:` (a preset or texture name), for sinks, mats, curtains
  lamps[]     lumens (default 800; 800 lm = 200 Blender watts), beam (deg: a spot cone, the lumens are focused into it)
  presets     name: [sRGB hex, roughness, metallic?] plain materials of your own
  finish      logical surface (plaster, ceiling, trim, wood, tile, sofa...) -> a preset or an assets.yaml texture
  exposure    multiplier on the automatic exposure (the all-on median is capped so a bright flat is not blown out)
Output glb: PBR materials on UV0 (real-world scale), one lightmap UV (UV1), named lamp/fixture nodes, and the light
maps and the reflection probe as embedded images indexed in asset.extras.madori.
"""
import json
import os
import sys

try:
    import bpy
except ImportError:
    bpy = None

# lightmap px, Cycles samples, weak sky of the base map, default daylight level, sun strength, sky colour
# (MADORI_SIZE / MADORI_SAMPLES shrink a bake for quick layout checks.) Default look: an early evening, dusk sky, lamps on.
SIZE, SAMPLES = int(os.environ.get("MADORI_SIZE", 2048)), int(os.environ.get("MADORI_SAMPLES", 128))
BASE_SKY, DAY, SUN, SKY = 0.05, 0.12, 3, (0.5, 0.6, 0.9)
EXPOSURE, MAX_MEDIAN = 2.6, 0.45  # radiance -> display, calibrated on examples/sample-flat.yaml (four 800 lm lamps); brightest median allowed
WATTS_800 = 200  # Blender watts of an 800 lm lamp
LM_FMT, LM_Q, LM_EXT = "WEBP", 92, "webp"  # light map image format, quality, extension


def kelvin(t):
    """Linear rgb of a lamp colour temperature (Tanner Helland), halfway to white so 2700 K is a warm white, max 1."""
    import math
    t /= 100
    c = [329.7 * (t - 60) ** -0.1332 if t > 66 else 255, 99.47 * math.log(t) - 161.12 if t <= 66 else 288.12 * (t - 60) ** -0.0755,
         255 if t >= 66 else 0 if t <= 19 else 138.52 * math.log(t - 10) - 305.04]
    c = [0.5 + 0.5 * min(255, max(0, x)) / 255 for x in c]
    return [(x / max(c)) ** 2.2 for x in c]  # ~sRGB -> linear


def fetch(assets):
    """Poly Haven (CC0) 1k albedo / normal (GL) / roughness by asset id, cached outside git."""
    import pathlib
    import urllib.request
    root = pathlib.Path.home() / ".cache" / "madori"

    def get(url):
        return urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "madori-bake"}), timeout=60).read()

    models = assets.pop("models")
    out = {}
    for name, a in assets.items():
        d = root / a["id"]
        meta = d / "meta.json"
        if not meta.exists():
            d.mkdir(parents=True, exist_ok=True)
            files = json.loads(get(f"https://api.polyhaven.com/files/{a['id']}"))
            size = json.loads(get(f"https://api.polyhaven.com/info/{a['id']}"))["dimensions"][0] / 1000  # tile size in m
            for key, k in (("diff", "Diffuse"), ("nor", "nor_gl"), ("rough", "Rough")):
                (d / f"{key}.jpg").write_bytes(get(files[k]["1k"]["jpg"]["url"]))
            meta.write_text(json.dumps({"size": size}))
        out[name] = {"px": a["px"], "dir": str(d), **json.loads(meta.read_text())}
        out[name] |= {k: f"{d}/{k}.jpg" for k in ("diff", "nor", "rough")}
    return out, models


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
    assets = yaml.safe_load(pathlib.Path(__file__).with_name("assets.yaml").read_text())
    cfg = yaml.safe_load(src.read_text())
    tex, models = fetch(assets)
    cfg |= {"name": src.stem, "assets": tex,
            "models": {f["model"]: fetch_model(f["model"]) for f in cfg.get("furniture", []) if f.get("model") in models}}
    (out / "scene.json").write_text(json.dumps(cfg))
    subprocess.run(["blender", "-b", "-P", __file__, "--", str(out / "scene.json"), str(out)], check=True)
    pack(out, cfg["name"], ["base", "daylight", *[l["id"] for l in cfg["lamps"]], "env"])


def pack(out, name, maps):
    """raw.glb -> KTX2 (UASTC normals, ETC1S the rest) + Meshopt -> <name>.glb with the light maps appended to the BIN chunk."""
    import os
    import pathlib
    import struct
    import subprocess
    ktx = pathlib.Path.home() / ".local" / "ktx" / "usr"  # toktx from KTX-Software, https://github.com/KhronosGroup/KTX-Software/releases
    env = os.environ | {"PATH": f"{ktx}/bin:{os.environ['PATH']}", "LD_LIBRARY_PATH": f"{ktx}/lib"}
    gt = ["npx", "--yes", "@gltf-transform/cli"]
    glb = out / f"{name}.glb"
    run = lambda *a: subprocess.run([*gt, *a], check=True, env=env)
    run("uastc", str(out / "raw.glb"), str(out / "n.glb"), "--slots", "normalTexture", "--level", "2", "--zstd", "18")
    run("etc1s", str(out / "n.glb"), str(out / "c.glb"), "--quality", "160")
    run("meshopt", str(out / "c.glb"), str(glb), "--quantize-texcoord", "14")
    for t in ("raw", "n", "c"):
        (out / f"{t}.glb").unlink()
    b = glb.read_bytes()
    jl = struct.unpack("<I", b[12:16])[0]
    j = json.loads(b[20:20 + jl])
    bl = struct.unpack("<I", b[20 + jl:24 + jl])[0]
    binc = bytearray(b[28 + jl:28 + jl + bl])
    tex_of = {}
    for n in maps:  # light maps stay WebP/JPEG: KTX2 would block-compress the smooth gradients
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
    for d in [ex["madori"]["base"], ex["madori"]["daylight"], ex["madori"]["env"], *ex["madori"]["lamps"].values()]:
        d["texture"] = tex_of[d["texture"]]
    j["asset"]["extras"] = ex
    js = json.dumps(j, separators=(",", ":")).encode()
    js += b" " * (-len(js) % 4)
    glb.write_bytes(b"glTF" + struct.pack("<III", 2, 28 + len(js) + len(binc), len(js)) + b"JSON" + js
                    + struct.pack("<I", len(binc)) + b"BIN\0" + binc)
    print(f"glb {glb.stat().st_size / 1e6:.2f} MB; light maps " + ", ".join(f"{n} {(out / f'{n}.{LM_EXT}').stat().st_size // 1024} KB" for n in maps), flush=True)


def build():
    import math
    import struct
    import time
    from pathlib import Path
    import bmesh
    import numpy as np
    from mathutils import Matrix, Vector

    cfg = json.load(open(sys.argv[-2]))
    out = Path(sys.argv[-1])
    H, T0 = cfg["height"], cfg["wall"]
    T = max([T0] + [w[4] for w in cfg["walls"] if len(w) > 4])  # the ceiling spans the thickest walls
    A = cfg["assets"]
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bm = bmesh.new()
    uv0, uv1 = bm.loops.layers.uv.new("UVMap"), bm.loops.layers.uv.new("LM")

    def lin(h):
        c = [int(h[i:i + 2], 16) / 255 for i in (1, 3, 5)]
        return tuple(x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in c) + (1,)

    # plain materials: colour, roughness. The rest comes from the Poly Haven textures.
    PLAIN = {"trim": ("#f3f1ec", 0.35), "ceiling": ("#f4f2ee", 0.9), "ceramic": ("#ece8e1", 0.2), "leaf": ("#3f6b3a", 0.5),
             "metal": ("#9a9a96", 0.3), "ink": ("#33414d", 0.6), "clay": ("#b8714f", 0.7), "brass": ("#b79a62", 0.35)}
    for k, v in cfg.get("presets", {}).items():  # yaml: name: [colour, roughness, metallic?], a plain material of your own
        PLAIN[k] = tuple(v)
    FIN = cfg.get("finish", {})  # yaml: logical surface (plaster, ceiling, trim, wood, tile...) -> a preset or a texture of assets.yaml
    slots = []

    def mat(name):
        name = FIN.get(name, name)
        if name not in slots:
            slots.append(name)
        return slots.index(name)

    ZO = [0]  # z offset (cm) of the parametric piece being built: props that stand on a surface

    def box(x0, y0, z0, x1, y1, z1, m, bev=0.4, M=None):
        """cm box, bevelled so the edges catch light; M (metres) places rotated parts such as door leaves."""
        vs = bmesh.ops.create_cube(bm, size=1)["verts"]
        for v in vs:
            v.co = Vector((x1 if v.co.x > 0 else x0, y1 if v.co.y > 0 else y0, (z1 if v.co.z > 0 else z0) + ZO[0])) / 100
        if M:
            bmesh.ops.transform(bm, matrix=M, verts=vs)
        for f in {f for v in vs for f in v.link_faces}:
            f.material_index = mat(m)
        if bev:
            for f in bmesh.ops.bevel(bm, geom=list({e for v in vs for e in v.link_edges}), offset=bev / 100, segments=2,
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

    for r in cfg["rooms"]:
        x, y, w, d = r["rect"]
        quad([(x, y, 0), (x + w, y, 0), (x + w, y + d, 0), (x, y + d, 0)], r["floor"])
    xs = [p for w in cfg["walls"] for p in (w[0], w[2])]
    ys = [p for w in cfg["walls"] for p in (w[1], w[3])]
    x0, x1, y0, y1 = min(xs) - T / 2, max(xs) + T / 2, min(ys) - T / 2, max(ys) + T / 2
    quad([(x0, y0, H), (x0, y1, H), (x1, y1, H), (x1, y0, H)], "ceiling")  # one-sided: hidden from above

    holes = [dict(o, sill=o.get("sill", 0), door=True) for o in cfg.get("doors", [])] + \
            [dict(o, sill=o.get("sill", 90), door=False) for o in cfg.get("windows", [])]
    glass = []
    for ax, ay, bx, by, *tw in cfg["walls"]:  # optional 5th item: this wall's thickness (cm)
        T = tw[0] if tw else T0
        horiz = ay == by
        a0, a1 = sorted((ax, bx) if horiz else (ay, by))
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
        cur, prev = a0 - T / 2, {0, H}
        spans, l0 = [], a0 - T / 2  # skirting runs under windows, stops at doors
        for c, h in on:
            lo, hi = c - h["w"] / 2, c + h["w"] / 2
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
                    along(lo - 7, lo, e0, e1, 0, top + 4, "trim", 0.2)
                    along(hi, hi + 7, e0, e1, 0, top + 4, "trim", 0.2)
                    e0, e1 = face(s, 0, 1.7)
                    along(lo - 7, hi + 7, e0, e1, top, top + 7, "trim", 0.2)
                # leaf ajar, hinged at lo, swinging toward +across
                base, sg = (0, 1) if horiz else (math.pi / 2, -1)
                M = Matrix.Translation(Vector((lo, p, 0) if horiz else (p, lo, 0)) / 100) @ \
                    Matrix.Rotation(base + sg * math.radians(72), 4, "Z")
                box(0, -2, 0, h["w"] - 0.5, 2, top - 0.5, "trim", 0.4, M)
            else:
                e0, e1 = p - 2.5, p + 2.5  # window frame, mullions, sill board, curtains
                along(lo, lo + 4, e0, e1, h["sill"], top, "trim", 0.15)
                along(hi - 4, hi, e0, e1, h["sill"], top, "trim", 0.15)
                e0, e1 = p - 2.4, p + 2.4  # bars a hair thinner than the jambs: no coplanar faces
                along(lo + 2, hi - 2, e0, e1, h["sill"], h["sill"] + 4, "trim", 0.15)
                along(lo + 2, hi - 2, e0, e1, top - 4, top, "trim", 0.15)
                if h["w"] >= 100:
                    along(c - 1.5, c + 1.5, e0, e1, h["sill"], top, "trim", 0.15)
                along(lo + 2, hi - 2, e0, e1, h["sill"] + 0.62 * h["h"], h["sill"] + 0.62 * h["h"] + 3, "trim", 0.15)
                glass.append((horiz, p, lo + 3, hi - 3, h["sill"] + 4, top - 4))
                for s in sides:
                    e0, e1 = face(s, 0, 6)
                    along(lo - 5, hi + 5, e0, e1, h["sill"] - 1, h["sill"] + 2.5, "trim", 0.4)
                    e0, e1 = face(s, 2, 7)
                    along(lo - 45, lo - 5, e0, e1, 8, H - 12, "bed", 1.5)
                    along(hi + 5, hi + 45, e0, e1, 8, H - 12, "bed", 1.5)
                    e0, e1 = face(s, 4, 6)
                    along(lo - 50, hi + 50, e0, e1, H - 14, H - 12, "metal", 0.3)
        seg(cur, a1 + T / 2, prev)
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
        box(x0, y0, h - 3, x1, y1, h, "wood", 0.6)
        legs(x0, y0, x1, y1, h - 3, "wood", 5, 5)

    def bed(x0, y0, x1, y1, h):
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
        for hx in (mid - 6, mid + 6):
            box(hx - 0.5, y0 - 4, 100, hx + 0.5, y0 - 1.5, 140, "metal", 0.2)
        box(x0 + 2, y0 + 2, 0, x1 - 2, y1 - 2, 6, "trim", 0.2)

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
        cx, cy = (x0 + x1) / 200, (y0 + y1) / 200
        solid("cone", "ceramic", Matrix.Translation((cx, cy, 0.15)), cap_ends=True, segments=24, radius1=0.12, radius2=0.17, depth=0.3)
        for i in range(8):
            M = Matrix.Translation((cx, cy, 0.3)) @ Matrix.Rotation(i * 0.785, 4, "Z") @ Matrix.Rotation(math.radians(18 + 9 * (i % 3)), 4, "X") \
                @ Matrix.Translation((0, 0, 0.28)) @ Matrix.Diagonal((1, 0.28, 0.85 + 0.15 * (i % 2), 1))
            solid("cone", "leaf", M, cap_ends=True, segments=10, radius1=0.09, radius2=0.0, depth=(h - 25) / 100 * 0.9)

    kinds = dict(rug=rug, throw=throw, books=books, floorlamp=floorlamp, tablelamp=tablelamp, pendant=pendant, sofa=sofa, table=table, bed=bed, nightstand=nightstand, wardrobe=wardrobe, counter=counter, plant=plant)
    kinds["block"] = None  # a plain box of f["material"]
    for f in cfg.get("furniture", []):
        if f.get("model") in cfg["models"] or f["kind"] not in kinds:
            continue  # a model is added after the walls are welded; kind "lamp" exists only as a model
        (x, y), (w, d, h) = f["at"], f["size"]
        ZO[0] = f.get("z", 0)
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
    bm.normal_update()
    # bevel the wall's outer corners and opening reveals: convex edges between two plaster faces, not on the floor or ceiling.
    # Done on the welded mesh, so neighbouring pieces keep sharing vertices (no cracks); the lightmap UVs come after.
    pl, hz = mat("plaster"), H / 100
    es = [e for e in bm.edges if len(e.link_faces) == 2 and all(f.material_index == pl for f in e.link_faces) and e.is_convex
          and e.calc_face_angle(0) > 1.0 and not all(abs(v.co.z) < 1e-4 or abs(v.co.z - hz) < 1e-4 for v in e.verts)]
    for f in bmesh.ops.bevel(bm, geom=es, offset=0.005, segments=2, profile=0.5, affect="EDGES")["faces"]:
        f.material_index = pl
    bm.normal_update()
    for f in bm.faces:  # UV0: box projection in real-world units
        n = f.normal
        ax = max(range(3), key=lambda i: abs(n[i]))
        sz = A[slots[f.material_index]]["size"] if slots[f.material_index] in A else 1.0
        for lp in f.loops:
            c = lp.vert.co
            u, v = (c.y, c.z) if ax == 0 else (c.x, c.z) if ax == 1 else (c.x, c.y)
            lp[uv0].uv = (u / sz, v / sz)

    def model(path, mid, x0, y0, x1, y1, z, h, rot, MAXTRIS=8000):
        """Import a Poly Haven glTF, decimate, fit it to the box (x0..x1, y0..y1, z..z+h; cm) and append it to the home mesh."""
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
            ev.uv_layers[0].name = "UVMap"
            keys = []
            for m in ev.materials:  # model-local slot -> flat-wide slot, with the textures the glTF material points at
                key = f"{mid}/{m.name}"
                if key not in A:
                    b, by = m.node_tree.nodes["Principled BSDF"], {}
                    for l in m.node_tree.links:  # image behind each socket, looking through Separate Color
                        src = l.from_node
                        if src.type == "SEPARATE_COLOR":
                            src = next(k.from_node for k in m.node_tree.links if k.to_node == src)
                        if src.type == "TEX_IMAGE":
                            by[l.to_socket.identifier if l.to_node == b else l.to_node.type] = bpy.path.abspath(src.image.filepath)
                    A[key] = {"px": 512, "diff": by.get("Base Color"), "nor": by.get("NORMAL_MAP"), "arm": by.get("Roughness")}
                keys.append(key)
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
            model(cfg["models"][f["model"]], f["model"], x - w / 2, y - d / 2, x + w / 2, y + d / 2, f.get("z", 0), h, f.get("rot", 0), f.get("tris", 8000))

    me = bpy.data.meshes.new("home")
    bm.to_mesh(me)
    bm.free()
    home = bpy.data.objects.new("home", me)
    bpy.context.scene.collection.objects.link(home)
    sc = bpy.context.scene
    lights = {}

    def watts(l):  # photometric: lumens (default 800, a 60 W bulb) -> Blender watts, 800 lm = 200 W; a beam focuses them
        w = WATTS_800 * l.get("lumens", 800) / 800
        return w * 2 / (1 - math.cos(math.radians(l["beam"]) / 2)) if l.get("beam") else w
    for l in cfg["lamps"]:
        d = bpy.data.lights.new("lamp_" + l["id"], "SPOT" if l.get("beam") else "POINT")
        d.energy, d.shadow_soft_size = 0, 0.08
        if l.get("beam"):  # a spot looks down; its watts are those of a point light, so the lumens are focused by 4 pi / solid angle
            d.spot_size, d.spot_blend = math.radians(l["beam"]), 0.4
        o = bpy.data.objects.new("lamp_" + l["id"], d)
        o.location = Vector(l["at"]) / 100
        o["id"], o["entity"] = l["id"], l.get("entity", "")
        sc.collection.objects.link(o)
        lights[l["id"]] = d
    sun = bpy.data.lights.new("sun", "SUN")
    sun.angle, sun.energy = 0.05, 0
    so = bpy.data.objects.new("sun", sun)
    so.rotation_euler = (math.radians(55), 0, math.radians(20))  # in through the first window
    sc.collection.objects.link(so)

    # one lightmap UV (UV1) for everything; UV0 stays the material projection
    bpy.context.view_layer.objects.active = home
    home.select_set(True)
    me.uv_layers["UVMap"].active_render = True
    me.uv_layers.active = me.uv_layers["LM"]
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=math.radians(66), island_margin=0.005)
    bpy.ops.uv.average_islands_scale()  # one texel density for the walls and the furniture alike
    bpy.ops.uv.pack_islands(rotate=True, margin=0.004)
    bpy.ops.object.mode_set(mode="OBJECT")
    bpy.ops.object.shade_smooth_by_angle(angle=math.radians(50))

    # materials: albedo only while baking (coloured bounces, no normal-mapped light), PBR maps linked afterwards
    def image(path, px, colour):
        im = bpy.data.images.load(path)
        im.scale(px, px)
        im.pack()  # the glTF exporter would re-read the 1k file instead of the scaled pixels
        im.colorspace_settings.name = colour
        return im

    bake_nodes, pbr = [], []
    for name in slots:
        m = bpy.data.materials.new(name)
        m.use_nodes, m.use_backface_culling = True, "/" not in name  # model leaves and cloth are thin
        nt = m.node_tree
        bsdf = nt.nodes["Principled BSDF"]
        if name in A and A[name]['diff']:
            a = A[name]
            t = nt.nodes.new("ShaderNodeTexImage")
            t.image = image(a["diff"], a["px"], "sRGB")
            nt.links.new(t.outputs["Color"], bsdf.inputs["Base Color"])
            pbr.append((nt, bsdf, a))
        else:
            c, r, *mt = PLAIN.get(name, ("#b8b4ad", 0.6))
            bsdf.inputs["Base Color"].default_value, bsdf.inputs["Roughness"].default_value = lin(c), r
            bsdf.inputs["Metallic"].default_value = mt[0] if mt else 1 if name == "metal" else 0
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
    sky = world.node_tree.nodes["Background"]
    sky.inputs["Color"].default_value = SKY + (1,)
    sc.world = world

    # Cycles does not denoise a bake: run each map through the OIDN compositor node instead
    cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
    sc.collection.objects.link(cam)
    sc.camera = cam
    sc.use_nodes = True
    cn = sc.node_tree
    cn.nodes.clear()
    src, dn, comp = (cn.nodes.new(t) for t in ("CompositorNodeImage", "CompositorNodeDenoise", "CompositorNodeComposite"))
    cn.links.new(src.outputs["Image"], dn.inputs["Image"])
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

    LUM = np.array([0.2126, 0.7152, 0.0722], np.float32)
    raw, t0 = {}, time.time()
    lamp = {l["id"]: l for l in cfg["lamps"]}
    for name, lid in [("base", None), ("daylight", None)] + [(l["id"], l["id"]) for l in cfg["lamps"]]:
        sky.inputs["Strength"].default_value = {"base": BASE_SKY, "daylight": 1}.get(name, 0)
        sun.energy = SUN if name == "daylight" else 0
        for k, d in lights.items():
            d.energy = watts(lamp[k]) if k == lid else 0
        img = bpy.data.images.new("raw_" + name, SIZE, SIZE, float_buffer=True)
        for n in bake_nodes:
            n.image = img
        bpy.ops.object.bake(type="DIFFUSE", pass_filter={"DIRECT", "INDIRECT"}, margin=8, margin_type="EXTEND")
        raw[name] = render_exr(SIZE, SIZE, img)
        bpy.data.images.remove(img)
        print(f"baked {name}: {time.time() - t0:.0f} s", flush=True)
    print(f"bake total {SIZE}px x {SAMPLES} samples, {len(raw)} maps: {time.time() - t0:.0f} s", flush=True)

    # exposure: absolute, so lumens matter (a dim flat stays dim), but never brighter than a median of MAX_MEDIAN with everything on,
    # so a big bright flat is not blown out; yaml `exposure` scales it (EV taste knob). Each map is stored as clip(raw / p999) and
    # rescaled by gain.
    tot = sum(a for n, a in raw.items() if n != "daylight") @ LUM
    med = float(np.median(tot[tot > 1e-6]))
    k = min(EXPOSURE, MAX_MEDIAN / med) * cfg.get("exposure", 1)
    print(f"exposure {k:.3g}; everything-on median luminance {k * med:.2f} (0.4 ~ a well lit room, >0.8 is blown out)", flush=True)

    def png(name, a, w, h, fmt=LM_FMT, flip=False):
        """8-bit sRGB image of clip(a / p999); returns (bytes, gain)."""
        lum = a @ LUM
        p = float(np.percentile(lum[lum > 1e-6], 99.9)) if (lum > 1e-6).any() else 1.0
        y = np.clip(a / p, 0, 1)
        y = np.where(y <= 0.0031308, 12.92 * y, 1.055 * np.power(y, 1 / 2.4) - 0.055)
        rgba = np.concatenate([y, np.ones((len(y), 1), np.float32)], 1).astype(np.float32)
        if flip:
            rgba = rgba.reshape(h, w, 4)[::-1].reshape(-1, 4)
        im = bpy.data.images.new(name, w, h)
        im.pixels.foreach_set(rgba.ravel())
        im.file_format = fmt
        im.save(filepath=str(out / f"{name}.{LM_EXT}"), quality=LM_Q)
        return p * k

    maps = {}
    for name, a in raw.items():
        maps[name] = {"gain": png(name, a, SIZE, SIZE), "texture": name}
    del raw

    # PBR maps, fixtures (emissive shades), glass: made after the bake so they do not block the lamps
    for nt, bsdf, a in pbr:
        if a["nor"]:
            n = nt.nodes.new("ShaderNodeTexImage")
            n.image = image(a["nor"], a["px"], "Non-Color")
            nm = nt.nodes.new("ShaderNodeNormalMap")
            nm.inputs["Strength"].default_value = 0.6
            nt.links.new(n.outputs["Color"], nm.inputs["Color"])
            nt.links.new(nm.outputs["Normal"], bsdf.inputs["Normal"])
        r = nt.nodes.new("ShaderNodeTexImage")
        if a.get("arm"):  # packed ambient occlusion / roughness / metal: roughness is G, metal B
            r.image = image(a["arm"], a["px"], "Non-Color")
            sp = nt.nodes.new("ShaderNodeSeparateColor")
            nt.links.new(r.outputs["Color"], sp.inputs["Color"])
            nt.links.new(sp.outputs["Green"], bsdf.inputs["Roughness"])
            nt.links.new(sp.outputs["Blue"], bsdf.inputs["Metallic"])
        elif "rough" in a:
            r.image = image(a["rough"], a["px"], "Non-Color")
            nt.links.new(r.outputs["Color"], bsdf.inputs["Roughness"])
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
                                verts=bmesh.ops.create_uvsphere(bg, u_segments=32, v_segments=16, radius=0.13)["verts"])
        elif l.get("fixture") == "spot":
            bmesh.ops.transform(bg, matrix=Matrix.Translation(Vector((x, y, H - 1)) / 100),
                                verts=bmesh.ops.create_cone(bg, cap_ends=True, segments=32, radius1=0.08, radius2=0.08, depth=0.02)["verts"])
        else:  # table lamp: frustum shade around the light
            bmesh.ops.transform(bg, matrix=Matrix.Translation(Vector((x, y, z)) / 100),
                                verts=bmesh.ops.create_cone(bg, cap_ends=False, segments=32, radius1=0.11, radius2=0.08, depth=0.2)["verts"])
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
    sky.inputs["Strength"].default_value = BASE_SKY + DAY
    sun.energy = SUN * DAY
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

    raw_glb = out / "raw.glb"
    bpy.ops.object.select_all(action="DESELECT")
    bpy.ops.export_scene.gltf(filepath=str(raw_glb), export_format="GLB", export_lights=True, export_extras=True,
                              export_vertex_color="NONE", export_image_format="JPEG", export_jpeg_quality=95, export_cameras=False)
    # what pack() embeds next to the glb: the images are named, pack() swaps the names for texture indices
    (out / "extras.json").write_text(json.dumps({"madori": {
        "base": dict(maps["base"], level=1, sky=[c * k * BASE_SKY for c in SKY]),
        "daylight": dict(maps["daylight"], level=DAY, sky=[c * k for c in SKY]),
        "lamps": {l["id"]: dict(maps[l["id"]], rgb=rgbs[l["id"]], level=l.get("level", 1)) for l in cfg["lamps"]},
        "env": {"texture": "env", "gain": gain},
        "camera": cfg["camera"], "views": cfg.get("views", {})}}))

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
