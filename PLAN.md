# Gelbweg: a map of the trails you've walked

A personal, installable web app for an Android phone. Mark the official hiking trails
you've walked, see what is left to explore, and get coverage by canton and municipality.
No backend, no accounts. Online use only.

## Stack

- TypeScript, Vite, MapLibre GL JS, a PWA plugin
- Background map: swisstopo topographic map tiles
- Trails: swissTLM3D hiking trails (GeoPackage, attribution required)
- Boundaries: swissBOUNDARIES3D
- Storage: IndexedDB
- Hosting: static (for example GitHub Pages)

## Pieces and stretches

- **Piece:** the unit that is stored. Trails are cut at hiking-trail junctions, at
  municipal boundaries, and into short lengths.
- **Stretch:** from one junction to the next. It may hold several pieces and groups them in
  the data files.

## Data pipeline (runs on a laptop)

1. Convert the trails to WGS84.
2. Cut them into pieces.
3. Give each piece an ID derived from its geometry, plus length, trail category,
   municipality and stretch.
4. Produce display tiles (PMTiles), a routing graph and coverage totals.

## Features

- **Input is the brush and GPX import only.** Tapping does nothing.
- **Move** (default): drag to pan, so browsing can't change marks.
- **Mark and Erase:** drag along trails with one finger to paint the pieces; two fingers
  move the map. With a mouse, right-drag moves the map in every mode.
- **GPX import:** many files at once, tracks or routes. A piece is matched when at least 80%
  of it is within 25 m of a track running the same way. Partial or loose matches are
  shown as doubtful and left out unless ticked. Review on the map, then save.
  Widely spaced points (exported route plans) are joined along the trails first, and a
  doubtful section that closes a hole in the match counts as matched. The preview lists the
  files, so any of them can be left out, or accepted and rejected one by one. Mark and Erase correct the preview before saving.
- **Undo** for every change.
- **Explore view:** walked trails turn grey so unwalked ones stand out.
- **Backup reminder:** Export is highlighted after 10 unsaved changes or 30 days.
- **Data updates:** saved marks are matched to the new pieces on the next start.
- **Display:** walked in a strong contrasting colour, unwalked visible but subtle.
- **Coverage:** walked km / total km per canton and municipality, opened from the distance
  in the toolbar. Areas are shaded on the map: tap a canton for its municipalities, and a
  municipality for its trails. A list view is also available.
- **Backup:** export and import a file.

## Milestones

1. **Data check:** run the pipeline on one area. Check that junctions connect; measure sizes.
2. **Map:** background map and trails on the phone.
3. **Brush marking:** saved locally, with export and import. Usable from here.
4. **GPX import.**
5. **All of Switzerland, plus coverage.**

## Milestone 1 results (whole country, trail data of July 2026)

- 67,020 km of trails; effectively all in one connected network (10 in total).
- No dead end lies within 0.5 m of a network it isn't connected to.
- 931,604 pieces and 63,971 stretches. Stretch length: median 720 m, 95% under 3.2 km,
  longest 31 km.
- Display tiles (PMTiles, zoom 8-14): 189 MB. The phone only fetches the tiles in view.
- The few slivers that shared an ID are re-hashed, so IDs are unique.
- Piece geometry for the app: 2,930 files by grid cell, 238 MB. With the tiles the site
  is about 430 MB of the 1 GB GitHub Pages limit.
- Milestone 2 screenshots show no obvious trails missing at zoom 8 or 9. Trails are hidden
  below zoom 8.
- The tiles are too big to commit, so the deploy workflow builds and caches them.
- App: `cd app && npm install && npm run dev`.
- Hosting: GitHub Pages, built and deployed by `.github/workflows/deploy.yml`.
- Run with `uv run pipeline/build.py` (about 8 minutes).

## Risks

- **Trail updates** change geometry and so piece IDs. Store each mark's geometry so it
  can be matched again.
- **Losing data:** clearing browser data wipes marks. Request persistent storage; export.
- **Data size:** routing over the whole country may be heavy. If so, load by area.
- **Tile terms:** check the geo.admin.ch terms of use for attribution and limits.

## Out of scope

Dates, notes, hike grouping, GPS recording, offline maps. Liechtenstein trails are shown
but not counted in canton coverage.
