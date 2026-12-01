// The ONE API-key entry component, shared by the settings page's
// service rows (options/model-services.js) and the model access block
// (lib/access-block.js). Rules:
//
// - masked field with a show/hide toggle; autocomplete/spellcheck/
//   autocapitalize/autocorrect all off (Chrome's enhanced spellcheck sends
//   typed text to Google);
// - never reads the clipboard (a user paste into the field is the browser's
//   own default behaviour, no paste listener here);
// - the key goes to the local program in ONE `settings.set` message
//   (docs/PROTOCOL.md, `apiKey` is write-only end to end) as soon as it is
//   pasted, on Enter, or when the field loses focus — no button; it is never
//   kept in the extension: no storage, no module/closure copy, the field is
//   cleared right after sending and never refilled — only "Key saved";
// - right after a successful save, a free `settings.test` checks the key and
//   the result is shown in one plain sentence (accepted / refused / expired /
//   no credit / rate-limited), mapped from the result's optional `code`, with
//   the service's keys or credit page when `links` names them; an accepted key whose
//   balance the check cannot see (`creditUnchecked`) says so under the sentence;
// - "Delete the key" (two-step confirm, no native dialog) sends `apiKey: ""`.
//
// `provider` is always sent with the key: the broker binds a key to
// `patch.provider ?? active provider` (broker/src/server.ts applySettings),
// so naming it explicitly guarantees the key reaches the service it was
// typed for.

import { t } from "./i18n-page.js";
import { serviceFor } from "./setup-data.js";

const DELETE_CONFIRM_MS = 5000;

/** A token the service says is never an API key (`rejectPrefix`, e.g. a subscription token). */
export function isSubscriptionToken(provider, baseUrl, key) {
  const reject = serviceFor(provider, baseUrl)?.rejectPrefix;
  return Boolean(reject) && key.startsWith(reject);
}

/** True when `key` can be a key for the service: no whitespace, and the
 * service's own prefix where it has one (the local program re-checks). */
export function isValidKeyFormat(provider, baseUrl, key) {
  if (!key || /\s/.test(key) || isSubscriptionToken(provider, baseUrl, key)) return false;
  return key.startsWith(serviceFor(provider, baseUrl)?.keyPrefix ?? "");
}

/** `settings.test-result.code` -> one sentence saying what to do on the
 * settings page (the panel's own texts say "go to the settings"). */
function describeTestFailure(code, brokerMessage) {
  switch (code) {
    case "auth-required":
      return t("keyInput_refused");
    case "auth-expired":
      return t("keyInput_fail_expired");
    case "quota-exceeded":
      return t("keyInput_fail_credit");
    case "rate-limited":
      return t("keyInput_fail_busy");
    case "model-unavailable":
      return brokerMessage ? `${t("common_error_model_unavailable")} ${brokerMessage}` : t("common_error_model_unavailable");
    default:
      // Absent or unknown code (an older broker, a module's own code): the
      // broker's own sentence is already localized and names the remedy.
      return brokerMessage || t("keyInput_test_failed");
  }
}

/**
 * @param {object} opts
 * @param {string} opts.provider        broker provider id ("claude-api", "openai-compat", …)
 * @param {(payload: object) => void} opts.send  sends one client message to the broker
 * @param {() => string} opts.newId     fresh request id
 * @param {string} [opts.placeholder]   placeholder when no key is stored yet
 * @param {string} [opts.limitsUrl]     paid provider: page where a monthly cap is set
 * @param {() => (string|undefined)} [opts.getBaseUrl]  address of an openai-compat service (selects the key format)
 * @param {{ keysUrl?: string, billingUrl?: string, name: string }} [opts.links]  the service's pages, linked from a failure
 * @param {string[]} [opts.notes]       the service's own warnings, first under the field
 * @param {(result: object) => void} [opts.onVerified]  called with each `settings.test-result`
 * @returns {{ element: HTMLElement, update(entry: object|null): void,
 *   handleBrokerMessage(message: object): void, setConnected(connected: boolean): void,
 *   verify(opts?: { recheck?: boolean }): void }}
 */
