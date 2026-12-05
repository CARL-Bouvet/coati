// Coati state lab — chrome/browser API stub.
//
// Classic script (no ES modules — file:// refuses them), loaded BEFORE the
// bundled panel.js/options.js IIFE. Replays a per-state FIXTURE (see
// fixtures/panel-fixtures.js, fixtures/options-fixtures.js) so the real page
// code reaches a deterministic target state with no network, no broker, no
// real extension runtime.
//
// Regenerated verbatim into every .tmp/lab/<light|dark> tree by
// scripts/lab/build-lab.ts — never edit a copy in .tmp/lab, edit this file
// or the fixtures instead.
(function () {
  "use strict";

  var params = new URLSearchParams(location.search);
  var stateId = params.get("state") || "idle";

  // --- i18n -----------------------------------------------------------
  // `?lang=en|fr|zh_CN`, default "fr" so existing captures
  // don't change. window.__COATI_LAB_MESSAGES__ is written by build-lab.ts
  // from the REAL extension/_locales/<lang>/messages.json files — never
  // hand-duplicated here.
  var lang = params.get("lang") || "fr";
  var messagesTable = (window.__COATI_LAB_MESSAGES__ && window.__COATI_LAB_MESSAGES__[lang]) || {};
  document.documentElement.lang = lang;
  function labGetMessage(key, substitutions) {
    var entry = messagesTable[key];
    if (!entry) return key;
    var text = entry.message;
    if (substitutions != null) {
      var values = Array.isArray(substitutions) ? substitutions : [substitutions];
      var i = 0;
      text = text.replace(/\$[A-Z][A-Z0-9_]*\$/g, function () {
        var v = values[i++];
        return v == null ? "" : String(v);
      });
    }
    return text;
  }
  var table = window.__COATI_LAB_FIXTURES__ || {};
  var fixture = table[stateId];
  if (!fixture) {
    var firstKey = Object.keys(table)[0];
    console.error("[lab] unknown state id '" + stateId + "' — falling back to '" + firstKey + "'");
    fixture = table[firstKey] || {};
    stateId = firstKey || stateId;
  }
  window.__COATI_LAB_STATE__ = stateId;
  window.__COATI_LAB_FIXTURE__ = fixture;

  // `labLongWaitsMs`: a timer of a minute or more fires after that many ms instead, so a state
  // shown only after a long wait (the welcome page's two minutes) is reached at once.
  if (fixture.labLongWaitsMs != null) {
    var realSetTimeout = window.setTimeout;
    window.setTimeout = function (fn, ms) {
      var args = Array.prototype.slice.call(arguments);
      if (ms >= 60000) args[1] = fixture.labLongWaitsMs;
      return realSetTimeout.apply(window, args);
    };
  }

  // The program probe (lib/program-probe.js) never reaches a real program, whatever runs on this
  // machine: `labProbeReply` is the reply type of the program listening on 127.0.0.1:8787
  // ("probe-ok": a recent one; another type: an older one that refuses); without it nothing listens.
  function LabWebSocket() {
    var ws = this;
    setTimeout(function () {
      if (fixture.labProbeReply) return ws.onopen && ws.onopen();
      if (ws.onerror) ws.onerror(new Event("error"));
      if (ws.onclose) ws.onclose();
    }, 0);
  }
  LabWebSocket.prototype.send = function () {
    var ws = this;
    setTimeout(function () {
      if (ws.onmessage) ws.onmessage({ data: JSON.stringify({ type: fixture.labProbeReply }) });
    }, 0);
  };
  LabWebSocket.prototype.close = function () {
    var ws = this;
    setTimeout(function () {
      if (ws.onclose) ws.onclose();
    }, 0);
  };
  window.WebSocket = LabWebSocket;

  // U2: `labHash` opens the page at an anchor (e.g. "setup" for the options
  // page's guide, options.html#setup) — set before the page script runs.
  if (fixture.labHash && !location.hash) {
    history.replaceState(null, "", location.pathname + location.search + "#" + fixture.labHash);
  }

  // U2: deterministic machine facts for the setup guide's OS detection and
  // memory row, whatever machine renders the lab.
  if (fixture.labPlatform) {
    Object.defineProperty(navigator, "userAgentData", {
      configurable: true,
      get: function () {
        return { platform: fixture.labPlatform };
      },
    });
  }

  // Broker settings stand-in. Only fixtures with `echoSettingsSet: true`
  // apply settings.set (provider/model/baseUrl, apiKey -> `configured`) and
  // answer with a fresh `settings` carrying the request id, as the real
  // broker does — every older fixture keeps its silent settings.set.
  var settingsStore = fixture.settings ? JSON.parse(JSON.stringify(fixture.settings)) : null;
  // `afterKey`: what the service's check finds once it has a key (catalog, account).
  var checkExtra = {};
  function applySettingsSet(payload) {
    if (!settingsStore) settingsStore = { available: [] };
    // As the real broker: a key alone is stored for its service and selects nothing.
    var keyOnly = payload.apiKey !== undefined && payload.model === undefined;
    var target = payload.provider || (payload.baseUrl ? "openai-compat" : settingsStore.provider);
    var baseUrl = keyOnly ? payload.baseUrl || settingsStore.baseUrl : payload.baseUrl;
    if (!keyOnly) {
      if (payload.provider !== undefined) settingsStore.provider = payload.provider;
      if (payload.model !== undefined) settingsStore.model = payload.model || null;
      if (payload.baseUrl !== undefined) settingsStore.baseUrl = payload.baseUrl || undefined;
      baseUrl = settingsStore.baseUrl;
    }
    // openai-compat keeps one `services[]` entry per address, its key flag included.
    var services = (settingsStore.services = settingsStore.services || []);
    var service = services.find(function (svc) {
      return svc.baseUrl === baseUrl;
    });
    if (baseUrl && !service) services.push((service = { baseUrl: baseUrl, hasKey: false }));
    if (payload.apiKey !== undefined) {
      (settingsStore.available || []).forEach(function (entry) {
        if (entry.id === target) entry.configured = payload.apiKey !== "";
      });
      if (target === "openai-compat" && service) service.hasKey = payload.apiKey !== "";
      if (payload.apiKey && fixture.afterKey) checkExtra = JSON.parse(JSON.stringify(fixture.afterKey));
    }
    // A model picked in the service the key was checked on: the local program now lists its models.
    if (!keyOnly && payload.model) Object.assign(settingsStore, checkExtra);
    return Object.assign({ type: "settings", id: payload.id }, settingsStore);
  }

  // --- Prompts + prefs in-memory store (docs/PROTOCOL.md
  // prompts et préférences par site") ---------------------------------------
  // Seeded from the fixture (fixture.prompts: PromptEntry[], fixture.prefs:
  // {sites: {...}}), then mutated in place by prompts.save/delete/move and
  // prefs.set — a real (if tiny) broker stand-in, so clicking in the lab
  // works: a saved prompt actually shows up in the encart on the next
  // prompts.list, an order change actually reorders it.
  var promptsStore = (fixture.prompts || []).map(function (p) {
    return Object.assign({}, p);
  });
  var prefsStore = {};
  Object.keys((fixture.prefs && fixture.prefs.sites) || {}).forEach(function (site) {
    var entry = fixture.prefs.sites[site];
    prefsStore[site] = {
      order: (entry.order || []).slice(),
      removed: (entry.removed || []).slice(),
    };
  });
  var nextPromptId = 1;
  function newPromptId() {
    return "p_lab" + String(nextPromptId++).padStart(8, "0");
  }

  function promptsReply(extra) {
    return Object.assign({ type: "prompts", items: promptsStore.slice() }, extra || {});
  }

  // The broker's `models` reply: without `all`, Ollama and the active provider only, the other
  // services bare.
  function modelsReplyFor(payload) {
    var reply = Object.assign({ type: "models", id: payload.id, host: null }, fixture.models);
    if (fixture.echoSettingsSet && settingsStore && settingsStore.provider) {
      reply.current = { provider: settingsStore.provider, model: settingsStore.model || null };
    }
    if (payload.all) {
      reply.all = true;
      return reply;
    }
    var active = reply.current && reply.current.provider;
    reply.entries = (reply.entries || []).filter(function (entry) { return entry.provider === "ollama" || entry.provider === active; });
    if (reply.services) {
      reply.services = reply.services.map(function (service) {
        if (service.active) return service;
        var bare = { provider: service.provider };
        if (service.baseUrl) bare.baseUrl = service.baseUrl;
        if (service.model) bare.model = service.model;
        return bare;
      });
    }
    return reply;
  }

  function prefsReply() {
    return { type: "prefs", sites: JSON.parse(JSON.stringify(prefsStore)) };
  }

  function handlePromptsSave(prompt) {
    if (prompt && prompt.id) {
      var existing = promptsStore.find(function (p) {
        return p.id === prompt.id;
      });
      if (existing) {
        if (typeof prompt.title === "string") existing.title = prompt.title;
        if (typeof prompt.body === "string") existing.body = prompt.body;
      }
    } else if (prompt) {
      promptsStore.push({ id: newPromptId(), site: prompt.site, title: prompt.title, body: prompt.body });
    }
    return promptsReply();
  }

  function handlePromptsDelete(promptId) {
    promptsStore = promptsStore.filter(function (p) {
      return p.id !== promptId;
    });
    return promptsReply();
  }

  function handlePromptsMove(promptId, site, order) {
    var prompt = promptsStore.find(function (p) {
      return p.id === promptId;
    });
    var sourceSite = prompt ? prompt.site : null;
    if (prompt) prompt.site = site;
    if (sourceSite && sourceSite !== site && prefsStore[sourceSite]) {
      prefsStore[sourceSite].order = (prefsStore[sourceSite].order || []).filter(function (id) {
        return id !== promptId;
      });
    }
    prefsStore[site] = Object.assign({}, prefsStore[site], { order: (order || []).slice() });
    return promptsReply({ prefs: { sites: JSON.parse(JSON.stringify(prefsStore)) } });
  }

  function handlePrefsSet(site, prefs) {
    var current = prefsStore[site] || {};
    var next = {
      order: prefs && Array.isArray(prefs.order) ? prefs.order.slice() : current.order || [],
      removed: prefs && Array.isArray(prefs.removed) ? prefs.removed.slice() : current.removed || [],
    };
    if (next.order.length === 0 && next.removed.length === 0) {
      delete prefsStore[site];
    } else {
      prefsStore[site] = next;
    }
    return prefsReply();
  }

  // Number of permissions.request() calls the fixture let through. Fixtures
  // with `tabAfterGrant` / `extractionAfterGrant` switch to those once a
  // grant happened (the encart's "Lire cette page" button: no access
  // before the click, a readable page after it).
  var grantCount = 0;
  function currentTab() {
    return grantCount > 0 && fixture.tabAfterGrant ? fixture.tabAfterGrant : fixture.tab;
  }

  // --- storage.local / storage.session -----------------------------------
  function makeArea(seed) {
    var store = Object.assign({}, seed || {});
    return {
      get: function (keys) {
        var out = {};
        if (keys == null) {
          Object.assign(out, store);
        } else if (typeof keys === "string") {
          if (keys in store) out[keys] = store[keys];
        } else if (Array.isArray(keys)) {
          keys.forEach(function (k) {
            if (k in store) out[k] = store[k];
          });
        } else {
          Object.keys(keys).forEach(function (k) {
            out[k] = k in store ? store[k] : keys[k];
          });
        }
        return Promise.resolve(out);
      },
      set: function (items) {
        Object.assign(store, items);
        return Promise.resolve();
      },
      remove: function (keys) {
        (Array.isArray(keys) ? keys : [keys]).forEach(function (k) {
          delete store[k];
        });
        return Promise.resolve();
      },
    };
  }

  // --- runtime.onMessage listeners ---------------------------------------
  var messageListeners = [];

  function dispatchToListeners(message) {
    messageListeners.slice().forEach(function (fn) {
      try {
        fn(message, { id: "coati-lab" });
      } catch (err) {
        console.error("[lab] onMessage listener threw", err);
      }
    });
  }
  // Exposed so lab-runtime.js's scripted "broker-message" steps can inject
  // a message through the exact same path a real broker reply would use.
  window.__coatiLabDispatch = dispatchToListeners;

  // hello-ok.version: the manifest's by default (a program as recent as the
  // extension); `fixture.programVersion` (null = absent) plays an older one.
  var MANIFEST_VERSION = "0.1.0-lab";
  var programVersion = "programVersion" in fixture ? fixture.programVersion : MANIFEST_VERSION;

  // --- runtime.sendMessage router -----------------------------------------
  function handleSendMessage(message) {
    if (!message || typeof message !== "object") return Promise.resolve(null);

    // `fixture.connectsAfterReconnects: n` — the local program "starts" once the
    // page has asked the worker to reconnect n times (the tutorial's polling).
    if (message.type === "coati:panel-ready" && fixture.connectsAfterReconnects) {
      if (--fixture.connectsAfterReconnects === 0) {
        fixture.status = "connected";
        setTimeout(function () {
          dispatchToListeners({ type: "coati:status", state: "connected", features: fixture.features || [], version: programVersion });
        }, 0);
      }
    }

    if (message.type === "coati:panel-ready" || message.type === "coati:get-status") {
      // `fixture.features` (hello-ok.features) rides the SAME response real
      // service-worker.js carries it on, so a lab fixture can show the
      // "Montrer"/"Joindre l'écran" UI with zero extra stub plumbing.
      return Promise.resolve({
        state: fixture.status || "connected",
        workerInstanceId: "lab",
        features: fixture.features || [],
        version: programVersion,
      });
    }

    if (message.type === "coati:set-token") {
      return Promise.resolve(null);
    }

    if (message.type === "coati:client-message") {
      var payload = message.payload || {};
      if (payload.type === "prompts.list") {
        setTimeout(function () {
          dispatchToListeners({ type: "coati:broker-message", message: promptsReply() });
        }, 0);
      } else if (payload.type === "prompts.save") {
        setTimeout(function () {
          dispatchToListeners({ type: "coati:broker-message", message: handlePromptsSave(payload.prompt) });
        }, 0);
      } else if (payload.type === "prompts.delete") {
        setTimeout(function () {
          dispatchToListeners({ type: "coati:broker-message", message: handlePromptsDelete(payload.promptId) });
        }, 0);
      } else if (payload.type === "prompts.move") {
        setTimeout(function () {
          dispatchToListeners({
            type: "coati:broker-message",
            message: handlePromptsMove(payload.promptId, payload.site, payload.order),
          });
        }, 0);
      } else if (payload.type === "prefs.get") {
        setTimeout(function () {
          dispatchToListeners({ type: "coati:broker-message", message: prefsReply() });
        }, 0);
      } else if (payload.type === "prefs.set") {
        setTimeout(function () {
          dispatchToListeners({ type: "coati:broker-message", message: handlePrefsSet(payload.site, payload.prefs) });
        }, 0);
      } else if (payload.type === "settings.get") {
        setTimeout(function () {
          dispatchToListeners({
            type: "coati:broker-message",
            message: Object.assign({ type: "settings", id: payload.id }, settingsStore || {}),
          });
        }, 0);
      } else if (payload.type === "models.list" && fixture.models) {
        // Only fixtures that declare `models` answer.
        // `current` follows the settings store when the fixture echoes
        // settings.set, so a pick in the menu moves the checkmark.
        // `modelsDelayMs`: holds the reply, to show the "loading" state.
        setTimeout(function () {
          dispatchToListeners({ type: "coati:broker-message", message: modelsReplyFor(payload) });
        }, fixture.modelsDelayMs || 0);
      } else if (payload.type === "models.list" && fixture.modelsUnsupported) {
        // Simulates an older local program, which
        // doesn't know this message type — the same generic error
        // parseClientMessage() sends for any unrecognised `type`
        // (broker/src/protocol.ts). The panel still shows the pill, in its
        // calm "update the local program" state.
        setTimeout(function () {
          dispatchToListeners({
            type: "coati:broker-message",
            message: { type: "error", id: payload.id, code: "bad-request", message: "unknown type: models.list" },
          });
        }, 0);
      } else if (payload.type === "run.get" && (fixture.run !== undefined || fixture.runs)) {
        // `runs` maps a chat id to its run (chains); `run` answers every id.
        var found = fixture.runs ? fixture.runs[payload.target] : fixture.run;
        setTimeout(function () {
          dispatchToListeners({
            type: "coati:broker-message",
            message: { type: "run", id: payload.id, target: payload.target, found: !!found, run: found || undefined },
          });
        }, 0);
      } else if (payload.type === "settings.set" && fixture.echoSettingsSet) {
        setTimeout(function () {
          dispatchToListeners({ type: "coati:broker-message", message: applySettingsSet(payload) });
        }, 0);
      } else if (payload.type === "provider.status" && fixture.providerStatus) {
        // First-launch card: only fixtures that declare `providerStatus`
        // answer, so every older fixture keeps its unchanged status line.
        setTimeout(function () {
          dispatchToListeners({
            type: "coati:broker-message",
            message: Object.assign(
              { type: "provider.status-result", id: payload.id, checkedAt: "2026-09-30T09:00:00Z" },
              fixture.providerStatus,
            ),
          });
        }, 0);
      } else if (payload.type === "oauth.start" && fixture.oauthStart) {
        // `oauthStart`: the program's answer to a sign-in button (oauth.started, or an error).
        setTimeout(function () {
          dispatchToListeners({ type: "coati:broker-message", message: Object.assign({ id: payload.id }, fixture.oauthStart) });
        }, 0);
      } else if (payload.type === "settings.test") {
        // `testDelayMs`: holds the reply, to show the "checking" state. A provider's
        // `testResults` may be a list: one answer per check, the last one repeated.
        var answers = fixture.testResults && fixture.testResults[payload.provider];
        var answer = Array.isArray(answers) ? (answers.length > 1 ? answers.shift() : answers[0]) : answers;
        setTimeout(function () {
          var result = Object.assign({}, checkExtra, answer || { ok: true, message: "OK" });
          dispatchToListeners({
            type: "coati:broker-message",
            message: Object.assign({ type: "settings.test-result", id: payload.id, provider: payload.provider }, result),
          });
        }, fixture.testDelayMs || 20);
      }
      // Chat/summarize/cancel: the streaming state is reached by staying
      // in-flight (no "done"/"error" ever arrives) — the default. Fixtures
      // that need to show a recovery block (retry button etc.) set
      // `chatErrorReply`: any `chat` (or summarize) then triggers an
      // immediate scripted error reply so pendingRetries stays populated and
      // the retry button renders.
      if (fixture.chatErrorReply && (payload.type === "chat" || payload.type === "summarize")) {
        var chatId = payload.id;
        var errorReply = fixture.chatErrorReply;
        setTimeout(function () {
          dispatchToListeners({
            type: "coati:broker-message",
            message: Object.assign({ type: "error", id: chatId }, errorReply),
          });
        }, 80);
      }
      // `chatScript` = [{delayMs, message}] —
      // broker messages sent, in order, for the request's own id (progress,
      // chunk, error…). Without a terminal message the request stays in
      // flight, frozen on the last step (the waiting-line states).
      if (fixture.chatScript && (payload.type === "chat" || payload.type === "summarize")) {
        var scriptId = payload.id;
        fixture.chatScript.forEach(function (step) {
          setTimeout(function () {
            dispatchToListeners({
              type: "coati:broker-message",
              message: Object.assign({}, step.message, { id: scriptId }),
            });
          }, step.delayMs);
        });
      }
      return Promise.resolve({ workerInstanceId: "lab" });
    }

    return Promise.resolve(null);
  }

  // --- scripting.executeScript ---------------------------------------------
  function handleExecuteScript(details) {
    // content/extract.js injection (files: ["/content/extract.js"]) — the
    // one path panel.js's extractFromTab() relies on for every real read.
    if (details && Array.isArray(details.files)) {
      var extraction = grantCount > 0 && fixture.extractionAfterGrant ? fixture.extractionAfterGrant : fixture.extraction;
      // "reading" state: the read never finishes, so the button stays in
      // its spinning state for the capture.
      if (extraction && extraction.pending) return new Promise(function () {});
      if (!extraction) return Promise.reject(new Error("no extraction fixture for state '" + stateId + "'"));
      if (extraction.error === "no-access") {
        return Promise.reject(
          new Error(
            'Cannot access contents of url "' +
              extraction.origin +
              '/…". Extension manifest must request permission to access this host.',
          ),
        );
      }
      if (extraction.error === "other") {
        return Promise.reject(new Error(extraction.message || "erreur d'extraction (lab)"));
      }
      return Promise.resolve([{ result: extraction.context }]);
    }
    // Ad hoc func-based calls (YouTube transcript open, video seek) — no real
    // page behind the lab; report "nothing happened" rather than throwing.
    return Promise.resolve([{ result: false }]);
  }

  // --- permissions -----------------------------------------------------------
  var grantedOrigins = (fixture.permissions || []).slice();
  var permissionListeners = { added: [], removed: [] };

  var api = {
    i18n: {
      getMessage: labGetMessage,
      getUILanguage: function () {
        return lang;
      },
    },
    runtime: {
      id: "coati-lab",
      getManifest: function () {
        return { version: MANIFEST_VERSION };
      },
      getPlatformInfo: function () {
        return fixture.labPlatformInfo ? Promise.resolve(fixture.labPlatformInfo) : Promise.reject(new Error("no platform info"));
      },
      getURL: function (path) {
        if (String(path).indexOf("_favicon") !== -1) return fixture.faviconUrl || "";
        // Anything else (showBuildInfo()'s code-fingerprint fetch, mainly) —
        // a real chrome-extension:// URL has no meaning here; a data: URL at
        // least resolves instead of failing loudly in the console for a
        // value lab-runtime.js overwrites anyway (constraint 7).
        return "data:application/octet-stream;base64,";
      },
      openOptionsPage: function () {
        console.info("[lab] runtime.openOptionsPage() — no-op in the lab");
      },
      sendMessage: function (message) {
        return handleSendMessage(message);
      },
      onMessage: {
        addListener: function (fn) {
          messageListeners.push(fn);
        },
        removeListener: function (fn) {
          messageListeners = messageListeners.filter(function (l) {
            return l !== fn;
          });
        },
      },
    },
    windows: {
      getCurrent: function () {
        return Promise.resolve({ id: 1 });
      },
    },
    tabs: {
      create: function () {
        return Promise.resolve({});
      },
      query: function () {
        var tab = currentTab();
        return Promise.resolve(tab ? [tab] : []);
      },
      get: function () {
        var tab = currentTab();
        return tab ? Promise.resolve(tab) : Promise.reject(new Error("no such tab (lab)"));
      },
      // The welcome page's « Back » closes its own tab: nothing to close in the lab.
      getCurrent: function () {
        return Promise.resolve({ id: 1 });
      },
      remove: function () {
        return Promise.resolve();
      },
      onActivated: { addListener: function () {} },
      onUpdated: { addListener: function () {} },
    },
    // commands.getAll() (options page, "Raccourci clavier"). fixture.commands
    // overrides the manifest default; `shortcut: ""` = unset by the user.
    commands: {
      getAll: function () {
        return Promise.resolve(
          (fixture.commands || [{ name: "_execute_action", shortcut: "Alt+Shift+C" }]).map(function (c) {
            return Object.assign({ description: "" }, c);
          }),
        );
      },
    },
    scripting: {
      executeScript: function (details) {
        return handleExecuteScript(details);
      },
    },
    storage: {
      // The first-launch card (T51) is marked done by default so every
      // older fixture renders exactly as before; `firstRun: true` opts in.
      local: makeArea(
        Object.assign(fixture.firstRun ? {} : { "coati:firstRunDone": true }, fixture.storageLocal),
      ),
      session: makeArea(fixture.storageSession),
      // No cross-page writes in the lab: the listener is accepted, never fired.
      onChanged: { addListener: function () {}, removeListener: function () {} },
    },
    permissions: {
      // Simplification: `contains`/`request`/
      // `remove` compare match patterns by exact string, not by real
      // match-pattern semantics (no host-suffix/scheme/port matching). Safe
      // here because every fixture's `permissions` array is populated with
      // the exact literal strings that
      // extension/lib/suggestions-data.js's permissionPatternsFor() emits —
      // the same function panel.js calls — so a fixture never needs the
      // stub to reconcile two differently-shaped patterns for the same
      // site. Real match-pattern matching would only matter for a fixture
      // that granted a broader/narrower pattern than the one panel.js
      // requests, which none of the panel fixtures below do.
      contains: function (query) {
        var origins = (query && query.origins) || [];
        return Promise.resolve(
          origins.every(function (o) {
            return grantedOrigins.indexOf(o) !== -1;
          }),
        );
      },
      // fixture.permissionRequestResult === false simulates the user
      // clicking "Refuser" in the browser's prompt (refused state).
      request: function (query) {
        var origins = (query && query.origins) || [];
        if (fixture.permissionRequestResult === false) return Promise.resolve(false);
        grantCount += 1;
        origins.forEach(function (o) {
          if (grantedOrigins.indexOf(o) === -1) grantedOrigins.push(o);
        });
        setTimeout(function () {
          permissionListeners.added.forEach(function (fn) {
            fn({ origins: origins, permissions: [] });
          });
        }, 0);
        return Promise.resolve(true);
      },
      remove: function (query) {
        var origins = (query && query.origins) || [];
        grantedOrigins = grantedOrigins.filter(function (o) {
          return origins.indexOf(o) === -1;
        });
        setTimeout(function () {
          permissionListeners.removed.forEach(function (fn) {
            fn({ origins: origins, permissions: [] });
          });
        }, 0);
        return Promise.resolve(true);
      },
      getAll: function () {
        return Promise.resolve({ origins: grantedOrigins.slice(), permissions: [] });
      },
      onAdded: {
        addListener: function (fn) {
          permissionListeners.added.push(fn);
        },
      },
      onRemoved: {
        addListener: function (fn) {
          permissionListeners.removed.push(fn);
        },
      },
    },
  };

  window.chrome = api;
  // Firefox detection (extension/lib/browser-compat.js): a `browser` global
  // whose runtime carries `getBrowserInfo`. Only synthesized when the
  // fixture asks for it (fixture.gecko) — e.g. the "disconnected" panel
  // fixture, whose "Ouvrir /pair" CTA only renders under IS_GECKO.
  if (fixture.gecko) {
    window.browser = Object.assign({}, api, {
      runtime: Object.assign({}, api.runtime, {
        getBrowserInfo: function () {
          return Promise.resolve({ name: "Firefox" });
        },
      }),
    });
    // Firefox >= 137 only; fixture.geckoShortcutSettings: false simulates an
    // older Firefox (the options page then shows a manual instruction).
    if (fixture.geckoShortcutSettings !== false) {
      window.browser.commands = Object.assign({}, api.commands, {
        openShortcutSettings: function () {
          console.info("[lab] commands.openShortcutSettings() — no-op in the lab");
          return Promise.resolve();
        },
      });
    }
  }
})();
