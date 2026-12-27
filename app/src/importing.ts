// Import GPX tracks (matched, then reviewed on the map) and Gelbweg backups.
import type { Feature } from "geojson";
import * as maplibregl from "maplibre-gl";
import { readBackup } from "./backup";
import type { BrushTarget } from "./brushtarget";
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
  const layer = (kind: string, color: string, width: number, dash?: number[], id = kind) =>
    map.addLayer({
      id: `preview-${id}`,
      type: "line",
      source: "preview",
      filter: ["==", ["get", "kind"], kind],
      // Matches are many short pieces: flat ends would stick out sideways like twigs.
      layout: { "line-join": "round", "line-cap": dash ? "butt" : "round" },
      paint: {
        "line-color": color,
        // Full width close up, thinner when zoomed out.
        "line-width": ["interpolate", ["linear"], ["zoom"], 9, width * 0.4, 14, width],
        ...(dash && { "line-dasharray": dash }),
      },
    });
  // The bands are wide enough to show on both sides of the track drawn over them.
  layer("sure", "#1f5bff", 15);
  layer("doubtful", "#ff4fa3", 15, [1, 0.7]);
  // The recording itself: neon green, edged in black to stand out from the forest.
  layer("track", "#111", 4, undefined, "track-edge");
  layer("track", "#39ff14", 2);
  layer("focus", "#111", 8, undefined, "focus-edge");
  layer("focus", "#39ff14", 5); // the track of the file picked in the list
}

/** One GPX file in the review, which can be left out. */
interface Entry {
  name: string;
  tracks: Track[];
  matches: Matches;
  included: boolean;
  decided?: boolean; // accepted or rejected in the one-by-one view
}

/** The file name without its extension and any long ID number, as in Garmin exports. */
const title = (fileName: string) =>
  fileName.replace(/\.gpx$/i, "").replace(/\b\d{6,}\b ?/, "").trim() || fileName;

function union(entries: Entry[]): Matches {
  const sure = new Map<number, Piece>();
  const doubtful = new Map<number, Piece>();
  for (const { matches } of entries) {
    for (const p of matches.sure) sure.set(p.pid, p);
    for (const p of matches.doubtful) doubtful.set(p.pid, p);
  }
  // Doubtful in one file but certain in another counts as certain.
  for (const pid of sure.keys()) doubtful.delete(pid);
  return { sure: [...sure.values()], doubtful: [...doubtful.values()] };
}

