// "Speed up Ollama", the settings page's fold under "On this computer"
// (options.html#setup-ollama-speedup, the panel's slow-answer tip), and the
// small DOM helpers the options/*.js modules share. No innerHTML.

import { t } from "./lib/i18n-page.js";
import { commandLine } from "./lib/command-line.js";
import { OLLAMA_SPEEDUP } from "./lib/setup-data.js";

const OS_NAMES = { windows: "Windows", mac: "macOS", linux: "Linux" };

/** "windows" | "mac" | "linux" | null — from User-Agent Client Hints when
 * available (Chromium), else the legacy navigator.platform (Firefox). */
export function detectOs(nav = globalThis.navigator) {
  const raw = String(nav?.userAgentData?.platform || nav?.platform || "").toLowerCase();
  if (raw.startsWith("win")) return "windows";
  if (raw.startsWith("mac")) return "mac";
  if (raw.includes("linux") && !raw.includes("android")) return "linux";
  return null;
}

function uiLocale() {
  return (document.documentElement.lang || "fr").replace("_", "-");
}

export function formatUsd(amount) {
  try {
    return new Intl.NumberFormat(uiLocale(), {
      style: "currency",
      currency: "USD",
      maximumSignificantDigits: 1,
    }).format(amount);
  } catch {
    return `$${amount}`;
  }
}

// --- Tiny DOM helper (this file only) -----------------------------------------

export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

export function externalLink(href, text, className = "c-text-link") {
  const a = el("a", className, text);
  a.href = href;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  return a;
}

/** A fold (<details>) with the page's shared chevron style (options.css .fold). */
function fold(id, title, className = "fold") {
  const details = el("details", className);
  if (id) details.id = id;
  const summary = el("summary", null, title);
  const body = el("div", "fold-body");
  details.append(summary, body);
  return { details, summary, body };
}

/** The "Speed up Ollama" fold; `open()` unfolds it and brings it into view. */
export function mountOllamaSpeedup() {
  const os = detectOs();
  // When it helps, then this machine's OS first, then how to check it worked.
  const speedupFold = fold("setupOllamaSpeedup", t("setup_speedup_title"), "fold setup-speedup");
  const speedup = speedupFold.details;
  const speedupSummary = speedupFold.summary;
  const speedupBody = speedupFold.body;
  speedupBody.append(el("p", "setup-text", t("setup_speedup_when")), el("p", "setup-text", t("setup_speedup_intro")));
  const otherOs = Object.keys(OS_NAMES).filter((key) => key !== os);
  if (os) {
    speedupBody.append(speedupOsBlock(os));
    const otherSystems = el("details", "fold fold--inner setup-speedup-others");
    const otherSystemsBody = el("div", "fold-body");
    otherSystems.append(el("summary", null, t("setup_speedup_other_os")), otherSystemsBody);
    for (const key of otherOs) otherSystemsBody.append(speedupOsBlock(key));
    speedupBody.append(otherSystems);
  } else {
    for (const key of Object.keys(OS_NAMES)) speedupBody.append(speedupOsBlock(key));
  }
  speedupBody.append(el("p", "setup-text", t("setup_speedup_check")));
  const speedupLinks = el("p", "setup-links");
  speedupLinks.append(
    externalLink(OLLAMA_SPEEDUP.faqUrl, t("setup_speedup_faq")),
    externalLink(OLLAMA_SPEEDUP.issueUrl, t("setup_speedup_report")),
  );
  speedupBody.append(speedupLinks);

  function speedupOsBlock(key) {
    const section = el("section", "setup-speedup-os");
    section.dataset.os = key;
    section.append(el("h4", "setup-speedup-os-title", OS_NAMES[key]));
    let list;
    const newList = (title) => {
      if (title) section.append(el("h5", "setup-speedup-case-title", title));
      list = el("ol", "setup-os-list setup-speedup-steps");
      section.append(list);
    };
    const step = (text, ...extra) => {
      const li = el("li", null);
      li.append(el("p", "setup-text", text), ...extra);
      list.append(li);
    };
    const env = OLLAMA_SPEEDUP.env;
    if (key === "linux") {
      newList(t("setup_speedup_linux_service"));
      step(t("setup_speedup_linux_edit"), commandLine(OLLAMA_SPEEDUP.linuxEditCommand));
      const lines = ["[Service]", ...env.map(([name, value]) => `Environment="${name}=${value}"`)].join("\n");
      step(t("setup_speedup_linux_add"), commandLine(lines, { block: true }));
      step(t("setup_speedup_linux_restart"), commandLine(OLLAMA_SPEEDUP.linuxRestartCommand));
      newList(t("setup_speedup_linux_manual"));
      const serve = [...env.map(([name, value]) => `${name}=${value}`), "ollama serve"].join(" ");
      step(t("setup_speedup_linux_manual_step"), commandLine(serve));
    } else if (key === "mac") {
      newList();
      step(t("setup_speedup_mac_set"), ...env.map(([name, value]) => commandLine(`launchctl setenv ${name} ${value}`)));
      step(t("setup_speedup_mac_restart"));
    } else {
      newList();
      step(t("setup_speedup_win_open"));
      const rows = env.map(([name, value]) => {
        const row = el("div", "setup-env-row");
        row.append(commandLine(name), el("span", "setup-env-value", t("setup_speedup_win_value", [value])));
        return row;
      });
      step(t("setup_speedup_win_add"), ...rows);
      step(t("setup_speedup_win_restart"));
    }
    return section;
  }

  return {
    element: speedup,
    open() {
      speedup.open = true;
      speedup.scrollIntoView?.({ block: "start" });
      // Keyboard users land here; the ring would frame the title as if it had been clicked.
      speedupSummary.focus({ preventScroll: true, focusVisible: false });
    },
  };
}
