// Match GPX tracks to trail pieces. Distances are in metres on a local flat projection.
import { addCells, loadCells } from "./cells";
import { followTrails, node, TUNE } from "./follow";
import type { Piece } from "./marks";

const NEAR = 25; // a trail this close to the track may have been walked
const STEP = 5; // spacing of the samples along tracks and pieces
const MIN_COSINE = 0.6; // trail and track must be within about 50 degrees of each other

export interface Limits {
  near: number; // metres, at most NEAR
  close: number; // a confident match is, on average, this close
  sure: number; // share of a piece near the track for a confident match
  maybe: number; // ... and for a doubtful one
}
const GPS: Limits = { near: NEAR, close: 12, sure: 0.8, maybe: 0.5 };

export type Track = [number, number][]; // lon, lat
type XY = [number, number];

export function parseGpx(text: string): Track[] {
  const doc = new DOMParser().parseFromString(text, "application/xml");
  if (doc.querySelector("parsererror") || doc.documentElement.localName !== "gpx") {
    throw new Error("not a GPX file");
  }
  const tracks: Track[] = [];
  // Recorded tracks have segments; planned routes, for example from a route planner, don't.
  for (const [group, point] of [["trkseg", "trkpt"], ["rte", "rtept"]]) {
    for (const segment of doc.getElementsByTagNameNS("*", group)) {
      const track: Track = [];
      for (const p of segment.getElementsByTagNameNS("*", point)) {
        const lon = Number(p.getAttribute("lon") ?? NaN);
        const lat = Number(p.getAttribute("lat") ?? NaN);
        if (Number.isFinite(lon) && Number.isFinite(lat)) track.push([lon, lat]);
      }
      if (track.length > 1) tracks.push(track);
    }
  }
  if (tracks.length === 0) throw new Error("no track or route in the file");
  return tracks;
}

const METRES_PER_DEGREE = 111_200;
const LON_SCALE = METRES_PER_DEGREE * Math.cos((46.8 * Math.PI) / 180);
const toMetres = ([lon, lat]: number[]): XY => [lon * LON_SCALE, lat * METRES_PER_DEGREE];

interface Segment {
  near: number; // how close a trail must be to count
  a: XY;
  dx: number; // unit direction
  dy: number;
  length: number;
}

function segment(a: XY, b: XY, near: number = NEAR): Segment | undefined {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (length === 0) return;
  return { near, a, dx: (b[0] - a[0]) / length, dy: (b[1] - a[1]) / length, length };
}

/** Grid of track segments for quick "what is near this point" lookups. */
export class TrackIndex {
  private readonly grid = new Map<string, Segment[]>();

  add(track: Track, near: number = NEAR): void {
    // Skip points within a few metres of the last one, so GPS jitter doesn't turn the direction.
    let from = toMetres(track[0]);
    for (let i = 1; i < track.length; i++) {
      const to = toMetres(track[i]);
      const s = segment(from, to, near);
      if (!s || (s.length < STEP * 2 && i < track.length - 1)) continue;
      from = to;
      for (let d = 0; d <= s.length; d += STEP) {
        const x = s.a[0] + s.dx * d;
        const y = s.a[1] + s.dy * d;
        const key = `${Math.floor(x / NEAR)},${Math.floor(y / NEAR)}`;
        const list = this.grid.get(key);
        if (!list) this.grid.set(key, [s]);
        else if (list[list.length - 1] !== s) list.push(s);
      }
    }
  }

  /** Distance to the closest track segment running roughly in the given direction. */
  distance(x: number, y: number, dx: number, dy: number): number {
    let best = Infinity;
    const cx = Math.floor(x / NEAR);
    const cy = Math.floor(y / NEAR);
    for (let i = cx - 1; i <= cx + 1; i++) {
      for (let j = cy - 1; j <= cy + 1; j++) {
        for (const s of this.grid.get(`${i},${j}`) ?? []) {
          if (Math.abs(s.dx * dx + s.dy * dy) < MIN_COSINE) continue;
          const t = Math.min(s.length, Math.max(0, (x - s.a[0]) * s.dx + (y - s.a[1]) * s.dy));
          const away = Math.hypot(x - s.a[0] - s.dx * t, y - s.a[1] - s.dy * t);
          if (away <= s.near) best = Math.min(best, away);
        }
      }
    }
    return best;
  }
}