export function setUpImport(
  map: maplibregl.Map,
  marks: Marks,
  change: (action: () => Promise<unknown>) => void,
  say: (message: string) => void,
  setBrushTarget: (target?: () => BrushTarget) => void,
): void {
  addLayers(map);
  const input = element<HTMLInputElement>("file");
  const review = element("review");
  const nav = element("nav");
  const includeDoubtful = element<HTMLInputElement>("doubtful");
  const fileList = element("file-list");
  let entries: Entry[] = [];
  let pending: Matches | undefined; // what Save would add, from the ticked files
  let focus: Entry | undefined;
  let steps: Entry[] = []; // the files that can be gone through one by one
  let step: number | undefined; // position in `steps` while doing so
  let busy = false;
  // Brush corrections made in the list view; one-by-one corrections belong to their file.
  const manual = { added: new Map<number, Piece>(), removed: new Set<number>() };
  let undo: (() => void)[] = [];
  const undoButton = element<HTMLButtonElement>("review-undo");
  const modes = element("modes");
  const moveMode = () => modes.querySelector<HTMLButtonElement>('[data-mode="move"]')!.click();

  const show = (features: Feature[]) =>
    map
      .getSource<maplibregl.GeoJSONSource>("preview")!
      .setData({ type: "FeatureCollection", features });

  const km = (pieces: Piece[]) =>
    (pieces.filter((p) => !marks.has(p.pid)).reduce((sum, p) => sum + p.metres, 0) / 1000).toFixed(1);

  function finish(): void {
    pending = undefined;
    focus = undefined;
    entries = [];
    manual.added.clear();
    manual.removed.clear();
    undo = [];
    setBrushTarget(undefined);
    moveMode();
    nav.prepend(modes);
    steps = [];
    leaveSteps();
    fileList.replaceChildren();
    show([]);
    review.hidden = true;
    nav.hidden = false;
  }

  function fit(tracks: Track[]): void {
    const bounds = new maplibregl.LngLatBounds();
    for (const track of tracks) for (const point of track) bounds.extend(point);
    map.fitBounds(bounds, { padding: 40, maxZoom: 15, animate: false });
  }

  async function open(files: File[]): Promise<void> {
    const found: { name: string; tracks: Track[] }[] = [];
    const failed: string[] = [];
    let restored = 0;
    for (const file of files) {
      try {
        const text = await file.text();
        if (text.trimStart().startsWith("<")) {
          found.push({ name: title(file.name), tracks: parseGpx(text) });
        } else {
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

    // Each file is matched by itself, so that it can be left out.
    const matched: Entry[] = [];
    for (const [index, file] of found.entries()) {
      if (!restored && !failed.length) say(`Matching ${index + 1} of ${found.length}…`);
      matched.push({ ...file, matches: await matchTracks(file.tracks), included: true });
    }
    if (matched.every((e) => !e.matches.sure.length && !e.matches.doubtful.length)) {
      say("No hiking trails found along these tracks");
      return;
    }
    entries = matched.sort((a, b) => a.name.localeCompare(b.name));
    includeDoubtful.checked = false;
    steps = entries.filter((e) => e.matches.sure.length || e.matches.doubtful.length);
    element("one-by-one").hidden = steps.length < 2;
    list();
    undoButton.disabled = true;
    moveMode();
    element("review-tools").prepend(modes);
    setBrushTarget(target);
    nav.hidden = true;
    review.hidden = false;
    map.resize();
    update();
    fit(entries.flatMap((e) => e.tracks));
  }

  function list(): void {
    fileList.replaceChildren(
      ...entries.map((entry) => {
        const box = document.createElement("input");
        box.type = "checkbox";
        box.checked = entry.included;
        box.ariaLabel = `Include ${entry.name}`;
        box.addEventListener("change", () => {
          entry.included = box.checked;
          update();
        });
        const button = document.createElement("button");
        const name = document.createElement("span");
        name.textContent = entry.name;
        const length = document.createElement("span");
        length.textContent = entry.matches.sure.length
          ? `${(entry.matches.sure.reduce((sum, p) => sum + p.metres, 0) / 1000).toFixed(1)} km`
          : "no trails";
        button.append(name, length);
        // Picking a name shows that file on the map.
        button.addEventListener("click", () => {
          focus = entry;
          for (const item of fileList.children) item.classList.toggle("focus", item === row);
          preview();
          fit(entry.tracks);
        });
        const row = document.createElement("li");
        row.append(box, button);
        return row;
      }),
    );
    element("files-all").hidden = element("files-none").hidden = entries.length < 2;
  }

  function update(): void {
    const { sure, doubtful } = union(entries.filter((e) => e.included));
    const edited = new Set([...manual.added.keys(), ...manual.removed]);
    pending = {
      sure: [...sure.filter((p) => !edited.has(p.pid)), ...manual.added.values()],
      doubtful: doubtful.filter((p) => !edited.has(p.pid)),
    };
    includeDoubtful.disabled = pending.doubtful.length === 0;
    element("sure-km").textContent = `${km(pending.sure)} km new`;
    element("doubtful-km").textContent = `${km(pending.doubtful)} km`;
    element("file-count").textContent =
      `${entries.filter((e) => e.included).length} of ${entries.length} files`;
    preview();
  }

  function preview(): void {
    if (!pending) return;
    const current = step === undefined ? undefined : steps[step];
    if (current) {
      // One by one: show only the file being decided on.
      const { sure, doubtful } = current.matches;
      show([
        ...lines(sure.map((p) => p.coords), "sure"),
        ...lines(doubtful.map((p) => p.coords), "doubtful"),
        ...lines(current.tracks, "track"),
      ]);
      return;
    }
    show([
      ...lines(pending.sure.map((p) => p.coords), "sure"),
      ...lines(pending.doubtful.map((p) => p.coords), "doubtful"),
      ...lines(entries.filter((e) => e.included).flatMap((e) => e.tracks), "track"),
      ...lines(focus?.tracks ?? [], "focus"),
    ]);
  }

  /** Corrections apply to the file being looked at, or else to the import as a whole. */
  function target(): BrushTarget {
    const entry = step === undefined ? undefined : steps[step];

    function edit(pieces: Piece[], add: boolean): void {
      if (!pieces.length || !entries.length) return;
      const ids = new Set(pieces.map((p) => p.pid));
      const others = (list: Piece[]) => list.filter((p) => !ids.has(p.pid));
      const before = {
        matches: entry?.matches,
        added: new Map(manual.added),
        removed: new Set(manual.removed),
      };
      if (entry) {
        const { sure, doubtful } = entry.matches;
        entry.matches = {
          sure: add ? [...others(sure), ...pieces] : others(sure),
          doubtful: others(doubtful),
        };
      }
      for (const p of pieces) {
        manual.added.delete(p.pid);
        manual.removed.delete(p.pid);
        if (entry) continue;
        if (add) manual.added.set(p.pid, p);
        else manual.removed.add(p.pid);
      }
      undo.push(() => {
        if (entry) entry.matches = before.matches!;
        manual.added = before.added;
        manual.removed = before.removed;
      });
      edited();
    }

    return {
      pieces: () => {
        const shown = entry ? entry.matches : pending;
        return shown ? [...shown.sure, ...shown.doubtful] : [];
      },
      add: (pieces) => edit(pieces, true),
      remove: (pieces) => edit(pieces, false),
    };
  }

  function edited(): void {
    undoButton.disabled = undo.length === 0;
    update();
    if (step !== undefined) describeStep();
  }

  function describeStep(): void {
    const entry = steps[step!];
    const index = step!;
    element("step-name").textContent = entry.name;
    const fresh = km(entry.matches.sure);
    const verdict = entry.decided ? (entry.included ? " · accepted" : " · rejected") : "";
    element("step-info").textContent = `${index + 1} of ${steps.length} · ${fresh} km new${verdict}`;
    element<HTMLButtonElement>("step-previous").disabled = index === 0;
  }

  function showStep(index: number): void {
    step = index;
    const entry = steps[index];
    describeStep();
    review.classList.add("stepping");
    element("sure-label").textContent = "Accepted so far";
    map.resize();
    preview();
    fit(entry.tracks);
  }

  /** Back to the list, with the decisions shown as ticks. */
  function leaveSteps(): void {
    step = undefined;
    review.classList.remove("stepping");
    element("sure-label").textContent = "Matched";
  }

  function decide(accept: boolean): void {
    if (step === undefined) return;
    const entry = steps[step];
    entry.decided = true;
    entry.included = accept;
    fileList.querySelectorAll("input")[entries.indexOf(entry)].checked = accept;
    update();
    if (step + 1 < steps.length) return showStep(step + 1);
    leaveSteps();
    map.resize();
    preview();
    say("That was the last one. Press Save to keep the accepted ones.");
  }

  element("one-by-one").addEventListener("click", () => {
    // Only what gets accepted counts, so saving part way through is safe.
    for (const entry of entries) if (!entry.decided) entry.included = false;
    fileList.querySelectorAll("input").forEach((box, i) => (box.checked = entries[i].included));
    update();
    const next = steps.findIndex((e) => !e.decided);
    showStep(Math.max(next, 0));
  });
  element("step-accept").addEventListener("click", () => decide(true));
  element("step-reject").addEventListener("click", () => decide(false));
  element("step-previous").addEventListener("click", () => showStep(step! - 1));
  element("step-list").addEventListener("click", () => {
    leaveSteps();
    map.resize();
    preview();
  });

  function tickAll(included: boolean): void {
    for (const entry of entries) entry.included = included;
    for (const box of fileList.querySelectorAll("input")) box.checked = included;
    update();
  }
  element("files-all").addEventListener("click", () => tickAll(true));
  element("files-none").addEventListener("click", () => tickAll(false));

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
  undoButton.addEventListener("click", () => {
    undo.pop()?.();
    edited();
  });
  element("cancel").addEventListener("click", () => {
    const unsaved = entries.filter((e) => e.decided).length + undo.length;
    if (unsaved && !confirm("Discard your choices and corrections without saving?")) return;
    finish();
  });
  // Closing the page would lose the decisions too.
  window.addEventListener("beforeunload", (event) => {
    if (undo.length || entries.some((e) => e.decided)) event.preventDefault();
  });
  element("save").addEventListener("click", () => {
    if (!pending) return;
    const pieces = includeDoubtful.checked ? [...pending.sure, ...pending.doubtful] : pending.sure;
    finish();
    // One change, so a single Undo takes back the whole import.
    change(async () => say(`Added ${await marks.add(pieces)} pieces`));
  });
}
