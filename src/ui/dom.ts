type Child = Node | string | number | null | undefined | false;

/** Tiny hyperscript helper for building DOM without a framework. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, unknown> = {},
  ...children: (Child | Child[])[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = String(v);
    else if (k === 'html') el.innerHTML = String(v);
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    else if (k === 'value' || k === 'checked' || k === 'disabled' || k === 'selected') (el as unknown as Record<string, unknown>)[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export function icon(svg: string): HTMLElement {
  return h('span', { html: svg, style: { display: 'inline-flex' } });
}

let toastTimer = 0;
export function toast(msg: string): void {
  const el = document.getElementById('toast')!;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.remove('show'), 2200);
}

export const fmt = (n: number, d = 2): string =>
  n.toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d });

export interface FormField {
  key: string;
  label: string;
  type: 'number' | 'text' | 'select';
  value: number | string;
  /** For 'select': [value, label] pairs. */
  options?: [string, string][];
  step?: number;
  min?: number;
}

/** Modal form dialog. Resolves with the values, or null when cancelled. */
export function formDialog(title: string, fields: FormField[], okLabel = 'OK'): Promise<Record<string, number | string> | null> {
  return new Promise((resolve) => {
    const overlay = h('div', { class: 'overlay' });
    const inputs = new Map<string, HTMLInputElement | HTMLSelectElement>();
    const close = (val: Record<string, number | string> | null) => {
      overlay.remove();
      resolve(val);
    };
    const submit = () => {
      const out: Record<string, number | string> = {};
      for (const f of fields) {
        const raw = inputs.get(f.key)!.value;
        out[f.key] = f.type === 'number' ? Number(raw) : raw;
      }
      close(out);
    };
    const grid = h('div', { class: 'props-grid' });
    for (const f of fields) {
      const input: HTMLInputElement | HTMLSelectElement = f.type === 'select'
        ? h('select', {}, ...(f.options ?? []).map(([v, l]) => h('option', { value: v, selected: v === String(f.value) }, l)))
        : h('input', { type: f.type, value: String(f.value), step: f.step, min: f.min });
      input.addEventListener('keydown', (e) => {
        if ((e as KeyboardEvent).key === 'Enter') submit();
      });
      inputs.set(f.key, input);
      grid.append(h('label', {}, f.label), input);
    }
    overlay.append(
      h('div', { class: 'dialog', onclick: (e: Event) => e.stopPropagation() },
        h('h2', {}, title),
        grid,
        h('div', { class: 'actions' },
          h('button', { class: 'btn', onclick: () => close(null) }, 'Cancel'),
          h('button', { class: 'btn primary', onclick: submit }, okLabel),
        ),
      ),
    );
    overlay.addEventListener('click', () => close(null));
    overlay.addEventListener('keydown', (e) => {
      if ((e as KeyboardEvent).key === 'Escape') close(null);
      e.stopPropagation();
    });
    document.body.append(overlay);
    (inputs.values().next().value as HTMLElement | undefined)?.focus();
  });
}

/** Coalesces bursts of calls (e.g. model events while dragging). */
export function debounce(fn: () => void, ms = 120): () => void {
  let t = 0;
  return () => {
    clearTimeout(t);
    t = window.setTimeout(fn, ms);
  };
}
