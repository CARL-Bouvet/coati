// Coati side panel — connection/provider/model status, split of
// panel.js. Pill + menu next to "Connected", connection banner,
// provider.status round trip, Ollama warm-up/slow-model advice, and the
// handleBrokerMessage sub-handlers that belong to this state
// (model.warmup-result/settings/models/provider.status-result, plus
// interceptOwnError() for the "error" case's own request ids).
import { t } from "../lib/i18n-page.js";
import { api } from "../lib/browser-compat.js";
import { els } from "./dom-refs.js";
import { panelState, newId } from "./panel-state.js";
import { providerLabel, CONNECTION_STATUS_LABELS } from "../lib/labels.js";
import {
  groupModels,
  isCurrentLocal,
  moduleLabelsFrom,
  providerDisplayName,
  isSlowLocalModel,
  sameModel,
  shortModelName,
} from "../lib/model-list.js";
import { createModelMenu } from "./model-menu.js";
import { isSlowFirstWord, slowTipFor, sharedModelNoticeText, OLLAMA_SPEEDUP_HASH } from "./model-advice.js";
import { getProviderLinks } from "../lib/setup-data.js";
import { openProgramUpdate, programOutdated } from "../lib/program-download.js";
import { programProbe, programState as toldState, readProgramAnswered, unreached } from "../lib/program-probe.js";
import { setStreamingUi } from "./request-watch.js";
import { addMessage } from "./message-render.js";
import { persistConversation } from "./conversation-store.js";
import { renderFirstRun } from "./first-run-wiring.js";
import { openModelSetup } from "../lib/welcome-tab.js";
import { updateDevModeUi } from "./dev-mode.js";

// "Montrer du doigt".
// Mirrors the latest `hello-ok.features` relayed by service-worker.js on its
// "coati:status" broadcast; an old broker never
// sets it, so this stays `[]` and `context.elements` is simply never sent
// (§2: "Absent = aucune"). Reset to `[]` whenever the connection drops — a
// feature negotiated on a PREVIOUS connection must not survive past a
// reconnect to a possibly older broker.
let brokerFeatures = [];
// The program answers but is older than this extension (hello-ok.version): the banner says so.
let programIsOutdated = false;
export function hasFeature(name) {
  return brokerFeatures.includes(name);
}

// Current connection state, kept so a later provider.status-result (which
// arrives asynchronously) can be folded into the status line without
// recomputing/duplicating the connection label above it.
export let currentConnState = "unknown";
// Short factual French text from the last provider.status-result, or "" when
// there is nothing to add (state "ok", or no check done yet this panel
// session) — see maybeRequestProviderStatus()/renderStatusLabel() below.
let providerStatusSuffix = "";
// True when the last provider.status-result's
// `reason` is "model-missing" — the one case the status text also doubles
// as a button opening the model menu (see renderStatusLabel()).
let providerStatusActionable = false;

/** `brokerFeatures` (hello-ok.features, A2/B3/C2) from ANY status source —
 * the "coati:status" broadcast (handleBrokerMessage's hello-ok branch in
 * service-worker.js) or a direct "coati:panel-ready"/"coati:get-status"
 * response (retryConnection() below). A
 * panel opened AFTER the connection already settled only ever saw the
 * broadcast path before this — never connected (or an older broker) means
 * [], exactly as if freshly disconnected, never "trust the last known
 * list". */
export function applyBrokerFeatures(state, features, version) {
  if (stopHold && state !== "connected") return; // still told connected, features kept
  brokerFeatures = state === "connected" && Array.isArray(features) ? features.filter((f) => typeof f === "string") : [];
  programIsOutdated = state === "connected" && programOutdated(version);
  renderProgramState();
  updateDevModeUi();
  for (const button of document.querySelectorAll(".model-limits-run")) button.hidden = !hasFeature("run-log");
}

/** Same "are you there?" message the panel already sends once at startup
 * (connectIfNeeded() on the service-worker side) — reused as the "Retry"
 * action on the connection banner (program not found / not responding) so
 * the user doesn't have to close and reopen the panel to re-check. */