export function judge(
  piece: Piece,
  index: TrackIndex,
  limits: Limits = GPS,
): "sure" | "doubtful" | undefined {
  let total = 0;
  let near = 0;
  let offset = 0;
  const points = piece.coords.map(toMetres);
  for (let i = 1; i < points.length; i++) {
    const s = segment(points[i - 1], points[i]);
    if (!s) continue;
    const samples = Math.ceil(s.length / STEP);
    for (let n = 0; n < samples; n++) {
      const d = ((n + 0.5) / samples) * s.length;
      const away = index.distance(s.a[0] + s.dx * d, s.a[1] + s.dy * d, s.dx, s.dy);
      total += s.length / samples;
      if (away > limits.near) continue;
      near += s.length / samples;
      offset += (away * s.length) / samples;
    }
  }
  const share = total ? near / total : 0;
  if (share < limits.maybe) return;
  return share >= limits.sure && offset / near <= limits.close ? "sure" : "doubtful";
}

export interface Matches {
  sure: Piece[];
  doubtful: Piece[];
}

/** The data files around the tracks, including where a trail may swing away between points. */
function cellsAround(tracks: Track[]): Set<string> {
  const cells = new Set<string>();
  for (const track of tracks) {
    for (let i = 0; i < track.length; i++) {
      const [lon, lat] = track[i];
      const [prevLon, prevLat] = track[Math.max(0, i - 1)];
      const steps = Math.ceil(Math.hypot(lon - prevLon, lat - prevLat) / 0.003) || 1;
      for (let s = 1; s <= steps; s++) {
        const x = prevLon + ((lon - prevLon) * s) / steps;
        const y = prevLat + ((lat - prevLat) * s) / steps;
        for (const dx of [-0.004, 0.004]) for (const dy of [-0.003, 0.003]) addCells(cells, [x + dx, y + dy]);
      }
    }
  }
  return cells;
}

/**
 * A doubtful section that joins two loose ends of the matched trail is a hole in it, so it
 * counts as matched. A parallel path doesn't qualify: the matched trail runs on at its ends.
 */
function fillHoles({ sure, doubtful }: Matches): Matches {
  const ends = (p: Piece) => [node(p.coords[0]), node(p.coords[p.coords.length - 1])];
  const count = new Map<string, number>();
  for (const n of sure.flatMap(ends)) count.set(n, (count.get(n) ?? 0) + 1);

  const at = new Map<string, Piece[]>();
  for (const p of doubtful) {
    for (const n of ends(p)) at.set(n, [...(at.get(n) ?? []), p]);
  }

  const filled = new Set<Piece>();
  const seen = new Set<Piece>();
  for (const first of doubtful) {
    if (seen.has(first)) continue;
    // Collect the doubtful pieces connected to this one, stopping where matched trail begins.
    const group = [first];
    const touches = new Set<string>();
    seen.add(first);
    for (let i = 0; i < group.length; i++) {
      for (const n of ends(group[i])) {
        if (count.has(n)) {
          touches.add(n);
          continue;
        }
        for (const next of at.get(n)!) {
          if (!seen.has(next)) {
            seen.add(next);
            group.push(next);
          }
        }
      }
    }
    if ([...touches].filter((n) => count.get(n) === 1).length >= 2) {
      for (const p of group) filled.add(p);
    }
  }
  return { sure: [...sure, ...filled], doubtful: doubtful.filter((p) => !filled.has(p)) };
}

export async function matchTracks(tracks: Track[]): Promise<Matches> {
  const pieces = await loadCells(cellsAround(tracks));
  const index = new TrackIndex();
  const followed = followTrails(tracks, pieces);
  for (const track of followed.tracks) index.add(track);
  for (const chord of followed.chords) index.add(chord, TUNE.chordNear);
  const matches: Matches = { sure: [], doubtful: [] };
  let checked = 0;
  for (const piece of pieces) {
    const verdict = judge(piece, index);
    if (verdict) matches[verdict].push(piece);
    // Let the page repaint now and then during a large import.
    if (++checked % 5000 === 0) await new Promise((resolve) => setTimeout(resolve));
  }
  return fillHoles(matches);
}
