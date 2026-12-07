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
| **Drawings & sheets** | **Publish** (`Ctrl P`) generates floor plans, the four elevations and sections A-A / B-B straight from the model. Elevations and sections use exact hidden-line removal, and cut walls, slabs and beams are hatched. Each view goes on an ISO A0–A4 sheet at an automatic or fixed scale (1:20–1:1000). Sheets carry a border, title block, AFAD logo and north arrow. Plans get grid chain dimensions, overall dimensions and section marks. You get a live preview of every sheet, and the title block fields are saved with the project. |
| **Sections & tags** | Use the **Section** tool (`SE`) to draw your own section lines on the plan. Each one appears as a view in Publish, and you can flip or delete it in the Project browser. Plans tag doors (circle) and windows (hexagon) with their marks. |
| **CAD import** | **Import CAD** brings a DXF (R12–2018) in as an underlay on a level, so you can trace over it. It reads lines, polylines with arcs, circles, ellipses, splines, texts, MTEXT, blocks and dimensions. Units come from the file or are guessed, and you can place the drawing at its origin or centred on the model. Object snaps work on CAD endpoints and midpoints. |
| **Excel** | **Export Excel** writes one `.xlsx` workbook with a summary, a 5D BOQ with live formulas (edit a rate and the total updates), every schedule and the OTTV calculation. |
| **CAD export** | **DXF (AutoCAD 2007)** with a real units header (mm or m) and AIA/NCS layers that carry colour, linetype (dashed, hidden, centre) and lineweight. Doors, windows and columns are **blocks**, walls are closed **LWPOLYLINE**s, doors have swing **arcs**, walls, columns and section cuts are **hatched**, and dimensions are true **DIMENSION** entities. All sheets come out in one file. **DWG** export works in the desktop app through the free ODA File Converter. **PDF** sheet set (vector, one page per sheet) and **SVG**. |
| **Energy (OTTV)** | An envelope OTTV check using the MS 1525 formula. Exterior walls are detected automatically, and the check reports WWR and OTTV per facade orientation plus an area-weighted building OTTV with a PASS/FAIL against 50 W/m². U-values, SC, absorptivity and true north are editable. |
| **BCF issues** | Clashes and warnings export as **BCF 2.1** (`.bcfzip`) with a 3D snapshot and camera per issue. They open in Revit, Navisworks, Solibri, BIMcollab and BlenderBIM. Components use stable IFC GlobalIds that match the IFC export. |
| **Exchange** | **IFC4 export**: storeys, extruded solids, `IfcOpeningElement` voids filled by doors and windows, spaces and materials. Every element keeps the same GlobalId across exports. The native format is `.afad.json`. |
| **Crash recovery** | Every change is autosaved as a draft in the browser and restored when you reopen the app. |
| **Generator** | Builds a parametric building from bays, spans, storeys and floor height: grids, an RC frame, a brick envelope with windows and doors, partitions, rooms, floors, and a roof with a parapet. |
| **Command palette** | `Ctrl K` opens every command plus typed model commands such as `wall 0 0 8 0 8 6`, `rect 0 0 6 4`, `column 3 3`, `beam 0 0 6 0`, `grid A 0 0 20 0`, `level L05 14.4`, `select walls` and `generate 4 3 6 5 3`. |
| **Scripting API** | `window.afad` in the browser console exposes `store`, `plan`, `viewer`, `run(cmd)`, `exportIFC()`, `exportDXF()`, `exportBCF()`, `ottv()` and `publish()`. |

## Getting started

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # core unit tests (geometry, quantities, clash, IFC, DXF, sheets, PDF, OTTV, BCF)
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

**DWG export:** install the free [ODA File Converter](https://www.opendesign.com/guestfiles/oda_file_converter). AFAD BIM finds it in `C:\Program Files\ODA\` automatically, or you can set `AFAD_ODA` to its path. Without it, use DXF, which AutoCAD opens directly.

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
| `Ctrl P` | Publish drawings | `SE` | Section line |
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
    drawing.ts     # 2D drawing model: layers, linetypes, primitives, dimensions
    views.ts       # plan / elevation / section generation (hidden lines, hatches)
    sheet.ts       # ISO sheets, auto scale, title block, logo, north arrow
    dxf.ts         # DXF exporter (units, layers, blocks, hatches, dimensions)
    pdf.ts         # vector PDF sheet set writer
    render.ts      # sheet painter (SVG preview / PDF)
    ottv.ts        # MS 1525 envelope OTTV
    bcf.ts, zip.ts # BCF 2.1 issue export
    dxfimport.ts   # DXF reader for CAD underlays
    xlsx.ts        # minimal .xlsx writer
    report.ts      # project workbook (summary, BOQ, schedules, OTTV)
    demo.ts        # parametric building generator
    storage.ts     # save/open, autosave draft
  views/
    plan.ts        # 2D canvas plan view + drawing tools
    viewer3d.ts    # Three.js 3D view
  ui/              # ribbon, project browser, properties, schedules, palette, publish
  main.ts          # wiring, file menu, keyboard, command palette commands
electron/main.cjs  # desktop (Electron) entry point + DWG conversion
electron/preload.cjs  # minimal desktop bridge (window.afadDesktop)
scripts/gen-drawings.ts  # `npm run drawings`: demo drawing set to drawings-out/
scripts/package-win.mjs  # Windows .exe / .zip packaging
build/icon.ico     # app icon (from the AFAD logo)
tests/core.test.ts
```

## Ideas for next steps

- IFC import (e.g. via `web-ifc`), plus property sets and quantity sets in the export
- Wall join cleanup, curtain wall mullions, stairs and roofs by footprint
- Multiple views per sheet, door/window schedules on sheets
- Rebar and section design checks
- MEP elements
- Multi-user sync
