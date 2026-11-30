// What a model chooser shows, as data (lib/model-chooser.js and the access block render it): the
// models that can answer, in the order the user picked, and one count per reason for those left
// out. Coati removes what cannot work with this key or on this computer; it never ranks models.
// Online, nothing is chosen for the user; on a fresh install, the only local model that fits is.
// Pure: no DOM, no chrome.* (tested under bun).

import { newestFirst, sameModel } from "./model-list.js";
import { pricePer100 } from "./setup-data.js";

const SORTS = ["newest", "cheapest"];

function onlineModel(entry) {
  const price = entry.price === "free" || entry.price === "paid" ? entry.price : null;
  const label = typeof entry.name === "string" && entry.name.trim() ? entry.name : entry.id;
  const model = { id: entry.id, label, price, pricePer100: price === "free" ? 0 : pricePer100(entry.usdPerToken) };
  if (Number.isFinite(entry.created)) model.created = entry.created;
  return model;
}

/** Cheapest first, an unknown price last; equal prices keep their order. */
function byPrice(a, b) {
  return (a.pricePer100 === null) - (b.pricePer100 === null) || (a.pricePer100 ?? 0) - (b.pricePer100 ?? 0);
}

/**
 * The online models to list.
 * @param {{ id: string, name?: string, created?: number, price?: string, usdPerToken?: object }[]} catalog
 *   the service's `catalog` (docs/PROTOCOL.md), in the service's order
 * @param {{ sort?: "newest"|"cheapest", query?: string, account?: object, catalogHidden?: { notChat?: number },
 *   current?: string }} [opts]  `current`: the model in use on this service, listed even when it needs credit
 * @returns {{ models: { id: string, label: string, created?: number, price: "free"|"paid"|null, pricePer100: number|null }[],
 *   hidden: { reason: "not-chat"|"needs-credit", count: number }[], sorts: ("newest"|"cheapest")[] }}
 *   `models` the ones matching `query` (id or name), newest first (undated after, in the service's
 *   order) or cheapest first (free at 0, unknown price last); `pricePer100` the price of
 *   `costBasis.questions` typical questions, null when unknown. `hidden` one line per reason, in
 *   that order, only when its count is above 0. `sorts` "cheapest" only when a price is known.
 */
export function arrangeOnline(catalog, { sort = "newest", query = "", account, catalogHidden, current } = {}) {
  const all = (Array.isArray(catalog) ? catalog : []).filter((entry) => typeof entry?.id === "string" && entry.id).map(onlineModel);
  // An account without credit: only free models answer, a model of unknown price included.
  const kept = account?.boughtCredit === false ? all.filter((model) => model.price === "free" || model.id === current) : all;
  const hidden = [];
  const notChat = catalogHidden?.notChat;
  if (Number.isInteger(notChat) && notChat > 0) hidden.push({ reason: "not-chat", count: notChat });
  if (kept.length < all.length) hidden.push({ reason: "needs-credit", count: all.length - kept.length });
  const sorts = kept.some((model) => model.pricePer100 !== null) ? SORTS : SORTS.slice(0, 1);
  const needle = String(query).trim().toLowerCase();
  const models = kept.filter((model) => !needle || model.id.toLowerCase().includes(needle) || model.label.toLowerCase().includes(needle)).sort(newestFirst);
  if (sort === "cheapest" && sorts.includes("cheapest")) models.sort(byPrice);
  return { models, hidden, sorts };
}

/**
 * The installed models to list.
 * @param {object[]} entries  lib/model-list.js groupModels(reply).local
 * @param {{ current?: { provider: string|null, model: string|null } }} [opts]  the model in use
 * @returns {{ models: object[], hidden: { reason: "too-big", count: number }[], preselect: { model: string, reason: "only-fit" } | null }}
 *   `models` the entries kept, in their order: one too big for this computer is left out unless
 *   it is loaded or in use. `preselect` the model to choose for the user: on a fresh install
 *   (Ollama, no model yet), the only installed one known to fit, every other one too big.
 */
export function arrangeLocal(entries, { current } = {}) {
  const list = Array.isArray(entries) ? entries : [];
  const inUse = (entry) => entry.provider === current?.provider && sameModel(entry.model, current?.model);
  const models = list.filter((entry) => entry.fit !== "too-big" || typeof entry.gpuPercent === "number" || inUse(entry));
  const hidden = models.length < list.length ? [{ reason: "too-big", count: list.length - models.length }] : [];
  const fitting = list.filter((entry) => entry.fit !== "too-big");
  const lone = fitting.length === 1 && (fitting[0].fit === "gpu" || fitting[0].fit === "shared") ? fitting[0] : null;
  const fresh = current?.provider === "ollama" && !current.model;
  return { models, hidden, preselect: lone && fresh ? { model: lone.model, reason: "only-fit" } : null };
}
