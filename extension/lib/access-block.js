// The way to a model, shared by the welcome page (step 2) and the settings page. Two sides
// as pills: "On this computer" (install Ollama, get a model with it, check, then its models)
// and "Online" (ChatGPT, then the key services, one flat list, each tagged with what it
// costs). Opening a service shows only its block: sign-in or "Get my key", the key field and its
// free check (a key already saved, a ChatGPT session, is checked on display), then the models;
// only picking a model makes the service the active one in the local program. Locally, a fresh
// install's only model that fits is picked for the user, who is told why. The pieces:
// lib/key-input.js, lib/oauth-sign-in.js, lib/model-list.js (local rows), lib/model-chooser.js
// (online models), lib/model-choice.js (what is listed); every provider fact from lib/setup-data.js. No innerHTML.

import { t } from "./i18n-page.js";
import { providerLabel } from "./labels.js";
import { createKeyInput } from "./key-input.js";
import { chatgptSignInNodes, createOauthSignIn } from "./oauth-sign-in.js";
import { groupModels, moduleLabelsFrom, readHost, renderModelList, sameModel } from "./model-list.js";
import { arrangeLocal } from "./model-choice.js";
import { createModelChooser, hiddenLine } from "./model-chooser.js";
import { OLLAMA, ONLINE_PROVIDERS, keyStoredFor, serviceText } from "./setup-data.js";
import { openWelcome } from "./welcome-tab.js";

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

function costTag(text) {
  return el("span", "access-cost", text);
}

/** A service's cost tag: free within limits, a plan (its own tag first), or credits. */
function costLabel(entry) {
  if (entry.family === "free-limited") return t("access_cost_limited");
  return entry.billing === "plan" ? (serviceText(entry, "tag") ?? t("access_cost_plan")) : t("access_cost_paid");
}

/**
 * @param {object} opts
 * @param {(payload: object) => void} opts.send   one client message to the local program
 * @param {() => string} opts.newId
 * @param {() => void} [opts.onModelSlot]  given: the page places its own model chooser in
 *   modelSlot() while the open service is the one in use (settings page); otherwise the block
 *   shows its own list there
 * @param {{ local?: Node[], online?: Node[] }} [opts.extras]  the page's own blocks, under each side
 * @returns {{ element: HTMLElement, onStatus(connected: boolean, outdated?: boolean): void, onBrokerMessage(reply: object): void,
 *   showSide(side: "local"|"online"): void, modelSlot(): HTMLElement|null, pickedForUser(model: string): boolean }}
 *   `pickedForUser`: the block chose that model itself (a fresh install's only one that fits)
 */
