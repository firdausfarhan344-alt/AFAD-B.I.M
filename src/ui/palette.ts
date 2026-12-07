// Ctrl+K command palette. Lists app commands with fuzzy filtering, and also
// accepts typed model commands such as `wall 0 0 10 0` (see scriptCommands).

import { h } from './dom';
import { ICONS } from './icons';

export interface Command {
  id: string;
  title: string;
  group: string;
  icon?: string;
  keys?: string;
  run(): void;
}

export interface ScriptCommand {
  /** Matches the typed text and returns a runner and a description, or null. */
  parse(text: string): { label: string; run(): void } | null;
  usage: string;
}

function score(q: string, text: string): number {
  if (!q) return 1;
  const t = text.toLowerCase();
  const i = t.indexOf(q);
  if (i >= 0) return 100 - i;
  let j = 0;
  for (const ch of t) if (ch === q[j]) j++;
  return j === q.length ? 10 : 0;
}

export function mountPalette(root: HTMLElement, getCommands: () => Command[], scripts: ScriptCommand[]): { open(): void } {
  let sel = 0;
  let items: { label: string; group: string; icon?: string; keys?: string; run(): void }[] = [];
  const input = h('input', { type: 'text', placeholder: 'Type a command, or e.g.  wall 0 0 8 0   ·   column 4 4   ·   generate 4 3 6 5 3' });
  const results = h('div', { class: 'results' });
  const box = h('div', { class: 'palette', onclick: (e: Event) => e.stopPropagation() }, input, results,
    h('div', { class: 'foot', html: `↑↓ to navigate · Enter to run · Esc to close &nbsp;|&nbsp; Model commands: ${scripts.map((s) => `<code>${s.usage}</code>`).join(' · ')}` }));
  root.append(box);
  root.addEventListener('click', () => close());

  const update = () => {
    const q = input.value.trim().toLowerCase();
    items = [];
    for (const s of scripts) {
      const m = s.parse(input.value.trim());
      if (m) items.push({ label: m.label, group: 'Run', icon: ICONS.sparkle, run: m.run });
    }
    const cmds = getCommands()
      .map((c) => ({ c, s: Math.max(score(q, c.title), score(q, c.group) / 2) }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s);
    for (const { c } of cmds) items.push({ label: c.title, group: c.group, icon: c.icon, keys: c.keys, run: c.run });
    sel = Math.min(sel, Math.max(0, items.length - 1));
    results.replaceChildren(
      ...items.slice(0, 60).map((it, i) =>
        h('div', {
          class: `res${i === sel ? ' on' : ''}`,
          onmouseenter: () => {
            sel = i;
            highlight();
          },
          onclick: () => exec(i),
        },
        it.icon ? h('span', { html: it.icon, style: { display: 'inline-flex' } }) : h('span', { style: { width: '18px' } }),
        h('span', {}, it.label),
        h('span', { class: 'grp' }, it.group, it.keys ? ' ' : '', it.keys ? h('kbd', {}, it.keys) : null)),
      ),
    );
    if (!items.length) results.append(h('div', { class: 'empty' }, 'No matching commands'));
  };

  const highlight = () => {
    [...results.children].forEach((c, i) => c.classList.toggle('on', i === sel));
    results.children[sel]?.scrollIntoView({ block: 'nearest' });
  };

  const exec = (i: number) => {
    const it = items[i];
    if (!it) return;
    close();
    it.run();
  };

  input.addEventListener('input', () => {
    sel = 0;
    update();
  });
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'ArrowDown') {
      sel = Math.min(items.length - 1, sel + 1);
      highlight();
      e.preventDefault();
    } else if (e.key === 'ArrowUp') {
      sel = Math.max(0, sel - 1);
      highlight();
      e.preventDefault();
    } else if (e.key === 'Enter') {
      exec(sel);
    } else if (e.key === 'Escape') {
      close();
    }
  });

  const close = () => {
    root.hidden = true;
  };

  return {
    open() {
      root.hidden = false;
      input.value = '';
      sel = 0;
      update();
      input.focus();
    },
  };
}
