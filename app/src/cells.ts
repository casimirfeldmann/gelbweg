// Piece geometry, stored by grid cell so it can be looked up by location.
import type { Piece } from "./marks";

// Must match pipeline/build.py. A piece is filed under its first point.
const CELL_LON = 0.05;
const CELL_LAT = 0.035;
// Pieces are at most 100 m long, so one can reach this far beyond its cell.
const PAD_LON = 0.0015;
const PAD_LAT = 0.001;

type Row = [pid: number, metres: number, cat: number, bfs: number, coords: [number, number][]];

const cache = new Map<string, Promise<Piece[]>>();

async function load(key: string): Promise<Piece[]> {
  const url = new URL(`cells/${key}.json`, document.baseURI);
  const response = await fetch(url, { cache: "no-cache" }); // never mix old and new data
  if (response.status === 404) return []; // no trails in this cell
  if (!response.ok) throw new Error(`${url.pathname}: HTTP ${response.status}`);
  const rows: Row[] = await response.json();
  return rows.map(([pid, metres, cat, bfs, coords]) => ({ pid, metres, cat, bfs, coords }));
}

/** Add the names of all cells that could hold a piece passing through this point. */
export function addCells(keys: Set<string>, [lon, lat]: number[]): void {
  for (let x = Math.floor((lon - PAD_LON) / CELL_LON); x <= Math.floor((lon + PAD_LON) / CELL_LON); x++) {
    for (let y = Math.floor((lat - PAD_LAT) / CELL_LAT); y <= Math.floor((lat + PAD_LAT) / CELL_LAT); y++) {
      keys.add(`${x}_${y}`);
    }
  }
}

export async function loadCells(keys: Set<string>): Promise<Piece[]> {
  const cells = await Promise.all(
    [...keys].map((key) => {
      let cell = cache.get(key);
      if (!cell) {
        cell = load(key);
        cache.set(key, cell);
        cell.catch(() => cache.delete(key)); // try again next time
      }
      return cell;
    }),
  );
  return cells.flat();
}
