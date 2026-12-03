// What the access block shows, as data (lib/access-block.js draws it): the three families and
// their services, each service's price range and state, and its model choice: the models that
// work, each with what it costs, the dearer ones folded under one line, one count per reason for
// those left out. Coati removes what cannot work with this key or on this computer; it never
// ranks models. Online, nothing is chosen for the user; on a fresh install, the only local model
// that fits is. Every text is a locale key the view looks up. Pure: no DOM, no chrome.* (tested
// under bun).

import { groupModels, newestFirst, sameModel, shortModelName, sizeInGb } from "./model-list.js";
import { PROVIDER_PRICES } from "./provider-prices.js";
import { expensivePer100, LM_STUDIO, ONLINE_PROVIDERS, pricePer100, serviceFor } from "./setup-data.js";

/** A list this long or shorter shows every row; a longer one shows SHOW_FIRST, then « Show all N ». */
const SHOW_ALL_UP_TO = 6;
const SHOW_FIRST = 5;
/** A list longer than this has a search field at once. */
const SEARCH_ABOVE = 8;
/** Below one cent for 100 questions, a price reads « < $0.01 ». */
const PRICE_FLOOR = 0.01;
const FAMILY_OF = { "free-limited": "free", paid: "paid" };
/** The models that answered the model check come before those it could not reach (`check`). */
const answeredFirst = (a, b) => Number(Boolean(a.check)) - Number(Boolean(b.check));

/**
 * The three families, in this order, each with its services sorted by displayed name (the only
 * neutral order); Ollama is the local one.
 * @returns {{ id: "local"|"free"|"paid", providers: string[] }[]}  `providers` service ids
 */
export function accessFamilies(services = ONLINE_PROVIDERS) {
  const of = (family) => services.filter((s) => FAMILY_OF[s.family] === family).sort((a, b) => a.name.localeCompare(b.name)).map((s) => s.id);
  return [{ id: "local", providers: ["ollama"] }, { id: "free", providers: of("free") }, { id: "paid", providers: of("paid") }];
}

/** The bundled prices of a service whose catalog has none, for 100 questions. */
function bundledPer100(serviceId) {
  const service = PROVIDER_PRICES.services[serviceId];
  const notChat = new Set(service?.notChat ?? []);
  return Object.entries(service?.prices ?? {})
    .filter(([model]) => !notChat.has(model))
    .map(([, [inUsd, outUsd]]) => pricePer100({ prompt: inUsd / 1e6, completion: outUsd / 1e6 }));
}

/**
 * A paid service's row: its cheapest and dearest model for 100 questions.
 * @param {object} entry  a service of the provider data
 * @param {{ per100: number|null }[]} [models]  its listed models once a check listed them
 *   (onlineChoice().models); before, the bundled prices
 * @returns {{ lo: number, hi: number } | "unknown" | null}  null for a free service or a plan
 */
export function serviceRange(entry, models) {
  if (entry.family !== "paid" || entry.billing === "plan") return null;
  const paid = (models?.length ? models.map((m) => m.per100) : bundledPer100(entry.id)).filter((v) => v > 0);
  return paid.length ? { lo: Math.min(...paid), hi: Math.max(...paid) } : "unknown";
}

// What a failed check means for the open service: an error replaces its model choice.
const ERRORS = {
  unreachable: { key: "access_ollama_unreachable", action: "access_retry" },
  invalid: { key: "access_key_refused", action: "access_change_key" },
  expired: { key: "access_chatgpt_expired", action: null },
};

/**
 * The open service's state.
 * @param {object|null} entry  the service (provider data), null for Ollama
 * @param {{ problem?: "unreachable"|"invalid"|"expired"|"no-credit", loading?: boolean }} [facts]
 *   `problem` what its last check said; `loading` its model list is on its way
 * @returns {{ status: "ready"|"loading"|"error", error: { key: string, action: string|null } | null,
 *   notice: { key: string, action: string|null } | null }}  `error` and `notice` are locale keys,
 *   `action` the label of the button that fixes it; `notice` stands above a list that stays
 */
export function serviceState(entry, { problem, loading = false } = {}) {
  const error = ERRORS[problem] ?? null;
  const plan = entry?.billing === "plan";
  const notice = problem === "no-credit" ? { key: plan ? "access_chatgpt_limit" : "access_no_credit", action: plan ? null : "access_add_credit" } : null;
  return { status: error ? "error" : loading ? "loading" : "ready", error, notice };
}

/** The service's name for a model, without OpenRouter's « Maker: » prefix (shown apart, as the
 * maker) nor its « (free) » suffix (the price says it). */
