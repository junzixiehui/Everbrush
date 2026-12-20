const paths: Record<string, string> = {
  folder: '<path d="M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
  save: '<path d="M4 3h12l5 5v13H3V3zM8 3v6h8V3M7 21v-8h10v8"/>',
  arrowLeft: '<path d="M20 12H4m7-7-7 7 7 7"/>',
  link: '<path d="M10 13a5 5 0 0 0 7 .1l3-3a5 5 0 0 0-7-7l-2 2m3 6a5 5 0 0 0-7-.1l-3 3a5 5 0 0 0 7 7l2-2"/>',
  unlink: '<path d="M9 5l1-1a6 6 0 0 1 9 9l-1 1M15 19l-1 1a6 6 0 0 1-9-9l1-1M3 3l18 18"/>',
  copy: '<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M15 5V4a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h1"/>',
  external: '<path d="M14 3h7v7m0-7L10 14"/><path d="M10 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-5"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  refresh: '<path d="M20 11a8 8 0 1 0-1.8 6M20 5v6h-6"/>',
  collapse: '<path d="m6 15 6-6 6 6"/>',
  panel: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/>',
  expand: '<path d="m6 9 6 6 6-6"/>',
  fullscreen: '<path d="M9 3H3v6m12-6h6v6M3 15v6h6m12-6v6h-6"/>',
  send: '<path d="m21 3-7 18-4-7-7-4 18-7ZM10 14 21 3"/>',
  chart: '<path d="M5 20v-5m7 5V9m7 11V4" stroke-width="3"/>',
  shield: '<path d="m12 3 8 4v5c0 4-4 7-8 9-4-2-8-5-8-9V7z"/><path d="m8.5 12 2.5 2.5 4.5-5"/>',
  bolt: '<path d="m13 2-9 12h7l-1 8 10-12h-7z"/>',
  target: '<path d="M20 11a8 8 0 1 1-7-7m3 8a4 4 0 1 1-4-4m0 4 8-8m-4 0h4v4"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 10h18M7 14h3m4 3h3"/>',
  activity: '<path d="M2 12h4l3-8 5 16 3-8h5"/>',
  pause: '<circle cx="12" cy="12" r="9"/><path d="M10 9v6m4-6v6"/>',
  home: '<path d="m3 10 9-7 9 7v10h-6v-6H9v6H3z"/>',
  goal: '<rect x="3" y="6" width="18" height="15" rx="2"/><path d="M8 6V3h8v3"/><circle cx="12" cy="13.5" r="3"/>',
  flow: '<circle cx="5" cy="9" r="2"/><circle cx="18" cy="5" r="2"/><circle cx="13" cy="18" r="2"/><path d="m7 9 9-3m-9 5 5 5m4-1 3-5"/>',
  signal: '<path d="M9 18H6a3 3 0 0 1-2-5 4 4 0 0 1 3-6 5 5 0 0 1 9 0 4 4 0 0 1 3 6 3 3 0 0 1-2 5h-2m-3-7v10m-3-4 3 4 3-4"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5zm-9 9 9 5 9-5M3 16l9 5 9-5"/>',
  settings: `<path d="M9.93 4.79
    L9.98 2.51 14.02 2.51 14.07 4.79 A7.5 7.5 0 0 1 17.21 6.6
    L19.21 5.51 21.23 9 19.28 10.19 A7.5 7.5 0 0 1 19.28 13.81
    L21.23 15 19.21 18.49 17.21 17.4 A7.5 7.5 0 0 1 14.07 19.21
    L14.02 21.49 9.98 21.49 9.93 19.21 A7.5 7.5 0 0 1 6.79 17.4
    L4.79 18.49 2.77 15 4.72 13.81 A7.5 7.5 0 0 1 4.72 10.19
    L2.77 9 4.79 5.51 6.79 6.6 A7.5 7.5 0 0 1 9.93 4.79 Z"/><circle cx="12" cy="12" r="3"/>`,
  people: '<circle cx="10" cy="7" r="3"/><path d="M4 21v-3a6 6 0 0 1 12 0v3M17 4a3 3 0 0 1 0 6m1 4a4 4 0 0 1 3 4v3"/>',
  profile: '<circle cx="12" cy="8" r="3.5"/><path d="M5 21v-2a7 7 0 0 1 14 0v2"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5"/>',
  meeting: '<rect x="3" y="6" width="12" height="12" rx="2"/><path d="m15 10 6-4v12l-6-4M6 9h3"/>',
  chat: '<path d="M4 4h16a1 1 0 0 1 1 1v12H9l-5 4v-4H3V5a1 1 0 0 1 1-1z"/><path d="M7 10h1m3 0h1m3 0h1"/>',
  project: '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="m7 12 3 3 6-6"/>',
  code: '<path d="m8 6-6 6 6 6m8-12 6 6-6 6m-3-15-2 18"/>',
  alert: '<path d="M11 4a1 1 0 0 1 2 0l8 14a1 1 0 0 1-1 2H4a1 1 0 0 1-1-2zM12 9v4m0 3v.2"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 7 9-7"/>',
  document: '<path d="M5 3h9l5 5v13H5zM14 3v5h5M8 12h8m-8 4h6"/>',
  spark: '<path d="M12 2c1 6 4 9 10 10-6 1-9 4-10 10C11 16 8 13 2 12 8 11 11 8 12 2Z"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
  bell: '<path d="M5 10a7 7 0 0 1 14 0v5l2 3H3l2-3zm5 11h4"/>',
  filter: '<path d="M3 4h18l-7 8v6l-4 2v-8z"/>',
  check: '<path d="m5 12 5 5L20 7"/>',
  play: '<circle cx="12" cy="12" r="9"/><path d="m10 8 6 4-6 4z"/>',
  wait: '<path d="M6 3h12M6 21h12M7 3c0 5 1 6 5 9-4 3-5 4-5 9M17 3c0 5-1 6-5 9 4 3 5 4 5 9"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
};

export function signalIcon(name: string) {
  return `<svg class="signal-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]}</svg>`;
}
