# /// script
# requires-python = ">=3.10"
# dependencies = ["numpy", "pyogrio", "shapely>=2.1"]
# ///
"""Cut the swisstopo hiking trails into pieces and stretches, and report on the result.

    uv run pipeline/build.py

Expects the unzipped GeoPackages in data/trails and data/boundaries.
Writes data/out/pieces.gpkg (WGS84), coverage.json, trails.pmtiles and cells/*.json.
"""

import hashlib
import json
import math
import shutil
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np
import shapely
import shapely.ops
from pyogrio.raw import read, write

ROOT = Path(__file__).resolve().parent.parent
TRAILS = ROOT / "data/trails/SWISSTLM3D_WANDERWEGE.gpkg"
BOUNDS = ROOT / "data/boundaries/swissBOUNDARIES3D.gpkg"
OUT = ROOT / "data/out"

MAX_PIECE_M = 100.0
CELL_LON, CELL_LAT = 0.05, 0.035  # about 4 km; must match app/src/cells.ts
CATEGORIES = {"Wanderweg": 1, "Bergwanderweg": 2, "Alpinwanderweg": 3}


class UnionFind:
    def __init__(self, n):
        self.parent = list(range(n))

    def find(self, i):
        while self.parent[i] != i:
            self.parent[i] = self.parent[self.parent[i]]
            i = self.parent[i]
        return i

    def union(self, a, b):
        self.parent[self.find(a)] = self.find(b)


def load_trails():
    meta, _, geoms, fields = read(TRAILS, columns=["wanderwege"])
    lines = shapely.from_wkb(geoms)
    parts, index = shapely.get_parts(lines, return_index=True)
    print(f"{len(lines):,} features, {len(parts):,} lines, CRS {meta['crs'][:40]}")
    categories = fields[0][index]
    print("categories:", dict(Counter(categories)))
    return parts, categories


def network(lines):
    """Join lines at shared endpoints. Height is part of the key, so bridges don't connect."""
    nodes = {}
    ends = []
    for line in lines:
        c = shapely.get_coordinates(line, include_z=True)
        ends.append(tuple(
            nodes.setdefault(tuple(np.round(p, 1)), len(nodes)) for p in (c[0], c[-1])
        ))
    touching = defaultdict(list)
    for i, (a, b) in enumerate(ends):
        touching[a].append(i)
        touching[b].append(i)
    return nodes, ends, touching


def report_connectivity(lines, nodes, ends, touching):
    length = shapely.length(lines)
    components = UnionFind(len(nodes))
    for a, b in ends:
        components.union(a, b)
    size = defaultdict(float)
    for (a, _), metres in zip(ends, length):
        size[components.find(a)] += metres
    total = length.sum()
    largest = sorted(size.values(), reverse=True)
    print(f"total {total / 1000:,.0f} km; {len(size):,} connected networks; "
          f"largest holds {largest[0] / total:.1%}, next {largest[1] / 1000:,.0f} km")
    print("node degrees:", dict(sorted(Counter(map(len, touching.values())).items())))

    # Dead ends lying on another line that they don't share a node with.
    dead = [(n, ls[0]) for n, ls in touching.items() if len(ls) == 1]
    keys = list(nodes)
    points = shapely.points(np.array([keys[n][:2] for n, _ in dead]))
    tree = shapely.STRtree(lines)
    pi, li = tree.query(points, predicate="dwithin", distance=0.5)
    suspect = set()
    for p, other in zip(pi, li):
        node, own = dead[p]
        if other != own and components.find(ends[other][0]) != components.find(node):
            suspect.add(node)
    print(f"dead ends: {len(dead):,}; of these {len(suspect):,} lie within 0.5 m (in plan view) "
          "of a network they are not connected to")


def stretches(ends, touching):
    """A stretch runs junction to junction: merge lines meeting at a node of degree two."""
    uf = UnionFind(len(ends))
    for ls in touching.values():
        if len(ls) == 2:
            uf.union(*ls)
    return [uf.find(i) for i in range(len(ends))]


def load_municipalities():
    meta, _, geoms, fields = read(BOUNDS, layer="tlm_hoheitsgebiet",
                                  columns=["bfs_nummer", "name", "kantonsnummer",
                                           "objektart", "icc"])
    columns = dict(zip(meta["fields"], fields))
    keep = (columns["icc"] == "CH") & (columns["objektart"] == "Gemeindegebiet")
    polygons = shapely.force_2d(shapely.from_wkb(geoms[keep]))
    info = [(int(b), str(n), int(k)) for b, n, k in zip(
        columns["bfs_nummer"][keep], columns["name"][keep], columns["kantonsnummer"][keep])]
    return polygons, info


