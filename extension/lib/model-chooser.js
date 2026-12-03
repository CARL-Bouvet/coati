// The model choice, in the access block, on the Settings page and in the panel's model menu: its title and the line under it
// (« Pick a model. », why a model was preselected, or the model chosen), then, as the list needs
// them, a search, the sort, the models as radio rows in columns every row shares (name, maker,
// price for 100 questions; locally size, fit and thinking), « Show all N », the dearer models
// folded under one line, one line counting what is hidden and, for a service whose models can be
// checked by asking them, ending with when they were and « Check again », or the button for a first
// check (the list waits while a check runs).
// lib/model-choice.js decides what is listed and in which order; this file only draws it. No
// innerHTML.

import { t } from "./i18n-page.js";
import { createIcon } from "./icons.js";
import { pageLang } from "./labels.js";
import { formatUsd, priceLabel, visibleModels } from "./model-choice.js";
import { expensivePer100, OLLAMA } from "./setup-data.js";

// Arrow keys move the check through the list: the pick waits until they rest.
const ARROW_PICK_MS = 700;
const FIT_KEYS = { gpu: "model_verdict_gpu", shared: "model_verdict_shared", "too-big": "model_verdict_too_big" };
const CHECK_KEYS = { busy: "model_check_busy", limited: "model_check_limited" };
const CHECKED_AT = { dateStyle: "short", timeStyle: "short" };

