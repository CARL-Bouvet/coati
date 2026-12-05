// Welcome page (docs/DECISIONS.md T51) — opened once by the service worker's
// runtime.onInstalled when reason === "install", never on an update. One
// accordion, one step open at a time, moving on by itself: install the local
// program (direct download for this system, detected live), pick a model
// access, ask a first question (pin the icon), and an optional colour theme
// that recolours this page at once and is kept in storage ("uiTheme").
// "coati:welcomeStep" (a step id) is only set by the lab, to review each step.
// A program older than the extension is updated from Settings, never here.

import { api, IS_GECKO } from "../lib/browser-compat.js";
import { t, setDocumentLanguage, reloadOnLanguageChange } from "../lib/i18n-page.js";
import { mountLanguageSelector } from "../lib/language-selector.js";
import { initTheme, buildThemeMenu } from "../lib/theme-pref.js";
import { createIcon } from "../lib/icons.js";
import { commandLine } from "../lib/command-line.js";
import { mountAccessBlock } from "../lib/access-block.js";
import { programProbe, unreached, waitForProgram } from "../lib/program-probe.js";
import { HELP_KEYS, INSTALL_COMMAND, INSTALL_DOC_URL, SNAP_DOC_URL, detectPlatform, openProgramUpdate, programDownloads, programOutdated } from "../lib/program-download.js";

const STEP_IDS = ["program", "access", "first", "theme"];
const ADVANCE_MS = 3000;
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
  const stored = await api.storage.local.get("coati:welcomeStep").catch(() => ({}));

  setDocumentLanguage();
  document.title = t("welcome_title");
  mountLanguageSelector(document.getElementById("langSelectorMount"));
  document.getElementById("welcomeTitle").textContent = t("welcome_title");
  for (const [id, key] of [["welcomeLead", "welcome_lead"], ["welcomeLeadPrivacy", "welcome_lead_privacy"], ["welcomeLeadServer", "welcome_lead_server"]]) {
    document.getElementById(id).textContent = t(key);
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
  // A spinner while waiting, the green dot once the program answers.
  const signal = el("span");
  signal.setAttribute("aria-hidden", "true");
  statusLine.append(signal, statusText);
  // The system's help (Windows, macOS), and whether two minutes went by without the program.
  let help = null;
  let late = false;

  // --- Step 1: the installer for this system, its help, then the live status ---
  const programText = el("p", "welcome-step-text");
  const get = el("div", "welcome-get");
  // An older program that answers: Settings updates it.
  const update = el("a", "c-text-link", t("program_update"));
  update.href = "#";
  update.addEventListener("click", (event) => {
    event.preventDefault();
    openProgramUpdate();
  });
  // A recent program that listens while this browser cannot start it: the browser is not linked yet,
  // and the install under this note links it.
  const sandboxNote = el("p", "welcome-step-text", t("welcome_program_sandbox"));
  sandboxNote.id = "welcomeSandboxNote";
  sandboxNote.hidden = true;
  sandboxNote.append(" ", link("c-text-link", t("welcome_program_snap_link"), SNAP_DOC_URL, true));
  // After each failed attempt to start the program, the program that listens is asked (lib/program-probe.js).
  const probe = programProbe(() => view.render());
  function programBody() {
    const body = el("div", "welcome-body welcome-program");
    body.append(programText, sandboxNote, get, statusLine);
    detectPlatform().then(({ os, arch }) => {
      const downloads = programDownloads(os, arch).map(({ label, url }) => link("c-button c-button--primary c-button--large", t(label), url));
      if (os === "linux") {
        // The command covers every distribution; the packages are the other way.
        const packages = el("p", "welcome-packages", t("welcome_program_linux_packages"));
        for (const a of downloads) a.className = "c-text-link";
        packages.append(...downloads);
        get.append(el("p", null, t("welcome_program_linux_command")), commandLine(INSTALL_COMMAND, { primary: true }), packages, el("p", "welcome-note", t("welcome_program_linux_open")));
      } else if (downloads.length) {
        get.append(...downloads);
      } else {
        get.append(link("c-text-link", t("setup_program_other"), INSTALL_DOC_URL, true));
      }
      if (!HELP_KEYS[os]) return;
      // The system's warnings, folded; opened by the download they follow, or after two minutes.
      help = el("details", "welcome-fold");
      help.hidden = outdated();
      const list = el("ol", "welcome-list-text");
      for (const key of HELP_KEYS[os]) list.append(el("li", null, t(key)));
      help.append(el("summary", null, t("setup_program_help_title")), list);
      for (const a of downloads) a.addEventListener("click", () => (help.open = true));
      get.after(help);
    });
    return body;
  }

  /** Step 1's text and status line. A program too old: the text says it and leads to Settings in
   * place of the download, the polling goes on silently. A recent one: the download stays in
   * place, inactive, and the status line turns green. */
  function renderProgram() {
    // Older: it answers the extension (version), or it refuses the probe while the browser cannot reach it.
    const tooOld = outdated() || (unreached(status) && probe.finding === "outdated");
    const ok = ready();
    // This browser is not linked yet: the install stays, under the note.
    const sandboxed = status !== "connected" && probe.finding === "sandboxed";
    programText.replaceChildren(t(tooOld ? "program_outdated" : "welcome_step_program_text"));
    if (tooOld) programText.append(" ", update);
    get.hidden = tooOld;
    get.inert = ok;
    get.classList.toggle("is-done", ok);
    if (help) help.hidden = tooOld;
    statusLine.hidden = tooOld;
    statusText.textContent = t(ok ? "welcome_program_installed" : !late ? "setup_program_waiting" : help ? "welcome_program_late_help" : "welcome_program_late");
    statusLine.dataset.state = ok ? "ok" : "waiting";
    statusLine.classList.toggle("status-ok", ok);
    signal.className = ok ? "status-dot" : "welcome-spinner";
    sandboxNote.hidden = !sandboxed;
  }

  // Chrome pins a new extension to the toolbar: step 3's "pin" step would unpin the icon.
  const pinned = (await api.action?.getUserSettings?.().catch(() => null))?.isOnToolbar === true;

  const view = mountSteps();

  // --- The first run: one accordion ---------------------------------------------
  function mountSteps() {
    // Step 2: the way to a model (lib/access-block.js), under the step's own heading.
    const access = mountAccessBlock({
      send: (payload) => api.runtime.sendMessage({ type: "coati:client-message", payload }).catch(() => {}),
      newId: () => `welcome-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      titled: false,
    });

    // Step 3: pin the icon (unless it already is), then use it on any page.
    function firstBody() {
      if (pinned) return el("p", "welcome-step-text", t("welcome_pin_already"));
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
    if (unreached(message.state)) probe.run();
  });
  // coati:panel-ready makes the worker try to connect, which starts the program's host process: asked
  // at once, then at a growing pace until a recent enough program answers (lib/program-probe.js), and
  // at once again when the user comes back to the tab.
  const wait = waitForProgram({
    probe,
    ask: () =>
      api.runtime
        .sendMessage({ type: "coati:panel-ready" })
        .then((reply) => reply?.state && (reply.state !== status || reply.version !== version) && setStatus(reply.state, reply.version))
        .catch(() => {}),
    idle: () => ready() || document.hidden,
    missing: () => unreached(status),
  });
  document.addEventListener("visibilitychange", wait.wake);
  addEventListener("focus", wait.wake);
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
