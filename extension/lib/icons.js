// Coati line icons: 16 px inline <svg> built with DOM APIs (never innerHTML,
// never a data: URL — the extension's CSP refuses those as images). Stroke,
// width and colour come from `.c-icon` in lib/components.css.

const SVG_NS = "http://www.w3.org/2000/svg";

/** One path per icon, on a 16 x 16 grid. */
const PATHS = {
  trash: "M2.5 4h11 M6 4V2.5h4V4 M4 4l.7 9.5h6.6L12 4 M6.6 6.5v4.5 M9.4 6.5v4.5",
  "chevron-up": "M4 10l4-4 4 4",
  "chevron-down": "M4 6l4 4 4-4",
  grip: "M6 3.5h.01 M10 3.5h.01 M6 8h.01 M10 8h.01 M6 12.5h.01 M10 12.5h.01",
  check: "M3 8.5l3.5 3.5 6.5-7",
  external: "M6.5 4h-3v8.5H12v-3 M9.5 2.5h4v4 M13.5 2.5l-6 6",
  alert: "M8 1.75a6.25 6.25 0 1 0 0 12.5a6.25 6.25 0 1 0 0-12.5z M8 4.75v4 M8 10.75v.5",
  // The access families: what each asks of the user (a computer, an account, a means of payment).
  local: "M2.5 3.5h11v7.5h-11z M5.5 13.5h5 M8 11v2.5",
  free: "M8 8.5a2.75 2.75 0 1 0 0-5.5a2.75 2.75 0 1 0 0 5.5z M2.75 13.5c.9-2.4 2.9-3.5 5.25-3.5s4.35 1.1 5.25 3.5",
  paid: "M2 4h12v8H2z M2 6.75h12 M4.5 9.5h3",
};

/** @param {keyof typeof PATHS} name @param {string} [className] more classes @returns {SVGSVGElement} decorative icon */
export function createIcon(name, className) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", className ? `c-icon ${className}` : "c-icon");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", PATHS[name]);
  svg.append(path);
  return svg;
}