export async function retryConnection() {
  const status = await api.runtime.sendMessage({ type: "coati:panel-ready" }).catch(() => null);
  applyStatus(status?.state ?? "unknown");
  applyBrokerFeatures(status?.state ?? "unknown", status?.features, status?.version);
}

const RETRY_SHOWN_MS = 1000;
/** The banner's Retry. A program still stopped gives the same answer again: the button says it is
 * trying for a second, or it would look dead. */
export async function retryFromBanner() {
  const button = els.connectionBannerRetry;
  button.disabled = true;
  button.textContent = t("common_status_pairing_retry");
  await Promise.all([retryConnection(), new Promise((resolve) => setTimeout(resolve, RETRY_SHOWN_MS))]);
  button.disabled = false;
  button.textContent = t("panel_retry_now");
}

// What the header, the banner and the first-run card tell: a program that listens while this browser
// cannot start it answers the probe (a sandboxed browser) or refuses it (too old, lib/program-probe.js).
const probe = programProbe(renderProgramState);

/** The header (dot and words), the banner and the first-run card: one state, programState()'s. */
function renderProgramState() {
  renderStatusLabel();
  applyConnectionBanner(currentConnState);
  renderFirstRun();
}

export function programState(state) {
  return toldState(state, { outdated: programIsOutdated, finding: probe.finding });
}
readProgramAnswered().then(renderProgramState);

// The service worker's own tries (a new attempt; after a refusal, the key fetched again, as a restarted
// program has a new one) change nothing the panel told until they end. A program that restarts (an
// update, a restart) answers again within seconds: "connected" stays told that long rather than
// flashing "stopped" in between.
const TRYING = new Set(["connecting", "handshaking", "pairing-retry"]);
const SETTLED = new Set(["connected", "disconnected", "no-host"]);
const STOP_HOLD_MS = 3000;
let stopHold = null;

export function applyStatus(state) {
  if (unreached(state)) probe.run();
  if (TRYING.has(state) && SETTLED.has(currentConnState)) return;
  if (stopHold && state === "disconnected") return;
  clearTimeout(stopHold);
  stopHold = null;
  if (state === "disconnected" && currentConnState === "connected") {
    stopHold = setTimeout(() => {
      stopHold = null;
      probe.run();
      showStatus(state);
      applyBrokerFeatures(state);
    }, STOP_HOLD_MS);
    return;
  }
  showStatus(state);
}

function showStatus(state) {
  // A dropped connection must not leave the panel permanently locked: any
  // in-flight request will never get its "done"/"error" reply now.
  if ((state === "disconnected" || state === "no-token" || state === "pairing-retry") && panelState.activeRequestId) {
    setStreamingUi(false);
  }

  currentConnState = state;
  if (state !== "connected") providerStatusSuffix = ""; // stale once disconnected
  renderStatusLabel();
  applyConnectionBanner(state);
  if (state === "connected") {
    maybeRequestProviderStatus();
    if (!modelsReply && !modelsRequestId) requestModels();
  } else {
    closeModelMenu(false);
    els.modelPicker.hidden = true;
    modelsReply = null;
    fullReply = null;
    modelsFullAt = 0;
    // A restarted local program (or Ollama) starts cold: warm up again.
    warmedModel = null;
    warmupRequestId = null;
  }
  renderFirstRun();
}

export function renderStatusLabel() {
  const labels = {
    ...CONNECTION_STATUS_LABELS,
    "no-token": t("panel_status_no_token"),
    "pairing-retry": t("panel_status_pairing_retry"),
    // The header keeps it short; the program's other states keep their words.
    connected: t("panel_status_connected"),
  };
  const shown = programState(currentConnState);
  els.status.className = `status status--${shown}`;
  let text = labels[shown] ?? currentConnState;
  if (shown === "connected" && providerStatusSuffix) text += ` · ${providerStatusSuffix}`;
  els.statusLabel.textContent = text;
  // A model-missing problem (the only
  // providerStatusSuffix case with an actual fix) also makes the status
  // text clickable, opening the same model menu as the pill.
  const actionable = shown === "connected" && providerStatusActionable && !!providerStatusSuffix;
  els.statusLabel.classList.toggle("status-label--action", actionable);
  if (actionable) {
    els.statusLabel.setAttribute("role", "button");
    els.statusLabel.tabIndex = 0;
    els.statusLabel.setAttribute("aria-label", `${text} — ${t("panel_status_action_hint")}`);
  } else {
    els.statusLabel.removeAttribute("role");
    els.statusLabel.tabIndex = -1;
    els.statusLabel.removeAttribute("aria-label");
  }
}

