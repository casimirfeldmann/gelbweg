import * as maplibregl from "maplibre-gl";
import { PMTiles, Protocol } from "pmtiles";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import "maplibre-gl/dist/maplibre-gl.css";
import "./style.css";
import { exportMarks } from "./backup";
import { isCovered, smooth, type Point } from "./brush";
import type { BrushTarget } from "./brushtarget";
import { addCells, loadCells } from "./cells";
import { setUpImport } from "./importing";
import { refreshMarks } from "./refresh";
import { needsBackup, noteChange, noteExport } from "./reminder";
import { setUpStats } from "./stats";
import { TrailSource } from "./trailsource";
import { Marks } from "./marks";

const MIN_MARK_ZOOM = 12;
const MIN_STROKE_PX = 16; // shorter strokes are taps or jitter, and do nothing

maplibregl.setWorkerUrl(workerUrl);
const trails = new URL("trails.pmtiles", document.baseURI).href;
const protocol = new Protocol();
protocol.add(new PMTiles(new TrailSource(trails)));
maplibregl.addProtocol("pmtiles", protocol.tile);

// Reopen where the app was left. A first visit starts close enough for trails to show.
const VIEW_KEY = "gelbweg.view";
function lastView(): { center: [number, number]; zoom: number } {
  try {
    const view = JSON.parse(localStorage.getItem(VIEW_KEY) ?? "null");
    if (view?.center?.every(Number.isFinite) && Number.isFinite(view.zoom)) return view;
  } catch {
    // unreadable: use the default
  }
  return { center: [7.87, 46.68], zoom: 10 };
}

const map = new maplibregl.Map({
  container: "map",
  ...lastView(),
  maxZoom: 18,
  hash: true,
  dragRotate: false,
  pitchWithRotate: false,
  touchPitch: false, // otherwise a two-finger drag tilts the map instead of moving it
  maxPitch: 0,
  style: {
    version: 8,
    sources: {
      swisstopo: {
        type: "raster",
        tiles: [
          "https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.pixelkarte-farbe/default/current/3857/{z}/{x}/{y}.jpeg",
        ],
        tileSize: 256,
        maxzoom: 18,
        attribution: '© <a href="https://www.swisstopo.admin.ch">swisstopo</a>',
      },
      trails: { type: "vector", url: `pmtiles://${trails}` },
      walked: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
      stroke: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
    },
    layers: [
      { id: "swisstopo", type: "raster", source: "swisstopo" },
      {
        id: "trails",
        type: "line",
        source: "trails",
        "source-layer": "trails",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          // 1 hiking, 2 mountain hiking, 3 alpine hiking
          "line-color": ["match", ["get", "cat"], 1, "#e8a800", 2, "#d7261e", "#1f5fd1"],
          "line-width": ["interpolate", ["linear"], ["zoom"], 8, 0.6, 12, 2, 16, 5],
          "line-opacity": 0.75,
        },
      },
      {
        id: "walked",
        type: "line",
        source: "walked",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": "#8b00c9",
          "line-width": ["interpolate", ["linear"], ["zoom"], 7, 1.5, 12, 4, 16, 9],
        },
      },
      {
        id: "stroke",
        type: "line",
        source: "stroke",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": "#8b00c9", "line-width": 28, "line-opacity": 0.3 },
      },
    ],
  },
});

map.touchZoomRotate.disableRotation();
map.on("moveend", () => {
  // The statistics map has its own camera, which shouldn't be remembered.
  if (!document.getElementById("stats-bar")!.hidden) return;
  const view = { center: map.getCenter().toArray(), zoom: map.getZoom() };
  localStorage.setItem(VIEW_KEY, JSON.stringify(view));
});
map.addControl(new maplibregl.GeolocateControl({ trackUserLocation: true }));

const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const undoButton = element<HTMLButtonElement>("undo");
const toast = element("toast");

let toastTimer = 0;
function say(message: string): void {
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (toast.hidden = true), 3000);
}

// Listen before reading the marks: the map can finish loading first, and "load" fires only once.
const mapLoaded = map.once("load");
const marks = await Marks.open();
void navigator.storage?.persist?.();
await mapLoaded;

