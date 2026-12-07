// Paints sheets (paper millimetres) onto a backend: SVG for on-screen preview,
// PDF for printing. Monochrome pen styles by layer, like a plotted sheet.

import { LAYERS, LINETYPES, textWidth, type Prim } from './drawing';
import { sheetPaperPrims, type Sheet } from './sheet';
import type { Vec2 } from './types';

export interface Pen {
  /** Line width in mm. */
  width: number;
  dash: number[];
  rgb: [number, number, number];
}

export interface Painter {
  stroke(pts: Vec2[], closed: boolean, pen: Pen): void;
  fill(loops: Vec2[][], rgb: [number, number, number]): void;
  hatch(loops: Vec2[][], spacing: number, angle: number, pen: Pen): void;
  text(p: Vec2, h: number, s: string, opts: { align: 'l' | 'c' | 'r'; valign: 'b' | 'm'; rot: number; bold: boolean; rgb: [number, number, number] }): void;
}

const LOGO_BLUE: [number, number, number] = [0.14, 0.28, 0.48];

export function penFor(layer: string): Pen {
  const def = LAYERS[layer] ?? LAYERS['A-ELEV'];
  const width = Math.max(0.09, def.lw / 100);
  const dash = def.linetype === 'Continuous' ? [] : LINETYPES[def.linetype].pattern.map(Math.abs);
  const rgb: [number, number, number] = layer === 'A-ANNO-LOGO' ? LOGO_BLUE : layer.endsWith('-PATT') ? [0.35, 0.35, 0.35] : [0, 0, 0];
  return { width, dash, rgb };
}

function circlePts(c: Vec2, r: number, a0 = 0, a1 = 360): Vec2[] {
  while (a1 <= a0) a1 += 360;
  const n = Math.max(8, Math.ceil((a1 - a0) / 6));
  return Array.from({ length: n + 1 }, (_, i) => {
    const a = ((a0 + ((a1 - a0) * i) / n) * Math.PI) / 180;
    return { x: c.x + r * Math.cos(a), y: c.y + r * Math.sin(a) };
  });
}

export function paintPrims(prims: Prim[], painter: Painter): void {
  // fills first, then hatches, then strokes and text on top
  for (const p of prims) if (p.t === 'hatch' && p.fill === 'solid') {
    const g = p.shade ?? 0.5;
    painter.fill(p.loops, p.l === 'A-ANNO-LOGO' ? LOGO_BLUE : [g, g, g]);
  }
  for (const p of prims) if (p.t === 'hatch' && p.fill === 'ansi31') painter.hatch(p.loops, p.spacing ?? 1.2, 45, penFor(p.l));
  for (const p of prims) {
    const pen = penFor(p.l);
    switch (p.t) {
      case 'line':
        painter.stroke([p.a, p.b], false, pen);
        break;
      case 'poly':
        painter.stroke(p.pts, !!p.closed, pen);
        break;
      case 'circle':
        painter.stroke(circlePts(p.c, p.r), true, pen);
        break;
      case 'arc':
        painter.stroke(circlePts(p.c, p.r, p.a0, p.a1), false, pen);
        break;
      case 'text':
        painter.text(p.p, p.h, p.s, { align: p.align ?? 'l', valign: p.valign ?? 'b', rot: p.rot ?? 0, bold: !!p.bold, rgb: pen.rgb });
        break;
      default:
        break;
    }
  }
}

export function paintSheet(sheet: Sheet, painter: Painter): void {
  const { view, paper } = sheetPaperPrims(sheet);
  paintPrims(view, painter);
  paintPrims(paper, painter);
}

// ---------- SVG ----------

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const n2 = (n: number) => Number(n.toFixed(2));

export function sheetToSVG(sheet: Sheet): string {
  const H = sheet.height;
  const Y = (y: number) => n2(H - y);
  const body: string[] = [];
  const defs: string[] = [];
  let clipId = 0;
  const rgb = (c: [number, number, number]) => `rgb(${c.map((v) => Math.round(v * 255)).join(',')})`;
  const path = (pts: Vec2[], closed: boolean) => pts.map((p, i) => `${i ? 'L' : 'M'}${n2(p.x)} ${Y(p.y)}`).join('') + (closed ? 'Z' : '');
  const painter: Painter = {
    stroke(pts, closed, pen) {
      body.push(`<path d="${path(pts, closed)}" fill="none" stroke="${rgb(pen.rgb)}" stroke-width="${pen.width}"${pen.dash.length ? ` stroke-dasharray="${pen.dash.join(' ')}"` : ''} stroke-linecap="round" stroke-linejoin="round"/>`);
    },
    fill(loops, c) {
      body.push(`<path d="${loops.map((l) => path(l, true)).join('')}" fill="${rgb(c)}" fill-rule="evenodd"/>`);
    },
    hatch(loops, spacing, angle, pen) {
      const id = `h${clipId++}`;
      defs.push(`<pattern id="${id}" patternUnits="userSpaceOnUse" width="${n2(spacing)}" height="${n2(spacing)}" patternTransform="rotate(${-angle})"><line x1="0" y1="0" x2="0" y2="${n2(spacing)}" stroke="${rgb(pen.rgb)}" stroke-width="${pen.width}"/></pattern>`);
      body.push(`<path d="${loops.map((l) => path(l, true)).join('')}" fill="url(#${id})" fill-rule="evenodd"/>`);
    },
    text(p, h, s, o) {
      const anchor = o.align === 'c' ? 'middle' : o.align === 'r' ? 'end' : 'start';
      const size = h / 0.716;
      const dy = o.valign === 'm' ? h / 2 : 0;
      body.push(`<text x="${n2(p.x)}" y="${n2(Y(p.y) + dy)}" font-family="Arial, Helvetica, sans-serif" font-size="${n2(size)}"${o.bold ? ' font-weight="bold"' : ''} text-anchor="${anchor}" fill="${rgb(o.rgb)}"${o.rot ? ` transform="rotate(${n2(-o.rot)} ${n2(p.x)} ${Y(p.y)})"` : ''}>${esc(s)}</text>`);
    },
  };
  paintSheet(sheet, painter);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${sheet.width} ${H}" width="${sheet.width}mm" height="${H}mm"><rect width="100%" height="100%" fill="#fff"/><defs>${defs.join('')}</defs>${body.join('')}</svg>`;
}