export function createKeyInput({ provider, send, newId, placeholder, limitsUrl, getBaseUrl, links, notes: serviceNotes = [], onVerified }) {
  let configured = false;
  let connected = true;
  // "idle" | "saving" | "verifying" | "accepted" | "failed" | "save-failed" | "deleting" | "deleted"
  let state = "idle";
  let failureText = "";
  let failureCode = null;
  let creditUnchecked = false;
  let saveId = null;
  let testId = null;
  let deleteConfirmPending = false;
  let deleteConfirmTimer = null;

  const root = document.createElement("div");
  root.className = "key-input";

  const row = document.createElement("div");
  row.className = "key-input-row";

  const input = document.createElement("input");
  input.type = "password";
  input.className = "c-field c-input key-input-field";
  input.setAttribute("autocomplete", "off");
  input.setAttribute("spellcheck", "false");
  input.setAttribute("autocapitalize", "off");
  input.setAttribute("autocorrect", "off");
  input.setAttribute("aria-label", t("keyInput_label"));

  const reveal = document.createElement("button");
  reveal.type = "button";
  reveal.className = "c-button key-input-reveal";
  reveal.setAttribute("aria-pressed", "false");
  reveal.textContent = t("keyInput_show");
  reveal.addEventListener("click", () => setRevealed(input.type === "password"));

  // Sent when pasted (the browser's own paste: the clipboard is never read
  // here), on Enter, or on leaving the field for another control of the page
  // with a well-formed key — not for "Show", another window (the user went
  // to copy the key) or a re-render.
  input.addEventListener("input", (event) => {
    if (event.inputType === "insertFromPaste" || event.inputType === "insertFromDrop") submit();
  });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      submit();
    }
  });
  input.addEventListener("blur", (event) => {
    if (event.relatedTarget === reveal || !document.hasFocus() || !input.isConnected) return;
    if (isValidKeyFormat(provider, getBaseUrl?.(), input.value.trim())) submit();
  });

  row.append(input, reveal);

  const statusRow = document.createElement("div");
  statusRow.className = "key-input-status-row";

  const status = document.createElement("p");
  status.className = "key-input-status";
  status.setAttribute("role", "status");
  const statusMark = document.createElement("span");
  statusMark.className = "key-input-mark";
  statusMark.setAttribute("aria-hidden", "true");
  const statusText = document.createElement("span");
  statusText.className = "key-input-status-text";
  const statusDetail = document.createElement("span");
  statusDetail.className = "key-input-status-detail";
  const statusBody = document.createElement("span");
  statusBody.append(statusText, statusDetail);
  status.append(statusMark, statusBody);

  const retry = document.createElement("button");
  retry.type = "button";
  retry.className = "c-button key-input-retry";
  retry.textContent = t("keyInput_retry");
  retry.addEventListener("click", () => verify());

  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "c-button c-button--danger key-input-delete";
  remove.textContent = t("keyInput_delete");
  remove.addEventListener("click", onDeleteClick);

  // The remedy, the one main action of a failed check: the keys page (refused or expired),
  // the credit page (no credit).
  const fix = document.createElement("a");
  fix.className = "c-button c-button--primary key-input-fix";
  fix.target = "_blank";
  fix.rel = "noopener noreferrer";

  statusRow.append(status, fix, retry, remove);

  const notes = document.createElement("ul");
  notes.className = "key-input-notes";
  for (const text of serviceNotes) addNote(text);
  addNote(t("keyInput_note_storage"));
  addNote(t("keyInput_note_never_share"));
  if (limitsUrl) {
    const li = addNote(t("keyInput_note_spending_cap"));
    li.append(" ");
    const link = document.createElement("a");
    link.className = "c-text-link";
    link.href = limitsUrl;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = t("keyInput_spending_cap_link");
    li.appendChild(link);
  }

  root.append(row, statusRow, notes);
  render();

  function addNote(text) {
    const li = document.createElement("li");
    li.textContent = text;
    notes.appendChild(li);
    return li;
  }

  function setRevealed(revealed) {
    input.type = revealed ? "text" : "password";
    reveal.setAttribute("aria-pressed", String(revealed));
    reveal.textContent = revealed ? t("keyInput_hide") : t("keyInput_show");
  }

  /** The `settings.set` body for this key. An openai-compat key always travels with the address
   * it belongs to, so the program never binds it to whichever service is active. */
  function keyMessage(apiKey) {
    return { type: "settings.set", id: saveId, provider, apiKey, ...(provider === "openai-compat" ? { baseUrl: getBaseUrl?.() } : {}) };
  }

  function submit() {
    if (provider === "openai-compat" && !getBaseUrl?.()) return;
    const value = input.value.trim();
    // Field cleared and re-masked whatever happens next: the key must not
    // stay visible or selectable once it has left for the broker.
    input.value = "";
    setRevealed(false);
    if (!value || !connected) return;
    if (!isValidKeyFormat(provider, getBaseUrl?.(), value)) {
      state = "save-failed";
      failureText = t(isSubscriptionToken(provider, getBaseUrl?.(), value) ? "keyInput_subscription_token" : "keyInput_bad_format");
      render();
      return;
    }
    saveId = newId();
    state = "saving";
    render();
    send(keyMessage(value));
  }

  /** `recheck`: the service's models are asked again, not read from the last check (a save,
   * « Retry », a sign-in return); false when a row opens on a saved key. */
  function verify({ recheck = true } = {}) {
    if (!connected) return;
    testId = newId();
    state = "verifying";
    render();
    send({ type: "settings.test", id: testId, provider, ...(provider === "openai-compat" ? { baseUrl: getBaseUrl?.() } : {}), ...(recheck ? { recheck: true } : {}) });
  }

  function onDeleteClick() {
    if (!deleteConfirmPending) {
      deleteConfirmPending = true;
      remove.textContent = t("keyInput_delete_confirm");
      remove.classList.add("is-armed");
      deleteConfirmTimer = setTimeout(resetDeleteConfirm, DELETE_CONFIRM_MS);
      return;
    }
    resetDeleteConfirm();
    saveId = newId();
    state = "deleting";
    render();
    send(keyMessage(""));
  }

  function resetDeleteConfirm() {
    deleteConfirmPending = false;
    clearTimeout(deleteConfirmTimer);
    remove.textContent = t("keyInput_delete");
    remove.classList.remove("is-armed");
  }

  /** Whether the local program holds a key for this provider (for openai-compat: for this
   * field's service, active or not). */
  function keyStored(settings) {
    if (provider === "openai-compat") {
      return Boolean(settings?.services?.some((svc) => svc.baseUrl === getBaseUrl?.() && svc.hasKey));
    }
    return Boolean((settings?.available ?? []).find((p) => p.id === provider)?.configured);
  }

  function handleBrokerMessage(message) {
    if (!message) return;
    if (message.type === "settings" && saveId && (message.id === saveId || !message.id)) {
      saveId = null;
      configured = keyStored(message);
      if (state === "saving") {
        if (configured) {
          verify();
          return;
        }
        // e.g. openai-compat with no address yet: nowhere to bind the key.
        state = "save-failed";
        failureText = t("keyInput_save_failed");
      } else if (state === "deleting") {
        state = configured ? "save-failed" : "deleted";
        failureText = t("keyInput_save_failed");
      }
      render();
      return;
    }
    if (message.type === "error" && saveId && message.id === saveId) {
      saveId = null;
      state = "save-failed";
      failureText = message.message ? `${t("keyInput_save_failed")} ${message.message}` : t("keyInput_save_failed");
      render();
      return;
    }
    if (message.type === "settings.test-result" && testId && message.id === testId) {
      testId = null;
      creditUnchecked = Boolean(message.ok && message.creditUnchecked);
      if (message.ok) {
        state = "accepted";
      } else {
        state = "failed";
        failureCode = message.code ?? null;
        failureText = describeTestFailure(message.code, message.message);
      }
      render();
      onVerified?.(message);
    }
  }

  /** Latest `settings.available[]` entry for this provider (or null). Never
   * resets an in-flight save/verification — only the "configured" flag. */
  function update(entry) {
    configured = Boolean(entry?.configured);
    if (state === "deleted" && configured) state = "idle";
    render();
  }

  function setConnected(value) {
    connected = Boolean(value);
    render();
  }

  function render() {
    const busy = state === "saving" || state === "verifying" || state === "deleting";
    input.placeholder = configured ? t("keyInput_placeholder_replace") : (placeholder ?? t("keyInput_placeholder"));
    input.disabled = !connected;
    reveal.disabled = !connected;

    let mark = "";
    let text = "";
    let detail = "";
    let tone = "neutral";
    switch (state) {
      case "saving":
        text = t("keyInput_saving");
        break;
      case "verifying":
        mark = "✓"; // i18n-allow: symbol, not a word
        text = t("keyInput_verifying");
        break;
      case "accepted":
        mark = "✓"; // i18n-allow: symbol, not a word
        text = `${t("keyInput_saved")} · ${t("keyInput_accepted")}`;
        detail = creditUnchecked ? t("options_credit_unchecked") : "";
        tone = "ok";
        break;
      case "failed":
        mark = "!";
        text = failureText;
        tone = "error";
        break;
      case "save-failed":
        mark = "!";
        text = failureText;
        tone = "error";
        break;
      case "deleting":
        text = t("keyInput_saving");
        break;
      case "deleted":
        text = t("keyInput_deleted");
        break;
      default:
        if (configured) {
          mark = "✓"; // i18n-allow: symbol, not a word
          text = t("keyInput_saved");
          tone = "ok";
        } else if (!connected) {
          text = t("keyInput_not_connected");
        }
    }
    if (!connected && !busy && state !== "accepted") {
      text = configured ? `${t("keyInput_saved")} · ${t("keyInput_not_connected")}` : t("keyInput_not_connected");
      mark = configured ? "✓" : ""; // i18n-allow: symbol, not a word
      tone = "neutral";
    }
    status.dataset.tone = tone;
    root.dataset.state = state;
    statusMark.textContent = mark;
    statusText.textContent = text;
    statusDetail.textContent = detail;
    status.hidden = !text;
    const fixUrl = state !== "failed" ? null : failureCode === "quota-exceeded" ? links?.billingUrl : ["auth-required", "auth-expired"].includes(failureCode) ? links?.keysUrl : null;
    fix.hidden = !fixUrl;
    if (fixUrl) {
      fix.href = fixUrl;
      fix.textContent = failureCode === "quota-exceeded" ? t("options_service_billing_link") : t("options_service_keys_link", [links.name]);
    }
    retry.hidden = !(connected && configured && state === "failed");
    remove.hidden = !(connected && configured && !busy);
    statusRow.hidden = status.hidden && fix.hidden && retry.hidden && remove.hidden;
  }

  return { element: root, update, handleBrokerMessage, setConnected, verify };
}
