// Welcome page (docs/DECISIONS.md T51) — opened once by the service worker's
// runtime.onInstalled when reason === "install", never on an update. One
// accordion, one step open at a time, moving on by itself: install the local
// program (direct download for this system, detected live), pick a model
// access, ask a first question (pin the icon), and an optional colour theme
// that recolours this page at once and is kept in storage ("uiTheme").
// "coati:welcomeStep" (a step id) is only set by the lab, to review each step.
// #update (lib/welcome-tab.js): a program older than the extension, updated
// alone: step 1's download under its own title, no other step, nothing stored
// or set, then « Back » once the program is recent enough.

import { api, IS_GECKO } from "../lib/browser-compat.js";
import { t, setDocumentLanguage, reloadOnLanguageChange } from "../lib/i18n-page.js";
import { mountLanguageSelector } from "../lib/language-selector.js";
import { initTheme, buildThemeMenu } from "../lib/theme-pref.js";
import { createIcon } from "../lib/icons.js";
import { commandLine } from "../lib/command-line.js";
import { mountAccessBlock } from "../lib/access-block.js";
import { HELP_KEYS, INSTALL_DOC_URL, SNAP_DOC_URL, detectPlatform, programDownloads, programOutdated } from "../lib/program-download.js";

const STEP_IDS = ["program", "access", "first", "theme"];
// A shell command, not text: it stays out of the locales.
const INSTALL_COMMAND = "curl -fsSL https://getcoati.com/install.sh | sh"; // i18n-allow: shell command
const POLL_MS = 2000;
const ADVANCE_MS = 1500;
const LATE_MS = 120_000;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function link(className, text, href, external) {
  const a = el("a", className, text);
  a.href = href;
  if (external) {
    a.target = "_blank";
    a.rel = "noopener noreferrer";
  } else a.download = "";
  return a;
}