// Five connection-level states share this one banner (deliverable,
// docs/PROTOCOL.md, "États et bandeaux" and
// "pairing-retry"):
// - "no-host": can't reach the local program — fix: install; "sandboxed" / "outdated":
//   what the program that listens answers the probe (programState()).
// - "pairing-retry": the program refused; automatic spaced retries in progress.
// - "broker-untrusted" / "no-token": terminal refusal — Retry button.
// - "disconnected": program presumably installed but not running — Retry.
export function applyConnectionBanner(raw) {
  els.installProgram.hidden = true;
  els.updateProgram.hidden = true;
  els.connectionBannerRetry.hidden = true;
  const state = programState(raw);

  if (state === "sandboxed") {
    els.connectionBannerText.textContent = t("welcome_program_sandbox");
    els.installProgram.hidden = false;
    els.connectionBanner.hidden = false;
    return;
  }
  if (state === "no-host") {
    // "Program missing": offer both the install page and an immediate retry
    // (it may just have finished installing/starting while this was shown).
    els.connectionBannerText.textContent = t("program_missing");
    els.installProgram.hidden = false;
    els.connectionBannerRetry.hidden = false;
    els.connectionBanner.hidden = false;
    return;
  }
  if (state === "pairing-retry") {
    // Automatic spaced retry in progress — inform but don't offer a manual
    // retry button (it would duplicate or race the scheduled attempt).
    els.connectionBannerText.textContent = t("panel_banner_pairing_retry");
    els.connectionBanner.hidden = false;
    return;
  }
  if (state === "broker-untrusted" || state === "no-token") {
    // Terminal refusal after all retries, each with a key freshly read from
    // the native host. "no-token" (4401): do NOT claim a specific cause
    // (anti-oracle: the broker sends the same 4401 for every rejection
    // reason — docs/PROTOCOL.md "Handshake failure: one generic message").
    // "broker-untrusted" (4000): the EXTENSION itself rejected the broker's
    // proof even with a fresh key — that is a real signal (something else
    // answers on the port), so it keeps its own warning.
    // Both offer a manual Retry.
    els.connectionBannerText.textContent = t(
      state === "broker-untrusted" ? "panel_banner_broker_untrusted" : "panel_banner_pairing_refused",
    );
    els.connectionBannerRetry.hidden = false;
    els.connectionBanner.hidden = false;
    return;
  }
  if (state === "disconnected") {
    // Installed (it answered before) but not answering now: retry.
    els.connectionBannerText.textContent = t("program_stopped");
    els.connectionBannerRetry.hidden = false;
    els.connectionBanner.hidden = false;
    return;
  }
  if (state === "outdated") {
    // Too old: the chat may keep working, the banner only asks for the update.
    els.connectionBannerText.textContent = t("program_outdated");
    els.updateProgram.hidden = false;
    els.connectionBanner.hidden = false;
    return;
  }
  els.connectionBanner.hidden = true;
}

// --- Provider availability (docs/PROTOCOL.md "provider.status") ------------
//
// Sent once per panel open, on a user gesture (opening the panel), the first
// time this panel reaches "connected" — never from the service worker, never
// on a timer. One exception (T51): while the first-launch card still shows
// "model" missing, the panel regaining focus (the user coming back from the
// settings tab) asks again, at most every PROVIDER_RECHECK_MIN_MS.

let providerStatusRequested = false;
let providerStatusRequestId = null;
// Last provider.status-result `state` ("ok" | "ko" | "unknown"), null = none yet.
export let providerState = null;
// Last provider.status-result `reason` (docs/PROTOCOL.md "Provider
// availability"), null = none yet — read by first-run-wiring.js's Ollama copy command.
export let lastProviderReason = null;
let providerRecheckAt = 0;
const PROVIDER_RECHECK_MIN_MS = 10_000;

function maybeRequestProviderStatus() {
  if (providerStatusRequested) return;
  providerStatusRequested = true;
  sendProviderStatus();
}

