// First-launch card (docs/DECISIONS.md T51, P20). Pure state logic, no DOM,
// no chrome.* — panel.js feeds it the facts it already tracks and renders the
// result; scripts/lab/g5-panel-state.test.ts covers it.
//
// Two checks, each "ok" | "missing" | "pending":
//   program — the local program answered through Native Messaging. Read off
//             the service worker's connection state: "no-host" is exactly
//             "the native host call failed" (service-worker.js,
//             resolveBrokerKey); "connected"/"handshaking"/"no-token"/
//             "broker-untrusted" all mean a key came back. "disconnected"/
//             "connecting"/"unknown" can't tell yet → pending (the
//             connection banner already names the fix for a stopped broker).
//   model   — provider.status state "ok", or a first complete answer. Only
//             "ko" is "missing": a probe that could not tell ("unknown") stays
//             pending.

import { t } from "../lib/i18n-page.js";

// --- User-facing strings, from _locales/<lang>/messages.json --------------
export const FIRST_RUN_TEXT = {
  title: t("panel_first_run_title"),
  program: {
    ok: t("panel_first_run_program_ok"),
    missing: t("panel_first_run_program_missing"),
    pending: t("panel_first_run_program_pending"),
    action: t("panel_first_run_program_action"),
  },
  model: {
    ok: t("panel_first_run_model_ok"),
    missing: t("panel_first_run_model_missing"),
    pending: t("panel_first_run_model_pending"),
    waiting: t("panel_first_run_model_waiting"),
    action: t("panel_first_run_model_action"),
  },
  marks: { ok: "✓", missing: "✗", pending: "…" },
  markNames: {
    ok: t("panel_first_run_mark_done"),
    missing: t("panel_first_run_mark_todo"),
    pending: t("panel_first_run_mark_pending"),
  },
};

// storage.local key — a preference, never a secret (project rule 17).
export const FIRST_RUN_DONE_KEY = "coati:firstRunDone";
// storage.local key — set true the first time an assistant answer completes
// (panel.js, handleBrokerMessage's "done" case). Unlike FIRST_RUN_DONE_KEY
// (program and model checks met, which providerState "ok" alone can
// satisfy without a real answer), this one only flips on an actual reply —
// it drives the standalone "never connected" notice (U2) and never resets.
export const MODEL_EVER_ANSWERED_KEY = "coati:modelEverAnswered";
// The model menu's "add" opens this Settings guide once a model has answered; before that the welcome tab
// (lib/welcome-tab.js) carries every first-run action.
export const MODEL_TUTORIAL_PATH = "options.html#setup";

const PROGRAM_FOUND_STATES = new Set(["connected", "handshaking", "no-token", "broker-untrusted", "pairing-retry"]);

/**
 * @param {{
 *   connState: string,               // service-worker connection state
 *   providerState: "ok"|"ko"|"unknown"|null, // last provider.status-result state, null = none yet
 *   modelAnswered: boolean,          // a chat/summary reached "done" in this panel
 * }} facts
 */
export function firstRunChecks(facts) {
  const program =
    facts.connState === "no-host" ? "missing" : PROGRAM_FOUND_STATES.has(facts.connState) ? "ok" : "pending";

  let model;
  if (facts.modelAnswered || facts.providerState === "ok") model = "ok";
  else if (facts.providerState === "ko") model = "missing";
  else if (program !== "ok" || facts.connState !== "connected") model = "waiting";
  else model = "pending";

  return { program, model, allMet: program === "ok" && model === "ok" };
}

/** Maps a check value to the mark shown (the "waiting" model state renders
 * as pending: nothing to do about the model until the program answers). */
export function markFor(value) {
  return value === "ok" ? "ok" : value === "missing" ? "missing" : "pending";
}
