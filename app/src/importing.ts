// Import GPX tracks (matched, then reviewed on the map) and Gelbweg backups.
import type { Feature } from "geojson";
import * as maplibregl from "maplibre-gl";
import { readBackup } from "./backup";
import { matchTracks, parseGpx, type Matches, type Track } from "./gpx";
import type { Marks, Piece } from "./marks";
import { refreshMarks } from "./refresh";

const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const lines = (features: [number, number][][], kind: string): Feature[] =>
  features.map((coordinates) => ({
    type: "Feature",
    properties: { kind },
    geometry: { type: "LineString", coordinates },
  }));

function addLayers(map: maplibregl.Map): void {
  map.addSource("preview", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
  const layer = (kind: string, color: string, width: number, dash?: number[]) =>
    map.addLayer({
      id: `preview-${kind}`,
      type: "line",
      source: "preview",
      filter: ["==", ["get", "kind"], kind],
      paint: {
        "line-color": color,
        "line-width": width,
        ...(dash && { "line-dasharray": dash }),
      },
    });
  layer("sure", "#00a892", 7);
  layer("doubtful", "#ff4fa3", 7, [1.5, 1]);
  layer("track", "#111", 1.5);
}

export function setUpImport(
  map: maplibregl.Map,
  marks: Marks,
  change: (action: () => Promise<unknown>) => void,
  say: (message: string) => void,
): void {
  addLayers(map);
  const input = element<HTMLInputElement>("file");
  const review = element("review");
  const nav = element("nav");
  const includeDoubtful = element<HTMLInputElement>("doubtful");
  let pending: Matches | undefined;
  let tracks: Track[] = [];
  let busy = false;

  const show = (features: Feature[]) =>
    map
      .getSource<maplibregl.GeoJSONSource>("preview")!
      .setData({ type: "FeatureCollection", features });

  const km = (pieces: Piece[]) =>
    (pieces.filter((p) => !marks.has(p.pid)).reduce((sum, p) => sum + p.metres, 0) / 1000).toFixed(1);

  function finish(): void {
    pending = undefined;
    show([]);
    review.hidden = true;
    nav.hidden = false;
  }

  async function open(files: File[]): Promise<void> {
    const found: Track[] = [];
    const failed: string[] = [];
    let restored = 0;
    for (const file of files) {
      try {
        const text = await file.text();
        if (text.trimStart().startsWith("<")) found.push(...parseGpx(text));
        else {
          const pieces = await readBackup(file);
          change(async () => {
            say(`Restored ${await marks.add(pieces)} new pieces`);
            await refreshMarks(marks, true);
          });
          restored++;
        }
      } catch (error) {
        failed.push(`${file.name} (${(error as Error).message})`);
      }
    }
    if (failed.length) say(`Skipped ${failed.join(", ")}`);
    if (!found.length) return;

    if (!restored && !failed.length) say("Matching tracks to trails…");
    const matches = await matchTracks(found);
    if (!matches.sure.length && !matches.doubtful.length) {
      say("No hiking trails found along these tracks");
      return;
    }
    pending = matches;
    tracks = found;
    includeDoubtful.checked = false;
    includeDoubtful.disabled = matches.doubtful.length === 0;
    element("sure-km").textContent = `${km(matches.sure)} km new`;
    element("doubtful-km").textContent = `${km(matches.doubtful)} km`;
    preview();
    nav.hidden = true;
    review.hidden = false;

    const bounds = new maplibregl.LngLatBounds();
    for (const track of tracks) for (const point of track) bounds.extend(point);
    map.fitBounds(bounds, { padding: 40, maxZoom: 15, animate: false });
  }

  function preview(): void {
    if (!pending) return;
    show([
      ...lines(pending.sure.map((p) => p.coords), "sure"),
      ...lines(pending.doubtful.map((p) => p.coords), "doubtful"),
      ...lines(tracks, "track"),
    ]);
  }

  element("import").addEventListener("click", () => input.click());
  input.addEventListener("change", () => {
    const files = [...(input.files ?? [])];
    input.value = "";
    if (!files.length || busy) return;
    busy = true;
    open(files)
      .catch((error: Error) => say(`Import failed: ${error.message}`))
      .finally(() => (busy = false));
  });
  element("cancel").addEventListener("click", finish);
  element("save").addEventListener("click", () => {
    if (!pending) return;
    const pieces = includeDoubtful.checked ? [...pending.sure, ...pending.doubtful] : pending.sure;
    finish();
    // One change, so a single Undo takes back the whole import.
    change(async () => say(`Added ${await marks.add(pieces)} pieces`));
  });
}