export function maybeRecheckProviderForFirstRun() {
  if (els.firstRun.hidden || currentConnState !== "connected" || providerState === "ok" || panelState.modelAnswered) return;
  if (providerStatusRequestId || Date.now() - providerRecheckAt < PROVIDER_RECHECK_MIN_MS) return;
  providerRecheckAt = Date.now();
  sendProviderStatus();
}

function sendProviderStatus() {
  const id = newId();
  providerStatusRequestId = id;
  api.runtime.sendMessage({
    type: "coati:client-message",
    payload: { type: "provider.status", id },
  });
}

// Reason codes are a closed, stable, English list read by this code only
// (docs/PROTOCOL.md "Provider availability") — never shown as-is.
// `state: "ok"` is shown too: the point of the check is that the user sees,
// before any click, whether the model will answer (goal, Q5).
// Provider display names come from lib/labels.js — the single shared table
// with options.js (bug report gap 4: names must match everywhere).

const PROVIDER_STATUS_REASON_TEXT = {
  "ready": t("panel_provider_ready"),
  "logged-in": t("panel_provider_logged_in"),
  "no-key": t("panel_provider_no_key"),
  "cli-missing": t("panel_provider_cli_missing"),
  "not-logged-in": t("panel_provider_not_logged_in"),
  "probe-failed": t("panel_provider_probe_failed"),
  "ollama-unreachable": t("panel_provider_ollama_unreachable"),
  "model-missing": t("panel_provider_model_missing"),
  "no-model-chosen": t("panel_provider_no_model_chosen"),
  "no-model-installed": t("panel_provider_no_model_installed"),
  "key-rejected": t("panel_provider_key_rejected"),
};

function formatProviderStatus(message) {
  // When the provider is ready, the pill next to
  // "Connected" already names the model — nothing left to add here. A
  // suffix is shown only for a real problem (anything but "ok").
  if (message.state === "ok") return "";
  const label = providerLabel(message.provider, t("panel_provider_default_label"));
  const reasonText = PROVIDER_STATUS_REASON_TEXT[message.reason] ?? t("panel_provider_unknown_state");
  return t("panel_provider_status_line", [label, reasonText]);
}

// --- Active model: pill + menu (models.list) ----------
//
// The pill next to "Connected" names the model that will answer, before any
// question. Asked when the panel reaches "connected" (opening the panel),
// again whenever a `settings` message reports another provider/model (a
// switch made here, in the settings page or in the tutorial), and when the
// panel regains focus — at most every MODELS_REFRESH_MIN_MS. These reads cover
// the active service only; the other services are read (`all`) when the menu
// opens, at most every MODELS_REFRESH_MIN_MS too. Never on a timer. One click in
// the menu = settings.set {provider, model}, applied to all of Coati (the local
// program's config), no reload.

let modelsRequestId = null;
export let modelsReply = null;
let modelsRequestedAt = 0;
// When the last read of every service left, whether the read on its way is one, and the last full
// reply: a reply without `all` leaves the other services out, which then keep what that reply said.
let modelsFullAt = 0;
let modelsRequestAll = false;
let fullReply = null;
let modelSwitchRequestId = null;
// The `settings.get` sent as the menu opens: its reply reports no change made elsewhere.
let settingsRequestId = null;
// True once an older local program has answered
// `error` to models.list — the pill then shows a calm "update the local
// program" state (renderStaleBrokerPill()) instead of hiding.
let modelsUnsupported = false;
// Best-known {provider, model} from the last `settings` message, kept even
// when models.list isn't supported — the only way renderStaleBrokerPill()
// can still name the current model in that case.
let lastSettingsModel = null;
// Module labels from the last `settings` (moduleLabelsFrom), for the menu.
let modelProviderLabels = {};
const MODELS_REFRESH_MIN_MS = 10_000;

const modelMenu = createModelMenu(els.modelMenu, {
  onPick: pickModel,
  onConnect: (target) => {
    closeModelMenu(false);
    openModelSetup(target);
  },
});
/** The name of a provider the provider data does not know: a module's own, else the address' service. */
const labelOf = (provider) =>
  providerDisplayName(provider, { providerLabel, moduleLabels: modelProviderLabels, baseUrl: currentProviderBaseUrl, fallback: t("model_list_provider_online") });

