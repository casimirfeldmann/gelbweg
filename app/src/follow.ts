// Some GPX files, such as exported route plans, have points hundreds of metres apart, so
// straight lines between them cut off the bends. Where two such points both lie on trails,
// replace the straight line with the shortest way between them along the trails.
import type { Piece } from "./marks";

type XY = [number, number];
type Track = [number, number][]; // lon, lat

const SPARSE = 40; // points further apart than this are joined along the trails
const LONGEST = 1500; // ... unless they are so far apart that the way between them is a guess
const SNAP = 15; // a point this close to a trail is taken to be on it
const DETOUR = 2; // a way longer than this times the straight line (plus SLACK) is not believed
const SLACK = 100;
// Route planners drop points only where the line stays close to the real way, so a way that
// strays further than this from the straight line is a different one.
export const TUNE = { corridor: 60, chordNear: 22 };

const LON_SCALE = 111_200 * Math.cos((46.8 * Math.PI) / 180);
const LAT_SCALE = 111_200;
const toMetres = ([lon, lat]: number[]): XY => [lon * LON_SCALE, lat * LAT_SCALE];
const gap = (a: XY, b: XY) => Math.hypot(a[0] - b[0], a[1] - b[1]);

interface Edge {
  points: XY[];
  coords: Track;
  length: number;
  from: string;
  to: string;
}

/** A position on an edge: between vertex `i - 1` and `i`, `along` metres from its start. */
interface Snap {
  edge: Edge;
  i: number;
  along: number;
  at: [number, number];
}

export const node = ([lon, lat]: number[]) => `${lon.toFixed(5)},${lat.toFixed(5)}`;

class Network {
  private readonly grid = new Map<string, [Edge, number][]>();
  private readonly links = new Map<string, Edge[]>();

  constructor(pieces: Piece[]) {
    for (const { coords } of pieces) {
      const points = coords.map(toMetres);
      let length = 0;
      for (let i = 1; i < points.length; i++) length += gap(points[i - 1], points[i]);
      const edge = { points, coords, length, from: node(coords[0]), to: node(coords.at(-1)!) };
      for (const end of [edge.from, edge.to]) {
        const list = this.links.get(end);
        if (list) list.push(edge);
        else this.links.set(end, [edge]);
      }
      // File each segment under every grid square that it could be snapped to from.
      for (let i = 1; i < points.length; i++) {
        const [a, b] = [points[i - 1], points[i]];
        const low = (k: 0 | 1) => Math.floor((Math.min(a[k], b[k]) - SNAP) / 100);
        const high = (k: 0 | 1) => Math.floor((Math.max(a[k], b[k]) + SNAP) / 100);
        for (let x = low(0); x <= high(0); x++) {
          for (let y = low(1); y <= high(1); y++) {
            const list = this.grid.get(`${x},${y}`);
            if (list) list.push([edge, i]);
            else this.grid.set(`${x},${y}`, [[edge, i]]);
          }
        }
      }
    }
  }

