// The online model chooser, in the access block and on the Settings page: a search field, the
// sort the user picks ("Newest", or "Cheapest" once a price is known), the models as rows with
// their price, then one line per reason some are hidden. lib/model-choice.js decides what is
// listed and in which order; this file only draws it. No innerHTML.

import { t } from "./i18n-page.js";
import { pageLang } from "./labels.js";
import { arrangeOnline } from "./model-choice.js";
import { pricedQuestions } from "./setup-data.js";

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function formatUsd(amount) {
  try {
    return new Intl.NumberFormat(pageLang(), { style: "currency", currency: "USD", maximumSignificantDigits: 2 }).format(amount);
  } catch {
    return `$${amount}`;
  }
}

const monthYear = (seconds) => new Date(seconds * 1000).toLocaleDateString(pageLang(), { month: "short", year: "numeric" });

function priceText(model) {
  if (model.price === "free") return t("options_model_free");
  if (model.pricePer100 === null) return t("options_model_price_unknown");
  return t("model_price_questions", [formatUsd(model.pricePer100), String(pricedQuestions())]);
}

/** One line per hidden reason: model_hidden_not_chat_*, model_hidden_needs_credit_*, model_hidden_too_big_*. */
export function hiddenLine({ reason, count }) {
  const key = `model_hidden_${reason.replaceAll("-", "_")}`;
  return el("p", "c-note", count === 1 ? t(`${key}_one`) : t(`${key}_many`, [count.toLocaleString(pageLang())]));
}

/**
 * @param {{ onPick: (id: string) => void, searchId?: string }} opts  `onPick` gets a model the user
 *   picked, never the current one; `searchId` the search field's id, for the page's own <label>
 * @returns {{ element: HTMLElement, update(state: { catalog: object[], account?: object, catalogHidden?: object, current?: string|null }): void }}
 *   `update` repaints for the service's latest facts (lib/model-choice.js arrangeOnline); the
 *   search and the sort stay as the user left them.
 */
export function createModelChooser({ onPick, searchId }) {
  let state = null;
  const element = el("div", "model-chooser");
  const tools = el("div", "model-chooser-tools");
  const search = el("input", "c-field c-input model-chooser-search");
  search.type = "search";
  search.autocomplete = "off";
  search.spellcheck = false;
  search.placeholder = t("options_model_search_placeholder");
  if (searchId) search.id = searchId;
  else search.setAttribute("aria-label", search.placeholder);
  const sort = el("select", "c-field c-input model-chooser-sort");
  sort.setAttribute("aria-label", t("model_sort_label"));
  // model_sort_newest, model_sort_cheapest
  for (const name of ["newest", "cheapest"]) {
    const option = el("option", null, t(`model_sort_${name}`));
    option.value = name;
    sort.append(option);
  }
  const list = el("div", "c-card model-chooser-list");
  list.setAttribute("role", "group");
  list.setAttribute("aria-label", t("options_model_title"));
  tools.append(search, sort);
  element.append(tools, list);
  let notes = [];

  function row(model, priced) {
    const chosen = model.id === state.current;
    const button = el("button", chosen ? "c-row model-item model-item--current" : "c-row model-item");
    button.type = "button";
    button.setAttribute("aria-pressed", String(chosen));
    button.dataset.model = model.id;
    const check = el("span", "model-item-check", chosen ? "✓" : ""); // i18n-allow: symbol
    check.setAttribute("aria-hidden", "true");
    const text = el("span", "model-item-text");
    text.append(el("span", "model-item-name", model.label));
    // The id may wrap anywhere; the date stays on one line.
    const detail = el("span", "model-item-detail");
    if (model.label !== model.id) detail.append(model.id);
    if (model.created !== undefined) {
      if (detail.firstChild) detail.append(" · "); // i18n-allow: separator
      detail.append(el("span", "model-chooser-date", monthYear(model.created)));
    }
    if (detail.firstChild) text.append(detail);
    if (priced) text.append(el("span", "model-item-note", priceText(model)));
    button.append(check, text);
    button.addEventListener("click", () => model.id !== state.current && onPick(model.id));
    return button;
  }

  function paint() {
    if (!state) return;
    const query = search.value.trim();
    const arranged = arrangeOnline(state.catalog, { sort: sort.value, query, account: state.account, catalogHidden: state.catalogHidden, current: state.current });
    const priced = arranged.sorts.includes("cheapest");
    sort.hidden = !priced;
    // A repaint (each `settings` reply) keeps the keyboard on the same row.
    const focused = list.contains(document.activeElement) ? document.activeElement.dataset.model : null;
    if (arranged.models.length > 0) list.replaceChildren(...arranged.models.map((model) => row(model, priced)));
    else list.replaceChildren(el("p", "model-list-note", t("options_model_no_match", [query])));
    list.hidden = arranged.models.length === 0 && !query;
    if (focused) list.querySelector(`[data-model="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
    for (const note of notes) note.remove();
    notes = arranged.hidden.map(hiddenLine);
    element.append(...notes);
  }

  /** Arrow keys move between the search field and the rows; Enter on the field picks a lone match. */
  function onKeyDown(event) {
    const items = [...list.querySelectorAll("button")];
    const at = items.indexOf(document.activeElement);
    let next = null;
    if (event.key === "ArrowDown") next = at < 0 ? items[0] : items[at + 1];
    else if (event.key === "ArrowUp") next = at <= 0 ? search : items[at - 1];
    else if (event.key === "Enter" && event.target === search) {
      if (items.length === 1) items[0].click();
      return;
    } else return;
    if (!next) return;
    event.preventDefault();
    next.focus();
  }

  search.addEventListener("input", paint);
  sort.addEventListener("input", paint);
  search.addEventListener("keydown", onKeyDown);
  list.addEventListener("keydown", onKeyDown);

  return {
    element,
    update(next) {
      state = { ...next, catalog: next.catalog ?? [], current: next.current ?? null };
      paint();
    },
  };
}