// --- Ollama: warm-up and slow-model advice ---
//
// Warm-up (point 1): once the panel knows the current model is Ollama, ask
// the local program to load it (model.warmup) — once per model per
// connection, again after a switch to another Ollama model. Nothing on
// screen, nothing waits on it; an older local program answers `error`,
// swallowed in handleBrokerMessage().
let warmupRequestId = null;
let warmedModel = null;
// id -> {at, entry}: when each request left and which model answers it.
export const requestStarts = new Map();
// Models whose "doesn't fully fit…" line was already shown during
// this panel session (point 3: never twice for the same model).
const sharedNoticeShown = new Set();

/** The `models` entry of the current model, or a bare {provider, model}
 * when the list doesn't hold it (older local program, no reply yet). */
export function currentModelEntry() {
  if (!modelsReply) return currentProvider ? { provider: currentProvider } : null;
  const grouped = groupModels(modelsReply);
  return grouped.currentEntry ?? (grouped.current.provider ? grouped.current : null);
}

export function currentGroupedModels() {
  return groupModels(modelsReply);
}

export function maybeWarmup() {
  if (currentConnState !== "connected" || !modelsReply) return;
  const { current } = groupModels(modelsReply);
  if (current.provider !== "ollama" || !current.model) return;
  if (warmedModel && sameModel(warmedModel, current.model)) return;
  warmedModel = current.model;
  warmupRequestId = newId();
  api.runtime
    .sendMessage({ type: "coati:client-message", payload: { type: "model.warmup", id: warmupRequestId } })
    .catch(() => {});
}

/** First word of an answer: the waiting line goes, and a late one on a
 * model that doesn't fit the card earns the tip (point 6). */
export function onFirstWord(msg) {
  msg.progress = undefined;
  const start = requestStarts.get(msg.id);
  if (msg.role !== "assistant" || !start || msg.slowTip) return;
  if (isSlowFirstWord(Date.now() - start.at, start.entry)) {
    msg.slowTip = slowTipFor(start.entry) || undefined;
  }
}

/** Point 3: picking a model that doesn't fit the card switches anyway,
 * with one calm line in the conversation — once per model per session. */
export function maybeShowSharedNotice(entry) {
  if (!isSlowLocalModel(entry)) return;
  const key = `${entry.provider}\n${shortModelName(entry.model)}`;
  if (sharedNoticeShown.has(key)) return;
  sharedNoticeShown.add(key);
  addMessage({ id: newId(), role: "notice", text: sharedModelNoticeText(entry, t) });
  persistConversation();
}

export function openOllamaSpeedup() {
  openModelSetup(OLLAMA_SPEEDUP_HASH);
}

export function requestModels(all = false) {
  if (currentConnState !== "connected") return;
  // A read of every service still on its way is replaced by another one, never narrowed.
  if (modelsRequestId && modelsRequestAll) all = true;
  const id = newId();
  modelsRequestId = id;
  modelsRequestAll = all;
  modelsRequestedAt = Date.now();
  if (all) modelsFullAt = modelsRequestedAt;
  api.runtime.sendMessage({ type: "coati:client-message", payload: { type: "models.list", id, ...(all ? { all: true } : {}) } });
}

/** The menu lists every service: read them all as it opens, with the module names `settings` gives. */
function readAllServices() {
  if (currentConnState !== "connected" || modelsUnsupported || Date.now() - modelsFullAt < MODELS_REFRESH_MIN_MS) return;
  requestModels(true);
  settingsRequestId = newId();
  api.runtime.sendMessage({ type: "coati:client-message", payload: { type: "settings.get", id: settingsRequestId } });
}

const SERVICE_FACTS = ["catalog", "catalogHidden", "modelsCheckedAt", "modelsCheckable", "account", "error"];

/** A reply without `all` read Ollama and the active service only: the other services and providers
 * keep what the last full reply said of them. */
