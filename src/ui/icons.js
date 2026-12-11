/* ALPEN – 1.5px Precision SVG Icon Registry (Zero Emojis) */

const PATHS = {
  mountain: '<path d="M3 19L9.5 7.5L14 15L17 10.5L21 19H3Z"/>',
  brand: '<path d="M3 19L9.5 7.5L14 15L17 10.5L21 19H3Z"/><circle class="brand-dot" cx="9.5" cy="7.5" r="1.8"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5V5M12 19V21.5M4.93 4.93L6.7 6.7M17.3 17.3L19.07 19.07M2.5 12H5M19 12H21.5M4.93 19.07L6.7 17.3M17.3 6.7L19.07 4.93"/>',
  moon: '<path d="M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5A8.5 8.5 0 1 0 20.5 14.5Z"/>',
  'panel-right': '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4V20"/>',
  sliders: '<path d="M4 7H20M4 12H20M4 17H20"/><circle cx="9" cy="7" r="2" fill="var(--bg-elevated)"/><circle cx="15" cy="12" r="2" fill="var(--bg-elevated)"/><circle cx="11" cy="17" r="2" fill="var(--bg-elevated)"/>',
  camera: '<circle cx="12" cy="12" r="8"/><path d="M12 4V7M12 17V20M4 12H7M17 12H20"/><circle cx="12" cy="12" r="2"/>',
  route: '<circle cx="6" cy="18" r="2.2"/><circle cx="18" cy="6" r="2.2"/><path d="M8.2 18H13A3 3 0 0 0 16 15V12A3 3 0 0 0 13 9H11A3 3 0 0 1 8 6H15.8"/>',
  sculpt: '<path d="M4 19C7 19 8.5 11 12 11C15.5 11 17 19 20 19"/><path d="M12 4V8.5M9.5 6.5L12 4L14.5 6.5"/>',
  droplet: '<path d="M12 3.5C12 3.5 6 10.2 6 14.5A6 6 0 0 0 18 14.5C18 10.2 12 3.5 12 3.5Z"/>',
  shuffle: '<path d="M4 7H8.5L15.5 17H20M20 7H15.5L13.2 10.3M4 17H8.5L10.8 13.7"/><path d="M17.5 4.5L20 7L17.5 9.5M17.5 14.5L20 17L17.5 19.5"/>',
  play: '<path d="M7 5.5L19 12L7 18.5V5.5Z"/>',
  pause: '<path d="M8 5.5V18.5M16 5.5V18.5"/>',
  trash: '<path d="M4.5 7H19.5M9.5 7V4.5H14.5V7M6.5 7L7.5 19.5H16.5L17.5 7"/>',
  cube: '<path d="M12 3L20 7.5V16.5L12 21L4 16.5V7.5L12 3Z"/><path d="M12 12L20 7.5M12 12L4 7.5M12 12V21"/>',
  image: '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="M4.5 17L9.5 12L13 15.5L15.5 13L19.5 17"/>',
  chart: '<path d="M4 19.5H20"/><path d="M4.5 16L9 11L13 13.5L19.5 6.5"/>',
  close: '<path d="M6 6L18 18M18 6L6 18"/>',
  'chevron-up': '<path d="M6 14.5L12 8.5L18 14.5"/>',
  'chevron-down': '<path d="M6 9.5L12 15.5L18 9.5"/>',
  compass: '<circle cx="12" cy="12" r="8.5"/><path d="M15.2 8.8L13.3 13.3L8.8 15.2L10.7 10.7L15.2 8.8Z"/>',
  reset: '<path d="M4.5 12A7.5 7.5 0 1 1 6.7 17.3"/><path d="M4.5 7V12H9.5"/>',
  download: '<path d="M12 4.5V15.5M8 11.5L12 15.5L16 11.5M4.5 19.5H19.5"/>'
};

export const ICON_NAMES = Object.freeze(Object.keys(PATHS));

export function icon(name, size = 16, className = '') {
  const body = PATHS[name] || PATHS.mountain;
  const cls = className ? ` class="${className}"` : '';
  return `<svg${cls} width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}