function nameOf(entry, free) {
  let name = typeof entry.name === "string" && entry.name.trim() ? entry.name.trim() : entry.id;
  let maker = typeof entry.maker === "string" ? entry.maker : "";
  const prefixed = maker && /^([^:]+):\s+(.+)$/.exec(name);
  if (prefixed) [, maker, name] = prefixed;
  return { name: free ? name.replace(/\s*\(free\)$/i, "") : name, maker };
}

function onlineModel(entry, plan) {
  const per100 = plan ? null : entry.price === "free" ? 0 : pricePer100(entry.usdPerToken);
  const cost = plan ? "plan" : per100 === 0 ? "free" : per100 === null ? "unknown" : "paid";
  const model = { id: entry.id, ...nameOf(entry, cost === "free"), cost, per100, expensive: per100 !== null && per100 > expensivePer100() };
  if (Number.isFinite(entry.created)) model.created = entry.created;
  if (entry.check === "busy" || entry.check === "limited") model.check = entry.check;
  return model;
}

/** What every choice carries besides its models. */
function choiceOf(models, extra) {
  const prices = new Set(models.filter((m) => m.per100 !== null).map((m) => m.per100));
  return {
    models,
    sorts: prices.size >= 2 ? ["newest", "cheapest"] : ["newest"],
    labels: models.some((m) => m.cost !== "unknown"),
    caption: models.some((m) => m.cost === "paid"),
    search: models.length > SEARCH_ABOVE,
    preselect: null,
    hidden: [],
    ...extra,
  };
}

/**
 * The online models to list.
 * @param {{ id: string, name?: string, maker?: string, created?: number, price?: string, usdPerToken?: object }[]} catalog
 *   the service's `catalog` (docs/PROTOCOL.md), in the service's order
 * @param {{ plan?: boolean, account?: object, catalogHidden?: { notChat?: number, noPlan?: number, unavailable?: number }, current?: string|null }} [opts]
 *   `plan` a plan's models (ChatGPT), all included; `current` the model in use on this service,
 *   listed even when it needs credit
 * @returns {object}  `models` those that answered the model check first, then newest first (undated
 *   after, in the service's order), each `{ id,
 *   name, maker, created?, cost: "free"|"paid"|"plan"|"unknown", per100, expensive, check? }`,
 *   `per100` the price of 100 typical questions (0 free, null unknown), `expensive` above the data's
 *   threshold (folded), `check` "busy"|"limited" when the model check could not get its answer;
 *   `sorts` "cheapest" with two different known prices; `labels` a price shows on each row (some
 *   price is known); `caption` a real price is listed (« for 100 questions »); `search` a search
 *   field at once; `checked` the model in use when listed; `preselect` always null online; `hidden`
 *   `{ reason: "needs-credit"|"no-plan"|"unavailable"|"not-chat", count }` in that order, counts above 0
 */
export function onlineChoice(catalog, { plan = false, account, catalogHidden, current = null } = {}) {
  const all = (Array.isArray(catalog) ? catalog : []).filter((entry) => typeof entry?.id === "string" && entry.id).map((entry) => onlineModel(entry, plan));
  // An account without credit: only free models answer, a model of unknown price included.
  const models = (account?.boughtCredit === false ? all.filter((m) => m.cost === "free" || m.id === current) : all).sort((a, b) => answeredFirst(a, b) || newestFirst(a, b));
  const counts = [
    ["needs-credit", all.length - models.length],
    ["no-plan", catalogHidden?.noPlan],
    ["unavailable", catalogHidden?.unavailable],
    ["not-chat", catalogHidden?.notChat],
  ];
  const hidden = counts.filter(([, count]) => Number.isInteger(count) && count > 0).map(([reason, count]) => ({ reason, count }));
  return choiceOf(models, { hidden, checked: models.some((m) => m.id === current) ? current : null });
}

/**
 * The installed models to list: every one, with its verdict for this computer.
 * @param {object[]} entries  lib/model-list.js groupModels(reply).local, in the local program's
 *   order (the newest install first)
 * @param {{ current?: { provider: string|null, model: string|null } }} [opts]  the model in use
 * @returns {object}  onlineChoice()'s shape, each model `{ id, name, maker: "", cost: "local",
 *   per100: null, expensive: false, sizeGb, fit, thinks }`, `fit` "gpu"|"shared"|"too-big"|null;
 *   `preselect` `{ id, reason }` on a fresh install (Ollama, no model yet) whose only installed
 *   model that is not too big is known to fit, `reason` a locale key; `checked` the model in use,
 *   else the preselected one
 */