// The lab bundles this page as a classic script: no top-level await.
async function start() {
  await initTheme();
  // The hash stays: a reload is still the update.
  const updating = location.hash === "#update";
  const stored = updating ? {} : await api.storage.local.get("coati:welcomeStep").catch(() => ({}));

  setDocumentLanguage();
  document.title = t(updating ? "welcome_update_title" : "welcome_title");
  mountLanguageSelector(document.getElementById("langSelectorMount"));
  // An update is titled as one, without the first run's presentation.
  document.getElementById("welcomeTitle").textContent = t(updating ? "welcome_update_title" : "welcome_title");
  for (const [id, key] of [["welcomeLead", "welcome_lead"], ["welcomeLeadPrivacy", "welcome_lead_privacy"], ["welcomeLeadServer", "welcome_lead_server"]]) {
    const lead = document.getElementById(id);
    lead.textContent = t(key);
    lead.hidden = updating;
  }
  document.getElementById("welcomeSource").textContent = t("welcome_source_link");
  document.getElementById("welcomeLicence").textContent = t("welcome_licence");

  // --- Connection state: same messages as the options page (options.js) -------
  const initial = await api.runtime.sendMessage({ type: "coati:get-status" }).catch(() => null);
  let status = initial?.state ?? "unknown";
  // hello-ok.version: a program that answers but is older than the extension is not done.
  let version = initial?.version;
  const outdated = () => status === "connected" && programOutdated(version);
  const ready = () => status === "connected" && !outdated();
  const statusLine = el("p", "welcome-status");
  statusLine.setAttribute("role", "status");
  const statusText = el("span");
  const spinner = el("span", "welcome-spinner");
  spinner.setAttribute("aria-hidden", "true");
  statusLine.append(spinner, statusText);
  // The system's help (Windows, macOS), and whether two minutes went by without the program.
  let help = null;
  let late = false;

  // --- Step 1: the installer for this system, its help, then the live status ---
  const programText = el("p", "welcome-step-text");
  // Linux only: a recent program that listens while the browser cannot start it, even once it has
  // connected this browser, means a sandboxed browser (Snap, Flatpak).
  const sandboxNote = el("p", "welcome-step-text", t("welcome_program_sandbox"));
  sandboxNote.id = "welcomeSandboxNote";
  sandboxNote.hidden = true;
  sandboxNote.append(" ", link("c-text-link", t("welcome_program_snap_link"), SNAP_DOC_URL, true));
  let probing = false;
  // After each failed attempt to start the program, the program that listens is asked (docs/PROTOCOL.md
  // "Handshake `v: 2`"): a recent one answers, an older one refuses. Two answers in a row show the
  // sandbox note, so a normal install does not flash it.
  let found = 0;
  let refused = false;
  function probeProgram() {
    if (status !== "no-host" || !sandboxNote.hidden || probing) return;
    probing = true;
    const ws = new WebSocket("ws://127.0.0.1:8787/ws");
    ws.onopen = () => ws.send(JSON.stringify({ type: "probe" }));
    ws.onmessage = (event) => {
      ws.close();
      let reply = null;
      try {
        reply = JSON.parse(event.data);
      } catch {
        // not a program of ours
      }
      refused = reply?.type !== "probe-ok";
      found = refused ? 0 : found + 1;
      sandboxNote.hidden = found < 2 || status === "connected";
      view.render();
    };
    ws.onerror = () => {
      found = 0;
      refused = false;
    };
    ws.onclose = () => (probing = false);
  }
  function programBody() {
    const body = el("div", "welcome-body welcome-program");
    const get = el("div", "welcome-get");
    body.append(programText, get, statusLine);
    detectPlatform().then(({ os, arch }) => {
      const downloads = programDownloads(os, arch).map(({ label, url }) => link("c-button c-button--primary c-button--large", t(label), url));
      if (os === "linux") {
        // The command covers every distribution; the packages are the other way.
        const packages = el("p", "welcome-packages", t("welcome_program_linux_packages"));
        for (const a of downloads) a.className = "c-text-link";
        packages.append(...downloads);
        get.append(el("p", null, t("welcome_program_linux_command")), commandLine(INSTALL_COMMAND, { primary: true }), packages, el("p", "welcome-note", t("welcome_program_linux_open")));
        get.after(sandboxNote);
      } else if (downloads.length) {
        get.append(...downloads);
      } else {
        get.append(link("c-text-link", t("setup_program_other"), INSTALL_DOC_URL, true));
      }
      if (!HELP_KEYS[os]) return;
      // The system's warnings, folded; opened by the download they follow, or after two minutes.
      help = el("details", "welcome-fold");
      const list = el("ol", "welcome-list-text");
      for (const key of HELP_KEYS[os]) list.append(el("li", null, t(key)));
      help.append(el("summary", null, t("setup_program_help_title")), list);
      for (const a of downloads) a.addEventListener("click", () => (help.open = true));
      get.after(help);
    });
    return body;
  }

  /** Step 1's text and status line. An outdated program: the line above the download says it, the
   * polling goes on silently. */
  function renderProgram() {
    // Older: it answers the extension (version), or it refuses the probe while the browser cannot start it.
    const tooOld = outdated() || (status === "no-host" && refused);
    programText.textContent = t(updating || tooOld ? "program_outdated" : "welcome_step_program_text");
    statusLine.hidden = tooOld;
    statusText.textContent = t(
      status === "connected" ? "setup_program_ok" : !late ? "setup_program_waiting" : help ? "welcome_program_late_help" : "welcome_program_late",
    );
    statusLine.dataset.state = status === "connected" ? "ok" : "waiting";
    if (status === "connected") sandboxNote.hidden = true;
  }

  const view = updating ? mountUpdate() : mountSteps();

  // --- #update: step 1 alone, in an open card under the page's title, then its end ---
  function mountUpdate() {
    const section = el("section", "welcome-step welcome-update");
    section.dataset.state = "current";
    section.setAttribute("aria-labelledby", "welcomeTitle");
    const program = programBody();
    const done = el("div", "welcome-body welcome-update-done");
    const doneText = el("p", "welcome-step-text");
    doneText.setAttribute("role", "status");
    const back = el("button", "c-button c-button--primary", t("welcome_update_back"));
    back.type = "button";
    back.addEventListener("click", () =>
      api.tabs
        .getCurrent()
        .then((tab) => tab && api.tabs.remove(tab.id))
        .catch(() => {}),
    );
    done.append(doneText, back);
    const panel = el("div", "welcome-panel");
    panel.append(program, done);
    section.append(panel);
    document.getElementById("welcomeSteps").append(section);
    // Asked for a step: the first run, from that step.
    addEventListener("hashchange", () => location.reload());
    return {
      render() {
        renderProgram();
        program.hidden = ready();
        done.hidden = !ready();
        if (ready()) doneText.textContent = t("welcome_update_done", [version]);
      },
      onStatus() {},
    };
  }

  // --- The first run: one accordion ---------------------------------------------
  function mountSteps() {
    // Step 2: the way to a model (lib/access-block.js), under the step's own heading.
    const access = mountAccessBlock({
      send: (payload) => api.runtime.sendMessage({ type: "coati:client-message", payload }).catch(() => {}),
      newId: () => `welcome-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      titled: false,
    });

    // Step 3: pin the icon, then use it on any page.
    function firstBody() {
      const list = el("ol", "welcome-list-text");
      const suffix = IS_GECKO ? "gecko" : "chromium";
      for (const key of ["welcome_pin_step1", `welcome_pin_step2_${suffix}`, "welcome_pin_step3"]) list.append(el("li", null, t(key)));
      return list;
    }

    function themeBody() {
      const body = el("div", "welcome-body");
      body.append(el("p", "welcome-step-text", t("welcome_step_theme_text")), buildThemeMenu(t));
      return body;
    }

    const BODIES = { program: programBody, access: () => access.element, first: firstBody, theme: themeBody };

    const passed = new Set();
    const startStep = STEP_IDS.indexOf(stored["coati:welcomeStep"]);
    // #program / #access / #first: the panel and Settings bring this tab back on a
    // step (lib/welcome-tab.js). The hash is read then dropped, so asking for the
    // same step again changes it again and fires hashchange.
    function takeHashStep() {
      const i = STEP_IDS.indexOf(location.hash.slice(1));
      if (i >= 0) history.replaceState(null, "", location.pathname + location.search);
      return i;
    }
    const hashStep = takeHashStep();
    let open = hashStep >= 0 ? hashStep : startStep >= 0 ? startStep : ready() ? 1 : 0;

    const list = el("ol", "welcome-list");
    document.getElementById("welcomeSteps").append(list);

    const steps = STEP_IDS.map((id, i) => {
      const li = el("li", "welcome-step");
      const mark = el("span", "welcome-mark");
      mark.setAttribute("aria-hidden", "true");
      const label = el("span", "welcome-step-label");
      label.append(el("span", "welcome-step-title", t(`welcome_step_${id}_title`)));
      if (id === "theme") label.append(el("small", "welcome-optional", t("welcome_step_optional")));
      const sr = el("span", "welcome-sr");
      label.append(sr);
      const head = el("h2", "welcome-step-head");
      const panel = el("div", "welcome-panel");
      panel.id = `welcomePanel-${id}`;
      panel.append(BODIES[id]());
      const toggle = el("button", "welcome-toggle");
      toggle.type = "button";
      const chevron = createIcon("chevron-down");
      chevron.classList.add("welcome-chevron");
      toggle.append(mark, label, chevron);
      toggle.setAttribute("aria-controls", panel.id);
      toggle.addEventListener("click", () => go(open === i ? -1 : i));
      head.append(toggle);
      li.append(head, panel);
      list.append(li);
      return { li, head, toggle, panel, mark, sr };
    });

    function stepState(i) {
      if (i === open) return "current";
      return (i === 0 ? ready() : passed.has(i)) ? "done" : "todo";
    }

    function render() {
      steps.forEach((step, i) => {
        const state = stepState(i);
        step.li.dataset.state = state;
        step.mark.textContent = state === "done" ? "" : String(i + 1);
        step.sr.textContent = t(`welcome_step_state_${state}`);
        const expanded = i === open;
        step.toggle.setAttribute("aria-expanded", String(expanded));
        step.panel.hidden = !expanded;
      });
      renderProgram();
    }

    // Opening a later step only to read it ticks nothing: the program and the
    // access steps are done by their own checks, the first question by moving on
    // once the access step is done.
    function go(index) {
      if (open > 1 && index > open && passed.has(open - 1)) passed.add(open);
      open = index;
      render();
    }

    addEventListener("hashchange", () => {
      if (location.hash === "#update") return location.reload();
      const i = takeHashStep();
      if (i < 0) return;
      go(i);
      steps[i].head.scrollIntoView({ block: "start" });
    });

    // Step 2 is done once a model is set that was not already: a model that was
    // there on arrival marks it done without moving on (the user came to change it).
    let baselineModel;
    function onSettings(reply) {
      if (baselineModel === undefined) {
        baselineModel = reply.model ?? null;
        if (baselineModel) passed.add(1);
        return render();
      }
      if (!reply.model || reply.model === baselineModel) return;
      baselineModel = reply.model;
      passed.add(1);
      // A model the block picked for the user stays in view, with the reason under it.
      if (open === 1 && !access.pickedForUser(reply.model)) go(2);
      else render();
    }

    function askBroker() {
      api.runtime.sendMessage({ type: "coati:client-message", payload: { type: "settings.get", id: `welcome-${Date.now()}` } }).catch(() => {});
    }

    api.runtime.onMessage.addListener((message) => {
      if (message?.type === "coati:status" && message.state === "connected") askBroker();
      const reply = message?.type === "coati:broker-message" ? message.message : null;
      if (reply?.type === "settings") onSettings(reply);
      if (reply) access.onBrokerMessage(reply);
    });
    access.onStatus(status === "connected", outdated());
    if (status === "connected") askBroker();

    return {
      render,
      onStatus(was) {
        access.onStatus(status === "connected", outdated());
        // Like the options guide: once a recent enough program answers, move on to the model.
        if (ready() && !was && open === 0) setTimeout(() => open === 0 && go(1), ADVANCE_MS);
      },
    };
  }

  function setStatus(next, nextVersion) {
    const was = ready();
    status = next ?? "unknown";
    version = nextVersion;
    view.onStatus(was);
    view.render();
  }

  api.runtime.onMessage.addListener((message) => {
    if (message?.type !== "coati:status") return;
    setStatus(message.state, message.version);
    if (message.state === "no-host") probeProgram();
  });
  // coati:panel-ready makes the worker try to connect: asked at once, then
  // every POLL_MS until a recent enough program answers.
  function poll() {
    if (ready() || document.hidden) return;
    api.runtime
      .sendMessage({ type: "coati:panel-ready" })
      .then((reply) => reply?.state && (reply.state !== status || reply.version !== version) && setStatus(reply.state, reply.version))
      .catch(() => {});
  }
  poll();
  setInterval(poll, POLL_MS);
  // Two minutes without the program: its help opens and the status line says so; the polling goes on.
  setTimeout(() => {
    if (status === "connected") return;
    late = true;
    if (help) help.open = true;
    view.render();
  }, LATE_MS);

  view.render();
  // U1 — live language switch: reload, like the other pages.
  reloadOnLanguageChange();
}

start();
