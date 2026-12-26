import type { Piece } from "./marks";

const SHARDS = 2048; // must match pipeline/build.py

type Row = [pid: number, metres: number, cat: number, bfs: number, coords: [number, number][]];

/** All pieces from one junction to the next, including any that are off screen. */
export async function loadStretch(stretch: number): Promise<Piece[]> {
  const url = new URL(`stretches/${stretch % SHARDS}.json`, document.baseURI);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url.pathname}: HTTP ${response.status}`);
  const shard: Record<string, Row[]> = await response.json();
  return (shard[stretch] ?? []).map(([pid, metres, cat, bfs, coords]) => ({
    pid,
    metres,
    cat,
    bfs,
    coords,
  }));
}
