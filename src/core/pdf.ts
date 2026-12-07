// Minimal vector PDF writer for drawing sheets (one page per sheet).
// Uses the standard Helvetica fonts, so no font embedding is needed.

import { textWidth } from './drawing';
import { paintSheet, type Painter } from './render';
import type { Sheet } from './sheet';
import type { Vec2 } from './types';

const PT = 72 / 25.4; // points per millimetre
const f = (n: number) => (Math.abs(n) < 1e-6 ? '0' : Number(n.toFixed(3)).toString());

/** Encodes text for a PDF literal string using WinAnsi (Latin-1 subset). */
function pdfString(s: string): string {
  let out = '';
  for (const ch of s) {
    let c = ch.codePointAt(0)!;
    if (ch === '−' || ch === '–') c = 0x2d;
    if (c > 0xff) c = 0x3f; // '?'
    const t = String.fromCharCode(c);
    out += t === '(' || t === ')' || t === '\\' ? `\\${t}` : t;
  }
  return `(${out})`;
}

function pagePainter(ops: string[]): Painter {
  const P = (p: Vec2) => `${f(p.x * PT)} ${f(p.y * PT)}`;
  const pathOps = (pts: Vec2[], closed: boolean) => pts.map((p, i) => `${P(p)} ${i ? 'l' : 'm'}`).join('\n') + (closed ? '\nh' : '');
  const color = (c: [number, number, number], stroke: boolean) => `${c.map(f).join(' ')} ${stroke ? 'RG' : 'rg'}`;
  return {
    stroke(pts, closed, pen) {
      if (pts.length < 2) return;
      ops.push(`${color(pen.rgb, true)} ${f(pen.width * PT)} w [${pen.dash.map((d) => f(d * PT)).join(' ')}] 0 d`);
      ops.push(`${pathOps(pts, closed)}\nS`);
    },
    fill(loops, c) {
      ops.push(color(c, false));
      ops.push(`${loops.map((l) => pathOps(l, true)).join('\n')}\nf*`);
    },
    hatch(loops, spacing, angle, pen) {
      const pts = loops.flat();
      if (!pts.length || spacing <= 0) return;
      const minX = Math.min(...pts.map((p) => p.x));
      const maxX = Math.max(...pts.map((p) => p.x));
      const minY = Math.min(...pts.map((p) => p.y));
      const maxY = Math.max(...pts.map((p) => p.y));
      ops.push('q');
      ops.push(`${loops.map((l) => pathOps(l, true)).join('\n')}\nW* n`);
      ops.push(`${color(pen.rgb, true)} ${f(pen.width * PT)} w [] 0 d`);
      // 45° lines: x - y = c
      const step = spacing / Math.sin((angle * Math.PI) / 180);
      const lines: string[] = [];
      for (let c = minX - maxY; c <= maxX - minY; c += step) {
        lines.push(`${P({ x: c + minY, y: minY })} m ${P({ x: c + maxY, y: maxY })} l`);
      }
      ops.push(lines.join('\n') + '\nS');
      ops.push('Q');
    },
    text(p, h, s, o) {
      const size = h / 0.716;
      const w = textWidth(s, h);
      const dx = o.align === 'c' ? -w / 2 : o.align === 'r' ? -w : 0;
      const dy = o.valign === 'm' ? -h / 2 : 0;
      const r = (o.rot * Math.PI) / 180;
      const c = Math.cos(r);
      const sn = Math.sin(r);
      const x = p.x + dx * c - dy * sn;
      const y = p.y + dx * sn + dy * c;
      ops.push(`BT /${o.bold ? 'F2' : 'F1'} ${f(size * PT)} Tf ${color(o.rgb, false)} ${f(c)} ${f(sn)} ${f(-sn)} ${f(c)} ${f(x * PT)} ${f(y * PT)} Tm ${pdfString(s)} Tj ET`);
    },
  };
}

export function sheetsToPDF(sheets: Sheet[], meta: { title: string; author?: string }): Uint8Array {
  const objects: string[] = [];
  const addObj = (body: string) => {
    objects.push(body);
    return objects.length;
  };
  const catalog = addObj('');
  const pagesObj = addObj('');
  const font1 = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const font2 = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  const kids: number[] = [];
  for (const sheet of sheets) {
    const ops: string[] = ['1 J 1 j'];
    paintSheet(sheet, pagePainter(ops));
    const content = ops.join('\n');
    const stream = addObj(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
    const page = addObj(
      `<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${f(sheet.width * PT)} ${f(sheet.height * PT)}] /Contents ${stream} 0 R /Resources << /Font << /F1 ${font1} 0 R /F2 ${font2} 0 R >> >> >>`,
    );
    kids.push(page);
  }
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
  objects[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  const info = addObj(`<< /Title ${pdfString(meta.title)} /Author ${pdfString(meta.author ?? 'AFAD BIM')} /Creator (AFAD BIM) /Producer (AFAD BIM) >>`);

  let out = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  const bytes = new Uint8Array(out.length);
  for (let i = 0; i < out.length; i++) bytes[i] = out.charCodeAt(i) & 0xff;
  return bytes;
}
