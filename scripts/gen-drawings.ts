// Generates the demo building's drawing set (DXF, PDF, SVG) for checking.
// Usage: node --experimental-strip-types scripts/gen-drawings.ts <outDir>   (or via vite-node)
import { mkdirSync, writeFileSync } from 'node:fs';
import { generateBuilding } from '../src/core/demo';
import { defaultTitleInfo, sheetsToDXF } from '../src/core/dxf';
import { sheetsToPDF } from '../src/core/pdf';
import { sheetToSVG } from '../src/core/render';
import { layoutSheet } from '../src/core/sheet';
import { availableViews } from '../src/core/views';

const out = process.argv[2] ?? 'drawings-out';
mkdirSync(out, { recursive: true });
const p = generateBuilding();
const info = defaultTitleInfo(p, { client: 'Demo Client Sdn Bhd', drawnBy: 'AFAD', checkedBy: 'QA' });
const views = availableViews(p);
const sheets = views.map((v, i) => layoutSheet(v, 'A1', info, 'auto', `A-${101 + i}`, `${i + 1}/${views.length}`));
writeFileSync(`${out}/set.dxf`, sheetsToDXF(sheets, { units: 'mm', includeSheets: true }));
writeFileSync(`${out}/set_m.dxf`, sheetsToDXF(sheets, { units: 'm', includeSheets: false }));
writeFileSync(`${out}/set.pdf`, sheetsToPDF(sheets, { title: p.name }));
sheets.forEach((s, i) => writeFileSync(`${out}/sheet${i + 1}.svg`, sheetToSVG(s)));
console.log(sheets.map((s) => `${s.number} ${s.title} 1:${s.scale}`).join('\n'));
