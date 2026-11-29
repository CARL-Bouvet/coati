// The way to a model, shared by the welcome page (step 2) and the settings page. Two sides
// as pills: "On this computer" (install Ollama, get a model with it, check, then its models)
// and "Online" (ChatGPT, then the key services, one flat list, each tagged with what it
// costs). Opening a service makes it the active one in the local program and shows only its
// block: sign-in or "Get my key", the key field and its free check (a key already saved is
// checked on display), then the models. The pieces: lib/key-input.js, lib/oauth-sign-in.js,
// lib/model-list.js; every provider fact from lib/setup-data.js. No innerHTML.

import { t } from "./i18n-page.js";
import { providerLabel } from "./labels.js";
import { createKeyInput } from "./key-input.js";
import { chatgptSignInNodes, createOauthSignIn } from "./oauth-sign-in.js";
import { groupModels, moduleLabelsFrom, readHost, renderModelList } from "./model-list.js";
import { OLLAMA, OLLAMA_LIBRARY_URL, ONLINE_PROVIDERS, keyStoredFor } from "./setup-data.js";
import { openWelcome } from "./welcome-tab.js";

// ChatGPT first, then the key services in lib/setup-data.js order.
const SERVICES = [...ONLINE_PROVIDERS].sort((a, b) => Number(b.group === "plan") - Number(a.group === "plan"));
// The warning kept under a service's key (locale keys).
const NOTES = { claude: "setup_online_which_claude_plan", openai: "setup_online_plan_openai" };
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

function chatgptReady(settings) {
  return settings?.provider === "chatgpt" && Boolean(settings.account?.signedIn && settings.account.planUsage);
}

/** The online service in use and set up (key saved, or ChatGPT, signed in or its session expired), else null. */
function activeService(settings) {
  const entry = SERVICES.find((s) => s.provider === settings?.provider && (!s.baseUrl || s.baseUrl === settings.baseUrl));
  if (!entry) return null;
  return entry.group === "plan" || keyStoredFor(entry, settings) ? entry : null;
}

/** Newest first, undated last. */
function catalogOf(settings) {
  const entries = settings?.catalog?.length ? settings.catalog : (settings?.models ?? []).map((id) => ({ id }));
  return [...entries].sort((a, b) => (a.created === undefined) - (b.created === undefined) || (b.created ?? 0) - (a.created ?? 0));
}

// access_cost_free, _limited, _paid
function costTag(cost) {
  return el("span", "access-cost", t(`access_cost_${cost}`));
}

/** The service's own line about its cost, when it has one: access_cost_detail_openrouter, _chatgpt,
 * _mistral, _google. */
function costDetail(entry) {
  const key = `access_cost_detail_${entry.id}`;
  const text = t(key);
  return text === key ? null : text;
}

function modelOption(entry) {
  const option = el("option", null, entry.name ?? entry.id);
  option.value = entry.id;
  return option;
}