  /** Every edge passing close to the point. At junctions there are several. */
  snap(point: [number, number]): Snap[] {
    const p = toMetres(point);
    const best = new Map<Edge, Snap & { away: number }>();
    for (const [edge, i] of this.grid.get(`${Math.floor(p[0] / 100)},${Math.floor(p[1] / 100)}`) ?? []) {
      const [a, b] = [edge.points[i - 1], edge.points[i]];
      const length = gap(a, b);
      if (length === 0) continue;
      const dot = (p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1]);
      const t = Math.min(1, Math.max(0, dot / (length * length)));
      const q: XY = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      const away = gap(p, q);
      if (away > SNAP || away >= (best.get(edge)?.away ?? Infinity)) continue;
      let along = length * t;
      for (let j = 1; j < i; j++) along += gap(edge.points[j - 1], edge.points[j]);
      best.set(edge, { edge, i, along, away, at: [q[0] / LON_SCALE, q[1] / LAT_SCALE] });
    }
    return [...best.values()];
  }

  /**
   * Shortest way along the trails from one set of positions to another, using only trails
   * for which `inside` holds.
   */
  path(
    starts: Snap[],
    goals: Snap[],
    limit: number,
    inside: (points: XY[]) => boolean,
  ): Track | undefined {
    starts = starts.filter((s) => inside(s.edge.points));
    goals = goals.filter((g) => inside(g.edge.points));
    let best: { length: number; coords: () => Track } | undefined;
    const better = (length: number) => length <= limit && length < (best?.length ?? Infinity);

    // Both on the same edge: go straight along it.
    for (const s of starts) {
      for (const g of goals) {
        if (s.edge !== g.edge || !better(Math.abs(g.along - s.along))) continue;
        const forward = g.along >= s.along;
        const [first, last] = forward ? [s, g] : [g, s];
        const coords: Track = [first.at, ...s.edge.coords.slice(first.i, last.i), last.at];
        best = { length: Math.abs(g.along - s.along), coords: () => (forward ? coords : coords.reverse()) };
      }
    }

    // Dijkstra's algorithm. The search area is small, so a plain list serves as the queue.
    const reached = new Map<string, { length: number; back: () => Track }>();
    const queue = new Set<string>();
    const reach = (at: string, length: number, back: () => Track) => {
      if (length > limit || length >= (reached.get(at)?.length ?? Infinity)) return;
      reached.set(at, { length, back });
      queue.add(at);
    };
    for (const s of starts) {
      reach(s.edge.from, s.along, () => [s.at, ...s.edge.coords.slice(0, s.i).reverse()]);
      reach(s.edge.to, s.edge.length - s.along, () => [s.at, ...s.edge.coords.slice(s.i)]);
    }
    while (queue.size > 0) {
      let at = "";
      let shortest = Infinity;
      for (const n of queue) {
        const { length } = reached.get(n)!;
        if (length < shortest) [at, shortest] = [n, length];
      }
      queue.delete(at);
      if (shortest >= (best?.length ?? Infinity)) break;
      const { back } = reached.get(at)!;
      for (const g of goals) {
        for (const forward of [true, false]) {
          if ((forward ? g.edge.from : g.edge.to) !== at) continue;
          const length = shortest + (forward ? g.along : g.edge.length - g.along);
          if (!better(length)) continue;
          const tail = forward
            ? [...g.edge.coords.slice(0, g.i), g.at]
            : [...g.edge.coords.slice(g.i).reverse(), g.at];
          best = { length, coords: () => [...back(), ...tail] };
        }
      }
      for (const edge of this.links.get(at) ?? []) {
        if (!inside(edge.points)) continue;
        const forward = edge.from === at;
        reach(forward ? edge.to : edge.from, shortest + edge.length, () => [
          ...back(),
          ...(forward ? edge.coords : [...edge.coords].reverse()),
        ]);
      }
    }
    return best?.coords();
  }
}

/** Distance from a point to the straight line between two others. */
function offLine([x, y]: XY, a: XY, b: XY): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const squared = dx * dx + dy * dy;
  const t = squared ? Math.min(1, Math.max(0, ((x - a[0]) * dx + (y - a[1]) * dy) / squared)) : 0;
  return Math.hypot(x - a[0] - dx * t, y - a[1] - dy * t);
}

export interface Followed {
  /** Lines that were walked: recorded in detail, or rebuilt along the trails. */
  tracks: Track[];
  /** Long straight jumps that couldn't be rebuilt. Only trails right beside them count. */
  chords: Track[];
}

export function followTrails(tracks: Track[], pieces: Piece[]): Followed {
  const network = new Network(pieces);
  const followed: Followed = { tracks: [], chords: [] };
  for (const track of tracks) {
    let line: Track = [track[0]];
    for (let i = 1; i < track.length; i++) {
      const [a, b] = [toMetres(track[i - 1]), toMetres(track[i])];
      const distance = gap(a, b);
      if (distance > SPARSE) {
        const way =
          distance <= LONGEST &&
          network.path(
            network.snap(track[i - 1]),
            network.snap(track[i]),
            distance * DETOUR + SLACK,
            (points) => points.every((p) => offLine(p, a, b) <= TUNE.corridor),
          );
        if (way) line.push(...way);
        else {
          if (distance <= LONGEST) followed.chords.push([track[i - 1], track[i]]);
          if (line.length > 1) followed.tracks.push(line);
          line = [];
        }
      }
      line.push(track[i]);
    }
    if (line.length > 1) followed.tracks.push(line);
  }
  return followed;
}
