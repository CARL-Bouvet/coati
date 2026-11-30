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
  var FAIL = function (provider, code) {
    var results = {};
    results[provider] = { ok: false, code: code };
    return results;
  };

  // Step 2. `ready`: a READY state saved in the local program (shown open, its key checked), or
  // `settings` itself;
  // `click`: a service id, or "local" for the pill; `ollama`: Ollama lists models (`models`: these);
  // `test`: the free key check's answer per provider; `paste`: a key pasted into the open service's
  // field, `afterKey`: what the service lists once it has one; `use`: « Use ChatGPT » clicked once the
  // open row's check found a sign-in; `sort`: the sort chosen in the model chooser;
  // `signIn`: the program's answer to the open service's sign-in button, then clicked; `failed`: the
  // oauth.failed reason the program pushes once the sign-in tab is open.
  function access(o) {
    o = o || {};
    var f = welcome({ status: "connected", step: "access" });
    f.settings = o.settings || (o.ready ? READY[o.ready] : settings());
    f.echoSettingsSet = true;
    var models = o.models || (o.ollama ? ollamaModels : null);
    f.models = models || NO_OLLAMA;
    f.providerStatus = models ? { provider: "ollama", state: "ok", reason: "ready" } : { provider: "ollama", state: "unavailable", reason: "ollama-unreachable" };
    if (o.test) f.testResults = o.test;
    var selector = o.click === "local" ? '.c-segment[data-side="local"]' : '.access-service[data-service="' + o.click + '"] > .access-service-head';
    var steps = [];
    if (o.click) steps.push({ type: "click", selector: selector, delayMs: 100 });
    if (o.paste) steps.push({ type: "fill", selector: ".access-service-body .key-input-field", value: o.paste, paste: true, delayMs: 200 });
    if (o.use) steps.push({ type: "click", selector: ".access-service-body .access-use", delayMs: 400 });
    if (o.sort) steps.push({ type: "fill", selector: ".access-models .model-chooser-sort", value: o.sort, delayMs: 500 });
    if (o.signIn) {
      f.oauthStart = o.signIn;
      steps.push({ type: "click", selector: ".access-service-body .c-oauth > .c-button", delayMs: 300 });
    }
    if (o.failed) {
      var failed = { type: "oauth.failed", id: "oauth", service: o.click, reason: o.failed };
      steps.push({ type: "broker-message", message: { type: "coati:broker-message", message: failed }, delayMs: 500 });
    }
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
    "connected-next": welcome({ status: "connected" }),
    first: welcome({ status: "connected", step: "first" }),
    theme: welcome({ status: "connected", step: "theme" }),
    access: access(),
    "access-local": access({ ollama: true }),
    // A fresh install: the only model that fits is picked, the reason under the list, the other one counted.
    "access-local-one-fit": access({ models: oneFit }),
    "access-local-none": access({ click: "local" }),
    "access-chatgpt": access({ click: "chatgpt" }),
    "access-chatgpt-ready": access({ ready: "chatgpt" }),
    // Signed in, another service in use: the row's check finds the session, « Use ChatGPT » instead
    // of a new sign-in; once clicked (its own check), ChatGPT's models, and a pick selects it.
    "access-chatgpt-signed-in": access({ settings: chatgptSaved, click: "chatgpt", test: CHATGPT_CHECK }),
    "access-chatgpt-models": access({ settings: chatgptSaved, click: "chatgpt", test: CHATGPT_CHECK, use: true }),
    "access-chatgpt-expired": access({
      settings: withKey("chatgpt", { provider: "chatgpt", account: { signedIn: false, planUsage: false, welcomed: true } }),
      test: FAIL("chatgpt", "auth-expired"),
    }),
    "access-chatgpt-limit": access({ ready: "chatgpt", test: FAIL("chatgpt", "quota-exceeded") }),
    // ChatGPT's sign-in: an older program refuses the service; the sign-in tab reports a failure.
    "access-chatgpt-outdated": access({ click: "chatgpt", signIn: UNKNOWN_SERVICE }),
    "access-chatgpt-failed-refused": access({ click: "chatgpt", signIn: STARTED.chatgpt, failed: "refused" }),
    "access-chatgpt-failed-expired": access({ click: "chatgpt", signIn: STARTED.chatgpt, failed: "expired" }),
    "access-openrouter": access({ click: "openrouter" }),
    "access-openrouter-failed": access({ click: "openrouter", signIn: STARTED.openrouter, failed: "denied" }),
    "access-openrouter-ready": access({ ready: "openrouter" }),
    "access-openrouter-no-credit": access({ ready: "openrouterNoCredit" }),
    // The saved key checked on opening, an account without credit: the free models, then the paid
    // ones and the router (price unknown) counted as needing credit, and the models that cannot chat.
    "access-openrouter-models": access({ settings: openrouterSaved, click: "openrouter", test: OPENROUTER_CHECK }),
    "access-key": access({ click: "claude" }),
    "access-key-ready": access({ ready: "paid" }),
    // Credit bought, prices known: "Cheapest" chosen, free first, the router's unknown price last.
    "access-key-models-cheapest": access({ ready: "openrouter", sort: "cheapest" }),
    "access-key-credit-unchecked": access({
      click: "openai",
      paste: "sk-lab-not-a-real-key",
      afterKey: { catalog: catalog, models: catalog.map(function (m) { return m.id; }) },
      test: { "openai-compat": { ok: true, creditUnchecked: true, message: "OK" } },
    }),
    "access-key-invalid": access({ ready: "paid", test: FAIL("claude-api", "auth-required") }),
    "access-key-expired": access({ ready: "free", test: FAIL("openai-compat", "auth-expired") }),
    "access-key-no-credit": access({ ready: "openrouter", test: FAIL("openai-compat", "quota-exceeded") }),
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
