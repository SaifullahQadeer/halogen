/** Inline SVG icons (stroke-based, currentColor) for the lobby. */
const PATHS: Record<string, string> = {
  home: '<path d="M3 11.5 12 4l9 7.5"/><path d="M5.5 10v9.5h4.5V14h4v5.5h4.5V10"/>',
  globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.6 2.4 3.9 5.2 3.9 8.5s-1.3 6.1-3.9 8.5c-2.6-2.4-3.9-5.2-3.9-8.5S9.4 5.9 12 3.5Z"/>',
  gun: '<path d="M3 9h15l2-1.5h1V11h-5l-1 1.5h-3.5L10 16H6.5l1.2-3.5H5.5L4 14H3Z"/>',
  gear: '<circle cx="12" cy="12" r="3.2"/><path d="M12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5.5 5.5l1.7 1.7M16.8 16.8l1.7 1.7M5.5 18.5l1.7-1.7M16.8 7.2l1.7-1.7"/>',
  team: '<circle cx="8" cy="8.5" r="2.8"/><circle cx="16" cy="8.5" r="2.8"/><path d="M3 18.5c.6-3 2.6-4.6 5-4.6s4.4 1.6 5 4.6M11 18.5c.6-3 2.6-4.6 5-4.6s4.4 1.6 5 4.6"/>',
  skull: '<path d="M12 3.5c-4.4 0-7.5 3-7.5 7 0 2.4 1.1 4.1 2.8 5.1V19h9.4v-3.4c1.7-1 2.8-2.7 2.8-5.1 0-4-3.1-7-7.5-7Z"/><circle cx="9" cy="11" r="1.6"/><circle cx="15" cy="11" r="1.6"/><path d="M10.5 19v-2M13.5 19v-2"/>',
  chevron: '<path d="m9 5 7 7-7 7"/>',
  chevronLeft: '<path d="m15 5-7 7 7 7"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  crown: '<path d="m4 8 4 3.5L12 5l4 6.5L20 8l-1.6 10H5.6Z"/>',
  play: '<path d="M7 4.5v15l12-7.5Z" fill="currentColor" stroke="none"/>',
  users: '<circle cx="9" cy="8.5" r="3"/><path d="M3.5 19c.7-3.3 2.8-5 5.5-5s4.8 1.7 5.5 5"/><path d="M15.5 5.8a3 3 0 0 1 0 5.4M17.5 14.3c1.6.6 2.7 2.2 3 4.7"/>',
  expand: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  bots: '<rect x="5" y="8" width="14" height="10" rx="2.5"/><path d="M12 4.5V8M9 12.5h.01M15 12.5h.01M9.5 15.5h5"/>',
};

export const icon = (name: keyof typeof PATHS | string, cls = "ic") => {
  const span = document.createElement("span");
  span.className = cls;
  span.setAttribute("aria-hidden", "true");
  span.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${PATHS[name] ?? ""}</svg>`;
  return span;
};

/** HALOGEN mark: a crosshair ring split by a slanted bolt. */
export const brandMark = () => {
  const span = document.createElement("span");
  span.className = "brand-mark";
  span.setAttribute("aria-hidden", "true");
  span.innerHTML =
    '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round"><circle cx="24" cy="24" r="15"/><path d="M24 3v8M24 37v8M3 24h8M37 24h8"/><path d="M27.5 13 19 25h7l-5.5 10" stroke-width="3.6" stroke-linejoin="round"/></svg>';
  return span;
};
