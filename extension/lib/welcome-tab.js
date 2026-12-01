// The welcome tab is the one place of the first run: every button that sends
// the client there brings the tab already open to the front, at the right
// step, instead of opening another one. Finding it by URL needs no "tabs"
// permission: runtime.getContexts lists the extension's own tabs. "update"
// is not a step: the program's update alone, for a program older than the
// extension, without the first run around it.
import { api } from "./browser-compat.js";

const WELCOME_PATH = "welcome/welcome.html";

/** @param {"program"|"access"|"first"|"theme"|"update"} step */
export async function openWelcome(step) {
  const base = api.runtime.getURL(WELCOME_PATH);
  const url = `${base}#${step}`;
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
