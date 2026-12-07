// Small inline SVG icons (24x24 viewBox, stroke = currentColor).

const svg = (body: string) =>
  `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;

export const ICONS: Record<string, string> = {
  select: svg('<path d="M5 3l14 8-6 1.5L10 19z"/>'),
  measure: svg('<path d="M3 17L17 3l4 4L7 21z"/><path d="M7 13l2 2M10 10l2 2M13 7l2 2"/>'),
  wall: svg('<rect x="3" y="9" width="18" height="6" fill="currentColor" fill-opacity=".25"/><path d="M3 12h18"/>'),
  door: svg('<path d="M4 20h16M6 20V4h7v16"/><path d="M13 4a9 9 0 0 1 0 16" stroke-dasharray="2 2"/>'),
  window: svg('<rect x="3" y="5" width="18" height="14" rx="1"/><path d="M12 5v14M3 12h18"/>'),
  room: svg('<path d="M4 4h16v16H4z" stroke-dasharray="3 2"/><path d="M8 11h8M8 14h5"/>'),
  slab: svg('<path d="M2 15l10-5 10 5-10 5z" fill="currentColor" fill-opacity=".25"/><path d="M2 15v2l10 5 10-5v-2"/>'),
  column: svg('<rect x="8" y="3" width="8" height="18" fill="currentColor" fill-opacity=".25"/><path d="M6 3h12M6 21h12"/>'),
  beam: svg('<path d="M2 9h20v6H2z" fill="currentColor" fill-opacity=".25"/><path d="M2 7h20M2 17h20"/>'),
  mep: svg('<path d="M3 9h10a4 4 0 0 1 4 4v8M3 15h10M7 21v-6" /><circle cx="17" cy="5" r="2"/>'),
  section: svg('<path d="M4 12h16" stroke-dasharray="5 2 1 2"/><circle cx="4" cy="12" r="2.5"/><circle cx="20" cy="12" r="2.5"/><path d="M2 8l2-3 2 3M18 8l2-3 2 3" fill="currentColor"/>'),
  cad: svg('<path d="M4 3h11l5 5v13H4z"/><path d="M15 3v5h5"/><path d="M7 17l3-6 3 4 2-2 2 4" />'),
  publish: svg('<rect x="3" y="4" width="18" height="14" rx="1"/><path d="M13 14h6v4h-6zM6 7h8M6 10h5"/><path d="M8 21h8"/>'),
  grid: svg('<circle cx="12" cy="5" r="3"/><path d="M12 8v14" stroke-dasharray="4 2 1 2"/>'),
  undo: svg('<path d="M9 14L4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/>'),
  redo: svg('<path d="M15 14l5-5-5-5"/><path d="M20 9H9a5 5 0 0 0 0 10h3"/>'),
  trash: svg('<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>'),
  copy: svg('<rect x="8" y="8" width="12" height="12" rx="1"/><path d="M16 8V4H4v12h4"/>'),
  fit: svg('<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/>'),
  home: svg('<path d="M3 11l9-7 9 7M5 10v10h14V10"/>'),
  box: svg('<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M12 12l8-4.5M12 12v9M12 12L4 7.5"/>'),
  xray: svg('<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z" stroke-dasharray="2 2"/><circle cx="12" cy="12" r="3"/>'),
  layers: svg('<path d="M12 3l9 5-9 5-9-5z"/><path d="M3 13l9 5 9-5"/>'),
  ortho: svg('<path d="M5 19V5M5 19h14"/><path d="M5 9h4v10" stroke-dasharray="2 2"/>'),
  rotate: svg('<path d="M20 12a8 8 0 1 1-3-6.2"/><path d="M20 4v5h-5"/>'),
  table: svg('<rect x="3" y="4" width="18" height="16" rx="1"/><path d="M3 9h18M3 14h18M9 4v16"/>'),
  levelUp: svg('<path d="M3 20h18M3 14h18" stroke-dasharray="3 2"/><path d="M12 11V3M8 7l4-4 4 4"/>'),
  plus: svg('<path d="M12 5v14M5 12h14"/>'),
  sparkle: svg('<path d="M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2z"/>'),
  camera: svg('<rect x="3" y="7" width="18" height="13" rx="2"/><circle cx="12" cy="13" r="3.5"/><path d="M8 7l2-3h4l2 3"/>'),
};
