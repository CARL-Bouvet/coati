// The extension's own tabs the panel sends the user to: the welcome page (the first run's steps)
// and Settings (the way to a model). A tab already open is brought to the front at the right place
// instead of opening another one. Finding it by URL needs no "tabs" permission:
// runtime.getContexts lists the extension's own tabs.
import { api } from "./browser-compat.js";
import { serviceFor } from "./setup-data.js";

const WELCOME_PATH = "welcome/welcome.html";
const SETTINGS_PATH = "options.html";

/** Shows `path#hash` in the extension's tab already open on `path`, else in a new tab. */
async function openTab(path, hash) {
  const base = api.runtime.getURL(path);
  const url = `${base}#${hash}`;
  try {
    const contexts = await api.runtime.getContexts({ contextTypes: ["TAB"] });
    const found = contexts.find((c) => c.documentUrl?.split("#")[0] === base && c.tabId >= 0);
    if (found) {
      await api.tabs.update(found.tabId, { active: true, url });
      if (found.windowId >= 0) await api.windows?.update(found.windowId, { focused: true }).catch(() => {});
      return;
    }
  } catch {
    // getContexts missing (Firefox < 128) or the tab vanished: open a new one.
  }
  api.tabs.create({ url });
}

/** @param {"program"|"access"|"first"|"theme"} step */
export function openWelcome(step) {
  return openTab(WELCOME_PATH, step);
}

/** The one destination of every « Connect a model »: Settings' access block.
 * @param {string | { provider: string, baseUrl?: string }} [target] a Settings hash ("setup-ollama-speedup"),
 *   or the provider whose row opens there (a service of the block, else its own row); none: the block */
export function openModelSetup(target) {
  if (typeof target === "string") return openTab(SETTINGS_PATH, target);
  if (!target?.provider) return openTab(SETTINGS_PATH, "setup");
  return openTab(SETTINGS_PATH, `provider-${serviceFor(target.provider, target.baseUrl)?.id ?? target.provider}`);
}
