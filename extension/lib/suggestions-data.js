// Per-site suggestion data (docs/DECISIONS.md T30, T31). Exactly four sites, one suggestion
// each, no generic fallback.
//
// Each SITES entry's `id` also doubles as the popular-site key suffix used by
// suggestions.js's siteKeyFor(): "@" + id (e.g. "@youtube").
//
// Shape:
//   SiteEntry = { id, name, hosts: string[], paths: RegExp[] | null, items: Item[] }
//   Item = { id: string, label: string, prompt: string }
//        | { id: string, label: string, action: "summarize" } // YouTube only, see below
//
// `id` on an Item is a stable Coati suggestion id, `coati:<site>:<slug>`, referenced from
// prefs.json's order/removed (docs/PROTOCOL.md). Never
// renamed once shipped — renaming would silently detach it from a user's saved order.

import { t } from "./i18n-page.js";

/** @typedef {{ id: string, label: string, prompt?: string, action?: "summarize" }} Item */
/** @typedef {{ id: string, name: string, hosts: string[], paths: RegExp[] | null, items: Item[] }} SiteEntry */

// Labels and prompt texts below come from _locales/<lang>/messages.json
// (sugg_* keys) so the model receives the question in the user's own
// language too, not just the label. Item `id`s are a stable identifier
// referenced from prefs.json's order/removed — NEVER translated, NEVER
// renamed.

/** @type {SiteEntry[]} */
export const SITES = [
  {
    id: "youtube",
    name: "YouTube",
    hosts: ["youtube.com", "youtu.be"],
    // No path restriction — any page under these hosts keeps today's matching.
    paths: null,
    items: [
      // Not a chat prompt: the panel's existing summarize/transcript action
      // (panel.js's "Summarize" path). Not editable in "My prompts" — the page
      //  must special-case `action` items and skip the edit/delete UI
      // that applies to prompt-backed items.
      { id: "coati:youtube:summarize", label: t("panel_summarize_video"), action: "summarize" },
    ],
  },
  {
    id: "google",
    name: "Google",
    // Explicit TLD list, not every Google ccTLD.
    hosts: ["google.com", "google.fr", "google.de", "google.co.uk", "google.es", "google.it", "google.ca", "google.be", "google.nl"],
    paths: [/^\/search$/],
    items: [
      {
        id: "coati:google:compare",
        label: t("sugg_google_compare_label"),
        prompt: t("sugg_google_compare_prompt"),
      },
    ],
  },
  {
    id: "wikipedia",
    name: t("sugg_wikipedia_name"),
    hosts: ["wikipedia.org"],
    paths: [/^\/wiki\//],
    items: [
      {
        id: "coati:wikipedia:essentials",
        label: t("sugg_wikipedia_essentials_label"),
        prompt: t("sugg_wikipedia_essentials_prompt"),
      },
    ],
  },
  {
    id: "reddit",
    name: "Reddit",
    hosts: ["reddit.com"],
    paths: [/^\/r\/[^/]+\/comments\//],
    items: [
      {
        id: "coati:reddit:thread-gist",
        label: t("sugg_reddit_thread_gist_label"),
        prompt: t("sugg_reddit_thread_gist_prompt"),
      },
    ],
  },
];

// Hosts that never carry a subdomain in practice (short-link domains). Wildcarding them
// (`https://*.host/*`) would ask for a needlessly broad permission for a pattern real traffic
// never uses. Everything else gets `*.host` so that both the bare domain and any subdomain
// (including `www.`) are covered — mirrors suggestions.js's hostMatches().
const NO_SUBDOMAIN_HOSTS = new Set(["youtu.be"]);

// EXPLICIT schemes only, never `*://`: the manifest's optional_host_permissions declare
// `http://*/*` and `https://*/*` as two separate patterns, and Chrome refuses any requested
// pattern that no single declared pattern contains — `*://…` is rejected with "Only
// permissions specified in the manifest may be requested" (nothing but YouTube,
// granted earlier by the old per-origin link, could ever be activated).
/** @param {string} host @param {string} scheme */
function permissionPatternForHost(host, scheme) {
  return NO_SUBDOMAIN_HOSTS.has(host) ? `${scheme}://${host}/*` : `${scheme}://*.${host}/*`;
}

// The one "all sites" request of T42: explicit schemes,
// never `*://` (Chrome silently rejects it).
export const ALL_SITES_ORIGINS = ["http://*/*", "https://*/*"];

/**
 * Match patterns to request/check with chrome.permissions for a given site key
 * (docs/DECISIONS.md T42/T43). Pure — no chrome.*.
 *
 * - A popular-site key (`@youtube`, `@google`, `@wikipedia`, `@reddit`): an `https://`
 *   pattern for every host of that site, so activating a popular site covers all its domains at
 *   once (Google: every TLD already in SITES). These sites are HTTPS-only.
 * - A user hostname key (e.g. `crisco4.unicaen.fr`): `https://` and `http://` patterns matching
 *   that host and its subdomains, including `www.` (the key has `www.` stripped, but the granted
 *   permission still covers `www.<key>`); a small site may still be served over plain HTTP.
 * - `"*"` (all sites), `"@unsorted"` (unknown-address page), `null`/`undefined`/anything
 *   else not a non-empty string: no host to request a permission for — `[]`.
 * @param {string | null | undefined} siteKey
 * @returns {string[]}
 */
export function permissionPatternsFor(siteKey) {
  if (typeof siteKey !== "string" || siteKey === "") return [];
  if (siteKey === "*" || siteKey === "@unsorted") return [];
  if (siteKey.startsWith("@")) {
    const site = SITES.find((s) => s.id === siteKey.slice(1));
    return site ? site.hosts.map((host) => permissionPatternForHost(host, "https")) : [];
  }
  return [permissionPatternForHost(siteKey, "https"), permissionPatternForHost(siteKey, "http")];
}