export function localChoice(entries, { current } = {}) {
  const models = (Array.isArray(entries) ? entries : []).map((entry) => ({
    id: entry.model,
    name: shortModelName(entry.model),
    maker: "",
    cost: "local",
    per100: null,
    expensive: false,
    sizeGb: sizeInGb(entry.sizeBytes),
    fit: entry.fit ?? null,
    thinks: entry.thinks === true,
  }));
  const fitting = models.filter((m) => m.fit !== "too-big");
  const lone = fitting.length === 1 && (fitting[0].fit === "gpu" || fitting[0].fit === "shared") ? fitting[0] : null;
  const fresh = current?.provider === "ollama" && !current.model;
  const preselect = lone && fresh ? { id: lone.id, reason: "model_preselect_only_fit" } : null;
  const inUse = current?.provider === "ollama" ? models.find((m) => sameModel(m.id, current.model)) : undefined;
  return choiceOf(models, { preselect, checked: inUse?.id ?? preselect?.id ?? null });
}

// --- The panel's model menu -------------------------------------------------------------------

/** What a service's `error` (the `settings.test-result` codes) says about its key or account. */
const SERVICE_PROBLEMS = { "auth-required": "invalid", "quota-exceeded": "no-credit" };

/** The locale key of the line a service's `error` earns: the access block's own for a refused key, a
 * signed-out ChatGPT or an account with no credit, « too many requests » when rate-limited, else « not
 * answering ». */
function errorLine(entry, code) {
  if (code === "rate-limited") return "common_error_rate_limited";
  const problem = code === "auth-required" && entry?.billing === "plan" ? "expired" : SERVICE_PROBLEMS[code];
  const { error, notice } = serviceState(entry, { problem });
  return (error ?? notice)?.key ?? "model_menu_service_down";
}

/** A service's name: the provider data's, « LM Studio » for its address, else the address' host. */
function serviceName(provider, baseUrl, labelOf) {
  if (baseUrl && baseUrl === LM_STUDIO.baseUrl) return "LM Studio";
  const entry = serviceFor(provider, baseUrl);
  if (entry) return entry.name;
  if (!baseUrl) return labelOf(provider);
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl;
  }
}

/**
 * The panel's model menu as data, from a `models` reply: Ollama's installed models, then one group
 * per online service, each made as the access block makes its own. A program too old to send
 * `services`, or a module it does not list, gives bare ids.
 * @param {object} reply  the `models` message (docs/PROTOCOL.md)
 * @param {(provider: string) => string} labelOf  the name of a provider the provider data does not know
 * @returns {{ key: string, provider: string, baseUrl?: string, name: string, local: boolean, current: boolean,
 *   choice: object, selected: string|null, line: string|null }[]}  `key` is safe in an id; `choice`
 *   localChoice() or onlineChoice(); `selected` the model in use; `line` the locale key of the state
 *   that replaces the list (Ollama unreachable, a service whose list cannot be read), else null
 */
export function menuGroups(reply, labelOf) {
  const grouped = groupModels(reply);
  const { current } = grouped;
  const services = (Array.isArray(reply?.services) ? reply.services : []).filter((s) => typeof s?.provider === "string");
  // A fresh install's only model that fits is the block's to pick: nothing is checked before the user's pick.
  const ollama = localChoice(grouped.local.filter((entry) => entry.provider === "ollama"), { current: current.model ? current : undefined });
  const groups = [
    {
      key: "ollama",
      provider: "ollama",
      name: labelOf("ollama"),
      local: true,
      current: current.provider === "ollama",
      choice: ollama,
      selected: ollama.checked,
      line: grouped.ollamaUnreachable ? serviceState(null, { problem: "unreachable" }).error.key : null,
    },
  ];
  for (const { provider, baseUrl, model, active, error, ...facts } of services) {
    const entry = serviceFor(provider, baseUrl);
    const bare = model ? [{ id: model }] : [];
    const choice = onlineChoice(facts.catalog ?? bare, {
      plan: entry?.billing === "plan",
      account: facts.account,
      catalogHidden: facts.catalogHidden,
      current: active ? model : null,
    });
    const key = `${provider}${baseUrl ? `-${baseUrl.replace(/[^a-z0-9]+/gi, "-")}` : ""}`;
    groups.push({ key, provider, baseUrl, name: serviceName(provider, baseUrl, labelOf), local: false, current: active === true, choice, selected: choice.checked, line: error ? errorLine(entry, error) : null });
  }
  // Every other flat entry: a module, or a service of a program that does not send `services`.
  const covered = new Set(["ollama", ...services.map((s) => s.provider)]);
  const flat = [...grouped.local, ...grouped.online].filter((entry) => !covered.has(entry.provider));
  for (const provider of new Set(flat.map((entry) => entry.provider))) {
    const own = current.provider === provider;
    const choice = onlineChoice(flat.filter((entry) => entry.provider === provider).map((entry) => ({ id: entry.model })), {
      plan: serviceFor(provider)?.billing === "plan",
      current: own ? current.model : null,
    });
    groups.push({ key: provider, provider, name: labelOf(provider), local: false, current: own, choice, selected: choice.checked, line: null });
  }
  return groups;
}