/** « Checked today at 21:40 », or with its date another day. */
function checkedOn(at) {
  const date = new Date(at);
  if (date.toDateString() === new Date().toDateString()) return t("model_check_done_today", [date.toLocaleTimeString(pageLang(), { timeStyle: "short" })]);
  return t("model_check_done", [date.toLocaleString(pageLang(), CHECKED_AT)]);
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function button(className, text) {
  const node = el("button", className, text);
  node.type = "button";
  return node;
}

const upper1 = (text) => text.charAt(0).toLocaleUpperCase(pageLang()) + text.slice(1);
const counted = (key, n) => (n === 1 ? t(`${key}_one`) : t(`${key}_many`, [n.toLocaleString(pageLang())]));

/** A model's price, or locally its size, fit and thinking: each fact wraps whole, its « · » kept at the end of the line. */
function factsOf(model, priced) {
  if (model.cost !== "local") {
    if (!priced) return null;
    const { key, amount } = priceLabel(model);
    return el("span", "ax-price", upper1(t(key, amount === undefined ? undefined : [formatUsd(amount, pageLang())])));
  }
  const facts = [];
  if (model.sizeGb !== null) facts.push(t("model_list_size_gb", [model.sizeGb.toLocaleString(pageLang(), { maximumFractionDigits: 1 })]).replace(/ /g, "\u00a0"));
  if (FIT_KEYS[model.fit]) facts.push(t(FIT_KEYS[model.fit]));
  if (model.thinks) facts.push(t("model_thinks"));
  const node = el("span", "ax-price");
  facts.forEach((fact, i) => node.append(...(i ? [" "] : []), el("span", "ax-fact", i < facts.length - 1 ? `${fact} ·` : fact))); // i18n-allow: separator
  return node;
}

/**
 * @param {{ onPick: (id: string) => void, onRecheck?: () => void, prefix: string, compact?: boolean }} opts
 *   `onPick` gets the model the user checked (never the one already checked); `onRecheck` asks the
 *   models; `prefix` keeps this choice's ids unique in its page; `compact` (the panel's menu): no
 *   title, line under it or sort, the rest as it is
 * @returns {{ element: HTMLElement, update(state: { choice: object, loading?: boolean, local?: boolean,
 *   checking?: boolean, checkedAt?: number, checkable?: boolean, notice?: { key: string, action: string|null, href?: string } | null,
 *   selected?: string|null, reason?: string|null }): void }}  `choice` lib/model-choice.js
 *   onlineChoice() or localChoice(); `loading` its list is on its way; `local` Ollama's installed
 *   models; `checking` the service's models are being asked; `checkedAt` when they last were (ms);
 *   `checkable` they can be;
 *   `selected` the checked model; `reason` the locale key of why it was preselected. The search,
 *   the sort, « Show all » and the fold stay as the user left them.
 */
export function createModelChoice({ onPick, onRecheck, prefix, compact = false }) {
  let state = null;
  let query = "";
  let sort = "newest";
  let showAll = false;
  let foldOpen = false;
  let revealed = false;
  let arrowed = false;
  let timer = null;
  // « Check again » had the focus: it gets it back once the list returns.
  let refocus = false;

  const element = el("div", "ax-choice");
  const head = el("div", "ax-choice-head");
  const title = el("h4", "ax-choice-title", t("model_title"));
  title.id = `${prefix}-models-title`;
  const sentence = el("p", "ax-presel");
  sentence.setAttribute("aria-live", "polite");
  head.append(title, sentence);
  // Still the list's accessible name.
  head.hidden = compact;
  const status = el("p", "ax-state");
  status.setAttribute("role", "status");
  const spinner = el("span", "ax-spinner");
  spinner.setAttribute("aria-hidden", "true");
  const library = el("p", "ax-state");
  const libraryLink = el("a", "c-text-link ax-lib");
  libraryLink.href = OLLAMA.libraryUrl;
  libraryLink.target = "_blank";
  libraryLink.rel = "noopener noreferrer";
  libraryLink.append(el("span", null, `${t("model_library_link")} ${t("access_new_tab")}`), createIcon("external"));
  library.append(libraryLink);
  const notice = el("p", "ax-notice");

  const tools = el("div", "ax-tools");
  const searchLabel = el("label", "ax-search");
  const search = el("input", "c-field c-input ax-search-input");
  search.type = "search";
  search.id = `${prefix}-search`;
  search.autocomplete = "off";
  search.spellcheck = false;
  searchLabel.htmlFor = search.id;
  searchLabel.append(el("span", "ax-label", t("model_search")), search);
  const sortBox = el("div", "ax-sort");
  const sortLabel = el("span", "ax-label", t("model_sort_label"));
  sortLabel.id = `${prefix}-sort-label`;
  const segments = el("div", "c-segmented");
  segments.setAttribute("role", "group");
  segments.setAttribute("aria-labelledby", sortLabel.id);
  const sortButtons = ["newest", "cheapest"].map((name) => {
    // model_sort_newest, model_sort_cheapest
    const segment = button("c-segment", t(`model_sort_${name}`));
    segment.dataset.sort = name;
    segment.addEventListener("click", () => {
      sort = name;
      paint();
    });
    return segment;
  });
  segments.append(...sortButtons);
  sortBox.append(sortLabel, segments);
  tools.append(searchLabel, sortBox);

  const caption = el("p", "ax-caption", t("model_per_100"));
  caption.id = `${prefix}-per100`;
  const list = el("div", "ax-models");
  list.setAttribute("role", "radiogroup");
  list.setAttribute("aria-labelledby", title.id);
  const live = el("p", "ax-sr");
  live.setAttribute("aria-live", "polite");

  const foot = el("div", "ax-foot");
  const more = button("c-button ax-more");
  more.addEventListener("click", () => {
    showAll = !showAll;
    revealed = true;
    paint();
  });
  const fold = el("div", "ax-fold");
  const foldToggle = button("ax-fold-toggle");
  foldToggle.id = `${prefix}-fold-toggle`;
  const foldList = el("div", "ax-models");
  foldList.id = `${prefix}-fold-list`;
  foldList.setAttribute("role", "radiogroup");
  foldList.setAttribute("aria-labelledby", foldToggle.id);
  foldToggle.setAttribute("aria-controls", foldList.id);
  const foldLabel = el("span");
  const foldFact = el("span", "ax-fold-fact");
  const foldText = el("span", "ax-fold-text");
  foldText.append(foldLabel, foldFact);
  foldToggle.append(foldText, createIcon("chevron-down", "ax-end"));
  foldToggle.addEventListener("click", () => {
    foldOpen = !foldOpen;
    revealed = true;
    paint();
  });
  fold.append(foldToggle, foldList);
  const hiddenNote = el("p", "ax-hidden-note");
  const hiddenText = el("span");
  const checkedWhen = el("span");
  checkedWhen.dataset.modelCheck = "done";
  const again = button("c-link ax-again", "");
  again.addEventListener("click", () => {
    refocus = true;
    onRecheck?.();
  });
  foot.append(more, fold, hiddenNote);
  element.append(head, status, library, notice, tools, caption, list, live, foot);

  search.addEventListener("input", () => {
    query = search.value;
    showAll = false;
    paint();
  });
  // Enter on the search picks a lone match.
  search.addEventListener("keydown", (event) => {
    const radios = list.querySelectorAll(".ax-radio");
    if (event.key === "Enter" && query.trim() && radios.length === 1) radios[0].click();
  });
  element.addEventListener("keydown", (event) => {
    if (event.target.classList?.contains("ax-radio")) arrowed = event.key.startsWith("Arrow");
  });
  element.addEventListener("change", (event) => {
    const radio = event.target;
    if (!radio.classList?.contains("ax-radio") || !radio.checked) return;
    clearTimeout(timer);
    const pick = () => radio.value !== state?.selected && onPick(radio.value);
    if (arrowed) timer = setTimeout(pick, ARROW_PICK_MS);
    else pick();
    arrowed = false;
  });

  function rows(into, models, priced, makers) {
    into.replaceChildren(
      ...models.map((model) => {
        const radio = el("input", "ax-radio");
        radio.type = "radio";
        radio.name = `${prefix}-model`;
        radio.value = model.id;
        radio.checked = model.id === state.selected;
        const row = el("label", "c-row ax-model");
        row.dataset.cost = model.cost;
        if (model.fit) row.dataset.fit = model.fit;
        const name = el("span", "ax-model-name", model.name);
        if (makers && model.maker) name.append(" ", el("span", "ax-maker", model.maker));
        // model_check_busy, model_check_limited
        if (CHECK_KEYS[model.check]) {
          row.dataset.check = model.check;
          name.append(el("span", "ax-check-note", t(CHECK_KEYS[model.check])));
        }
        row.append(radio, name);
        const facts = factsOf(model, priced);
        if (facts) row.append(facts);
        return row;
      }),
    );
  }

  function paint() {
    if (!state) return;
    const { choice, loading = false, local = false, checking = false, checkedAt, checkable = false } = state;
    // While its models are asked, nothing of the service is pickable.
    const settled = !loading && !checking;
    const listed = settled && choice.models.length > 0;
    const view = visibleModels(choice, { query, sort, showAll, foldOpen, selected: state.selected, revealed });
    const checked = choice.models.find((m) => m.id === state.selected);
    sentence.textContent = state.reason ? t(state.reason) : checked ? t("model_chosen", [checked.name]) : t("model_pick_prompt");
    // Nothing to pick yet: the state line says why.
    sentence.hidden = !listed && !state.reason;
    status.hidden = listed;
    if (checking) {
      status.dataset.modelCheck = "running";
      status.replaceChildren(spinner, el("span", null, t("model_check_running")));
    } else {
      delete status.dataset.modelCheck;
      status.textContent = loading ? t("model_loading") : t(local ? "model_empty_local" : "model_empty_online");
    }
    library.hidden = listed || !settled || !local;
    notice.hidden = !state.notice || loading;
    if (state.notice) {
      notice.replaceChildren(el("span", null, t(state.notice.key)));
      if (state.notice.action && state.notice.href) {
        const action = el("a", "c-link ax-link", t(state.notice.action));
        action.href = state.notice.href;
        action.target = "_blank";
        action.rel = "noopener noreferrer";
        notice.append(" ", action);
      }
    }
    for (const node of [tools, caption, list, live]) node.hidden = !listed;
    // What is hidden and when the models were checked stay under an empty list.
    // model_hidden_needs_credit_*, model_hidden_no_plan_*, model_hidden_unavailable_*, model_hidden_not_chat_*
    const parts = settled ? choice.hidden.map(({ reason, count }) => counted(`model_hidden_${reason.replaceAll("-", "_")}`, count)) : [];
    hiddenText.textContent = parts.length ? `${t("model_hidden_label")}${pageLang()?.startsWith("zh") ? "" : " "}${parts.join(" · ")}` : ""; // i18n-allow: separator
    if (checkedAt) checkedWhen.textContent = checkedOn(checkedAt);
    again.textContent = t(checkedAt ? "model_check_again" : "model_check_first");
    // Never checked: the models are asked only when the user says so.
    const offer = settled && Boolean(checkedAt || checkable);
    const items = [...(parts.length ? [hiddenText] : []), ...(offer && checkedAt ? [checkedWhen] : []), ...(offer ? [again] : [])];
    // A separator ends the part before it, so a wrapped line never starts with one.
    items.slice(0, -1).forEach((node) => node.append(" ·")); // i18n-allow: separator
    hiddenNote.replaceChildren(...items);
    hiddenNote.hidden = items.length === 0;
    more.hidden = !listed || !view.more;
    fold.hidden = !listed || !view.fold;
    foot.hidden = more.hidden && fold.hidden && hiddenNote.hidden;
    if (refocus && offer) {
      refocus = false;
      if ([null, document.body].includes(document.activeElement)) again.focus({ preventScroll: true });
    }
    if (!listed) return;

    const sortable = view.sort && !compact;
    sortBox.hidden = !sortable;
    tools.hidden = !choice.search && !sortable;
    searchLabel.hidden = !choice.search;
    for (const segment of sortButtons) segment.setAttribute("aria-pressed", String(segment.dataset.sort === sort));
    caption.hidden = !choice.caption;
    if (choice.caption) list.setAttribute("aria-describedby", caption.id);
    else list.removeAttribute("aria-describedby");
    list.toggleAttribute("data-local", local);
    foldList.toggleAttribute("data-local", local);
    // A repaint keeps the keyboard on the same model.
    const focused = element.contains(document.activeElement) && document.activeElement.classList.contains("ax-radio") ? document.activeElement.value : null;
    const makers = new Set(choice.models.map((m) => m.maker).filter(Boolean)).size > 1;
    rows(list, view.rows, choice.labels, makers);
    if (view.matches === 0) list.append(el("p", "ax-empty", t("model_search_none", [query.trim()])));
    live.textContent = view.matches === null ? "" : counted("model_matches", view.matches);

    if (view.more) more.textContent = view.more.open ? t("model_show_fewer") : view.more.count === 1 ? t("model_show_all_one") : t("model_show_all_many", [String(view.more.count)]);
    if (view.fold) {
      foldLabel.textContent = t("model_expensive", [String(view.fold.count)]);
      foldFact.textContent = t("model_expensive_fact", [formatUsd(expensivePer100(), pageLang(), 2)]);
      foldToggle.setAttribute("aria-expanded", String(foldOpen));
      foldToggle.lastChild.replaceWith(createIcon(foldOpen ? "chevron-up" : "chevron-down", "ax-end"));
      foldList.hidden = !foldOpen;
      rows(foldList, view.fold.rows, choice.labels, makers);
    }
    if (focused) element.querySelector(`.ax-radio[value="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  }

  return {
    element,
    update(next) {
      state = { ...next, selected: next.selected ?? null };
      paint();
    },
  };
}