def outlines(polygons):
    """For each area: a simplified outline, its extent and a point for its label (WGS84)."""
    # Simplifies neighbours together, so shared borders stay shared.
    simple = shapely.coverage_simplify(polygons, 60)
    largest = [max(shapely.get_parts(p), key=shapely.area) for p in polygons]
    labels = shapely.get_coordinates(to_wgs84(shapely.point_on_surface(largest)))
    geometry = to_wgs84(simple)
    return [
        {"bbox": np.round(box, 4).tolist(), "label": np.round(label, 4).tolist(),
         "geometry": json.loads(shapely.to_geojson(shapely.set_precision(g, 1e-5)))}
        for g, box, label in zip(geometry, shapely.bounds(geometry), labels)
    ]


def write_coverage(polygons, info, totals):
    """Trail length per municipality, with canton names and outlines for the map."""
    meta, _, geoms, fields = read(BOUNDS, layer="tlm_kantonsgebiet",
                                  columns=["kantonsnummer", "name"])
    columns = dict(zip(meta["fields"], fields))
    shapes = outlines(shapely.force_2d(shapely.from_wkb(geoms)))
    cantons = {int(k): {"name": str(n), **shape}
               for k, n, shape in zip(columns["kantonsnummer"], columns["name"], shapes)}
    municipalities = [
        {"bfs": b, "name": n, "canton": k, "metres": round(totals[b]), **shape}
        for (b, n, k), shape in zip(info, outlines(polygons)) if totals[b] > 0
    ]
    (OUT / "coverage.json").write_text(json.dumps(
        {"cantons": cantons, "municipalities": municipalities},
        ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"coverage: {len(cantons)} cantons, {len(municipalities):,} municipalities with trails")


def split_by_municipality(lines, polygons):
    """Yield (line index, municipality index or -1, geometry)."""
    tree = shapely.STRtree(polygons)
    shapely.prepare(polygons)
    li, pi = tree.query(lines, predicate="intersects")
    hits = defaultdict(list)
    for line, polygon in zip(li, pi):
        hits[line].append(polygon)
    for i, line in enumerate(lines):
        found = hits.get(i, [])
        if len(found) == 1 and shapely.contains(polygons[found[0]], line):
            yield i, found[0], line
            continue
        rest = line
        for polygon in found:
            inside = shapely.intersection(rest, polygons[polygon])
            for part in shapely.get_parts(inside):
                if part.geom_type == "LineString" and part.length > 0.01:
                    yield i, polygon, part
            rest = shapely.difference(rest, polygons[polygon])
        for part in shapely.get_parts(rest):
            if part.geom_type == "LineString" and part.length > 0.01:
                yield i, -1, part


def cut(line):
    """Cut a line into equal pieces no longer than MAX_PIECE_M."""
    n = math.ceil(line.length / MAX_PIECE_M)
    if n <= 1:
        return [line]
    step = line.length / n
    return [shapely.ops.substring(line, i * step, (i + 1) * step) for i in range(n)]


def piece_id(line):
    """48-bit hash of the 2D geometry to 0.1 m, independent of direction."""
    c = np.round(shapely.get_coordinates(line) * 10).astype(np.int64)
    key = min(c.tobytes(), c[::-1].tobytes())
    return int.from_bytes(hashlib.blake2b(key, digest_size=6).digest(), "big")


def make_unique(ids):
    """Re-hash the rare repeats (slivers a few centimetres long), so every piece has its own ID."""
    seen = set()
    for i, pid in enumerate(ids):
        while pid in seen:
            digest = hashlib.blake2b(pid.to_bytes(6, "big"), digest_size=6).digest()
            pid = int.from_bytes(digest, "big")
        seen.add(pid)
        ids[i] = pid


def write_cells(geoms, ids, category, municipality, length):
    """Piece geometry for the app, in files by grid cell. A piece goes by its first point."""
    cells = defaultdict(list)
    for g, pid, cat, bfs, metres in zip(geoms, ids, category, municipality, length):
        coords = np.round(shapely.get_coordinates(g), 6).tolist()
        lon, lat = coords[0]
        key = f"{math.floor(lon / CELL_LON)}_{math.floor(lat / CELL_LAT)}"
        cells[key].append([pid, round(float(metres), 1), cat, bfs, coords])
    folder = OUT / "cells"
    shutil.rmtree(folder, ignore_errors=True)
    folder.mkdir()
    for key, rows in cells.items():
        (folder / f"{key}.json").write_text(json.dumps(rows, separators=(",", ":")))
    sizes = [f.stat().st_size for f in folder.iterdir()]
    # Tells the app when to check its saved marks against new data.
    state = np.array(sorted(zip(ids, municipality)), dtype=np.int64)
    version = hashlib.blake2b(state.tobytes(), digest_size=8).hexdigest()
    (folder / "version.json").write_text(json.dumps(version))
    print(f"cells/: {len(sizes):,} files, {sum(sizes) / 1e6:,.1f} MB, "
          f"largest {max(sizes) / 1e6:,.1f} MB")


def to_wgs84(geoms):
    """swisstopo's published approximation formulas for LV95 to WGS84 (about 1 m accuracy)."""
    def convert(c):
        y = (c[:, 0] - 2_600_000) / 1e6
        x = (c[:, 1] - 1_200_000) / 1e6
        lon = 2.6779094 + 4.728982 * y + 0.791484 * y * x + 0.1306 * y * x**2 - 0.0436 * y**3
        lat = (16.9023892 + 3.238272 * x - 0.270978 * y**2 - 0.002528 * x**2
               - 0.0447 * y**2 * x - 0.0140 * x**3)
        return np.column_stack([lon, lat]) * 100 / 36
    return shapely.transform(geoms, convert)


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    lines, categories = load_trails()
    nodes, ends, touching = network(lines)
    report_connectivity(lines, nodes, ends, touching)
    stretch_of = stretches(ends, touching)

    polygons, info = load_municipalities()
    print(f"{len(info):,} Swiss municipalities")

    geoms, ids, stretch, category, municipality, length = [], [], [], [], [], []
    for i, polygon, part in split_by_municipality(shapely.force_2d(lines), polygons):
        for piece in cut(part):
            geoms.append(piece)
            ids.append(piece_id(piece))
            stretch.append(stretch_of[i])
            category.append(CATEGORIES[categories[i]])
            municipality.append(info[polygon][0] if polygon >= 0 else 0)
            length.append(piece.length)
    length = np.array(length)
    make_unique(ids)

    per_stretch = defaultdict(float)
    for s, metres in zip(stretch, length):
        per_stretch[s] += metres
    values = np.array(list(per_stretch.values()))
    print(f"{len(geoms):,} pieces, {length.sum() / 1000:,.0f} km, "
          f"{len(geoms) - len(set(ids)):,} duplicate IDs, {(length < 5).sum():,} under 5 m")
    print(f"{len(values):,} stretches; length m: median {np.median(values):,.0f}, "
          f"95% {np.percentile(values, 95):,.0f}, max {values.max():,.0f}")
    outside = length[np.array(municipality) == 0].sum()
    print(f"outside Swiss municipalities: {outside / 1000:,.0f} km")

    totals = defaultdict(float)
    for m, metres in zip(municipality, length):
        totals[m] += metres
    write_coverage(polygons, info, totals)

    wgs = to_wgs84(np.array(geoms, dtype=object))
    fields = ["pid", "stretch", "cat", "bfs"]
    data = [np.array(v, dtype=np.int64) for v in (ids, stretch, category, municipality)]
    write_cells(wgs, ids, category, municipality, length)
    wkb = shapely.to_wkb(wgs)
    write(OUT / "pieces.gpkg", wkb, data, fields, layer="pieces", driver="GPKG",
          geometry_type="LineString", crs="EPSG:4326")
    (OUT / "trails.pmtiles").unlink(missing_ok=True)
    write(OUT / "trails.pmtiles", wkb, data, fields, layer="trails", driver="PMTiles",
          geometry_type="LineString", crs="EPSG:4326",
          dataset_options={"MINZOOM": 8, "MAXZOOM": 14,
                           "MAX_SIZE": 2_000_000, "MAX_FEATURES": 1_000_000})
    for f in sorted(p for p in OUT.iterdir() if p.is_file()):
        print(f"{f.name}: {f.stat().st_size / 1e6:,.1f} MB")


if __name__ == "__main__":
    main()
