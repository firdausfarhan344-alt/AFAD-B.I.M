// Minimal Office Open XML (.xlsx) workbook writer: inline strings, numbers,
// formulas with cached values, a bold header row, frozen header and column
// widths. Opens in Excel, LibreOffice, Google Sheets and Numbers.

import { zip } from './zip';

export type Cell = string | number | null | { f: string; v: number; fmt?: 'money' | 'num' | 'pct' };

export interface SheetData {
  name: string;
  header: string[];
  rows: Cell[][];
  /** Optional totals row (bold). */
  footer?: Cell[];
  /** Number format per column. */
  formats?: ('money' | 'num' | 'num3' | 'pct' | 'int' | 'text')[];
  widths?: number[];
}

const esc = (s: string) =>
  s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '');

export function colName(i: number): string {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

// style ids (see styles.xml below)
const STYLE = { text: 0, header: 1, num: 2, money: 3, pct: 4, int: 5, num3: 6, boldNum: 7, boldMoney: 8, boldText: 9 } as const;

function cellXml(ref: string, c: Cell, fmt: string | undefined, bold: boolean): string {
  if (c === null || c === undefined || c === '') return '';
  if (typeof c === 'number') {
    if (!Number.isFinite(c)) return '';
    const s = bold ? (fmt === 'money' ? STYLE.boldMoney : STYLE.boldNum) : fmt === 'money' ? STYLE.money : fmt === 'pct' ? STYLE.pct : fmt === 'int' ? STYLE.int : fmt === 'num3' ? STYLE.num3 : STYLE.num;
    return `<c r="${ref}" s="${s}"><v>${c}</v></c>`;
  }
  if (typeof c === 'object') {
    const f = c.fmt ?? fmt;
    const s = bold ? (f === 'money' ? STYLE.boldMoney : f === 'pct' ? STYLE.pct : STYLE.boldNum) : f === 'money' ? STYLE.money : f === 'pct' ? STYLE.pct : STYLE.num;
    return `<c r="${ref}" s="${s}"><f>${esc(c.f)}</f><v>${Number.isFinite(c.v) ? c.v : 0}</v></c>`;
  }
  return `<c r="${ref}" t="inlineStr" s="${bold ? STYLE.boldText : STYLE.text}"><is><t xml:space="preserve">${esc(String(c))}</t></is></c>`;
}

function sheetXml(sh: SheetData): string {
  const rows: string[] = [];
  const row = (cells: Cell[], r: number, header = false, bold = false) =>
    `<row r="${r}">${cells.map((c, i) => (header ? `<c r="${colName(i)}${r}" t="inlineStr" s="${STYLE.header}"><is><t>${esc(String(c ?? ''))}</t></is></c>` : cellXml(`${colName(i)}${r}`, c, sh.formats?.[i], bold))).join('')}</row>`;
  rows.push(row(sh.header, 1, true));
  sh.rows.forEach((r, i) => rows.push(row(r, i + 2)));
  if (sh.footer) rows.push(row(sh.footer, sh.rows.length + 2, false, true));
  const widths = sh.header.map((h, i) => {
    if (sh.widths?.[i]) return sh.widths[i];
    const longest = Math.max(h.length, ...sh.rows.slice(0, 200).map((r) => (typeof r[i] === 'string' ? (r[i] as string).length : 10)));
    return Math.min(60, Math.max(8, longest + 2));
  });
  const last = `${colName(Math.max(0, sh.header.length - 1))}${sh.rows.length + 1 + (sh.footer ? 1 : 0)}`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<dimension ref="A1:${last}"/>
<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
<sheetFormatPr defaultRowHeight="15"/>
<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>
<sheetData>${rows.join('')}</sheetData>
<autoFilter ref="A1:${colName(Math.max(0, sh.header.length - 1))}${sh.rows.length + 1}"/>
</worksheet>`;
}

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="2"><numFmt numFmtId="164" formatCode="#,##0.00"/><numFmt numFmtId="165" formatCode="0.000"/></numFmts>
<fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>
<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF234773"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left/><right/><top style="thin"/><bottom style="double"/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="10">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
<xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="10" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="1" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="4" fontId="2" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1"/>
<xf numFmtId="164" fontId="2" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1"/>
<xf numFmtId="0" fontId="2" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1"/>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

/** Sheet names: max 31 chars, no []:*?/\ and unique. */
function sheetNames(sheets: SheetData[]): string[] {
  const used = new Set<string>();
  return sheets.map((s) => {
    const base = s.name.replace(/[[\]:*?/\\]/g, ' ').slice(0, 31) || 'Sheet';
    let n = base;
    for (let i = 2; used.has(n.toLowerCase()); i++) n = `${base.slice(0, 28)} ${i}`;
    used.add(n.toLowerCase());
    return n;
  });
}

export function workbook(sheets: SheetData[], meta: { title?: string; author?: string } = {}): Uint8Array {
  const names = sheetNames(sheets);
  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  return zip([
    {
      name: '[Content_Types].xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`,
    },
    {
      name: '_rels/.rels',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`,
    },
    {
      name: 'docProps/core.xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${esc(meta.title ?? '')}</dc:title><dc:creator>${esc(meta.author ?? 'AFAD BIM')}</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created></cp:coreProperties>`,
    },
    {
      name: 'xl/workbook.xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView/></bookViews><sheets>${names.map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets><definedNames>${sheets.map((s, i) => `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">'${esc(names[i]).replace(/'/g, "''")}'!$A$1:$${colName(Math.max(0, s.header.length - 1))}$${s.rows.length + 1}</definedName>`).join('')}</definedNames><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`,
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    },
    { name: 'xl/styles.xml', data: STYLES },
    ...sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: sheetXml(s) })),
  ]);
}