function withKnownServices(reply) {
  if (reply.all) fullReply = reply;
  if (reply.all || !fullReply) return reply;
  const services = reply.services?.map((service) => {
    const before = service.active ? undefined : fullReply.services?.find((s) => s.provider === service.provider && s.baseUrl === service.baseUrl);
    if (!before) return service;
    return { ...service, ...Object.fromEntries(SERVICE_FACTS.filter((fact) => fact in before).map((fact) => [fact, before[fact]])) };
  });
  const others = (fullReply.entries ?? []).filter((entry) => entry.provider !== "ollama" && entry.provider !== reply.current?.provider);
  return { ...reply, entries: [...(reply.entries ?? []), ...others], ...(services ? { services } : {}) };
}

export function maybeRefreshModels() {
  if (currentConnState !== "connected" || modelsRequestId) return;
  if (Date.now() - modelsRequestedAt < MODELS_REFRESH_MIN_MS) return;
  requestModels();
}

/** The status suffix ("Ollama (local): ready") named the previous provider, and
 * the list's checkmark the previous model: ask both again. */
function afterModelChange() {
  requestModels();
  if (!providerStatusRequestId) sendProviderStatus();
}

/** A `settings` broadcast this panel didn't ask for (settings page,
 * tutorial): follow it when it names another provider/model; otherwise (a key
 * saved for the same model) re-check the model while it is not known to answer. */
function onSettingsOverheard(message) {
  if (typeof message.provider !== "string") return;
  const model = typeof message.model === "string" && message.model ? message.model : null;
  const known = modelsReply?.current ?? {};
  if (!modelsReply || (known.provider === message.provider && (known.model === model || sameModel(known.model, model)))) {
    if (providerState !== "ok" && !providerStatusRequestId && currentConnState === "connected") sendProviderStatus();
    return;
  }
  modelsReply = { ...modelsReply, current: { provider: message.provider, model } };
  renderModelPicker();
  afterModelChange();
}

/** Older local program, no models.list: the header says so, the pill only names the current model
 * when `lastSettingsModel` (from a `settings` reply) gives one, and is hidden otherwise. Its menu
 * explains why and offers « Update ». */
export function renderStaleBrokerPill() {
  const model = lastSettingsModel?.model ?? null;
  els.modelPillName.textContent = model ? shortModelName(model) : "";
  els.modelPillWhere.textContent = "";
  els.modelPillWhere.hidden = true;
  els.modelPill.dataset.where = "none";
  els.modelPill.title = model ?? "";
  els.modelPill.removeAttribute("aria-label");

  modelMenu.showOutdated(() => {
    closeModelMenu(false);
    openProgramUpdate();
  });
  els.modelPicker.hidden = !model;
}

export function renderModelPicker() {
  updateDevModeUi();
  if (currentConnState !== "connected" || (!modelsReply && !modelsUnsupported)) {
    els.modelPicker.hidden = true;
    return;
  }
  if (modelsUnsupported) {
    renderStaleBrokerPill();
    return;
  }
  const grouped = groupModels(modelsReply);
  const model = grouped.current.model;
  const onPlan = grouped.current.provider === "chatgpt";
  const where = model ? t(onPlan ? "model_pill_chatgpt_plan" : isCurrentLocal(grouped) ? "model_pill_local" : "model_pill_online") : "";
  els.modelPillName.textContent = model ? shortModelName(model) : t("model_pill_none");
  els.modelPillWhere.textContent = where;
  els.modelPillWhere.hidden = !where;
  els.modelPill.dataset.where = model ? (isCurrentLocal(grouped) ? "local" : "online") : "none";
  els.modelPill.title = model ?? "";
  if (model) els.modelPill.setAttribute("aria-label", t("model_pill_label", [model, where]));
  else els.modelPill.removeAttribute("aria-label");

  modelMenu.update(modelsReply, labelOf);
  els.modelPicker.hidden = false;
}

function pickModel({ provider, baseUrl, model }) {
  closeModelMenu(true);
  const id = newId();
  modelSwitchRequestId = id;
  // Immediate: the pill and the checkmark follow the click; the local
  // program's `settings` reply then triggers afterModelChange().
  const services = modelsReply.services?.map((s) => {
    const picked = s.provider === provider && s.baseUrl === baseUrl;
    return { ...s, active: picked, ...(picked ? { model } : {}) };
  });
  modelsReply = { ...modelsReply, current: { provider, model }, ...(services ? { services } : {}) };
  renderModelPicker();
  api.runtime.sendMessage({
    type: "coati:client-message",
    payload: { type: "settings.set", id, provider, model, ...(baseUrl ? { baseUrl } : {}) },
  });
  const entry = groupModels(modelsReply).currentEntry;
  if (entry) maybeShowSharedNotice(entry);
}