const normalize = (text) => text.toLocaleLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

/** Cheapest first, free at 0, an unknown price last; equal prices keep their order. */
function byPrice(a, b) {
  return (a.per100 === null) - (b.per100 === null) || (a.per100 ?? 0) - (b.per100 ?? 0);
}

/**
 * The rows to draw now.
 * @param {object} choice  onlineChoice() or localChoice()
 * @param {{ query?: string, sort?: "newest"|"cheapest", showAll?: boolean, foldOpen?: boolean,
 *   selected?: string|null, revealed?: boolean }} [view]  `selected` the checked model; `revealed`
 *   « Show all N » or the fold was opened once
 * @returns {{ rows: object[], more: { count: number, open: boolean } | null, fold: { count: number,
 *   rows: object[] } | null, matches: number|null, sort: boolean }}  `rows` the list: SHOW_FIRST of
 *   a longer one until « Show all N » (`more`, N its length), the checked model kept in sight; a
 *   search lists every match, the dearer ones too. `fold` the dearer models, `rows` empty while it
 *   is closed; null while searching. `matches` the search's count, null without one. `sort` the
 *   sort shows: « Cheapest » is offered and the list is whole or was opened.
 */
export function visibleModels(choice, { query = "", sort = "newest", showAll = false, foldOpen = false, selected = null, revealed = false } = {}) {
  const needle = normalize(String(query).trim());
  const ordered = (models) => (sort === "cheapest" && choice.sorts.includes("cheapest") ? [...models].sort((a, b) => answeredFirst(a, b) || byPrice(a, b)) : models);
  const shown = ordered(choice.models.filter((m) => (needle ? normalize(`${m.name} ${m.maker} ${m.id}`).includes(needle) : !m.expensive)));
  const folded = needle ? [] : ordered(choice.models.filter((m) => m.expensive));
  const rows = !showAll && shown.length > SHOW_ALL_UP_TO ? shown.slice(0, SHOW_FIRST) : [...shown];
  const kept = [...shown, ...(foldOpen ? [] : folded)].find((m) => m.id === selected);
  if (kept && !rows.includes(kept)) rows.push(kept);
  const whole = choice.models.length <= SHOW_ALL_UP_TO && !choice.models.some((m) => m.expensive);
  return {
    rows,
    more: shown.length > SHOW_ALL_UP_TO ? { count: shown.length, open: showAll } : null,
    fold: folded.length ? { count: folded.length, rows: foldOpen ? folded : [] } : null,
    matches: needle ? shown.length : null,
    sort: choice.sorts.includes("cheapest") && (whole || revealed),
  };
}

/**
 * A model's price on its row: a locale key and, for a real price, its amount for 100 questions.
 * @returns {{ key: string, amount?: number }}
 */
export function priceLabel(model) {
  if (model.cost === "free") return { key: "model_price_free" };
  if (model.cost === "plan") return { key: "model_price_plan" };
  if (model.cost !== "paid") return { key: "model_price_unknown" };
  return model.per100 < PRICE_FLOOR ? { key: "model_price_below", amount: PRICE_FLOOR } : { key: "model_price_approx", amount: model.per100 };
}

/** An amount in USD with `digits` significant digits: one for a price (« 0,3 $US »), two for the
 * fold's threshold (« 1,5 $US », one would round it to « 2 $US »). */
export function formatUsd(amount, lang, digits = 1) {
  return new Intl.NumberFormat(lang, { style: "currency", currency: "USD", maximumSignificantDigits: digits }).format(amount);
}

/** A service's range (serviceRange()), « 0,06–6 $US »; one figure when both ends read the same. */
export function formatUsdRange({ lo, hi }, lang) {
  const usd = new Intl.NumberFormat(lang, { style: "currency", currency: "USD", maximumSignificantDigits: 1 });
  return usd.format(lo) === usd.format(hi) ? usd.format(lo) : usd.formatRange(lo, hi);
}
