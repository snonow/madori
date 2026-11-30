# /// script
# requires-python = ">=3.10"
# dependencies = ["requests", "pyproj"]
# ///
"""Fetch open exterior data (OSM, IGN BD TOPO / BD ORTHO / LiDAR HD) around a point into a cache dir."""
import argparse, json, os, sys, time
from pathlib import Path
import requests
from pyproj import Transformer

UA = {"User-Agent": "madori-exterior/0.1"}
WMS = "https://data.geopf.fr/wms-r/wms"
WFS = "https://data.geopf.fr/wfs/ows"
OVERPASS = ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter"]
LAYERS = {  # file -> (WMS layer, format)
    "mns.tif": "IGNF_LIDAR-HD_MNS_ELEVATION.ELEVATIONGRIDCOVERAGE.LAMB93",
    "mnt.tif": "IGNF_LIDAR-HD_MNT_ELEVATION.ELEVATIONGRIDCOVERAGE.LAMB93",
}
ATTRIBUTION = {
    "osm": "Building data (c) OpenStreetMap contributors, ODbL 1.0, https://www.openstreetmap.org/copyright",
    "ign": "Contains IGN data (BD TOPO, BD ORTHO, LiDAR HD) under Licence Ouverte Etalab 2.0, https://geoservices.ign.fr",
}


def get(url, timeout=120, **kw):
    time.sleep(1)  # polite delay
    r = requests.get(url, headers=UA, timeout=timeout, **kw)
    r.raise_for_status()
    return r


def load_env():
    f = Path(".env")
    if f.exists():
        for ln in f.read_text().splitlines():
            if "=" in ln and not ln.startswith("#"):
                k, v = ln.split("=", 1)
                os.environ.setdefault(k.strip(), v.strip().strip("\"'"))


def wms(layer, fmt, bbox, px, **extra):
    q = dict(SERVICE="WMS", VERSION="1.3.0", REQUEST="GetMap", LAYERS=layer, STYLES="", CRS="EPSG:2154",
             BBOX=",".join(f"{v:.2f}" for v in bbox), WIDTH=px, HEIGHT=px, FORMAT=fmt, **extra)
    r = get(WMS, params=q)
    if r.headers.get("content-type", "").startswith(("text", "application/xml", "application/vnd.ogc")):
        raise RuntimeError(r.text[:300])
    return r.content


def main():
    load_env()
    ap = argparse.ArgumentParser()
    ap.add_argument("--lat", type=float, default=os.environ.get("MADORI_LAT"))
    ap.add_argument("--lon", type=float, default=os.environ.get("MADORI_LON"))
    ap.add_argument("--radius", type=float, default=150)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    if a.lat is None or a.lon is None:
        sys.exit("need --lat/--lon or MADORI_LAT/MADORI_LON")
    out = Path(a.out).expanduser()
    out.mkdir(parents=True, exist_ok=True)
    lat, lon, R = float(a.lat), float(a.lon), a.radius
    cx, cy = Transformer.from_crs(4326, 2154, always_xy=True).transform(lon, lat)
    bbox = (cx - R, cy - R, cx + R, cy + R)
    ll = Transformer.from_crs(2154, 4326, always_xy=True)
    (w, s), (e, n) = ll.transform(bbox[0], bbox[1]), ll.transform(bbox[2], bbox[3])
    status = {}

    def cached(name, fn):
        p = out / name
        if p.exists():
            status[name] = "cached"
            return
        try:
            p.write_bytes(fn())
            status[name] = "ok"
        except Exception as ex:  # report, never crash the whole fetch
            status[name] = f"unavailable: {str(ex)[:200]}"

    def osm():
        q = f"[out:json][timeout:60];(way[building](around:{R * 1.2:.0f},{lat},{lon});relation[building](around:{R * 1.2:.0f},{lat},{lon}););out geom tags;"
        for u in OVERPASS:
            try:
                return get(u, timeout=45, params={"data": q}).content
            except Exception:
                pass
        raise RuntimeError("all Overpass mirrors failed")

    def bdtopo():
        return get(WFS, params=dict(SERVICE="WFS", VERSION="2.0.0", REQUEST="GetFeature", TYPENAMES="BDTOPO_V3:batiment",
                                    OUTPUTFORMAT="application/json", SRSNAME="EPSG:4326", COUNT=3000,
                                    BBOX=f"{s},{w},{n},{e},urn:ogc:def:crs:EPSG::4326")).content

    cached("osm.json", osm)
    cached("bdtopo.json", bdtopo)
    cached("ortho.jpg", lambda: wms("HR.ORTHOIMAGERY.ORTHOPHOTOS", "image/jpeg", bbox, 1024))
    npx = int(2 * R / 0.5)  # 50 cm grid
    for f, layer in LAYERS.items():
        cached(f, lambda layer=layer: wms(layer, "image/geotiff", bbox, npx))
    meta = dict(lat=lat, lon=lon, radius_m=R, lambert93_center=[cx, cy], bbox_l93=bbox, bbox_wgs84=[w, s, e, n],
                frame="local metres: +X east, +Y up, +Z south (north = -Z), origin at lat/lon, ground at MNT height there",
                north="-Z", lidar_available=status.get("mns.tif") in ("ok", "cached") and status.get("mnt.tif") in ("ok", "cached"),
                sources=status, attribution=ATTRIBUTION)
    (out / "meta.json").write_text(json.dumps(meta, indent=1))
    print(json.dumps(status, indent=1))


main()