export function openModelMenu() {
  if (els.modelPicker.hidden) return;
  els.modelMenu.hidden = false;
  els.modelPill.setAttribute("aria-expanded", "true");
  modelMenu.focusChecked();
  document.addEventListener("click", onModelMenuOutsideClick, true);
  readAllServices();
}

export function closeModelMenu(refocus) {
  if (els.modelMenu.hidden) return;
  els.modelMenu.hidden = true;
  els.modelPill.setAttribute("aria-expanded", "false");
  document.removeEventListener("click", onModelMenuOutsideClick, true);
  if (refocus) els.modelPill.focus();
}

function onModelMenuOutsideClick(event) {
  if (!els.modelPicker.contains(event.target) && !els.modelMenu.contains(event.target)) closeModelMenu(false);
}

/** The status text next to the dot is a button only while
 * `.status-label--action` is set (renderStatusLabel()) — a model-missing
 * problem, the one providerStatusSuffix case with an actual fix. */
export function wireStatusLabel() {
  const isActionable = () => els.statusLabel.classList.contains("status-label--action");
  els.statusLabel.addEventListener("click", () => {
    if (isActionable()) openModelMenu();
  });
  els.statusLabel.addEventListener("keydown", (event) => {
    if (!isActionable()) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      openModelMenu();
    }
  });
}

export function wireModelPicker() {
  els.modelPill.addEventListener("click", () => {
    if (els.modelMenu.hidden) openModelMenu();
    else closeModelMenu(false);
  });
  for (const node of [els.modelPill, els.modelMenu]) {
    node.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || els.modelMenu.hidden) return;
      event.preventDefault();
      closeModelMenu(true);
    });
  }
}
export const SESSION_AUTH_PROVIDERS = new Set(["claude-cli"]);
// Provider id from the last provider.status-result, null until one arrives.
export let currentProvider = null;
// openai-compat's configured address, from the broker's own `settings`
// message (docs/PROTOCOL.md) — broadcast to every extension page whenever
// the options page requests it, see handleBrokerMessage()'s "settings" case
// below. undefined until one arrives, or for any other provider (the field
// is only ever sent "if the active provider is openai-compat"). Needed
// because getProviderLinks() can't tell OpenRouter/Mistral/DeepSeek apart
// from the broker id alone — they all answer as "openai-compat".
let currentProviderBaseUrl;

/** {keysUrl, billingUrl, name} for the current provider, or undefined when
 * unknown/unrecognised — every caller below falls back to generic wording. */
export function currentProviderLinks() {
  return currentProvider ? getProviderLinks(currentProvider, currentProviderBaseUrl) : undefined;
}

/** Opens Settings on `providerId`'s row, whose free check runs as on any opening; on the access
 * block when the provider isn't known yet (no provider.status-result received this session). */
export function openProviderSettings(providerId) {
  openModelSetup(providerId ? { provider: providerId, baseUrl: currentProviderBaseUrl } : undefined);
}

