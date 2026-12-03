// The way to a model, shared by the welcome page (step 2) and the Settings page: three families
// in one row (on this computer, free with an account, paid), the open family's panel under it
// with its services, and under an opened service, in a recessed well, how it is reached (Ollama's
// state, the key or the sign-in) then its model choice. The three panels share one grid cell, the
// closed ones inert, so switching family moves nothing below; nothing opens by default, a return
// visit opens the family of the service in use. Opening a row records nothing: only picking a
// model makes its service the one in use. A fresh install's only local model that fits is picked
// for the user, who is told why. The pieces: lib/model-choice.js (what is shown, as data),
// lib/model-chooser.js (the model choice), lib/key-input.js, lib/oauth-sign-in.js; every provider
// fact from lib/setup-data.js. No innerHTML.

import { t } from "./i18n-page.js";
import { createIcon } from "./icons.js";
import { pageLang } from "./labels.js";
import { createKeyInput } from "./key-input.js";
import { chatgptSignInNodes, createOauthSignIn } from "./oauth-sign-in.js";
import { groupModels, readHost, sameModel, shortModelName } from "./model-list.js";
import { accessFamilies, formatUsdRange, localChoice, onlineChoice, serviceRange, serviceState } from "./model-choice.js";
import { createModelChoice } from "./model-chooser.js";
import { OLLAMA, ONLINE_PROVIDERS, keyStoredFor, serviceText } from "./setup-data.js";
import { openProgramUpdate } from "./program-download.js";

// A failed check of a saved key or session, by settings.test `code` or provider.status `reason`.
const CHECK_STATE = {
  "auth-required": "invalid",
  "key-rejected": "invalid",
  "auth-expired": "expired",
  "session-expired": "expired",
  "quota-exceeded": "no-credit",
};

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function link(href, text, className = "c-text-link") {
  const a = el("a", className, text);
  a.href = href;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  return a;
}

function button(text, className) {
  const node = el("button", className, text);
  node.type = "button";
  return node;
}

/** A line of the connection zone: its state, ok or failed, then its actions. */
function fillLine(line, ok, text, ...actions) {
  const state = el("span", "ax-conn-state");
  state.append(createIcon(ok ? "check" : "alert", ok ? "ax-ok" : "ax-err"), el("span", null, text));
  line.replaceChildren(state, ...actions.filter(Boolean));
  line.hidden = false;
}

/** The local program holds a key for this service, active or not. */
function hasSavedKey(entry, settings) {
  if (!entry.baseUrl) return Boolean(settings?.available?.find((p) => p.id === entry.provider)?.configured);
  return Boolean(settings?.services?.some((svc) => svc.baseUrl === entry.baseUrl && svc.hasKey));
}

/** The key works when only the model is at fault: gone from the service, or needing credits
 * (the list stays, another model may be free). */
function keyWorks(result) {
  return Boolean(result?.ok) || result?.code === "model-missing" || result?.code === "quota-exceeded";
}

/** This service is the one the local program uses. */
function isActive(entry, settings) {
  return settings?.provider === entry.provider && (!entry.baseUrl || settings.baseUrl === entry.baseUrl);
}

/** The online service in use and set up (key saved, or ChatGPT, signed in or its session expired), else null. */
function activeService(settings) {
  const entry = ONLINE_PROVIDERS.find((s) => isActive(s, settings));
  if (!entry) return null;
  return entry.billing === "plan" || keyStoredFor(entry, settings) ? entry : null;
}

/** The service's models with their facts, else its bare ids, in the service's order. */
function catalogOf(source) {
  return source?.catalog?.length ? source.catalog : (source?.models ?? []).map((id) => ({ id }));
}

/**
 * @param {object} opts
 * @param {(payload: object) => void} opts.send   one client message to the local program
 * @param {() => string} opts.newId
 * @param {boolean} [opts.titled]  the block's own title (false: the page's heading already says it)
 * @param {() => void} [opts.onProgramUpdate]  an older program's « Update » (default: Settings' local program line, in a new tab)
 * @returns {{ element: HTMLElement, onStatus(connected: boolean, outdated?: boolean): void, onBrokerMessage(reply: object): void,
 *   openFamily(id: "local"|"free"|"paid"): void, openService(id: string): void, pickedForUser(model: string): boolean }}
 *   `pickedForUser`: the block chose that model itself (a fresh install's only one that fits)
 */
