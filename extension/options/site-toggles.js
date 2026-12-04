// Coati options page — per-site activation toggles and the "all sites"
// grant (split of options.js). Re-rendered on permissions.onAdded/onRemoved
// (options.js): the panel grants too.
//
// chrome.permissions.request() below is called directly from a checkbox
// "change" listener — a click in an extension page is a genuine user
// gesture, so this is allowed to run without going through activeTab or a
// content-script round trip.

import { api } from "../lib/browser-compat.js";
import { ALL_SITES_ORIGINS } from "../lib/suggestions-data.js";
import { els } from "./dom-refs.js";
import { clearChildren } from "./dom-helpers.js";

function friendlyHostname(pattern) {
  try {
    return new URL(pattern.replace(/\*+$/, "")).hostname;
  } catch {
    return pattern;
  }
}

export async function renderSiteToggles() {
  const granted = await api.permissions.getAll();
  const grantedOrigins = (granted.origins ?? []).filter(
    (origin) => origin.startsWith("http://") || origin.startsWith("https://"),
  );
  // The "all sites" grant is the notice, never rows; while it is held, a
  // per-site pattern can't be removed from under it, so every row shows on
  // and locked, and the notice's button is the way back.
  const allSites = ALL_SITES_ORIGINS.every((origin) => grantedOrigins.includes(origin));
  els.allSitesNotice.hidden = !allSites;
  const patterns = [...new Set([...SUGGESTED_HOST_PATTERNS, ...grantedOrigins])].filter(
    (pattern) => !ALL_SITES_ORIGINS.includes(pattern),
  );

  clearChildren(els.siteToggles);
  for (const pattern of patterns) {
    const item = document.createElement("li");
    item.className = "site-toggle";

    const label = document.createElement("label");
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = allSites || grantedOrigins.includes(pattern);
    checkbox.disabled = allSites;
    if (allSites) checkbox.setAttribute("aria-describedby", "allSitesText");
    checkbox.addEventListener("change", () => onSiteToggleChange(pattern, checkbox));

    const name = document.createElement("span");
    name.textContent = friendlyHostname(pattern);

    label.appendChild(checkbox);
    label.appendChild(name);
    item.appendChild(label);
    els.siteToggles.appendChild(item);
  }
}

async function onSiteToggleChange(pattern, checkbox) {
  checkbox.disabled = true;
  try {
    if (checkbox.checked) {
      const granted = await api.permissions.request({ origins: [pattern] }).catch(() => false);
      if (!granted) checkbox.checked = false;
    } else {
      await api.permissions.remove({ origins: [pattern] }).catch(() => false);
    }
  } finally {
    // Re-render from chrome.permissions.getAll() rather than trusting the
    // request()/remove() return value alone — reflects the real state.
    await renderSiteToggles();
  }
}

/** Drops only the two "all sites" patterns: per-site grants stay as they were. */
export function revokeAllSites() {
  api.permissions.remove({ origins: ALL_SITES_ORIGINS }).catch(() => false).then(renderSiteToggles);
}
// Fixed suggestions offered even when not yet granted (deliverable 4 —
// "Sites where Coati recognises itself"). Any origin already granted is
// added on top of these when rendering, read fresh from
// chrome.permissions.getAll() every time — never a cached copy.
const SUGGESTED_HOST_PATTERNS = ["https://www.youtube.com/*"];