// --- handleBrokerMessage sub-handlers (dispatch) --------------------
//
// interceptOwnError() reproduces the "error" case's first four guard blocks
// from the original switch (model.warmup/models.list/provider.status/
// settings.set own request ids) — same checks, same order. The
// modelSwitchRequestId block does NOT `break` in the original (it falls
// through to the generic error text), so this returns `false` after it
// (not `true`) and chat-stream.js's onError() continues to
// describeBrokerError() for that one case; every other case returns `true`
// (nothing else to show for it).
export function interceptOwnError(message) {
  // docs/PROTOCOL.md "Provider availability": an older broker that
  // doesn't know provider.status answers some generic error for this id
  // instead of provider.status-result — show nothing for it, per spec.
  if (message.id === providerStatusRequestId) {
    providerStatusRequestId = null;
    return true;
  }
  // Older local program without model.warmup, or a failed warm-up: the next
  // question loads the model as before — never shown.
  if (message.id === warmupRequestId) {
    warmupRequestId = null;
    return true;
  }
  // Same for an older local program that doesn't know models.list
  // the pill STAYS, in a calm "update the local
  // program" state (renderModelPicker()), instead of hiding.
  if (message.id === modelsRequestId) {
    modelsRequestId = null;
    if (!modelsReply) {
      modelsUnsupported = true;
      renderModelPicker();
      // The pill names the model from `settings` instead.
      api.runtime.sendMessage({ type: "coati:client-message", payload: { type: "settings.get", id: newId() } });
    }
    return true;
  }
  if (message.id === modelSwitchRequestId) {
    modelSwitchRequestId = null;
    requestModels();
    return false;
  }
  return false;
}

export function onModelWarmupResult(message) {
  if (message.id === warmupRequestId) warmupRequestId = null; // nothing to show, whatever the state
}

// docs/PROTOCOL.md "settings" — this panel's own reply (asked as the model menu opens, and by a program
// without `models.list`) or the options page's, broadcast here like every other broker message. Its
// openai-compat baseUrl serves currentProviderLinks() above. No secret in this message
// (docs/PROTOCOL.md: "never a secret").
export function onSettingsMessage(message) {
  currentProviderBaseUrl = typeof message.baseUrl === "string" ? message.baseUrl : undefined;
  if (Array.isArray(message.available)) modelProviderLabels = moduleLabelsFrom(message);
  // Kept even when models.list itself isn't
  // supported (older local program) — the only way that case can still name
  // the current model in the pill (bug report, part 1).
  if (typeof message.provider === "string") {
    lastSettingsModel = {
      provider: message.provider,
      model: typeof message.model === "string" && message.model ? message.model : null,
    };
  }
  if (modelsReply || modelsUnsupported) renderModelPicker();
  if (message.id && message.id === modelSwitchRequestId) {
    modelSwitchRequestId = null;
    afterModelChange();
  } else if (message.id !== settingsRequestId) {
    onSettingsOverheard(message);
  }
}

export function onModelsMessage(message) {
  if (message.id !== modelsRequestId) return; // another page's request
  modelsRequestId = null;
  modelsUnsupported = false;
  // A fresh `current` naming another
  // provider/model than what this panel still had (changed from elsewhere
  // between two refreshes) means the status suffix next to "Connected" may
  // be stale too — re-check it.
  const prevCurrent = modelsReply?.current;
  modelsReply = withKnownServices(message);
  renderModelPicker();
  // After a switch too: the `models` reply that follows names the new one.
  maybeWarmup();
  const nowCurrent = message.current ?? {};
  const sameCurrent =
    prevCurrent &&
    prevCurrent.provider === nowCurrent.provider &&
    (prevCurrent.model === nowCurrent.model || sameModel(prevCurrent.model, nowCurrent.model));
  if (prevCurrent && !sameCurrent && !providerStatusRequestId) sendProviderStatus();
}

export function onProviderStatusResult(message) {
  if (message.id !== providerStatusRequestId) return; // stale/unrelated — ignore
  providerStatusRequestId = null;
  providerStatusSuffix = formatProviderStatus(message);
  // A model-missing problem gets an action —
  // clicking the status text opens the model menu (see renderStatusLabel()).
  providerStatusActionable = message.reason === "model-missing";
  providerState = ["ok", "ko", "unknown"].includes(message.state) ? message.state : "unknown";
  currentProvider = typeof message.provider === "string" ? message.provider : null;
  // openai-compat's address (docs/PROTOCOL.md "provider.status") — the reliable source for
  // currentProviderLinks(); the overheard `settings` case above only refreshes it.
  if (typeof message.baseUrl === "string") currentProviderBaseUrl = message.baseUrl;
  else if (currentProvider !== "openai-compat") currentProviderBaseUrl = undefined;
  // Kept so the first-run card's "model" step can offer the exact copy
  // command for the two Ollama cases (not running / no usable model).
  lastProviderReason = typeof message.reason === "string" ? message.reason : null;
  renderStatusLabel();
  renderFirstRun();
}
