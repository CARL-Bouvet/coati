// One-click sign-in, used by the way to a model (lib/access-block.js, welcome page and
// settings): the button, the oauth.start request, the "waiting" / "failed" line (failed to
// start, or reported later by the program's oauth.failed), and ChatGPT's two moments (sign in,
// then allow the plan). ChatGPT has no key to fall back on: its failure never mentions one.
// The key never passes here: the local program keeps it and pushes fresh settings.
// Classes are the shared ones (components.css); no innerHTML.

import { api } from "./browser-compat.js";

// The address the local program may hand back to open, per sign-in service.
const OAUTH_URL_PREFIX = {
  openrouter: "https://openrouter.ai/auth?",
  chatgpt: "https://auth.openai.com/api/accounts/authorize?",
};
// oauth.failed reasons with their own ChatGPT sentence: setup_oauth_chatgpt_denied, _expired,
// _refused, _unreachable. Any other reason: the failure line alone.
const CHATGPT_REASONS = ["denied", "expired", "refused", "unreachable"];

function node(tag, className, text) {
  const element = document.createElement(tag);
  element.className = className;
  if (text != null) element.textContent = text;
  return element;
}

/**
 * @param {object} opts
 * @param {{ oauth: string, name: string }} opts.service  an ONLINE_PROVIDERS entry with `oauth`
 * @param {boolean} [opts.consent]       ChatGPT: the "allow my plan" button instead of the sign-in
 * @param {(payload: object) => void} opts.send
 * @param {() => string} opts.newId
 * @param {(key: string, subs?: string[]) => string} opts.t
 * @param {() => boolean} opts.isConnected  the button is off while the local program is away
 * @param {() => void} [opts.onStarted]  the sign-in tab was opened
 * @param {() => void} [opts.onFailed]   the program could not start it, or reported it failed
 * @param {() => void} [opts.onOutdated] the program does not know the service (bad-request): too old
 * @returns {{ element: HTMLElement, button: HTMLButtonElement, handleBrokerMessage(message: object): void }}
 */
export function createOauthSignIn({ service, consent = false, send, newId, t, isConnected, onStarted, onFailed, onOutdated }) {
  const element = node("div", "c-oauth");
  const button = node("button", "c-button c-button--primary", consent ? t("setup_chatgpt_allow_button") : t("setup_oauth_signin", [service.name]));
  button.type = "button";
  button.disabled = !isConnected();
  const status = node("p", "c-note");
  status.setAttribute("aria-live", "polite");
  let requestId = null;
  // The sign-in tab is open: the program's oauth.failed for this service is ours.
  let waiting = false;
  button.addEventListener("click", () => {
    button.disabled = true;
    requestId = newId();
    const payload = { type: "oauth.start", id: requestId, service: service.oauth };
    if (consent) payload.consent = true;
    send(payload);
  });
  element.append(button, status);

  /** `reason`: the oauth.failed reason, when the program reported the failure after the tab opened. */
  function fail(reported, reason) {
    waiting = false;
    if (service.oauth === "chatgpt") {
      status.textContent = t("setup_oauth_chatgpt_failed");
      if (CHATGPT_REASONS.includes(reason)) status.append(" ", t(`setup_oauth_chatgpt_${reason}`));
      button.textContent = t("panel_retry_now");
    } else status.textContent = t(reported ? "setup_oauth_failed_reported" : "setup_oauth_failed");
    onFailed?.();
  }

  function handleBrokerMessage(message) {
    if (message?.type === "oauth.failed") {
      if (waiting && message.service === service.oauth) fail(true, message.reason);
      return;
    }
    if (!requestId || message?.id !== requestId) return;
    requestId = null;
    button.disabled = !isConnected();
    if (message.type === "oauth.started" && typeof message.url === "string" && message.url.startsWith(OAUTH_URL_PREFIX[service.oauth])) {
      waiting = true;
      status.textContent = t("setup_oauth_waiting");
      api.tabs.create({ url: message.url });
      onStarted?.();
    } else if (message.type === "error" && message.code === "bad-request" && onOutdated) {
      onOutdated();
    } else fail(false);
  }
  return { element, button, handleBrokerMessage };
}

/**
 * ChatGPT, not yet usable: the sign-in, then the plan's consent. Empty once both are done.
 * @param {object|null} account  `settings.account` while ChatGPT is the active service
 * @param {(opts?: { consent?: boolean }) => { element: HTMLElement }} makeSignIn
 * @returns {HTMLElement[]}
 */
export function chatgptSignInNodes(account, makeSignIn, t) {
  if (!account?.signedIn) {
    const nodes = [makeSignIn().element];
    if (account?.revokeUnconfirmed) nodes.push(node("p", "c-note", t("setup_chatgpt_revoke_unconfirmed")));
    return nodes;
  }
  if (!account.planUsage) return [node("p", "c-note", t("setup_chatgpt_allow_plan")), makeSignIn({ consent: true }).element];
  return [];
}
