# AFAD BIM

A browser-based **BIM authoring tool** inspired by Autodesk Revit, with extra ideas taken from
[aec-studio](https://github.com/ml-rust/aec-studio): a parametric family library, a command palette,
clash detection, 5D costing and open-format exchange. It runs entirely in the browser (TypeScript + Three.js)
and needs no server or CAD kernel.

## Features

| Area | What you get |
| --- | --- |
| **Data model** | Levels; walls, doors and windows (hosted on walls), floors, rooms, structural columns, beams and grids. Every element has a family type and editable instance parameters. |
| **Family library** | 30 parametric types across Architecture, Structure and Annotation: brick, RC, block, gypsum and curtain walls; RC, round, steel and glulam columns; RC, steel and glulam beams; slabs; doors; windows. |
| **Floor plan view** | A cut plan with door swings, window glazing, hidden beam lines, grid bubbles, room tags and the level below shown faintly. |
| **Authoring tools** | Wall, Door, Window, Floor, Room, Column, Beam, Grid, Measure, Modify. Includes object snaps (endpoint, midpoint, centre, grid intersection), step snap and ortho with Shift. You can type a length while drawing (`4.5` then Enter). |
| **Editing** | Click or Shift-click to select. Drag left-to-right for a window selection and right-to-left for a crossing selection. You can also drag to move, drag grips to edit endpoints and vertices, copy, rotate or flip, delete, and undo or redo. |
| **3D view** | Live Three.js model. Walls are cut around their openings, and the view has shadows, a section box, X-ray mode, a "levels up to the active one" filter, grids, picking that stays in sync with the plan, and PNG screenshots. |
| **Properties palette** | Type selector, instance parameters (dimensions, offsets, material, coordinates, mark and so on) and read-only quantities. |
| **Schedules** | Schedules for walls, doors, windows, rooms, floors, columns and beams. Each has totals, row-click-to-select and CSV export. |
| **5D cost (BOQ)** | Bill of quantities priced by material (m³, m² or kg) and by item (doors and windows). Unit rates are editable, and it reports cost per m² of room area. The default currency is RM. |
| **Coordination** | Clash detection between walls, columns and beams, with the overlap size in mm. Wall joins and beam-to-column connections are ignored. It also gives Revit-style warnings: overlapping openings, openings that don't fit their wall, duplicate instances and too-short walls. Click an issue to select and zoom to it. |
| **Exchange** | **IFC4 export**: storeys, extruded solids, `IfcOpeningElement` voids filled by doors and windows, spaces and materials. **DXF (R12) export** of the active floor plan, with layers. The native format is `.afad.json`. |
| **Crash recovery** | Every change is autosaved as a draft in the browser and restored when you reopen the app. |
| **Generator** | Builds a parametric building from bays, spans, storeys and floor height: grids, an RC frame, a brick envelope with windows and doors, partitions, rooms, floors, and a roof with a parapet. |
| **Command palette** | `Ctrl K` opens every command plus typed model commands such as `wall 0 0 8 0 8 6`, `rect 0 0 6 4`, `column 3 3`, `beam 0 0 6 0`, `grid A 0 0 20 0`, `level L05 14.4`, `select walls` and `generate 4 3 6 5 3`. |
| **Scripting API** | `window.afad` in the browser console exposes `store`, `plan`, `viewer`, `run(cmd)`, `exportIFC()` and `exportDXF()`. |

## Getting started

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # core unit tests (geometry, quantities, clash, IFC, DXF)
npm run build      # type-check + production build into dist/
```

## Windows desktop app (.exe)

AFAD BIM also ships as a Windows desktop program (Electron) with the AFAD logo as its icon.

```bash
npm run dist:win   # builds into release/
```

This produces:

- `release/AFAD-BIM-<version>-portable.exe`: a single file, no install needed. Double-click it to run.
- `release/AFAD-BIM-<version>-win-x64.zip`: unzip it and run `AFAD BIM.exe`.

The build works from Linux, macOS or Windows and needs no Wine. The icon is embedded with `resedit`.
The executables are not code-signed, so Windows SmartScreen may show "Windows protected your PC" the first
time you run one. Click **More info → Run anyway**.

To run the desktop version locally without packaging it: `npm run app`.

## Keyboard shortcuts (Revit-style)

| Keys | Action | Keys | Action |
| --- | --- | --- | --- |
| `WA` | Wall | `CL` | Column |
| `DR` | Door | `BM` | Beam |
| `WN` | Window | `GR` | Grid |
| `SB` | Floor (slab) | `RM` | Room |
| `ME` | Measure | `MD` | Modify / select |
| `ZE` | Zoom to fit | `Space` | Rotate columns / flip doors and windows |
| `Ctrl Z` / `Ctrl Y` | Undo / redo | `Ctrl D` | Duplicate |
| `Ctrl A` | Select all on level | `Del` | Delete |
| `Ctrl S` | Save | `Ctrl K` | Command palette |
| `Esc` / right-click | Finish or cancel | Mouse wheel, middle-drag or right-drag | Zoom and pan |

## Project layout

```
src/
  core/            # framework-free model code (unit tested)
    types.ts       # data model: levels, elements, materials, project
    families.ts    # parametric family library + default materials
    geometry.ts    # 2D geometry, wall/opening splitting, hit-testing, SAT overlap
    store.ts       # app state, selection, undo/redo, events
    create.ts      # element factories
    quantities.ts  # quantity take-off, schedules, 5D BOQ, CSV
    clash.ts       # clash detection + model warnings
    ifc.ts         # IFC4 STEP exporter
    dxf.ts         # DXF R12 plan exporter
    demo.ts        # parametric building generator
    storage.ts     # save/open, autosave draft
  views/
    plan.ts        # 2D canvas plan view + drawing tools
    viewer3d.ts    # Three.js 3D view
  ui/              # ribbon, project browser, properties, schedules, palette
  main.ts          # wiring, file menu, keyboard, command palette commands
electron/main.cjs  # desktop (Electron) entry point
scripts/package-win.mjs  # Windows .exe / .zip packaging
build/icon.ico     # app icon (from the AFAD logo)
tests/core.test.ts
```

## Ideas for next steps

- IFC import (e.g. via `web-ifc`), plus property sets and quantity sets in the export
- Wall join cleanup, curtain wall mullions, stairs and roofs by footprint
- Sheets with title blocks, dimension and tag annotations, PDF output
- Rebar and section design checks
- MEP elements
- Multi-user sync
