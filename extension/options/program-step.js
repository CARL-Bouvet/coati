// Options page — one line about the local program (options.html#setup-program), in the words of
// every other page (lib/labels.js): connected, too old, stopped, not found, or a browser not linked
// yet (lib/program-probe.js). Not found, or not linked yet: a link to the welcome tab's program step,
// which gives the install. Stopped, or not linked yet: why, under the line; the service worker keeps
// trying, so the line changes by itself. Too old: this system's way to update it under the line,
// where every « Update » leads; updated while the page is open, that way stays there, inactive,
// and a green line says the program is up to date.

import { t } from "../lib/i18n-page.js";
import { openWelcome } from "../lib/welcome-tab.js";
import { commandLine } from "../lib/command-line.js";
import { INSTALL_COMMAND, INSTALL_DOC_URL, detectPlatform, programDownloads } from "../lib/program-download.js";
import { CONNECTION_STATUS_LABELS } from "../lib/labels.js";
import { api } from "../lib/browser-compat.js";
import { programProbe, programState, readProgramAnswered, unreached, waitForProgram } from "../lib/program-probe.js";
import { el, externalLink } from "../options-setup.js";

// What the line says under it, for the states that need a sentence.
const WHY = { disconnected: "program_stopped", sandboxed: "welcome_program_sandbox" };
const TOLD = new Set(["connected", "outdated", "disconnected", "no-host", "sandboxed"]);

/** Linux: the install command; Windows, macOS: the installer; another system: the install guide. */
function updateMeans() {
  const means = el("div", "setup-update");
  detectPlatform().then(({ os, arch }) => {
    const downloads = programDownloads(os, arch);
    if (os === "linux") {
      means.append(el("p", "setup-text", t("setup_program_update_command")), commandLine(INSTALL_COMMAND, { primary: true }));
    } else if (downloads.length) {
      const links = el("p", "setup-links");
      for (const { label, url } of downloads) {
        const a = el("a", "c-button c-button--primary", t(label));
        a.href = url;
        a.download = "";
        links.append(a);
      }
      means.append(el("p", "setup-text", t("setup_program_update_download")), links);
    } else {
      means.append(externalLink(INSTALL_DOC_URL, t("setup_program_other")));
    }
  });
  return means;
}

/** @param {{ section: HTMLElement, list: HTMLElement, onShown: (state: string) => void }} root  the section, the <p>
 * receiving the line, and the page's own status (options/model-core.js), given the state the line tells */
export function mountProgramStep({ section, list, onShown }) {
  const status = el("span");
  const link = el("a", "c-text-link", t("program_install"));
  link.href = "#";
  link.addEventListener("click", (event) => {
    event.preventDefault();
    openWelcome("program");
  });
  const install = el("span");
  install.append(" · ", link);
  list.append(status, install);
  const why = el("p", "setup-text");
  list.after(why);
  let means = null;
  // Under the means, a live region that stays empty until the program is updated.
  const updatedLine = el("p", "status-ok");
  updatedLine.setAttribute("role", "status");
  const dot = el("span", "status-dot");
  dot.setAttribute("aria-hidden", "true");
  let last = { state: "unknown", outdated: false };
  // The update ended: a recent enough program answered while its means were shown.
  let updated = false;
  const probe = programProbe(() => render());
  readProgramAnswered().then(render);

  function render() {
    const { state, outdated } = last;
    let shown = programState(state, { outdated, finding: probe.finding });
    if (means && shown === "connected") updated = true;
    // During an update the line stays: a restart's missing or stopped changes nothing above the means.
    else if (means && !updated) shown = "outdated";
    onShown(shown);
    const told = TOLD.has(shown);
    // Once the update is shown, it stays in place through the program's restart.
    section.hidden = !told && !means;
    if (told) status.textContent = CONNECTION_STATUS_LABELS[shown];
    install.hidden = shown !== "no-host" && shown !== "sandboxed";
    why.hidden = !WHY[shown];
    if (WHY[shown]) why.textContent = t(WHY[shown]);
    // Above the sentence, so a restart during the update moves nothing above it.
    if (shown === "outdated" && !means) {
      why.before((means = updateMeans()), updatedLine);
      // Waits for the update as the welcome page waits for the install: a Snap or Flatpak browser has
      // no connection to lose, and would hear of the new program only at the worker's next try.
      waitForProgram({
        probe,
        ask: () => api.runtime.sendMessage({ type: "coati:panel-ready" }).catch(() => {}),
        idle: () => updated || document.hidden,
        missing: () => unreached(last.state),
      });
    }
    if (!means) return;
    // Updated while this page is open: the means stay, inactive; the green line says so while it answers.
    means.inert = updated;
    means.classList.toggle("is-done", updated);
    if (!updated || shown !== "connected") updatedLine.replaceChildren();
    else if (!updatedLine.hasChildNodes()) updatedLine.append(dot, t("setup_program_updated"));
  }

  return {
    /** Every connection state of the page (options.js's applyStatus); `outdated`: connected, but older than this extension. */
    onStatus(state, outdated = false) {
      // The service worker keeps trying: a program that does not answer keeps one steady line, as in the panel.
      if (state === "connecting" && (last.state === "disconnected" || last.state === "no-host")) return;
      last = { state, outdated };
      if (unreached(state)) probe.run();
      render();
    },
    /** options.html#setup-program, and the access block's « Update ». */
    open() {
      section.scrollIntoView?.({ block: "start" });
    },
  };
}
