// Share of trail length walked, shaded on the map: cantons first, then their municipalities.
import type { Feature, MultiPolygon, Polygon } from "geojson";
import * as maplibregl from "maplibre-gl";
import type { Marks } from "./marks";

interface Area {
  name: string;
  bbox: [number, number, number, number];
  label: [number, number];
  geometry: Polygon | MultiPolygon;
}

interface Municipality extends Area {
  bfs: number;
  canton: number;
  metres: number;
}

interface Coverage {
  cantons: Record<string, Area>;
  municipalities: Municipality[];
}

interface Entry {
  area: Area;
  walked: number;
  total: number;
  open: () => void;
}

const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const km = (metres: number) => (metres / 1000).toLocaleString("en-CH", { maximumFractionDigits: 1 });
const share = (e: { walked: number; total: number }) =>
  e.total ? Math.min(1, e.walked / e.total) : 0;

function percent(e: { walked: number; total: number }): string {
  const value = 100 * share(e);
  if (value > 0 && value < 0.1) return "<0.1%";
  return `${value.toFixed(1)}%`;
}

function sum(municipalities: Municipality[], walked: Map<number, number>) {
  let done = 0;
  let total = 0;
  for (const m of municipalities) {
    done += walked.get(m.bfs) ?? 0;
    total += m.metres;
  }
  return { walked: done, total };
}

const empty = { type: "FeatureCollection" as const, features: [] };

function addLayers(map: maplibregl.Map): void {
  map.addSource("areas", { type: "geojson", data: empty });
  map.addSource("area-labels", { type: "geojson", data: empty });
  map.addLayer({
    id: "areas-fill",
    type: "fill",
    source: "areas",
    paint: {
      // Uneven steps, so that the first few percent already stand out.
      "fill-color": [
        "interpolate", ["linear"], ["get", "share"],
        0, "#ffffff", 0.0001, "#e9c8f7", 0.05, "#cd8ae8", 0.25, "#a43ed3", 0.6, "#7a00ad",
        1, "#480066",
      ],
      "fill-opacity": 0.65,
    },
  });
  map.addLayer({
    id: "areas-outline",
    type: "line",
    source: "areas",
    paint: { "line-color": "#4a3257", "line-width": 1.2 },
  });
  map.addLayer({
    id: "areas-label",
    type: "symbol",
    source: "area-labels",
    layout: {
      "text-field": ["get", "text"],
      "text-font": ["sans-serif"], // no font server: drawn with the device's own font
      "text-size": 13,
      "symbol-sort-key": ["-", ["get", "share"]], // where labels collide, walked areas win
    },
    paint: { "text-color": "#1d0a26", "text-halo-color": "#fff", "text-halo-width": 2 },
  });
}

