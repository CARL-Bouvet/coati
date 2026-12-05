// Coati options page — connection status, the way to a model (lib/access-block.js),
// deep links (#setup, #provider-<id>), settings.get/models.list, and the services the
// block does not list (split of options.js). Owns the shared connection/model state that
// model-services.js and provider-tests.js only ever read.

import { providerLabel, CONNECTION_STATUS_LABELS } from "../lib/labels.js";
import { t } from "../lib/i18n-page.js";
import { mountAccessBlock } from "../lib/access-block.js";
import { mountOllamaSpeedup } from "../options-setup.js";
import { mountProgramStep } from "./program-step.js";
import { programOutdated } from "../lib/program-download.js";
import { moduleLabelsFrom, providerDisplayName } from "../lib/model-list.js";
import { ONLINE_PROVIDERS, serviceFor } from "../lib/setup-data.js";
import { els } from "./dom-refs.js";
import { newId, sendClientMessage } from "./dom-helpers.js";
import { testProvider, applyTestResult } from "./provider-tests.js";
import {
  renderServices,
  placeModelField,
  renderAddService,
  setProvider,
  renderCapLinks,
  baseUrlField,
} from "./model-services.js";
import { wireModelPicker } from "./model-picker.js";

// Connection state of the local program ("connected", "disconnected", …).
export let status = "unknown";
// Latest `settings` and `models` replies (docs/PROTOCOL.md). `models` lists
// every usable model whatever the active provider.
export let lastSettings = null;
export let modelsReply = null;
let modelsRequestId = null;
// An older local program without models.list: the "Model name" field
// stands in for the installed list.
export let modelsUnsupported = false;

// One key component per provider (lib/key-input.js), kept across re-renders
// so an in-flight save/verification is not lost when a fresh `settings`
// rebuilds the service rows.
export const keyInputs = new Map();
// Service rows: settings fold open state, kept across re-renders.
export const openServiceDetails = new Set();

const speedup = mountOllamaSpeedup();
// The local program line (options/program-step.js).
const programStep = mountProgramStep({ section: els.setupProgramSection, list: els.setupProgram, onShown: showStatus });
// The way to a model, under the page's own heading; this page's own blocks sit under it
// (options.html). Its « Update » is the line's.
const access = mountAccessBlock({ send: sendClientMessage, newId, titled: false, onProgramUpdate: programStep.open });
els.accessMount.append(access.element);
els.modelFieldSlotLocal.after(speedup.element);

/** The page's status (dot and words): the state the program line tells. */
function showStatus(shown) {
  const label = CONNECTION_STATUS_LABELS[shown] ?? shown;
  els.status.className = els.headerStatus.className = `status status--${shown}`;
  els.statusLabel.textContent = els.headerStatusLabel.textContent = label;
}

/** `version`: the program's hello-ok.version, to tell an outdated program. */
export function applyStatus(state, version) {
  status = state;
  const outdated = state === "connected" && programOutdated(version);
  access.onStatus(state === "connected", outdated);
  programStep.onStatus(state, outdated);
  for (const keyInput of keyInputs.values()) keyInput.setConnected(state === "connected");

  // "no-host" (native messaging unreachable) is the state where the
  // Flatpak/Snap paste field is the actual fix — don't leave it folded away.
  // "no-token" (Chromium id unknown,
  // or a legacy secret refused) no longer force-expands it — pasting another
  // secret isn't the remedy for that state, it was a leftover over-trigger.
  if (state === "no-host") els.legacyPairing.open = true;

  // Never show a stale provider/model choice while we can't confirm it
  // against the broker — explain instead (deliverable 3's requirement).
  if (state !== "connected") lastSettings = null;
  renderModelSection();
}

// --- Deep links: #setup, #setup-program, #setup-ollama-speedup, #provider-<id> ------------------

