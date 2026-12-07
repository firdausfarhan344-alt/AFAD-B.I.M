// Save / open project files, plus crash-recovery autosave (a lightweight take
// on aec-studio's write-ahead draft log).

import { DEFAULT_MATERIALS } from './families';
import type { Project } from './types';

const AUTOSAVE_KEY = 'afad-bim:autosave';

export function serialize(p: Project): string {
  return JSON.stringify(p, null, 1);
}

export function parseProject(text: string): Project {
  const p = JSON.parse(text) as Partial<Project>;
  if (!p || !Array.isArray(p.levels) || !Array.isArray(p.elements)) throw new Error('Not an AFAD BIM project file');
  return {
    version: 1,
    name: p.name ?? 'Untitled',
    currency: p.currency ?? 'RM',
    levels: p.levels,
    elements: p.elements,
    materials: { ...DEFAULT_MATERIALS, ...(p.materials ?? {}) },
    familyRates: p.familyRates ?? {},
  };
}

export function autosave(p: Project): void {
  try {
    localStorage.setItem(AUTOSAVE_KEY, JSON.stringify({ savedAt: Date.now(), project: p }));
  } catch {
    /* storage full or unavailable */
  }
}

export function loadAutosave(): { savedAt: number; project: Project } | null {
  try {
    const raw = localStorage.getItem(AUTOSAVE_KEY);
    if (!raw) return null;
    const data = JSON.parse(raw);
    return { savedAt: data.savedAt, project: parseProject(JSON.stringify(data.project)) };
  } catch {
    return null;
  }
}

export function clearAutosave(): void {
  localStorage.removeItem(AUTOSAVE_KEY);
}

export function download(filename: string, content: string | Uint8Array, mime = 'text/plain'): void {
  const url = URL.createObjectURL(new Blob([content as BlobPart], { type: mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function pickFile(accept: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) return reject(new Error('No file chosen'));
      file.text().then(resolve, reject);
    };
    input.click();
  });
}

export function safeName(name: string): string {
  return name.replace(/[^\w-]+/g, '_').replace(/^_+|_+$/g, '') || 'model';
}
