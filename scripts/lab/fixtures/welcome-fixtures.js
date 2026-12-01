// Coati state lab — welcome/welcome.html fixtures (docs/DECISIONS.md T51).
// What varies: the engine (pin wording, lib/browser-compat.js IS_GECKO), the
// connection state (program step), the system (download buttons) and, for
// review only, the open step ("coati:welcomeStep" in storage; production never
// sets it). Below the states: the workflow-front zone map, lab-only.
(function () {
  "use strict";

  var OLLAMA_UP = { provider: "ollama", state: "ok" };
  var ollamaModels = {
    current: { provider: "ollama", model: null },
    entries: [
      { provider: "ollama", model: "qwen3:4b", local: true, sizeBytes: 2600000000, thinks: true, fit: "gpu" },
      { provider: "ollama", model: "llama3.2:latest", local: true, sizeBytes: 2019393189, fit: "gpu" },
    ],
    sources: [OLLAMA_UP],
    host: { ramGb: 16, vramGb: 6.4 },
  };
  var catalog = [
    { id: "model-a", name: "Model A", created: 1764547200 },
    { id: "model-b", name: "Model B", created: 1764547200 - 30 * 86400 },
    { id: "model-c", name: "Model C", created: 1764547200 - 90 * 86400 },
  ];
  // OpenRouter-like: a price on each model (free or paid), a router with no fixed price, dates apart.
  var DAY = 86400;
  var NOW = 1764547200;
  function priced(id, name, ageDays, free) {
    return { id: id, name: name, created: NOW - ageDays * DAY, price: free ? "free" : "paid",
      usdPerToken: free ? { prompt: 0, completion: 0 } : { prompt: 3e-7, completion: 1.2e-6 } };
  }
  var pricedCatalog = [
    priced("vendor-a/model-1:free", "Vendor A: Model 1 (free)", 5, true),
    priced("vendor-b/model-2", "Vendor B: Model 2", 2, false),
    priced("vendor-c/model-4", "Vendor C: Model 4", 30, false),
    priced("vendor-a/model-3:free", "Vendor A: Model 3 (free)", 40, true),
    priced("vendor-c/model-6", "Vendor C: Model 6", 10, false),
    priced("vendor-b/model-5:free", "Vendor B: Model 5 (free)", 90, true),
    { id: "openrouter/router", name: "OpenRouter: Router", created: NOW - 60 * DAY },
  ];
  var available = [
    { id: "ollama", available: false, configured: false, reason: "Ollama unreachable", label: "Ollama" },
    { id: "claude-api", available: false, configured: false, label: "Clé API Anthropic" },
    { id: "openai-compat", available: false, configured: false, label: "Compatible OpenAI" },
    { id: "chatgpt", available: false, configured: false, label: "ChatGPT" },
  ];
  // The local program's settings: nothing set up (fresh), or the chosen service working (key stored / signed in).
  function settings(over) {
    return Object.assign({ provider: "ollama", model: null, models: [], available: available }, over);
  }
  function withKey(id, over) {
    return settings(Object.assign({ catalog: catalog, models: catalog.map(function (m) { return m.id; }),
      available: available.map(function (p) { return p.id === id ? Object.assign({}, p, { available: true, configured: true }) : p; }) }, over));
  }
  function openrouter(boughtCredit) {
    return withKey("openai-compat", {
      provider: "openai-compat",
      baseUrl: "https://openrouter.ai/api/v1",
      services: [{ baseUrl: "https://openrouter.ai/api/v1", hasKey: true }],
      catalog: pricedCatalog,
      models: pricedCatalog.map(function (m) { return m.id; }),
      account: { boughtCredit: boughtCredit },
    });
  }
  var READY = {
    openrouter: openrouter(true),
    openrouterNoCredit: openrouter(false),
    chatgpt: withKey("chatgpt", { provider: "chatgpt", account: { signedIn: true, planUsage: true, welcomed: true } }),
    paid: withKey("claude-api", { provider: "claude-api" }),
    free: withKey("openai-compat", {
      provider: "openai-compat",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
      services: [{ baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", hasKey: true }],
    }),
  };

  // A fresh install: one model that fits, one too big for this computer.
  var oneFit = {
    current: { provider: "ollama", model: null },
    entries: [
      { provider: "ollama", model: "qwen3:4b", local: true, sizeBytes: 2600000000, thinks: true, fit: "gpu" },
      { provider: "ollama", model: "gemma3:27b", local: true, sizeBytes: 17400000000, fit: "too-big" },
    ],
    sources: [OLLAMA_UP],
    host: { ramGb: 16, vramGb: 6.4 },
  };
  // OpenRouter's key saved but not in use: its check brings the models, the account, the count
  // of models that cannot chat.
  var openrouterSaved = settings({ services: [{ baseUrl: "https://openrouter.ai/api/v1", hasKey: true }] });
  var OPENROUTER_CHECK = {
    "openai-compat": { ok: true, message: "OK", catalog: pricedCatalog, catalogHidden: { notChat: 12 }, account: { boughtCredit: false } },
  };
  // ChatGPT signed in, another service in use: its check brings the session and its models.
  var chatgptSaved = settings({
    available: available.map(function (p) { return p.id === "chatgpt" ? Object.assign({}, p, { available: true, configured: true }) : p; }),
  });
  var CHATGPT_CHECK = {
    chatgpt: {
      ok: true,
      message: "OK",
      account: { signedIn: true, planUsage: true, welcomed: true },
      catalog: [
        { id: "gpt-5.1", name: "GPT-5.1", created: NOW },
        { id: "gpt-5.1-mini", name: "GPT-5.1 mini", created: NOW - 30 * DAY },
      ],
    },
  };

  var NO_OLLAMA = { current: { provider: "ollama", model: null }, entries: [], sources: [{ provider: "ollama", state: "unreachable" }], host: { ramGb: 16, vramGb: 6.4 } };
  var NO_MODEL = { current: { provider: "ollama", model: null }, entries: [], sources: [OLLAMA_UP], host: { ramGb: 16, vramGb: 6.4 } };
  var FAIL = function (provider, code) {
    var results = {};
    results[provider] = { ok: false, code: code };
    return results;
  };
  // Claude's models with their prices: two under the threshold, two folded above it.
  function claudeModel(id, name, ageDays, inUsd, outUsd) {
    return { id: id, name: name, created: NOW - ageDays * DAY, usdPerToken: { prompt: inUsd / 1e6, completion: outUsd / 1e6 } };
  }
  var claudeCatalog = [
    claudeModel("claude-haiku-4-5", "Claude Haiku 4.5", 40, 1, 5),
    claudeModel("claude-sonnet-4-5", "Claude Sonnet 4.5", 60, 3, 15),
    claudeModel("claude-opus-4-5", "Claude Opus 4.5", 5, 5, 25),
    claudeModel("claude-3-5-haiku", "Claude Haiku 3.5", 400, 0.8, 4),
  ];
  // Claude in use with a model: a return visit.
  var CLAUDE_IN_USE = withKey("claude-api", {
    provider: "claude-api",
    model: "claude-haiku-4-5",
    catalog: claudeCatalog,
    models: claudeCatalog.map(function (m) { return m.id; }),
  });
  var FAMILY = { ollama: "local", google: "free", openrouter: "free", chatgpt: "paid", claude: "paid", deepseek: "paid", mistral: "paid", openai: "paid" };

  // Google Gemini's key saved, not in use, its models never checked: opening its row lists them all
  // with the button for a first check; once clicked they are being checked, then the check's end
  // (models.checked) lists those that answered, one busy and one at its limit, the others counted
  // by reason.
  var GEMINI = "https://generativelanguage.googleapis.com/v1beta/openai";
  var geminiSaved = settings({ services: [{ baseUrl: GEMINI, hasKey: true }] });
  var geminiUnchecked = {
    ok: true,
    message: "OK",
    catalog: ["3.5-flash-lite", "3.5-flash", "3.5-pro", "3.1-flash-lite", "2.5-flash", "2.5-pro", "flash-lite-latest"].map(function (v) {
      return { id: "gemini-" + v, name: "Gemini " + v.split("-").map(function (w) { return w[0].toUpperCase() + w.slice(1); }).join(" ").replace("Flash Lite", "Flash-Lite") };
    }),
    catalogHidden: { notChat: 8 },
    modelsCheckable: true,
  };
  var GEMINI_UNCHECKED = { "openai-compat": geminiUnchecked };
  var GEMINI_CHECKING = { "openai-compat": [geminiUnchecked, { ok: true, message: "OK", checking: true }] };
  var GEMINI_CHECKED = {
    type: "models.checked",
    id: "models-check",
    provider: "openai-compat",
    baseUrl: GEMINI,
    catalog: [
      { id: "gemini-3.5-flash-lite", name: "Gemini 3.5 Flash-Lite" },
      { id: "gemini-3.5-flash", name: "Gemini 3.5 Flash", check: "busy" },
      { id: "gemini-3.1-flash-lite", name: "Gemini 3.1 Flash-Lite", check: "limited" },
      { id: "gemini-flash-lite-latest", name: "Gemini Flash-Lite Latest" },
    ],
    catalogHidden: { notChat: 8, noPlan: 24, unavailable: 3 },
    modelsCheckedAt: NOW * 1000,
  };

  // Step 2. `ready`: a READY state saved in the local program, or `settings` itself; `family`: a
  // family opened; `click`: a service row opened (its family first); `models`: Ollama's reply
  // (`modelsDelayMs`: held); `test`: the free check's answer per provider (a list: one per check);
  // `paste`: a key pasted into the open row's field, `afterKey`: what the service lists once it has
  // one; `use`: « Use ChatGPT » clicked; `sort`: a sort chosen; `fold`: the dearer models unfolded;
  // `signIn`: the program's answer to the open row's sign-in button, then clicked; `failed`: the
  // oauth.failed reason pushed once the sign-in tab is open; `recheck`: the models' check button
  // clicked; `push`: a message the program pushes
  // after that (a settings broadcast once a sign-in is done, a model check's end).
  function access(o) {
    o = o || {};
    var f = welcome({ status: "connected", step: "access" });
    f.settings = o.settings || (o.ready ? READY[o.ready] : settings());
    f.echoSettingsSet = true;
    f.models = o.models || NO_OLLAMA;
    if (o.modelsDelayMs) f.modelsDelayMs = o.modelsDelayMs;
    if (o.test) f.testResults = o.test;
    var steps = [];
    var family = o.family || FAMILY[o.click];
    if (family) steps.push({ type: "click", selector: '.ax-fam-link[data-family="' + family + '"]', delayMs: 80 });
    if (o.click) steps.push({ type: "click", selector: '.ax-item[data-provider="' + o.click + '"] > .ax-prov', delayMs: 120 });
    if (o.paste) steps.push({ type: "fill", selector: ".ax-panel .key-input-field", value: o.paste, paste: true, delayMs: 200 });
    if (o.use) steps.push({ type: "click", selector: ".ax-panel .ax-use", delayMs: 400 });
    // The sort shows once the whole list is in view.
    if (o.sort) steps.push({ type: "click", selector: ".ax-panel .ax-more", delayMs: 450 }, { type: "click", selector: '.ax-panel .c-segment[data-sort="' + o.sort + '"]', delayMs: 550 });
    if (o.fold) steps.push({ type: "click", selector: ".ax-panel .ax-fold-toggle", delayMs: 500 });
    if (o.signIn) {
      f.oauthStart = o.signIn;
      steps.push({ type: "click", selector: ".ax-panel .c-oauth > .c-button", delayMs: 300 });
    }
    if (o.failed) {
      var failed = { type: "oauth.failed", id: "oauth", service: o.click, reason: o.failed };
      steps.push({ type: "broker-message", message: { type: "coati:broker-message", message: failed }, delayMs: 500 });
    }
    if (o.recheck) steps.push({ type: "click", selector: ".ax-panel .ax-again", delayMs: 400 });
    if (o.push) steps.push({ type: "broker-message", message: { type: "coati:broker-message", message: o.push }, delayMs: 500 });
    if (steps.length) f.autoAction = { steps: steps };
    if (o.afterKey) f.afterKey = o.afterKey;
    return f;
  }

  // `platform`: runtime.getPlatformInfo(), null = unavailable. labPlatform
  // replaces navigator.userAgentData, so the lab browser's own chip is not read.
  function welcome(o) {
    var storage = {};
    if (o.step) storage["coati:welcomeStep"] = o.step;
    return {
      status: o.status || "no-host",
      gecko: o.gecko,
      labPlatform: "lab",
      labPlatformInfo: o.platform === undefined ? { os: "mac", arch: "arm64" } : o.platform,
      storageLocal: storage,
    };
  }

  var LINUX = { os: "linux", arch: "x86-64" };
  var STARTED = {
    chatgpt: { type: "oauth.started", url: "https://auth.openai.com/api/accounts/authorize?lab" },
    openrouter: { type: "oauth.started", url: "https://openrouter.ai/auth?lab" },
  };
  // An older program does not know ChatGPT's sign-in (broker/src/protocol.ts's answer).
  var UNKNOWN_SERVICE = { type: "error", code: "bad-request", message: "oauth.start: invalid service" };

  window.__COATI_LAB_FIXTURES__ = {
    // Chrome, Brave, Edge : menu des extensions (pièce de puzzle), épingle.
    chromium: {
      status: "connected",
    },

    // Firefox : bouton des extensions, roue dentée, « Épingler à la barre d'outils ».
    firefox: {
      status: "connected",
      gecko: true,
    },

    waiting: welcome({}),
    // Two minutes without the program: the system's help opens (Windows), or the line alone (Linux).
    "late-windows": Object.assign(welcome({ platform: { os: "win", arch: "x86-64" } }), { labLongWaitsMs: 300 }),
    "late-linux": Object.assign(welcome({ platform: LINUX }), { labLongWaitsMs: 300 }),
    windows: welcome({ platform: { os: "win", arch: "x86-64" } }),
    "mac-any": welcome({ platform: { os: "mac" } }),
    linux: welcome({ platform: LINUX }),
    "linux-firefox": welcome({ platform: LINUX, gecko: true }),
    other: welcome({ platform: null }),
    connected: welcome({ status: "connected", step: "program" }),
    // The program answers without a version (older than the extension): the step stays to do.
    "program-outdated": Object.assign(welcome({ status: "connected", step: "program" }), { programVersion: null }),
    // #update (the Update buttons): the older program's update alone, then its end once it is current.
    update: Object.assign(welcome({ status: "connected", platform: LINUX }), { programVersion: "0.0.1", labHash: "update" }),
    "update-done": Object.assign(welcome({ status: "connected", platform: LINUX }), { labHash: "update" }),
    "connected-next": welcome({ status: "connected" }),
    first: welcome({ status: "connected", step: "first" }),
    theme: welcome({ status: "connected", step: "theme" }),
    // The first screen: three families, nothing open.
    access: access(),
    "access-local": access({ family: "local" }),
    "access-free": access({ family: "free" }),
    "access-paid": access({ family: "paid" }),
    // Ollama opened: its models (two that fit, none picked), on their way, not running, none installed.
    "access-ollama": access({ click: "ollama", models: ollamaModels }),
    "access-ollama-loading": access({ click: "ollama", models: ollamaModels, modelsDelayMs: 3600000 }),
    "access-ollama-error": access({ click: "ollama" }),
    "access-ollama-empty": access({ click: "ollama", models: NO_MODEL }),
    // A fresh install: the only model that fits is picked, the reason under the title.
    "access-ollama-one-fit": access({ click: "ollama", models: oneFit }),
    // OpenRouter: its sign-in (the key by hand folded), a sign-in that failed; its key saved, not in
    // use: no credit bought (the free models, the rest counted), credit bought (prices, the sort).
    "access-openrouter": access({ click: "openrouter" }),
    "access-openrouter-failed": access({ click: "openrouter", signIn: STARTED.openrouter, failed: "denied" }),
    "access-openrouter-no-credit": access({ settings: openrouterSaved, click: "openrouter", test: OPENROUTER_CHECK }),
    "access-openrouter-credit": access({ ready: "openrouter", click: "openrouter" }),
    "access-openrouter-cheapest": access({ ready: "openrouter", click: "openrouter", sort: "cheapest" }),
    "access-openrouter-quota": access({ ready: "openrouter", click: "openrouter", test: FAIL("openai-compat", "quota-exceeded") }),
    // Google Gemini: its models never checked, being checked, then checked.
    "access-gemini": access({ settings: geminiSaved, click: "google", test: GEMINI_UNCHECKED }),
    "access-gemini-checking": access({ settings: geminiSaved, click: "google", test: GEMINI_CHECKING, recheck: true }),
    "access-gemini-checked": access({ settings: geminiSaved, click: "google", test: GEMINI_CHECKING, recheck: true, push: GEMINI_CHECKED }),
    // An older program: its check brings no models, the way to update it stands in their place.
    "access-gemini-outdated": Object.assign(access({ settings: geminiSaved, click: "google", test: { "openai-compat": { ok: true, message: "OK" } } }), { programVersion: "0.0.1" }),
    // Claude: its key to get; in use, the dearer models folded, then unfolded; its key refused.
    "access-claude": access({ click: "claude" }),
    "access-claude-fold": access({ settings: CLAUDE_IN_USE, click: "claude" }),
    "access-claude-fold-open": access({ settings: CLAUDE_IN_USE, click: "claude", fold: true }),
    "access-claude-refused": access({ settings: CLAUDE_IN_USE, click: "claude", test: FAIL("claude-api", "auth-required") }),
    // A key pasted, its credit unchecked: the models it lists come next.
    "access-openai-pasted": access({
      click: "openai",
      paste: "sk-lab-not-a-real-key",
      afterKey: { catalog: catalog, models: catalog.map(function (m) { return m.id; }) },
      test: { "openai-compat": { ok: true, creditUnchecked: true, message: "OK" } },
    }),
    // ChatGPT: its sign-in; signed in, another service in use (« Use ChatGPT »), then its models;
    // just signed in from its row (its models at once); expired; its plan's limit; an older program;
    // a refused sign-in.
    "access-chatgpt": access({ click: "chatgpt" }),
    "access-chatgpt-signed-in": access({ settings: chatgptSaved, click: "chatgpt", test: CHATGPT_CHECK }),
    "access-chatgpt-models": access({ settings: chatgptSaved, click: "chatgpt", test: CHATGPT_CHECK, use: true }),
    "access-chatgpt-just-signed-in": access({
      click: "chatgpt",
      test: { chatgpt: [{ ok: false, code: "auth-required", account: { signedIn: false, planUsage: false } }, CHATGPT_CHECK.chatgpt] },
      signIn: STARTED.chatgpt,
      push: Object.assign({ type: "settings" }, chatgptSaved),
    }),
    "access-chatgpt-expired": access({
      settings: withKey("chatgpt", { provider: "chatgpt", account: { signedIn: false, planUsage: false, welcomed: true } }),
      click: "chatgpt",
      test: FAIL("chatgpt", "auth-expired"),
    }),
    "access-chatgpt-limit": access({ ready: "chatgpt", click: "chatgpt", test: FAIL("chatgpt", "quota-exceeded") }),
    "access-chatgpt-outdated": access({ click: "chatgpt", signIn: UNKNOWN_SERVICE }),
    "access-chatgpt-failed": access({ click: "chatgpt", signIn: STARTED.chatgpt, failed: "refused" }),
    // A return visit: the family of the service in use opens, its row closed with the model in use.
    "access-return": access({ settings: CLAUDE_IN_USE }),
  };

  // Zone map (workflow-front, phase 2), applied to the real markup on load and
  // after every render. The open step is the page's primary; closed ones are titles.
  // The hero (logo, title, lead) is frozen and left out (Z1 kept for it).
  var ZONES = [
    { selector: ".welcome-steps", zone: "Z2", rank: "primary" },
    { selector: ".welcome-step:nth-child(1)", zone: "Z2a", step: true },
    { selector: ".welcome-step:nth-child(1) .welcome-get", zone: "Z2a1", rank: "primary" },
    { selector: ".welcome-step:nth-child(1) .welcome-fold", zone: "Z2a2", rank: "tertiary" },
    { selector: ".welcome-step:nth-child(1) .welcome-status", zone: "Z2a3", rank: "secondary" },
    { selector: ".welcome-step:nth-child(2)", zone: "Z2b", step: true },
    { selector: ".welcome-step:nth-child(3)", zone: "Z2c", step: true },
    { selector: ".welcome-step:nth-child(4)", zone: "Z2d", step: true },
  ];

  function applyZones() {
    for (var i = 0; i < ZONES.length; i++) {
      var z = ZONES[i];
      var el = document.querySelector(z.selector);
      if (!el) continue;
      var rank = z.step ? (el.getAttribute("data-state") === "current" ? "primary" : "tertiary") : z.rank;
      if (el.getAttribute("data-zone") !== z.zone) el.setAttribute("data-zone", z.zone);
      if (el.getAttribute("data-rank") !== rank) el.setAttribute("data-rank", rank);
    }
  }

  function watchZones() {
    applyZones();
    new MutationObserver(applyZones).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-state"] });
  }
  // build-lab.ts runs this file without a document, to list the states.
  if (typeof document === "undefined") return;
  if (document.body) watchZones();
  else document.addEventListener("DOMContentLoaded", watchZones);
})();
