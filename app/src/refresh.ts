// After swisstopo changes trails, bring saved marks in line with the new data.
import { addCells, loadCells } from "./cells";
import { judge, TrackIndex, type Limits } from "./gpx";
import type { Marks, Piece } from "./marks";

const KEY = "gelbweg.dataVersion";
// Both sides are swisstopo geometry, so matches must be much tighter than for GPS tracks.
const SAME: Limits = { near: 8, close: 8, sure: 0.6, maybe: 0.6 };

function indexOf(pieces: Piece[]): TrackIndex {
  const index = new TrackIndex();
  for (const p of pieces) index.add(p.coords);
  return index;
}

/** With `force`, check even if the data hasn't changed: a restored backup may be older. */
export async function refreshMarks(marks: Marks, force = false): Promise<void> {
  const url = new URL("cells/version.json", document.baseURI);
  const response = await fetch(url, { cache: "no-cache" });
  if (!response.ok) return; // try again next time
  const version: string = await response.json();
  if (!force && localStorage.getItem(KEY) === version) return;

  const saved = marks.all();
  if (saved.length > 0) {
    const cells = new Set<string>();
    for (const mark of saved) for (const c of mark.coords) addCells(cells, c);
    const current = await loadCells(cells);
    const byId = new Map(current.map((p) => [p.pid, p]));

    // Same ID: same line, but it may now belong to a merged municipality.
    const updated = saved.flatMap((mark) => byId.get(mark.pid) ?? []);
    // New ID: look for the new pieces that run where the old one did.
    const stale = saved.filter((mark) => !byId.has(mark.pid));
    const old = indexOf(stale);
    const successors = current.filter((p) => judge(p, old, SAME));
    // Marks without a successor stay: the path was walked, even if it is no longer a trail.
    const found = indexOf(successors);
    const replaced = stale.filter((mark) => judge(mark, found, SAME));
    await marks.replace(replaced, [...updated, ...successors]);
  }
  localStorage.setItem(KEY, version);
}
