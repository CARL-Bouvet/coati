// Options page — one line about the local program: "connected", "to update" or
// "not found", and unless it is connected and recent enough, a link to the welcome
// tab: its program step to install it, its update for an older one
// (options.html#setup-program shows that line).

import { t } from "../lib/i18n-page.js";
import { openWelcome } from "../lib/welcome-tab.js";
import { el } from "../options-setup.js";

/** @param {{ section: HTMLElement, list: HTMLElement }} root  the section, and the <p> receiving the line */
export function mountProgramStep({ section, list }) {
  const status = el("span");
  let updating = false;
  const link = el("a", "c-text-link", t("setup_program_install_link"));
  link.href = "#";
  link.addEventListener("click", (event) => {
    event.preventDefault();
    openWelcome(updating ? "update" : "program");
  });
  const install = el("span");
  install.append(" · ", link);
  list.append(status, install);

  return {
    /** Every connection state of the page (options.js's applyStatus); `outdated`: connected, but older than this extension. */
    onStatus(state, outdated = false) {
      const known = state === "connected" || state === "no-host";
      updating = outdated;
      section.hidden = !known;
      if (known) status.textContent = t(state !== "connected" ? "setup_program_line_missing" : outdated ? "setup_program_line_outdated" : "setup_program_line_ok");
      link.textContent = t(outdated ? "program_update" : "setup_program_install_link");
      install.hidden = state === "connected" && !outdated;
    },
    /** options.html#setup-program. */
    open() {
      section.scrollIntoView?.({ block: "start" });
    },
  };
}