function redraw(): void {
  const pieces = marks.all();
  map.getSource<maplibregl.GeoJSONSource>("walked")!.setData({
    type: "FeatureCollection",
    features: pieces.map((p) => ({
      type: "Feature",
      properties: {},
      geometry: { type: "LineString", coordinates: p.coords },
    })),
  });
  const km = pieces.reduce((sum, p) => sum + p.metres, 0) / 1000;
  element("total").textContent = `${km.toFixed(1)} km · Stats`;
  undoButton.disabled = !marks.canUndo;
  element("export").classList.toggle("due", pieces.length > 0 && needsBackup());
}

// Changes run one after another, so quick strokes can't overtake each other.
let queue = Promise.resolve();
function change(action: () => Promise<unknown>): void {
  queue = queue
    .then(async () => {
      await action();
      redraw();
    })
    .catch((error: Error) => say(`Failed: ${error.message}`));
}

// --- Brush: in Mark and Erase mode one finger paints, two fingers move the map. ---

type Mode = "move" | "mark" | "erase";
let mode: Mode = "move";
const modeButtons = document.querySelectorAll<HTMLButtonElement>("[data-mode]");
for (const button of modeButtons) {
  button.addEventListener("click", () => {
    mode = button.dataset.mode as Mode;
    for (const b of modeButtons) b.setAttribute("aria-pressed", String(b === button));
    cancelStroke();
    map.getCanvas().style.cursor = mode === "move" ? "" : "crosshair";
    if (mode !== "move" && map.getZoom() < MIN_MARK_ZOOM) say("Zoom in to mark trails");
  });
}

// Stop a single finger or the mouse from dragging the map while painting.
map.on("touchstart", (e) => {
  if (mode !== "move" && e.points.length === 1) e.preventDefault();
});
map.on("mousedown", (e) => {
  if (mode !== "move") e.preventDefault();
});

// With a mouse or touchpad, dragging with the right button moves the map in every mode.
let panFrom: Point | undefined;
map.getCanvasContainer().addEventListener("contextmenu", (e) => e.preventDefault());
map.getCanvasContainer().addEventListener("pointerdown", (e) => {
  if (e.pointerType === "mouse" && e.button === 2) panFrom = [e.clientX, e.clientY];
});
window.addEventListener("pointermove", (e) => {
  if (!panFrom) return;
  if (!(e.buttons & 2)) return void (panFrom = undefined);
  map.panBy([panFrom[0] - e.clientX, panFrom[1] - e.clientY], { animate: false });
  panFrom = [e.clientX, e.clientY];
});

let stroke: Point[] | undefined;
let pointer: number | undefined;
const fingers = new Set<number>();
const container = map.getCanvasContainer();

function position(e: PointerEvent): Point {
  const box = container.getBoundingClientRect();
  return [e.clientX - box.left, e.clientY - box.top];
}

function showStroke(points: Point[]): void {
  map.getSource<maplibregl.GeoJSONSource>("stroke")!.setData({
    type: "FeatureCollection",
    features:
      points.length < 2
        ? []
        : [
            {
              type: "Feature",
              properties: {},
              geometry: {
                type: "LineString",
                coordinates: points.map((p) => map.unproject(p).toArray()),
              },
            },
          ],
  });
}

function cancelStroke(): void {
  stroke = undefined;
  pointer = undefined;
  showStroke([]);
}

container.addEventListener("pointerdown", (e) => {
  fingers.add(e.pointerId);
  // A second finger means pinching or panning, so nothing gets painted.
  if (fingers.size > 1) return cancelStroke();
  if (mode === "move" || e.button !== 0) return;
  if (map.getZoom() < MIN_MARK_ZOOM) return say("Zoom in to mark trails");
  pointer = e.pointerId;
  stroke = [position(e)];
});
window.addEventListener("pointermove", (e) => {
  if (!stroke || e.pointerId !== pointer) return;
  stroke.push(position(e));
  showStroke(stroke);
});
window.addEventListener("pointercancel", (e) => {
  fingers.delete(e.pointerId);
  if (e.pointerId === pointer) cancelStroke();
});
window.addEventListener("pointerup", (e) => {
  fingers.delete(e.pointerId);
  if (!stroke || e.pointerId !== pointer) return;
  const points = smooth(stroke);
  const length = points.slice(1).reduce((sum, p, i) => sum + Math.hypot(p[0] - points[i][0], p[1] - points[i][1]), 0);
  cancelStroke();
  if (length >= MIN_STROKE_PX) paint(points, mode === "erase");
});

