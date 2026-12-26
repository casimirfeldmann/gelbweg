import * as maplibregl from "maplibre-gl";
import { Protocol } from "pmtiles";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import "maplibre-gl/dist/maplibre-gl.css";
import "./style.css";

maplibregl.setWorkerUrl(workerUrl);
maplibregl.addProtocol("pmtiles", new Protocol().tile);

const trails = new URL("trails.pmtiles", document.baseURI).href;

const map = new maplibregl.Map({
  container: "map",
  bounds: [5.95, 45.81, 10.5, 47.81],
  maxZoom: 18,
  hash: true,
  dragRotate: false,
  pitchWithRotate: false,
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
    ],
  },
});

map.touchZoomRotate.disableRotation();
map.addControl(new maplibregl.GeolocateControl({ trackUserLocation: true }));