/**
 * @param {object} opts
 * @param {(payload: object) => void} opts.send   one client message to the local program
 * @param {() => string} opts.newId
 * @param {() => void} [opts.onModelSlot]  given: the page places its own model chooser in
 *   modelSlot() (settings page); absent: the block shows a plain list there
 * @param {{ local?: Node[], online?: Node[] }} [opts.extras]  the page's own blocks, under each side
 * @returns {{ element: HTMLElement, onStatus(connected: boolean, outdated?: boolean): void, onBrokerMessage(reply: object): void,
 *   showSide(side: "local"|"online"): void, modelSlot(): HTMLElement|null }}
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
  // The open online service and its nodes: { entry, action, slot, done, keyFold, keySummary }.
  let view = null;
  let keyInput = null;
  // The open service's key: null not checked, true works, false refused.
  let keyOk = null;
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
  install.append(link(OLLAMA.downloadUrl, t("setup_local_download_ollama"), "c-button c-button--primary"), costTag(OLLAMA.cost));
  const getModel = el("li");
  const hostLine = el("span", "access-host");
  getModel.append(t("setup_local_model_title"), " ", link(OLLAMA_LIBRARY_URL, t("setup_local_find_ollama")), hostLine);
  steps.append(install, getModel);
  const checkRow = el("div", "access-row");
  const check = button(t("setup_local_running_check"), "c-button");
  check.addEventListener("click", checkOllama);
  toggles.add(check);
  const localStatus = el("p", "c-note");
  localStatus.setAttribute("role", "status");
  checkRow.append(check, localStatus);
  const localModels = el("div", "access-models");
  paneOf.local.append(steps, checkRow, localModels, ...(extras.local ?? []));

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

  function renderLocal() {
    const reply = modelsReply && { ...modelsReply, current: { provider: settings?.provider ?? null, model: settings?.model ?? null } };
    const found = reply ? groupModels(reply).local.length > 0 : false;
    steps.hidden = found;
    if (!found) {
      localModels.replaceChildren();
      if (ollamaChecked && reply) {
        localStatus.textContent = t("welcome_access_local_none");
        localStatus.append(" ", link(OLLAMA_LIBRARY_URL, t("setup_local_find_ollama")));
      }
      return;
    }
    renderModelList(localModels, reply, {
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
  for (const entry of SERVICES) {
    const li = el("li", "access-service");
    li.dataset.service = entry.id;
    const head = button(null, "c-row access-service-head");
    head.setAttribute("aria-expanded", "false");
    const body = el("div", "access-service-body");
    body.id = `access-${entry.id}`;
    body.hidden = true;
    head.setAttribute("aria-controls", body.id);
    const state = el("span", "access-service-state");
    // setup_online_purpose_openrouter, _chatgpt, _claude, _openai, _mistral, _google, _deepseek
    const title = el("span", "access-service-title");
    title.append(el("span", "access-service-name", entry.rowLabel ? t(entry.rowLabel) : entry.name), costTag(entry.cost));
    head.append(title, state, el("span", "access-service-desc", t(`setup_online_purpose_${entry.id}`)));
    head.addEventListener("click", () => {
      sideHeld = true;
      if (view?.entry === entry) closeService();
      else openService(entry, true);
    });
    li.append(head, body);
    list.append(li);
    rows.set(entry.id, { head, body, state });
  }
  paneOf.online.append(list, ...(extras.online ?? []));

  function openService(entry, activate) {
    closeService();
    const row = rows.get(entry.id);
    row.head.setAttribute("aria-expanded", "true");
    row.body.hidden = false;
    view = { entry, action: el("div", "access-action"), slot: el("div", "access-models"), done: el("p", "c-note access-done", t("setup_online_ready")) };
    view.done.setAttribute("role", "status");
    // What the service costs comes first, before any sign-in or key.
    const detail = costDetail(entry);
    if (detail) row.body.append(el("p", "c-note", detail));
    row.body.append(view.action, view.slot, view.done);
    if (entry.group === "plan") {
      view.alert = el("p", "c-note access-alert");
      view.alert.setAttribute("role", "status");
      view.action.before(view.alert);
    } else renderKeyService();
    const active = settings?.provider === entry.provider && (!entry.baseUrl || settings.baseUrl === entry.baseUrl);
    if (activate && connected && !active) {
      const patch = { type: "settings.set", provider: entry.provider };
      if (entry.baseUrl) patch.baseUrl = entry.baseUrl;
      request(patch, checkSavedKey);
    } else checkSavedKey();
    refresh();
  }

  function closeService() {
    if (!view) return;
    const row = rows.get(view.entry.id);
    row.head.setAttribute("aria-expanded", "false");
    row.body.hidden = true;
    view = null;
    keyInput = null;
    keyOk = null;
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
    const paid = !(entry.group === "free" || entry.prepaid || entry.freeTier);
    keyInput = createKeyInput({
      provider: entry.provider,
      send,
      newId,
      getBaseUrl: () => entry.baseUrl,
      limitsUrl: paid ? entry.limitsUrl : undefined,
      // OpenRouter: signing in again replaces a refused key, its keys page stays a text link.
      links: { keysUrl: entry.oauth ? undefined : entry.keysUrl, billingUrl: entry.billingUrl, name: entry.name },
      notes: NOTES[entry.id] ? [t(NOTES[entry.id])] : [],
      onVerified(ok, code) {
        // The key works when only the model is at fault: gone from the service, or needing credits
        // (the list stays, another model may be free).
        keyOk = ok || code === "model-missing" || code === "quota-exceeded";
        if (view) setCheck(view.entry, ok || code === "model-missing" ? null : CHECK_STATE[code]);
        if (!ok && code !== "model-missing" && view?.keyFold) view.keyFold.open = true;
        refresh();
        // The key works and no model is chosen yet: the models come next.
        if (keyOk && !settings?.model) [...(view?.slot.querySelectorAll("input, select") ?? [])].find((node) => node.offsetParent)?.focus();
      },
    });
    keyInput.setConnected(connected);
    keyInput.update({ configured: saved });
    keyPart.append(keyInput.element);
    if (!entry.oauth) {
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
    if (view?.entry.group === "plan") return checkPlan();
    if (!view || !keyInput) return;
    keyInput.update({ configured: hasSavedKey(view.entry, settings) });
    if (keyStoredFor(view.entry, settings)) keyInput.verify();
  }

  /** ChatGPT in use: the free check says whether the session expired or the plan's limit is reached. */
  function checkPlan() {
    if (!connected || settings?.provider !== "chatgpt") return;
    request({ type: "settings.test", provider: "chatgpt" }, (result) => {
      if (result?.type !== "settings.test-result") return;
      const entry = SERVICES.find((s) => s.group === "plan");
      // Not signed in or plan not allowed: the sign-in block already says so.
      setCheck(entry, result.ok ? null : result.code === "auth-required" ? undefined : CHECK_STATE[result.code]);
      const account = settings?.account;
      const state = checkState.get(entry.id);
      if (view?.entry !== entry) return renderHeads();
      view.alert.textContent =
        state === "expired"
          ? t("access_chatgpt_expired")
          : state === "no-credit"
            ? t("access_chatgpt_limit")
            : !result.ok && account?.signedIn && account.planUsage
              ? (result.message ?? "")
              : "";
      refresh();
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

  /** ChatGPT: sign in, allow the plan, the one-time line, the usage link. */
  function renderPlan() {
    const account = settings?.provider === "chatgpt" ? settings.account : null;
    const signature = [account?.signedIn, account?.planUsage, account?.welcomed, account?.revokeUnconfirmed, outdated].map(Boolean).join("|");
    if (signature === planSignature) return;
    // Signed in again (or out) while open: the last check no longer holds.
    const changed = planSignature !== null;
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
      usage.append(link(view.entry.billingUrl, t("setup_chatgpt_manage_usage")));
      nodes.push(usage);
    }
    view.action.replaceChildren(...nodes);
  }

  function serviceReady() {
    if (!view || !settings) return false;
    if (view.entry.group === "plan") return chatgptReady(settings);
    return keyStoredFor(view.entry, settings) && keyOk !== false;
  }

  function renderOnlineModels(ready) {
    if (!ready) return view.slot.replaceChildren();
    const select = el("select", "c-field c-input");
    select.setAttribute("aria-label", t("options_model_title"));
    const none = el("option", null, t("options_model_title"));
    none.value = "";
    none.disabled = true;
    select.append(none);
    const entries = catalogOf(settings);
    if (entries.some((entry) => entry.price)) {
      // Free models first for an account that never bought credit, the paid ones first otherwise;
      // a model without a price is not free.
      const groups = [
        [t("access_models_free"), entries.filter((entry) => entry.price === "free")],
        [t("access_models_paid"), entries.filter((entry) => entry.price !== "free")],
      ];
      if (settings.account?.boughtCredit !== false) groups.reverse();
      for (const [label, models] of groups) {
        if (models.length === 0) continue;
        const group = el("optgroup");
        group.label = label;
        group.append(...models.map(modelOption));
        select.append(group);
      }
    } else select.append(...entries.map(modelOption));
    select.value = settings.model ?? "";
    select.addEventListener("change", () => request({ type: "settings.set", provider: view.entry.provider, model: select.value }));
    view.slot.replaceChildren(select);
    if (settings.account?.boughtCredit === false) view.slot.append(el("p", "c-note", t("options_model_no_credit")));
  }

  function renderHeads() {
    for (const entry of SERVICES) {
      const plan = entry.group === "plan";
      const set = plan ? settings?.provider === "chatgpt" && settings.account?.signedIn : hasSavedKey(entry, settings);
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
    if (view.entry.group === "plan") renderPlan();
    const ready = serviceReady();
    // A saved key: signing in again only helps when it was refused or expired.
    const renew = ["invalid", "expired"].includes(checkState.get(view.entry.id));
    if (view.entry.group !== "plan") for (const signIn of signIns) signIn.element.hidden = keyStoredFor(view.entry, settings) && !renew;
    if (view.getKey) view.getKey.hidden = hasSavedKey(view.entry, settings);
    if (view.keySummary) view.keySummary.textContent = t(hasSavedKey(view.entry, settings) ? "access_change_key" : "setup_online_have_key");
    // A working service: the model is the next action, above the key's details.
    if (ready !== (view.slot.nextElementSibling === view.action)) {
      if (ready) view.action.before(view.slot);
      else view.action.after(view.slot);
    }
    view.done.hidden = !(ready && settings.model) || checkState.has(view.entry.id);
    if (onModelSlot) onModelSlot();
    else renderOnlineModels(ready);
  }

  // --- Sides ----------------------------------------------------------------------

  function chooseSide(name, held = false) {
    if (held) sideHeld = true;
    for (const key of Object.keys(paneOf)) {
      pillOf[key].setAttribute("aria-pressed", String(key === name));
      paneOf[key].hidden = key !== name;
    }
  }

  /** Once both replies are known: online, unless Ollama lists a model and no online service is in use. */
  function autoSide() {
    if (sideHeld || !settings || !modelsReply) return;
    sideHeld = true;
    if (!activeService(settings) && groupModels(modelsReply).local.length > 0) chooseSide("local");
  }

  chooseSide("online");

  function applySettings(next) {
    settings = next;
    // Back from OpenRouter's sign-in: the program stored the key, check it.
    if (oauthPending && keyInput && keyStoredFor(view.entry, next)) {
      oauthPending = false;
      keyInput.verify();
    }
    keyInput?.update({ configured: view ? hasSavedKey(view.entry, next) : false });
    if (autoOpened) return;
    autoOpened = true;
    const current = activeService(next);
    if (current && !view) openService(current, false);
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
      keyInput?.setConnected(connected);
      if (connected && !was) request({ type: "models.list" });
      if (outdated !== wasOutdated && view?.entry.group === "plan") refresh();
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
      // Any page's status probe of an online service in use: its key or session state.
      if (reply.type === "provider.status-result" && reply.provider !== "ollama") {
        const baseUrl = reply.baseUrl ?? settings?.baseUrl;
        const entry = SERVICES.find((s) => s.provider === reply.provider && (!s.baseUrl || s.baseUrl === baseUrl));
        if (entry) setCheck(entry, reply.state === "ok" ? null : CHECK_STATE[reply.reason]);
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
    /** Where the page's model chooser goes: the open service, once it works. */
    modelSlot() {
      return view && serviceReady() ? view.slot : null;
    },
  };
}