const project = (line: number[][]): Point[] =>
  line.map((c) => {
    const p = map.project(c as [number, number]);
    return [p.x, p.y];
  });

const savedMarks: BrushTarget = {
  pieces: () => marks.all(),
  add: (pieces) => marks.add(pieces),
  remove: (pieces) => marks.remove(pieces),
};
let brushTarget = () => savedMarks;

/** Mark or erase the pieces under the stroke. */
function paint(points: Point[], erase: boolean): void {
  // Taken now: the trail data may still be loading when the preview has moved on.
  const target = brushTarget();
  if (erase) {
    change(async () => {
      await target.remove(target.pieces().filter((p) => isCovered([project(p.coords)], points)));
    });
    return;
  }

  // Collect the visible parts of every piece, then keep those the stroke ran along.
  const pieces = new Map<number, { parts: Point[][]; lines: number[][][] }>();
  for (const feature of map.queryRenderedFeatures({ layers: ["trails"] })) {
    const g = feature.geometry;
    const lines =
      g.type === "LineString" ? [g.coordinates] : g.type === "MultiLineString" ? g.coordinates : [];
    const piece = pieces.get(feature.properties.pid) ?? { parts: [], lines: [] };
    piece.parts.push(...lines.map(project));
    piece.lines.push(...lines);
    pieces.set(feature.properties.pid, piece);
  }
  const chosen = [...pieces].filter(([, piece]) => isCovered(piece.parts, points));
  if (chosen.length === 0) return;

  change(async () => {
    const pids = new Set(chosen.map(([pid]) => pid));
    const cells = new Set<string>();
    for (const [, piece] of chosen) for (const line of piece.lines) for (const c of line) addCells(cells, c);
    const found = (await loadCells(cells)).filter((p) => pids.has(p.pid));
    if (found.length < pids.size) throw new Error("Trail data is out of date, reload the page");
    await target.add(found);
  });
}

undoButton.addEventListener("click", () => change(() => marks.undo()));
element("export").addEventListener("click", () => {
  exportMarks(marks.all());
  noteExport();
  redraw();
});
marks.onChange = noteChange;
setUpImport(map, marks, change, say, (target) => {
  brushTarget = target ?? (() => savedMarks);
});
setUpStats(map, marks, say);

const confirmClear = element<HTMLDialogElement>("confirm-clear");
element("clear").addEventListener("click", () => {
  if (marks.all().length === 0) return say("Nothing to clear");
  element("clear-km").textContent = element("total").textContent;
  confirmClear.returnValue = ""; // closing with the back button must not reuse the last answer
  confirmClear.showModal();
});
confirmClear.addEventListener("close", () => {
  // Recorded like any other change, so Undo brings everything back until the app is closed.
  if (confirmClear.returnValue === "clear") change(() => marks.remove(marks.all()));
});

// Explore view: grey out what has been walked, so that the rest stands out.
const exploreButton = element<HTMLButtonElement>("explore");
function setExplore(on: boolean): void {
  exploreButton.setAttribute("aria-pressed", String(on));
  map.setPaintProperty("walked", "line-color", on ? "#8c8c8c" : "#8b00c9");
  map.setPaintProperty("trails", "line-opacity", on ? 1 : 0.75);
  localStorage.setItem("gelbweg.explore", on ? "1" : "");
}
exploreButton.addEventListener("click", () =>
  setExplore(exploreButton.getAttribute("aria-pressed") !== "true"),
);
setExplore(!!localStorage.getItem("gelbweg.explore"));

redraw();
change(() => refreshMarks(marks));