export function mountAccessBlock({ send, newId, onModelSlot, extras = {} }) {
  let connected = false;
  // The program answers but is older than this extension: ChatGPT's sign-in can only fail.
  let outdated = false;
  let settings = null;
  let modelsReply = null;
  // The user (or a deep link) chose the side; until then the first replies may move it.
  let sideHeld = false;
  let autoOpened = false;
  // The open online service and its nodes: { entry, action, slot, done, keyFold, keySummary,
  // chooser, planPending }.
  let view = null;
  let keyInput = null;
  // The open service's last settings.test-result: its key or session state, models and account.
  let lastCheck = null;
  // { provider, model } picked for the user on a fresh install (lib/model-choice.js arrangeLocal).
  let preselected = null;
  let signIns = [];
  let oauthPending = false;
  let planSignature = null;
  // Service id -> "invalid" | "expired" | "no-credit": what the last check of its saved key or session said.
  const checkState = new Map();
  // "Use Ollama and check" answered: an empty list now says so.
  let ollamaChecked = false;
  const pending = new Map();
  const toggles = new Set();

  const element = el("div", "access");
  const pills = el("div", "c-segmented");
  pills.setAttribute("role", "group");
  pills.setAttribute("aria-label", t("options_model_title"));
  const pillOf = {};
  const paneOf = {};
  for (const [name, label] of [["local", "model_list_local"], ["online", "model_list_online"]]) {
    const pill = button(t(label), "c-segment");
    pill.dataset.side = name;
    pill.setAttribute("aria-pressed", "false");
    pill.addEventListener("click", () => chooseSide(name, true));
    pills.append(pill);
    pillOf[name] = pill;
    paneOf[name] = el("div", "access-pane");
    paneOf[name].dataset.side = name;
  }
  element.append(pills, paneOf.local, paneOf.online);

  function request(payload, callback) {
    const id = newId();
    if (callback) pending.set(id, callback);
    send({ ...payload, id });
  }

  // --- On this computer: Ollama -------------------------------------------------

  const steps = el("ol", "access-steps");
  const install = el("li");
  install.append(link(OLLAMA.downloadUrl, t("setup_local_download_ollama"), "c-button c-button--primary"), costTag(t("access_cost_free")));
  const getModel = el("li");
  const hostLine = el("span", "access-host");
  getModel.append(t("setup_local_model_title"), " ", link(OLLAMA.libraryUrl, t("setup_local_find_ollama")), hostLine);
  steps.append(install, getModel);
  const checkRow = el("div", "access-row");
  const ollamaCheck = button(t("setup_local_running_check"), "c-button");
  ollamaCheck.addEventListener("click", checkOllama);
  toggles.add(ollamaCheck);
  const localStatus = el("p", "c-note");
  localStatus.setAttribute("role", "status");
  checkRow.append(ollamaCheck, localStatus);
  const localModels = el("div", "access-models");
  const localNotes = el("div", "access-notes");
  paneOf.local.append(steps, checkRow, localModels, localNotes, ...(extras.local ?? []));

  // The check never writes a model: choosing is done in the list, once Ollama answers.
  function checkOllama() {
    if (!connected) return;
    localStatus.textContent = t("setup_checking");
    const probe = () => request({ type: "provider.status" }, applyOllamaStatus);
    if (settings?.provider !== "ollama") request({ type: "settings.set", provider: "ollama" }, probe);
    else probe();
  }

  function applyOllamaStatus(result) {
    if (result?.type !== "provider.status-result" || result.provider !== "ollama" || result.state === "unknown") {
      localStatus.textContent = t("setup_check_unknown");
    } else if (result.reason === "ollama-unreachable") {
      localStatus.textContent = t("welcome_access_local_unreachable");
    } else {
      ollamaChecked = true;
      localStatus.textContent = t("setup_local_running_ok");
      request({ type: "models.list" });
    }
  }

  /** The installed models that can run here; a model too big for this computer is only counted. */
  function renderLocal() {
    const current = { provider: settings?.provider ?? null, model: settings?.model ?? null };
    const installed = modelsReply ? groupModels(modelsReply).local : [];
    const arranged = arrangeLocal(installed, { current });
    // Nothing that runs here: the way to get a model stays.
    steps.hidden = arranged.models.length > 0;
    localModels.replaceChildren();
    localNotes.replaceChildren(...arranged.hidden.map(hiddenLine));
    if (installed.length === 0) {
      if (ollamaChecked && modelsReply) {
        localStatus.textContent = t("welcome_access_local_none");
        localStatus.append(" ", link(OLLAMA.libraryUrl, t("setup_local_find_ollama")));
      }
      return;
    }
    if (arranged.models.length > 0) {
      renderModelList(localModels, { ...modelsReply, current, entries: arranged.models }, {
        t,
        providerLabel,
        moduleLabels: moduleLabelsFrom(settings),
        baseUrl: settings?.baseUrl,
        mode: "list",
        localOnly: true,
        idPrefix: "accessModels",
        onPick: (entry) => !entry.current && request({ type: "settings.set", provider: entry.provider, model: entry.model }),
      });
    }
    // A fresh install whose only model that fits: picked once, and said why while it stays in use.
    const lone = arranged.preselect && arranged.models.find((entry) => entry.model === arranged.preselect.model);
    if (lone && connected && preselected === null) {
      preselected = { provider: lone.provider, model: lone.model };
      request({ type: "settings.set", ...preselected });
    }
    if (preselected?.provider === current.provider && (!current.model || sameModel(current.model, preselected.model))) {
      localNotes.prepend(el("p", "c-note", t("model_preselect_only_fit")));
    }
  }

  function renderHost() {
    const host = readHost(modelsReply?.host);
    if (!host) return;
    const num = (value) => value.toLocaleString(document.documentElement.lang || undefined);
    hostLine.textContent = host.unifiedMemory
      ? t("setup_local_host_unified", [num(host.ramGb)])
      : host.vramGb === null
        ? t("setup_local_host_ram", [num(host.ramGb)])
        : t("setup_local_host_vram", [num(host.ramGb), num(host.vramGb)]);
  }

  // --- Online: one flat list, one service open ------------------------------------

  const list = el("ul", "access-services");
  list.setAttribute("aria-label", t("setup_online_service_title"));
  const rows = new Map();
  for (const entry of ONLINE_PROVIDERS) {
    const li = el("li", "access-service");
    li.dataset.service = entry.id;
    const head = button(null, "c-row access-service-head");
    head.setAttribute("aria-expanded", "false");
    const body = el("div", "access-service-body");
    body.id = `access-${entry.id}`;
    body.hidden = true;
    head.setAttribute("aria-controls", body.id);
    const state = el("span", "access-service-state");
    const title = el("span", "access-service-title");
    title.append(el("span", "access-service-name", serviceText(entry, "rowLabel") ?? entry.name), costTag(costLabel(entry)));
    head.append(title, state, el("span", "access-service-desc", serviceText(entry, "purpose")));
    head.addEventListener("click", () => {
      sideHeld = true;
      if (view?.entry === entry) closeService();
      else openService(entry);
    });
    li.append(head, body);
    list.append(li);
    rows.set(entry.id, { head, body, state });
  }
  paneOf.online.append(list, ...(extras.online ?? []));

  function openService(entry) {
    closeService();
    const row = rows.get(entry.id);
    row.head.setAttribute("aria-expanded", "true");
    row.body.hidden = false;
    view = { entry, action: el("div", "access-action"), slot: el("div", "access-models"), done: el("p", "c-note access-done", t("setup_online_ready")) };
    view.done.setAttribute("role", "status");
    // What the service costs comes first, before any sign-in or key.
    const detail = serviceText(entry, "cost");
    if (detail) row.body.append(el("p", "c-note", detail));
    row.body.append(view.action, view.slot, view.done);
    if (entry.billing === "plan") {
      view.alert = el("p", "c-note access-alert");
      view.alert.setAttribute("role", "status");
      view.action.before(view.alert);
    } else renderKeyService();
    checkSavedKey();
    refresh();
  }

  function closeService() {
    if (!view) return;
    const row = rows.get(view.entry.id);
    row.head.setAttribute("aria-expanded", "false");
    row.body.hidden = true;
    view = null;
    keyInput = null;
    lastCheck = null;
    signIns = [];
    planSignature = null;
    // The page takes its model chooser back before the body is emptied.
    onModelSlot?.();
    row.body.replaceChildren();
  }

  /** One main action first: "Get my key" (OpenRouter: its sign-in, the key by hand folded), then
   * the key field, the service's warning among its notes. A saved key that fails: the remedy. */
  function renderKeyService() {
    const { entry, action } = view;
    const saved = hasSavedKey(entry, settings);
    const keyPart = el("div", "access-key");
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
        if (!ok && code !== "model-missing" && view?.keyFold) view.keyFold.open = true;
        refresh();
        // The key works and no model is chosen in this service yet: the models come next.
        if (keyWorks(lastCheck) && !(view && isActive(view.entry, settings) && settings.model)) {
          [...(view?.slot.querySelectorAll("input, select") ?? [])].find((node) => node.offsetParent)?.focus();
        }
      },
    });
    keyInput.setConnected(connected);
    keyInput.update({ configured: saved });
    keyPart.append(keyInput.element);
    if (!entry.signIn) {
      // A saved key needs no new one: its check names the remedy instead.
      view.getKey = link(entry.keysUrl, t("access_get_key"), "c-button c-button--primary");
      view.getKey.hidden = saved;
      return action.append(view.getKey, keyPart);
    }
    keyPart.append(link(entry.keysUrl, t("access_get_key")));
    const signIn = signInFor(entry, { onFailed: () => view?.keyFold && (view.keyFold.open = true) });
    // Folded while the key works; a refused key or a failed sign-in opens it.
    view.keyFold = el("details", "access-fold");
    view.keySummary = el("summary");
    view.keyFold.append(view.keySummary, keyPart);
    action.append(signIn.element, view.keyFold);
  }

  function signInFor(entry, opts = {}) {
    const signIn = createOauthSignIn({ service: entry, send, newId, t, isConnected: () => connected, onStarted: () => (oauthPending = true), ...opts });
    signIns.push(signIn);
    return signIn;
  }

  /** A key already saved: its real state now (refused, expired, no credit), with the page to fix it. */
  function checkSavedKey() {
    if (view?.entry.billing === "plan") return checkPlan();
    if (!view || !keyInput) return;
    keyInput.update({ configured: hasSavedKey(view.entry, settings) });
    if (hasSavedKey(view.entry, settings)) keyInput.verify();
  }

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
      if (!open) return renderHeads();
      lastCheck = result;
      // The check « Use ChatGPT » asked for: its models when the session works, else the sign-in
      // and why. A later check that finds it working again offers « Use ChatGPT » again.
      const works = Boolean(result.account?.signedIn) && !["auth-expired", "auth-required"].includes(result.code);
      const asked = view.planUse === "checking";
      if (asked) view.planUse = works;
      else if (view.planUse === false && works) view.planUse = undefined;
      const account = planAccount();
      const state = checkState.get(entry.id);
      view.alert.textContent =
        asked && !works
          ? (result.message ?? "")
          : state === "expired"
            ? t("access_chatgpt_expired")
            : state === "no-credit"
              ? t("access_chatgpt_limit")
              : !result.ok && account?.signedIn && account.planUsage
                ? (result.message ?? "")
                : "";
      refresh();
      if (asked && works) view?.slot.querySelector("input")?.focus();
    });
  }

  /** `state` from a check: null = it works, undefined = says nothing about the key or session. */
  function setCheck(entry, state) {
    if (state === undefined) return;
    if (state) checkState.set(entry.id, state);
    else checkState.delete(entry.id);
  }

  /** A program too old to sign in to ChatGPT: the way to update it, the welcome tab's first step. */
  function programUpdateLine() {
    const line = el("p", "c-note", t("program_outdated"));
    const update = el("a", "c-text-link", t("program_update"));
    update.href = "#";
    update.addEventListener("click", (event) => {
      event.preventDefault();
      openWelcome("program");
    });
    line.append(" ", update);
    return line;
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
    const use = button(t("access_use_service", [view.entry.name]), "c-button c-button--primary access-use");
    use.disabled = !connected;
    use.addEventListener("click", () => {
      view.planUse = "checking";
      view.alert.textContent = "";
      checkPlan();
      refresh();
    });
    return use;
  }

  /** ChatGPT: sign in, allow the plan, or « Use ChatGPT » (signed in, another service in use);
   * then the one-time line, the usage link. */
  function renderPlan() {
    const active = isActive(view.entry, settings);
    // Not the service in use: its state comes with the check, still on its way (the first one, or
    // the one « Use ChatGPT » asked for).
    if (!active && view.planPending && (!lastCheck || view.planUse === "checking")) {
      planSignature = null;
      return view.action.replaceChildren(el("p", "c-note", t("setup_checking")));
    }
    // view.planUse: undefined, "checking", true (the session works: the models), false (it does
    // not: signing in again).
    const account = view.planUse === false ? { ...planAccount(), signedIn: false } : planAccount();
    const offer = !active && account?.signedIn && account.planUsage && view.planUse !== true;
    const signature = [account?.signedIn, account?.planUsage, account?.welcomed, account?.revokeUnconfirmed, outdated, offer].map(Boolean).join("|");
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
    if (nodes.length === 0) {
      if (!account.welcomed) {
        const line = el("p", "c-note", t("setup_chatgpt_welcome"));
        const gotIt = button(t("setup_chatgpt_got_it"), "c-button c-button--small");
        gotIt.disabled = !connected;
        gotIt.addEventListener("click", () => {
          gotIt.disabled = true;
          request({ type: "settings.set", welcomed: true });
        });
        line.append(" ", gotIt);
        nodes.push(line);
      }
      const usage = el("p", "c-note");
      usage.append(link(view.entry.billingUrl, serviceText(view.entry, "billingLink")));
      nodes.push(usage);
    }
    view.action.replaceChildren(...nodes);
  }

  /** The open service works: its key is saved and its check passed (the service in use stays
   * ready while its check runs), or ChatGPT is signed in with its plan allowed, in use or once
   * « Use ChatGPT » found the session working. */
  function serviceReady() {
    if (!view || !settings) return false;
    const account = planAccount();
    if (view.entry.billing === "plan") return Boolean(account?.signedIn && account.planUsage) && (isActive(view.entry, settings) || view.planUse === true);
    if (!hasSavedKey(view.entry, settings)) return false;
    return lastCheck ? keyWorks(lastCheck) : isActive(view.entry, settings);
  }

  /** The open service's own chooser: the models and account its check found, or the local
   * program's while it is the service in use; picking a model makes it the service in use. */
  function renderOnlineModels(ready) {
    const active = isActive(view.entry, settings);
    const source = lastCheck?.catalog ? lastCheck : active ? settings : null;
    const catalog = catalogOf(source);
    if (!ready || catalog.length === 0) return view.slot.replaceChildren();
    view.chooser ??= createModelChooser({
      onPick(model) {
        const { provider, baseUrl } = view.entry;
        request({ type: "settings.set", provider, ...(baseUrl ? { baseUrl } : {}), model });
      },
    });
    view.chooser.update({
      catalog,
      catalogHidden: source.catalogHidden,
      account: lastCheck?.account ?? (active ? settings.account : undefined),
      current: active ? settings.model : null,
    });
    if (view.chooser.element.parentElement !== view.slot) view.slot.replaceChildren(view.chooser.element);
  }

  /** Where the page's model chooser goes (onModelSlot given): the open service once it works and
   * is the service in use, else null. */
  function pageSlot() {
    return onModelSlot && view && serviceReady() && isActive(view.entry, settings) ? view.slot : null;
  }

  function renderHeads() {
    for (const entry of ONLINE_PROVIDERS) {
      const plan = entry.billing === "plan";
      const set = plan ? planAccount()?.signedIn : hasSavedKey(entry, settings);
      // access_state_invalid, _expired, _no_credit; ChatGPT's plan: _limit
      const bad = checkState.get(entry.id);
      const node = rows.get(entry.id).state;
      node.textContent = bad
        ? t(plan && bad === "no-credit" ? "access_state_limit" : `access_state_${bad.replace("-", "_")}`)
        : set
          ? t(plan ? "options_state_ready" : "options_state_key_saved")
          : "";
      node.dataset.tone = bad ? "error" : "ok";
    }
  }

  function refresh() {
    renderHeads();
    renderLocal();
    if (!view) return onModelSlot?.();
    if (view.entry.billing === "plan") renderPlan();
    const ready = serviceReady();
    // A saved key: signing in again only helps when it was refused or expired.
    const renew = ["invalid", "expired"].includes(checkState.get(view.entry.id));
    if (view.entry.billing !== "plan") for (const signIn of signIns) signIn.element.hidden = hasSavedKey(view.entry, settings) && !renew;
    if (view.getKey) view.getKey.hidden = hasSavedKey(view.entry, settings);
    if (view.keySummary) view.keySummary.textContent = t(hasSavedKey(view.entry, settings) ? "access_change_key" : "setup_online_have_key");
    // A working service: the model is the next action, above the key's details.
    if (ready !== (view.slot.nextElementSibling === view.action)) {
      if (ready) view.action.before(view.slot);
      else view.action.after(view.slot);
    }
    view.done.hidden = !(ready && isActive(view.entry, settings) && settings.model) || checkState.has(view.entry.id);
    // The page's picker lists the service in use: elsewhere the block shows its own.
    if (pageSlot()) view.chooser?.element.remove();
    onModelSlot?.();
    if (!pageSlot()) renderOnlineModels(ready);
  }

  // --- Sides ----------------------------------------------------------------------

  function chooseSide(name, held = false) {
    if (held) sideHeld = true;
    for (const key of Object.keys(paneOf)) {
      pillOf[key].setAttribute("aria-pressed", String(key === name));
      paneOf[key].hidden = key !== name;
    }
  }

  /** Once both replies are known: online, unless Ollama lists a model that can run here and no
   * online service is in use. */
  function autoSide() {
    if (sideHeld || !settings || !modelsReply) return;
    sideHeld = true;
    if (!activeService(settings) && arrangeLocal(groupModels(modelsReply).local, { current: settings }).models.length > 0) chooseSide("local");
  }

  chooseSide("online");

  function applySettings(next) {
    settings = next;
    // Back from OpenRouter's sign-in: the program stored the key, check it. ChatGPT's session is
    // not in `settings` while another service is in use: any change may be its sign-in, check it.
    if (view?.entry.billing === "plan") {
      oauthPending = false;
      if (!isActive(view.entry, next)) checkPlan();
    } else if (oauthPending && keyInput && hasSavedKey(view.entry, next)) {
      oauthPending = false;
      keyInput.verify();
    }
    keyInput?.update({ configured: view ? hasSavedKey(view.entry, next) : false });
    if (autoOpened) return;
    autoOpened = true;
    const current = activeService(next);
    if (current && !view) openService(current);
  }

  return {
    element,
    onStatus(next, old = false) {
      const was = connected;
      const wasOutdated = outdated;
      connected = next;
      outdated = next && old;
      for (const node of toggles) node.disabled = !connected;
      for (const signIn of signIns) signIn.button.disabled = !connected;
      for (const use of view?.action.querySelectorAll(".access-use") ?? []) use.disabled = !connected;
      keyInput?.setConnected(connected);
      if (connected && !was) request({ type: "models.list" });
      if (outdated !== wasOutdated && view?.entry.billing === "plan") refresh();
    },
    onBrokerMessage(reply) {
      if (!reply) return;
      keyInput?.handleBrokerMessage(reply);
      for (const signIn of signIns) signIn.handleBrokerMessage(reply);
      if (reply.type === "settings") applySettings(reply);
      if (reply.type === "models") {
        modelsReply = reply;
        renderHost();
      }
      // Any page's status probe of an online service in use: its key or session state. A service
      // probed without a key refuses the call: that says nothing about a key the user never gave.
      if (reply.type === "provider.status-result" && reply.provider !== "ollama") {
        const baseUrl = reply.baseUrl ?? settings?.baseUrl;
        const entry = ONLINE_PROVIDERS.find((s) => s.provider === reply.provider && (!s.baseUrl || s.baseUrl === baseUrl));
        if (entry && (entry.billing === "plan" || hasSavedKey(entry, settings))) setCheck(entry, reply.state === "ok" ? null : CHECK_STATE[reply.reason]);
        renderHeads();
      }
      const callback = reply.id && pending.get(reply.id);
      if (callback) {
        pending.delete(reply.id);
        callback(reply);
      }
      if (reply.type === "settings" || reply.type === "models") {
        autoSide();
        refresh();
      }
    },
    showSide(name) {
      chooseSide(name, true);
    },
    modelSlot: pageSlot,
    pickedForUser: (model) => sameModel(model, preselected?.model),
  };
}