export function mountAccessBlock({ send, newId, titled = true, onProgramUpdate = openProgramUpdate }) {
  let connected = false;
  // The program answers but is older than this extension: ChatGPT's sign-in can only fail, and a
  // service's models may not come.
  let outdated = false;
  let settings = null;
  let modelsReply = null;
  // The open family; the user (or a deep link) chose it, else a return visit may open one.
  let family = null;
  let familyHeld = false;
  let autoOpened = false;
  // The open service and its nodes: { id, entry (null: Ollama), panel, conn, line, choice, listed
  // (its choice holds models), update (the way to update an older program), … }.
  let view = null;
  let keyInput = null;
  // The open service's last settings.test-result: its key or session state, models and account.
  let lastCheck = null;
  // { provider, model } picked for the user on a fresh install (lib/model-choice.js localChoice).
  let preselected = null;
  let signIns = [];
  let oauthPending = false;
  let planSignature = null;
  // Service id -> "invalid" | "expired" | "no-credit": what the last check of its saved key or session said.
  const checkState = new Map();
  const pending = new Map();
  const join = () => (pageLang()?.startsWith("zh") ? "" : " ");

  const element = el("section", "ax");
  const head = el("header", "ax-head");
  if (titled) {
    const title = el("h2", "ax-title", t("access_title"));
    title.id = "axb-title";
    element.setAttribute("aria-labelledby", title.id);
    head.append(title);
  }
  head.append(el("p", "ax-intro", t("access_intro")));
  const menu = el("nav", "ax-menu");
  menu.setAttribute("aria-label", t("access_menu"));
  const main = el("div", "ax-main");
  main.append(menu);
  element.append(head, main);

  const families = accessFamilies();
  const familyOf = (id) => families.find((f) => f.providers.includes(id)).id;
  const links = new Map();
  const panels = new Map();
  const rows = new Map();
  // access_family_{local,free,paid}_{name,short,what,needs}
  for (const f of families) {
    const a = el("a", "c-row ax-fam-link");
    a.href = `#access-${f.id}`;
    a.dataset.family = f.id;
    a.append(createIcon(f.id, "ax-fam-icon"), el("span", "ax-fam-link-name", t(`access_family_${f.id}_name`)), el("span", "ax-fam-link-short", t(`access_family_${f.id}_short`)));
    a.addEventListener("click", (event) => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      chooseFamily(f.id, { focus: true });
    });
    menu.append(a);
    links.set(f.id, a);
  }

  function request(payload, callback) {
    const id = newId();
    if (callback) pending.set(id, callback);
    send({ ...payload, id });
  }

  // --- Families and service rows ----------------------------------------------------

  function familyPanel(f) {
    const section = el("section", "ax-fam");
    section.id = `fam-${f.id}`;
    section.dataset.family = f.id;
    section.setAttribute("aria-labelledby", `fam-${f.id}-title`);
    const name = el("h3", "ax-fam-name");
    name.id = `fam-${f.id}-title`;
    name.tabIndex = -1;
    name.append(createIcon(f.id, "ax-fam-icon"), el("span", null, t(`access_family_${f.id}_name`)));
    const top = el("div", "ax-fam-head");
    top.append(name, el("p", "ax-fam-text", `${t(`access_family_${f.id}_what`)}${join()}${t(`access_family_${f.id}_needs`)}`));
    const list = el("ul", "ax-list");
    for (const id of f.providers) list.append(serviceRow(id));
    section.append(top, list);
    return section;
  }

  function serviceRow(id) {
    const entry = id === "ollama" ? null : ONLINE_PROVIDERS.find((s) => s.id === id);
    const item = el("li", "ax-item");
    item.dataset.provider = id;
    const row = button(null, "c-row ax-prov");
    const body = el("span", "ax-body");
    const meta = el("span", "ax-meta");
    const inUse = el("span", "ax-inuse");
    body.append(el("strong", "ax-name", entry ? entry.name : t("access_ollama_name")), meta, el("span", "ax-desc", entry ? serviceText(entry, "purpose") : t("access_ollama_desc")), inUse);
    row.append(body, createIcon("chevron-down", "ax-end"));
    row.addEventListener("click", () => {
      familyHeld = true;
      if (view?.id === id) closeService();
      else openService(id);
    });
    item.append(row);
    rows.set(id, { entry, item, row, meta, inUse });
    return item;
  }

  /** The models a service listed: the open row's check, or the program's while it is in use. */
  function listedModels(entry) {
    const source = view?.entry === entry && lastCheck?.catalog ? lastCheck : isActive(entry, settings) ? settings : null;
    return source?.catalog?.length ? onlineChoice(source.catalog, { plan: entry.billing === "plan" }).models : undefined;
  }

  /** The model in use on this service, by its displayed name; null when it is not in use. */
  function inUseName(id, entry) {
    if (!settings?.model) return null;
    if (!entry) return settings.provider === "ollama" ? shortModelName(settings.model) : null;
    if (activeService(settings) !== entry) return null;
    return listedModels(entry)?.find((m) => m.id === settings.model)?.name ?? shortModelName(settings.model);
  }

  function renderRow(id) {
    const { entry, row, meta, inUse } = rows.get(id);
    const open = view?.id === id;
    row.setAttribute("aria-expanded", String(open));
    if (open) row.setAttribute("aria-controls", `axb-panel-${id}`);
    else row.removeAttribute("aria-controls");
    row.lastChild.replaceWith(createIcon(open ? "chevron-up" : "chevron-down", "ax-end"));
    meta.replaceChildren(entry ? (serviceText(entry, "tag") ?? t("access_cost_credits")) : t("access_ollama_cost"));
    const range = entry ? serviceRange(entry, listedModels(entry)) : null;
    if (range) meta.append(" · ", el("span", "ax-range", range === "unknown" ? t("model_price_unknown") : t("access_range", [formatUsdRange(range, pageLang())]))); // i18n-allow: separator
    const model = open ? null : inUseName(id, entry);
    inUse.hidden = !model;
    if (model) inUse.replaceChildren(createIcon("check", "ax-inuse-icon"), el("span", null, t("access_in_use", [model])));
  }

  /** Opens a family: the others stay in the page, inert, so the area keeps its height. */
  function chooseFamily(id, { focus = false, held = true } = {}) {
    if (held) familyHeld = true;
    if (view && familyOf(view.id) !== id) closeService();
    family = id;
    if (panels.size === 0) for (const f of families) main.append(panels.set(f.id, familyPanel(f)).get(f.id));
    refresh();
    if (focus) panels.get(id).querySelector(".ax-fam-name").focus({ preventScroll: true });
  }

  function openService(id) {
    closeService();
    chooseFamily(familyOf(id));
    const { entry, item } = rows.get(id);
    const panel = el("div", "ax-panel");
    panel.id = `axb-panel-${id}`;
    const conn = el("div", "ax-conn");
    const line = el("div", "ax-conn-line");
    conn.append(line);
    view = { id, entry, panel, conn, line, choice: createModelChoice({ prefix: "axb", onPick: (model) => pick(entry, model), onRecheck: recheckModels }) };
    panel.append(conn, view.choice.element);
    item.append(panel);
    if (entry?.billing === "plan") {
      view.alert = el("p", "ax-conn-note ax-alert");
      view.alert.setAttribute("role", "status");
      view.action = el("div", "ax-conn-action");
      conn.append(view.alert, view.action);
    } else if (entry) mountKeyParts();
    checkSavedKey();
    refresh();
  }

  function closeService() {
    if (!view) return;
    const { id, panel } = view;
    view = null;
    keyInput = null;
    lastCheck = null;
    signIns = [];
    planSignature = null;
    panel.remove();
    renderRow(id);
  }

  /** Only a pick makes its service the one in use. */
  function pick(entry, model) {
    if (!entry) return request({ type: "settings.set", provider: "ollama", model });
    request({ type: "settings.set", provider: entry.provider, ...(entry.baseUrl ? { baseUrl: entry.baseUrl } : {}), model });
  }

  /** The model list is the next action: its first control takes the focus. */
  function focusChoice() {
    [...(view?.choice.element.querySelectorAll("input") ?? [])].find((node) => node.offsetParent)?.focus();
  }

  // --- Ollama: its state on this computer, then its installed models -----------------

  function hostLine(host) {
    const num = (value) => value.toLocaleString(pageLang());
    const text = host.unifiedMemory
      ? t("access_host_unified", [num(host.ramGb)])
      : host.vramGb === null
        ? t("access_host_ram", [num(host.ramGb)])
        : t("access_host_vram", [num(host.vramGb), num(host.ramGb)]);
    // A figure never ends a line apart from its unit.
    return text.replace(/(\d) /g, "$1\u00a0");
  }

  function renderOllama() {
    const grouped = modelsReply ? groupModels(modelsReply) : null;
    for (const node of view.conn.querySelectorAll(".ax-conn-note")) node.remove();
    view.line.hidden = !grouped;
    if (grouped?.ollamaUnreachable) {
      const retry = button(t("access_retry"), "c-button ax-action");
      retry.disabled = !connected;
      retry.addEventListener("click", () => {
        modelsReply = null;
        request({ type: "models.list" });
        refresh();
      });
      fillLine(view.line, false, t("access_ollama_unreachable"), retry, link(OLLAMA.downloadUrl, t("setup_local_download_ollama"), "c-text-link ax-link"));
      view.choice.element.hidden = true;
      return;
    }
    if (grouped) {
      fillLine(view.line, true, t("access_ollama_ok"));
      const host = readHost(modelsReply.host);
      if (host) view.conn.append(el("p", "ax-conn-note", hostLine(host)));
    }
    const current = { provider: settings?.provider ?? null, model: settings?.model ?? null };
    const choice = localChoice(grouped ? grouped.local.filter((entry) => entry.provider === "ollama") : [], { current });
    // A fresh install's only model that fits: picked once, and said why while it stays in use.
    if (choice.preselect && connected && preselected === null) {
      preselected = { provider: "ollama", model: choice.preselect.id };
      request({ type: "settings.set", ...preselected });
    }
    const said = preselected && current.provider === "ollama" && (!current.model || sameModel(current.model, preselected.model));
    view.choice.element.hidden = false;
    view.listed = Boolean(grouped) && choice.models.length > 0;
    view.choice.update({ choice, loading: !grouped, local: true, selected: said && !current.model ? preselected.model : choice.checked, reason: said ? "model_preselect_only_fit" : null });
  }

  // --- A key service: its key or sign-in, then its models -----------------------------

  /** The way to a key (« Get my key », or OpenRouter's sign-in with the key by hand folded), the
   * key field with the service's warnings, and its details. Built once per opening: the field
   * keeps what is typed while the program's replies come and go. */
  function mountKeyParts() {
    const { entry } = view;
    const keyPart = el("div", "ax-key");
    const paid = entry.family === "paid" && entry.billing === "credits";
    keyInput = createKeyInput({
      provider: entry.provider,
      send,
      newId,
      getBaseUrl: () => entry.baseUrl,
      limitsUrl: paid ? entry.limitsUrl : undefined,
      // OpenRouter: signing in again replaces a refused key, its keys page stays a text link.
      links: { keysUrl: entry.signIn ? undefined : entry.keysUrl, billingUrl: entry.billingUrl, name: entry.name },
      notes: [serviceText(entry, "note")].filter(Boolean),
      onVerified(result) {
        const { ok, code } = result;
        lastCheck = result;
        if (view) setCheck(view.entry, ok || code === "model-missing" ? null : CHECK_STATE[code]);
        refresh();
        // The key works and no model is chosen in this service yet: the models come next.
        if (keyWorks(lastCheck) && view && !(isActive(view.entry, settings) && settings.model)) focusChoice();
      },
    });
    keyInput.setConnected(connected);
    keyInput.update({ configured: hasSavedKey(entry, settings) });
    keyPart.append(keyInput.element);
    view.keyBox = el("div", "ax-key-box");
    if (!entry.signIn) {
      // A saved key needs no new one: its check names the remedy instead.
      view.getKey = link(entry.keysUrl, t("access_get_key"), "c-button c-button--primary");
      view.keyBox.append(view.getKey, keyPart);
    } else {
      keyPart.append(link(entry.keysUrl, t("access_get_key")));
      const signIn = signInFor(entry, { onFailed: () => view?.keyFold && (view.keyFold.open = true) });
      view.keyFold = el("details", "ax-details");
      view.keySummary = el("summary");
      view.keyFold.append(view.keySummary, keyPart);
      view.keyBox.append(signIn.element, view.keyFold);
    }
    view.conn.append(view.keyBox);
    const detail = serviceText(entry, "cost");
    if (detail) {
      const details = el("details", "ax-details");
      details.append(el("summary", null, t("access_details")), el("p", null, detail));
      view.conn.append(details);
    }
  }

  /** « Change key »: the key field (and OpenRouter's sign-in) come back. */
  function changeKeyButton(className) {
    const change = button(t("access_change_key"), className);
    change.addEventListener("click", () => {
      view.changing = true;
      if (view.keyFold) view.keyFold.open = true;
      refresh();
      view.keyBox.querySelector("input")?.focus();
    });
    return change;
  }

  function renderKeyService() {
    const { entry } = view;
    const saved = hasSavedKey(entry, settings);
    const active = isActive(entry, settings);
    const ready = serviceReady();
    // An expired key is a refused one: only ChatGPT's session expires.
    const problem = checkState.get(entry.id) === "expired" ? "invalid" : checkState.get(entry.id);
    const state = serviceState(entry, { problem, loading: saved && !lastCheck && !active });
    if (state.error) fillLine(view.line, false, t(state.error.key), view.changing ? null : changeKeyButton("c-button ax-action"));
    else if (saved && ready) fillLine(view.line, true, t("access_key_ok"), view.changing ? null : changeKeyButton("c-link ax-link"));
    else view.line.hidden = true;
    view.keyBox.hidden = saved && !view.changing;
    if (view.getKey) view.getKey.hidden = saved;
    if (view.keySummary) view.keySummary.textContent = t(saved ? "access_change_key" : "setup_online_have_key");
    view.choice.element.hidden = !ready && state.status !== "loading";
    if (view.choice.element.hidden) return;
    const source = lastCheck?.catalog ? lastCheck : active ? settings : null;
    const choice = onlineChoice(catalogOf(source), {
      account: lastCheck?.account ?? (active ? settings.account : undefined),
      catalogHidden: source?.catalogHidden,
      current: active ? settings.model : null,
    });
    view.listed = ready && !lastCheck?.checking && choice.models.length > 0;
    view.choice.update({
      choice,
      loading: !ready,
      checking: Boolean(lastCheck?.checking),
      checkedAt: source?.modelsCheckedAt,
      checkable: source?.modelsCheckable,
      notice: state.notice && { ...state.notice, href: entry.billingUrl },
      selected: choice.checked,
    });
  }

  /** The user asks the service's models (first check or « Check again »); the list waits for the answer. */
  function recheckModels() {
    if (!connected || !keyInput) return;
    if (lastCheck) lastCheck = { ...lastCheck, checking: true };
    keyInput.verify();
    refresh();
  }

  function signInFor(entry, opts = {}) {
    const signIn = createOauthSignIn({
      service: entry,
      send,
      newId,
      t,
      isConnected: () => connected,
      onStarted: () => {
        oauthPending = true;
        if (view) view.signedInHere = true;
      },
      ...opts,
    });
    signIns.push(signIn);
    return signIn;
  }

  /** A key already saved: its real state now (refused, expired, no credit), with the page to fix it. */
  function checkSavedKey() {
    if (view?.entry?.billing === "plan") return checkPlan();
    if (!view?.entry || !keyInput) return;
    keyInput.update({ configured: hasSavedKey(view.entry, settings) });
    if (hasSavedKey(view.entry, settings)) keyInput.verify({ recheck: false });
  }

  /** `state` from a check: null = it works, undefined = says nothing about the key or session. */
  function setCheck(entry, state) {
    if (state === undefined) return;
    if (state) checkState.set(entry.id, state);
    else checkState.delete(entry.id);
  }

  // --- ChatGPT: its sign-in and plan, then its models ---------------------------------

  /** ChatGPT's free check, in use or not: its sign-in state and models (`lastCheck` while its row
   * is open), and whether the session expired or the plan's limit is reached. */
  function checkPlan() {
    if (!connected) return;
    const entry = ONLINE_PROVIDERS.find((s) => s.billing === "plan");
    if (view?.entry === entry) view.planPending = true;
    request({ type: "settings.test", provider: "chatgpt" }, (result) => {
      const open = view?.entry === entry;
      if (open) view.planPending = false;
      if (result?.type !== "settings.test-result") return open && refresh();
      // Not signed in or plan not allowed: the sign-in block already says so.
      setCheck(entry, result.ok ? null : result.code === "auth-required" ? undefined : CHECK_STATE[result.code]);
      if (!open) return refresh();
      lastCheck = result;
      // The check « Use ChatGPT » asked for: its models when the session works, else the sign-in
      // and why. Back from a sign-in started in this row: its models at once. A later check that
      // finds it working again offers « Use ChatGPT » again.
      const works = Boolean(result.account?.signedIn) && !["auth-expired", "auth-required"].includes(result.code);
      const asked = view.planUse === "checking";
      if (asked || (view.signedInHere && works)) view.planUse = works;
      else if (view.planUse === false && works) view.planUse = undefined;
      const account = planAccount();
      view.alert.textContent = (asked && !works) || (!result.ok && account?.signedIn && account.planUsage && !CHECK_STATE[result.code]) ? (result.message ?? "") : "";
      refresh();
      if (view?.planUse === true && works) focusChoice();
    });
  }

  /** An older program: the way to update it (onProgramUpdate), one per open service. */
  function programUpdateLine() {
    if (view.update) return view.update;
    view.update = el("p", "ax-conn-note ax-update", t("program_outdated"));
    const update = el("a", "c-text-link", t("program_update"));
    update.href = "#";
    update.addEventListener("click", (event) => {
      event.preventDefault();
      onProgramUpdate();
    });
    view.update.append(" ", update);
    return view.update;
  }

  /** An older program: every open service says so, ChatGPT's in place of its sign-in, the others
   * at the end of how they are reached, above their models; a choice the program left empty gives
   * way to it. */
  function renderOutdated() {
    if (!outdated) return view.update?.remove();
    if (!view.action?.contains(view.update)) view.conn.append(programUpdateLine());
    if (!view.listed) view.choice.element.hidden = true;
  }

  /** ChatGPT's sign-in state: the program's while it is the service in use, else its open row's last check. */
  function planAccount() {
    const entry = ONLINE_PROVIDERS.find((s) => s.billing === "plan");
    if (isActive(entry, settings)) return settings.account;
    return view?.entry === entry ? lastCheck?.account : undefined;
  }

  /** Signed in, another service in use: its models without a new sign-in, once a check says the
   * session still works (only a model pick selects ChatGPT). */
  function usePlanButton() {
    const use = button(t("access_use_service", [view.entry.name]), "c-button c-button--primary ax-use");
    use.disabled = !connected;
    use.addEventListener("click", () => {
      view.planUse = "checking";
      view.alert.textContent = "";
      checkPlan();
      refresh();
    });
    return use;
  }

  /** ChatGPT: sign in, allow the plan, or « Use ChatGPT » (signed in, another service in use); signed
   * in and usable: the account line and its sign-out, the one-time line, the usage link. */
  function renderPlan() {
    const active = isActive(view.entry, settings);
    const expired = checkState.get(view.entry.id) === "expired";
    // Not the service in use: its state comes with the check, still on its way (the first one, or
    // the one « Use ChatGPT » asked for).
    if (!active && view.planPending && (!lastCheck || view.planUse === "checking")) {
      planSignature = null;
      view.line.hidden = true;
      return view.action.replaceChildren(el("p", "ax-conn-note", t("setup_checking")));
    }
    // view.planUse: undefined, "checking", true (the session works: the models), false (it does
    // not: signing in again).
    const account = view.planUse === false || expired ? { ...planAccount(), signedIn: false } : planAccount();
    const offer = !active && account?.signedIn && account.planUsage && view.planUse !== true;
    const signature = [account?.signedIn, account?.planUsage, account?.welcomed, account?.revokeUnconfirmed, outdated, offer, expired, connected].map(Boolean).join("|");
    if (signature === planSignature) return;
    // Signed in again (or out) while in use: the last check no longer holds. Elsewhere the check
    // brought the change.
    const changed = planSignature !== null && active;
    planSignature = signature;
    if (changed) {
      view.alert.textContent = "";
      if (account?.signedIn) checkPlan();
    }
    signIns = [];
    const onOutdated = () => {
      outdated = true;
      refresh();
    };
    const nodes =
      outdated && !(account?.signedIn && account.planUsage)
        ? [programUpdateLine()]
        : offer
          ? [usePlanButton()]
          : chatgptSignInNodes(account, (opts) => signInFor(view.entry, { ...opts, onOutdated }), t);
    if (expired) fillLine(view.line, false, t(serviceState(view.entry, { problem: "expired" }).error.key));
    else view.line.hidden = true;
    if (nodes.length === 0) {
      const signOut = button(t("access_sign_out"), "c-link ax-link");
      signOut.disabled = !connected;
      signOut.addEventListener("click", () => {
        signOut.disabled = true;
        request({ type: "settings.set", clearKey: "chatgpt" }, () => checkPlan());
      });
      fillLine(view.line, true, t("access_chatgpt_signed_in"), signOut);
      if (!account.welcomed) {
        const line = el("p", "ax-conn-note", t("setup_chatgpt_welcome"));
        const gotIt = button(t("setup_chatgpt_got_it"), "c-button c-button--small");
        gotIt.disabled = !connected;
        gotIt.addEventListener("click", () => {
          gotIt.disabled = true;
          request({ type: "settings.set", welcomed: true });
        });
        line.append(" ", gotIt);
        nodes.push(line);
      }
      const usage = el("p", "ax-conn-note");
      usage.append(link(view.entry.billingUrl, serviceText(view.entry, "billingLink")));
      nodes.push(usage);
    }
    view.action.replaceChildren(...nodes);
  }

  function renderPlanChoice() {
    const active = isActive(view.entry, settings);
    view.choice.element.hidden = !serviceReady();
    if (view.choice.element.hidden) return;
    const source = lastCheck?.catalog ? lastCheck : active ? settings : null;
    const choice = onlineChoice(catalogOf(source), { plan: true, current: active ? settings.model : null });
    view.listed = choice.models.length > 0;
    view.choice.update({ choice, notice: serviceState(view.entry, { problem: checkState.get(view.entry.id) }).notice, selected: choice.checked });
  }

  /** The open service works: its key is saved and its check passed (the service in use stays
   * ready while its check runs), or ChatGPT is signed in with its plan allowed, in use or once
   * « Use ChatGPT » found the session working. */
  function serviceReady() {
    if (!view?.entry || !settings) return false;
    const account = planAccount();
    if (view.entry.billing === "plan") return Boolean(account?.signedIn && account.planUsage) && (isActive(view.entry, settings) || view.planUse === true);
    if (!hasSavedKey(view.entry, settings)) return false;
    return lastCheck ? keyWorks(lastCheck) : isActive(view.entry, settings);
  }

  function refresh() {
    if (family) element.dataset.open = family;
    else delete element.dataset.open;
    for (const [id, a] of links) a.setAttribute("aria-current", String(id === family));
    for (const [id, panel] of panels) panel.inert = id !== family;
    for (const id of rows.keys()) renderRow(id);
    if (!view) return;
    view.listed = false;
    if (!view.entry) renderOllama();
    else if (view.entry.billing !== "plan") renderKeyService();
    else {
      renderPlan();
      renderPlanChoice();
    }
    renderOutdated();
  }

  function applySettings(next) {
    settings = next;
    // Back from OpenRouter's sign-in: the program stored the key, check it. ChatGPT's session is
    // not in `settings` while another service is in use: any change may be its sign-in, check it.
    if (view?.entry?.billing === "plan") {
      oauthPending = false;
      if (!isActive(view.entry, next)) checkPlan();
    } else if (oauthPending && keyInput && hasSavedKey(view.entry, next)) {
      oauthPending = false;
      keyInput.verify();
    }
    keyInput?.update({ configured: view?.entry ? hasSavedKey(view.entry, next) : false });
    if (autoOpened) return;
    autoOpened = true;
    // A return visit: the family of the service set up opens, its row closed.
    if (familyHeld || !next.model) return;
    const entry = next.provider === "ollama" ? null : activeService(next);
    if (next.provider === "ollama" || entry) chooseFamily(entry ? familyOf(entry.id) : "local", { held: false });
  }

  // A deep link to a family (the menu's addresses).
  const asked = /^#access-(local|free|paid)$/.exec(globalThis.location?.hash ?? "");
  if (asked) chooseFamily(asked[1]);
  refresh();

  return {
    element,
    onStatus(next, old = false) {
      const was = connected;
      const wasOutdated = outdated;
      connected = next;
      outdated = next && old;
      for (const signIn of signIns) signIn.button.disabled = !connected;
      keyInput?.setConnected(connected);
      if (connected && !was) request({ type: "models.list" });
      if (connected !== was || outdated !== wasOutdated) refresh();
    },
    onBrokerMessage(reply) {
      if (!reply) return;
      keyInput?.handleBrokerMessage(reply);
      for (const signIn of signIns) signIn.handleBrokerMessage(reply);
      if (reply.type === "settings") applySettings(reply);
      if (reply.type === "models") modelsReply = reply;
      // Any page's status probe of an online service in use: its key or session state. A service
      // probed without a key refuses the call: that says nothing about a key the user never gave.
      if (reply.type === "provider.status-result" && reply.provider !== "ollama") {
        const baseUrl = reply.baseUrl ?? settings?.baseUrl;
        const entry = ONLINE_PROVIDERS.find((s) => s.provider === reply.provider && (!s.baseUrl || s.baseUrl === baseUrl));
        if (entry && (entry.billing === "plan" || hasSavedKey(entry, settings))) setCheck(entry, reply.state === "ok" ? null : CHECK_STATE[reply.reason]);
      }
      // The open service's model check ended, asked here or from another page: its models.
      const checked = reply.type === "models.checked" && lastCheck && view?.entry?.baseUrl === reply.baseUrl;
      if (checked) {
        lastCheck = { ...lastCheck, catalog: reply.catalog, catalogHidden: reply.catalogHidden, modelsCheckedAt: reply.modelsCheckedAt, modelsCheckable: reply.modelsCheckable, checking: false };
      }
      const callback = reply.id && pending.get(reply.id);
      if (callback) {
        pending.delete(reply.id);
        callback(reply);
      }
      if (["settings", "models", "provider.status-result", "models.checked"].includes(reply.type)) refresh();
      // The models arrive after the key check: the first one takes the focus as it would have then,
      // unless the user is already elsewhere on the page.
      const free = [null, document.body].includes(document.activeElement) || view?.panel.contains(document.activeElement);
      if (checked && free && keyWorks(lastCheck) && !(isActive(view.entry, settings) && settings.model)) focusChoice();
    },
    openFamily(id) {
      chooseFamily(id);
    },
    /** A deep link: that service's row opens, in view, its saved key checked as on any opening. */
    openService(id) {
      if (!rows.has(id)) return;
      familyHeld = true;
      openService(id);
      rows.get(id).item.scrollIntoView?.({ block: "start" });
    },
    pickedForUser: (model) => sameModel(model, preselected?.model),
  };
}