export function setUpStats(
  map: maplibregl.Map,
  marks: Marks,
  say: (message: string) => void,
): void {
  addLayers(map);
  const nav = element("nav");
  const bar = element("stats-bar");
  const back = element<HTMLButtonElement>("stats-back");
  const list = element<HTMLDialogElement>("stats");
  const modeButton = (selector: string) =>
    document.querySelector<HTMLButtonElement>(`[data-mode]${selector}`)!;

  let loaded: Promise<Coverage> | undefined;
  let entries: Entry[] = [];
  let restore: (() => void) | undefined;

  function load(): Promise<Coverage> {
    loaded ??= fetch(new URL("coverage.json", document.baseURI)).then((response) => {
      if (!response.ok) throw new Error(`coverage.json: HTTP ${response.status}`);
      return response.json();
    });
    loaded.catch(() => (loaded = undefined)); // try again next time
    return loaded;
  }

  function show(
    title: string,
    totals: { walked: number; total: number },
    next: Entry[],
    bounds: maplibregl.LngLatBoundsLike,
  ): void {
    // Most walked first, the rest by name.
    entries = next.sort((a, b) => share(b) - share(a) || a.area.name.localeCompare(b.area.name));
    const summary = `${percent(totals)} · ${km(totals.walked)} of ${km(totals.total)} km`;
    for (const id of ["stats-title", "list-title"]) element(id).textContent = title;
    for (const id of ["stats-total", "list-total"]) element(id).textContent = summary;

    const features = <G extends Feature["geometry"]>(geometry: (e: Entry) => G) => ({
      type: "FeatureCollection" as const,
      features: entries.map((e, index) => ({
        type: "Feature" as const,
        properties: { index, share: share(e), text: `${e.area.name}\n${percent(e)}` },
        geometry: geometry(e),
      })),
    });
    map.getSource<maplibregl.GeoJSONSource>("areas")!.setData(features((e) => e.area.geometry));
    map
      .getSource<maplibregl.GeoJSONSource>("area-labels")!
      .setData(features((e) => ({ type: "Point", coordinates: e.area.label })));
    map.fitBounds(bounds, { padding: 16, duration: 500 });
  }

  function country(data: Coverage, walked: Map<number, number>): void {
    back.hidden = true;
    const next = Object.entries(data.cantons).map(([number, area]) => {
      const members = data.municipalities.filter((m) => m.canton === Number(number));
      return { area, ...sum(members, walked), open: () => canton(data, walked, area, members) };
    });
    show("Switzerland", sum(data.municipalities, walked), next, [5.95, 45.81, 10.5, 47.81]);
  }

  function canton(
    data: Coverage,
    walked: Map<number, number>,
    area: Area,
    members: Municipality[],
  ): void {
    back.hidden = false;
    back.onclick = () => country(data, walked);
    const next = members.map((m) => ({
      area: m,
      walked: walked.get(m.bfs) ?? 0,
      total: m.metres,
      // Picking a municipality leaves the statistics, to look at its trails.
      open: () => close(m.bbox),
    }));
    show(area.name, sum(members, walked), next, area.bbox);
  }

  function setTrailsVisible(visible: boolean): void {
    for (const id of ["trails", "walked"]) {
      map.setLayoutProperty(id, "visibility", visible ? "visible" : "none");
    }
  }

  async function open(): Promise<void> {
    const data = await load();
    const walked = new Map<number, number>();
    for (const p of marks.all()) walked.set(p.bfs, (walked.get(p.bfs) ?? 0) + p.metres);

    const center = map.getCenter();
    const zoom = map.getZoom();
    const mode = modeButton('[aria-pressed="true"]');
    modeButton('[data-mode="move"]').click(); // no painting while the trails are hidden
    restore = () => {
      mode.click();
      map.jumpTo({ center, zoom });
    };
    setTrailsVisible(false);
    nav.hidden = true;
    element("explore").hidden = true;
    bar.hidden = false;
    map.resize();
    country(data, walked);
  }

  /** Back to the trails: at the given area, or else where we were before. */
  function close(bounds?: maplibregl.LngLatBoundsLike): void {
    list.close();
    for (const id of ["areas", "area-labels"]) {
      map.getSource<maplibregl.GeoJSONSource>(id)!.setData(empty);
    }
    setTrailsVisible(true);
    bar.hidden = true;
    nav.hidden = false;
    element("explore").hidden = false;
    map.resize();
    restore?.();
    if (bounds) map.fitBounds(bounds, { padding: 20, animate: false });
  }

  function showList(): void {
    element("stats-list").replaceChildren(
      ...entries.map((e) => {
        const button = document.createElement("button");
        const name = document.createElement("span");
        name.textContent = e.area.name;
        const value = document.createElement("span");
        value.textContent = percent(e);
        const progress = document.createElement("progress");
        progress.value = share(e);
        button.append(name, value, progress);
        button.addEventListener("click", () => {
          list.close();
          e.open();
        });
        const item = document.createElement("li");
        item.append(button);
        return item;
      }),
    );
    list.showModal();
    element("stats-list").scrollTop = 0;
  }

  map.on("click", "areas-fill", (e) => entries[e.features?.[0]?.properties.index]?.open());
  element("total").addEventListener("click", () => {
    open().catch((error: Error) => say(`Failed: ${error.message}`));
  });
  element("stats-close").addEventListener("click", () => close());
  element("stats-show-list").addEventListener("click", showList);
  element("list-close").addEventListener("click", () => list.close());
}