// A model link (lib/welcome-tab.js openModelSetup) is read then dropped, as welcome/welcome.js does:
// given again to this tab, reused by the panel, it changes the hash again and fires hashchange.
// #setup-program always comes in a new tab (lib/program-download.js) and stays.
export function setupOpenOnHash() {
  const openIfAsked = () => {
    const hash = location.hash;
    if (!/^#(setup(-program|-ollama-speedup)?|provider-.+)$/.test(hash)) return;
    if (hash !== "#setup-program") history.replaceState(null, "", location.pathname + location.search);
    if (hash === "#setup") els.accessMount.scrollIntoView?.({ block: "start" });
    else if (hash === "#setup-program") programStep.open();
    // The panel's slow-answer tip.
    else if (hash === "#setup-ollama-speedup") {
      access.openFamily("local");
      speedup.open();
    } else {
      providerAsked = hash.slice("#provider-".length);
      applyProviderAsked();
    }
  };
  openIfAsked();
  window.addEventListener("hashchange", openIfAsked);
}

// The provider a deep link (the panel's buttons) asked for, until the program's `settings` can
// place it.
let providerAsked = null;

/** Opens the asked provider: a service of the access block, its row (its saved key checked as on
 * any opening); another one on its own row below the block, opened, with its free settings.test. */
function applyProviderAsked() {
  const id = providerAsked;
  if (!id || !lastSettings) return;
  providerAsked = null;
  if (id === "ollama" || ONLINE_PROVIDERS.some((service) => service.id === id)) {
    access.openService(id);
    return;
  }
  const row = document.getElementById(`provider-${id}`);
  if (!row) {
    // A local server the block does not list (LM Studio…), or a provider not set up: the block.
    if (isLocalProvider(id, lastSettings)) access.openFamily("local");
    els.accessMount.scrollIntoView?.({ block: "start" });
    return;
  }
  openServiceDetails.add(id);
  const details = row.querySelector(".service-details");
  if (details) details.open = true;
  row.scrollIntoView?.({ behavior: "smooth", block: "start" });
  const focusTarget =
    row.querySelector(".service-details input:not([type=radio]):not([hidden]), .service-details select:not([hidden])") ??
    row.querySelector(".test-button");
  focusTarget?.focus({ preventScroll: true });
  // Free (settings.test never bills the model) — safe to run without
  // asking, and does not replay whatever the panel request that surfaced
  // the error actually was.
  testProvider(id);
}

// --- Model provider section (broker/src/providers/, docs/PROTOCOL.md
// "Model provider") ----------------------------------------------

export function requestSettings() {
  sendClientMessage({ type: "settings.get", id: newId() });
}

export function requestModels() {
  if (modelsRequestId || status !== "connected") return;
  modelsRequestId = newId();
  sendClientMessage({ type: "models.list", id: modelsRequestId, all: true });
}

/** A fresh `models` reply: this page's own, or another page's that read every service (a reply
 * without `all` leaves out the providers other than the active one). */
function applyModels(reply) {
  if (reply.id === modelsRequestId) modelsRequestId = null;
  else if (!reply.all) return;
  modelsReply = reply;
  modelsUnsupported = false;
  renderModelSection({ fromModels: true });
}

function isLoopbackUrl(value) {
  try {
    const host = new URL(value).hostname;
    return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
  } catch {
    return false;
  }
}

/** true when `providerId` runs on this computer: Ollama, or an
 * OpenAI-compatible server on the loopback address (LM Studio…). Its address
 * is only known while it is active; otherwise models.list says (`local`). */
export function isLocalProvider(providerId, settings) {
  if (providerId === "ollama") return true;
  if (providerId !== "openai-compat") return false;
  if (settings?.provider === providerId && settings.baseUrl) return isLoopbackUrl(settings.baseUrl);
  const entries = (modelsReply?.entries ?? []).filter((entry) => entry?.provider === providerId);
  return entries.length > 0 && entries.every((entry) => entry.local === true);
}

/** Human name of a provider: the service (OpenRouter, Mistral…) when
 * openai-compat's address is known, the built-in label, a module's own
 * label — never the raw id unless nothing else exists. */
export function serviceName(providerId, settings, baseUrl = settings?.provider === providerId ? settings.baseUrl : undefined) {
  return providerDisplayName(providerId, {
    providerLabel,
    moduleLabels: moduleLabelsFrom(settings),
    baseUrl,
    fallback: providerId,
  });
}

/** One short state, in the UI language — never the broker's free-text
 * `reason` (English diagnostic; bug "unavailability detail in English").
 * `tone`: "ok" | "todo". */
export function serviceState(entry) {
  // A configured address that is not the active one: only its stored key is known.
  if (entry.id === "openai-compat" && entry.active === false) {
    return entry.hasKey ? { text: t("options_state_key_saved"), tone: "ok" } : { text: t("options_state_ready"), tone: "ok" };
  }
  if (entry.id === "openai-compat" && !entry.configured) return { text: t("options_state_address_missing"), tone: "todo" };
  if (!entry.available) return { text: t("options_state_check"), tone: "todo" };
  return { text: t("options_state_ready"), tone: "ok" };
}

/** The services shown as rows, active first: only those the access block cannot show, an address no
 * service of lib/provider-data.js has and an external module (claude-cli…). Each address is its own
 * row, `{ ...entry, key, active, baseUrl, hasKey }`. */
export function onlineServices(settings) {
  const rows = [];
  for (const entry of settings?.available ?? []) {
    if (!entry || typeof entry.id !== "string" || entry.id === "ollama") continue;
    if (entry.id === "openai-compat") {
      for (const svc of settings.services ?? []) {
        if (isLoopbackUrl(svc.baseUrl) || serviceFor(entry.id, svc.baseUrl)) continue;
        const active = settings.provider === entry.id && settings.baseUrl === svc.baseUrl;
        rows.push({ ...entry, key: `${entry.id}|${svc.baseUrl}`, active, baseUrl: svc.baseUrl, hasKey: svc.hasKey });
      }
      continue;
    }
    const active = entry.id === settings.provider;
    if (serviceFor(entry.id) || isLocalProvider(entry.id, settings)) continue;
    if (!(active || entry.configured || entry.available)) continue;
    rows.push({ ...entry, key: entry.id, active });
  }
  return rows.sort((a, b) => Number(b.active) - Number(a.active));
}

let lastServicesSignature = null;

/** Repaints the "Model" section from the latest `settings` / `models`. A
 * `models` reply alone only rebuilds the service rows when their set changed
 * (a rebuild re-parents the key field, which would drop the user's focus). */
function renderModelSection({ fromModels = false } = {}) {
  const settings = status === "connected" ? lastSettings : null;
  const signature = settings
    ? `${settings.provider}|${onlineServices(settings).map((e) => `${e.key}:${e.active}:${e.hasKey}`).join(",")}`
    : "";
  if (!fromModels || signature !== lastServicesSignature) renderServices(settings);
  lastServicesSignature = signature;
  placeModelField(settings);
  renderAddService(settings);
}

// --- Broker message dispatch + wiring (called once from options.js) --------

/** Every `coati:broker-message` reply this page cares about — moved here
 * verbatim from options.js's init() so main stays a thin bootstrap. */
export function handleBrokerMessage(reply) {
  for (const keyInput of keyInputs.values()) keyInput.handleBrokerMessage(reply);
  if (reply?.type === "settings") {
    lastSettings = reply;
    renderModelSection();
    // Any settings change (here, in the panel's model menu, a new key) can
    // add or move entries: re-read the full list.
    requestModels();
  }
  if (reply?.type === "models") applyModels(reply);
  if (reply?.type === "error" && modelsRequestId && reply.id === modelsRequestId) {
    // Older local program without models.list.
    modelsRequestId = null;
    modelsUnsupported = true;
    renderModelSection();
  }
  if (reply?.type === "settings.test-result") applyTestResult(reply);
  access.onBrokerMessage(reply);
  applyProviderAsked();
}

/** "Model" section wiring, called once from options.js's init(). */
export function wireModelSettings() {
  wireModelPicker((model) => setProvider(undefined, model));
  els.modelSave.addEventListener("click", () => setProvider(undefined, els.modelInput.value.trim()));
  els.otherAddressBody.append(baseUrlField.element);
  renderCapLinks();
  setupOpenOnHash();
}
