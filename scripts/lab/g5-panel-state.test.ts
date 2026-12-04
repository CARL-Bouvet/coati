// docs/DECISIONS.md T50/T51 — pure state of the encart's "Lire cette
// page" button and of the first-launch card, plus the static invariants of
// voie B (manifests, welcome page on install only, fingerprint lists).
// Lives under scripts/lab/ only because broker/** had another owner while
// Was built; it can move to broker/test/ unchanged (paths are root-based).
import { describe, expect, jest, test } from "bun:test";
import { readFileSync, existsSync } from "fs";
import { join } from "path";
import { readButtonState, READ_BUTTON_TEXT } from "../../extension/panel/read-button.js";
import { ALL_SITES_ORIGINS } from "../../extension/lib/suggestions-data.js";
import { firstRunChecks, markFor } from "../../extension/panel/first-run.js";
import { requestBrokerKeyFromHost } from "../../extension/lib/native-host.js";
import { programProbe, programState, waitForProgram } from "../../extension/lib/program-probe.js";

const ROOT = join(import.meta.dir, "..", "..");
const EXT = join(ROOT, "extension");

const base = {
  allSitesGranted: false,
  siteGranted: false,
  sitePatternsKnown: false,
  declined: false,
  used: false,
  reading: false,
  pageReadable: false,
};

describe("readButtonState (T50)", () => {
  test("invites and breathes on a page it can't read, first time", () => {
    const view = readButtonState(base);
    expect(view.state).toBe("invite");
    expect(view.request).toBe("all-sites");
    expect(view.label).toBe(READ_BUTTON_TEXT.invite);
    expect(view.animate).toBe(true);
  });

  test("stops breathing for good once a read through it succeeded", () => {
    const view = readButtonState({ ...base, used: true });
    expect(view.state).toBe("invite");
    expect(view.animate).toBe(false);
  });

  test("hidden once all sites or this site is granted", () => {
    expect(readButtonState({ ...base, allSitesGranted: true }).state).toBeNull();
    expect(readButtonState({ ...base, siteGranted: true, sitePatternsKnown: true }).state).toBeNull();
  });

  test("hidden on a page another gesture just read, unless all sites was declined", () => {
    expect(readButtonState({ ...base, pageReadable: true }).state).toBeNull();
    const declined = readButtonState({ ...base, pageReadable: true, declined: true, sitePatternsKnown: true });
    expect(declined.state).toBe("refused");
    expect(declined.request).toBe("site");
  });

  test("reading: the spinning state, whatever the permissions say", () => {
    const view = readButtonState({ ...base, reading: true, allSitesGranted: true });
    expect(view.state).toBe("reading");
    expect(view.request).toBeNull();
    expect(view.animate).toBe(false);
  });

  test("refused, address known: falls back to per-site activation, no motion", () => {
    const view = readButtonState({ ...base, declined: true, sitePatternsKnown: true });
    expect(view.state).toBe("refused");
    expect(view.request).toBe("site");
    expect(view.label).toBe(READ_BUTTON_TEXT.activateSite);
    expect(view.note).not.toBe("");
    expect(view.animate).toBe(false);
  });

  test("refused, address unknown: only all sites can be asked again, on a click", () => {
    const view = readButtonState({ ...base, declined: true });
    expect(view.state).toBe("refused");
    expect(view.request).toBe("all-sites");
    expect(view.animate).toBe(false);
  });

  test("the all-sites request uses explicit schemes, never *:// or <all_urls>", () => {
    expect(ALL_SITES_ORIGINS).toEqual(["http://*/*", "https://*/*"]);
  });
});

describe("firstRunChecks (T51)", () => {
  const facts = { connState: "connected", providerState: null, modelAnswered: false };

  test("no-host: program missing, model waits for it", () => {
    const c = firstRunChecks({ ...facts, connState: "no-host" });
    expect(c.program).toBe("missing");
    expect(c.model).toBe("waiting");
    expect(markFor(c.model)).toBe("pending");
    expect(c.allMet).toBe(false);
  });

  test("still connecting: program pending", () => {
    for (const s of ["connecting", "unknown", "handshake-timeout"]) {
      expect(firstRunChecks({ ...facts, connState: s }).program).toBe("pending");
    }
  });

  test("stopped, too old, or a browser that cannot start it: told, not done", () => {
    for (const [s, told] of [["disconnected", "stopped"], ["outdated", "outdated"], ["sandboxed", "sandboxed"]]) {
      const c = firstRunChecks({ ...facts, connState: s });
      expect(c.program).toBe(told);
      expect(markFor(c.program)).toBe("missing");
      expect(c.model).toBe("waiting");
    }
  });

  test("a key came back from the native host: program ok", () => {
    for (const s of ["connected", "handshaking", "no-token", "broker-untrusted"]) {
      expect(firstRunChecks({ ...facts, connState: s }).program).toBe("ok");
    }
  });

  test("model: ok from provider.status or from a first complete answer", () => {
    expect(firstRunChecks({ ...facts, providerState: "ok" }).model).toBe("ok");
    expect(firstRunChecks({ ...facts, providerState: "ko", modelAnswered: true }).model).toBe("ok");
    expect(firstRunChecks({ ...facts, providerState: "ko" }).model).toBe("missing");
    expect(firstRunChecks({ ...facts, providerState: "unknown" }).model).toBe("pending");
    expect(firstRunChecks(facts).model).toBe("pending");
  });

  test("the card closes as soon as the program and the model work", () => {
    expect(firstRunChecks({ ...facts, providerState: "ko" }).allMet).toBe(false);
    expect(firstRunChecks({ ...facts, providerState: "ok" }).allMet).toBe(true);
  });
});

describe("voie B — static invariants", () => {
  for (const name of ["manifest.json", "manifest.firefox.json"]) {
    test(`${name}: all sites optional, no tabs, no <all_urls>, no mandatory host permission`, () => {
      const manifest = JSON.parse(readFileSync(join(EXT, name), "utf8"));
      expect(manifest.optional_host_permissions).toEqual(expect.arrayContaining(ALL_SITES_ORIGINS));
      expect(JSON.stringify(manifest)).not.toContain("<all_urls>");
      expect(manifest.permissions).not.toContain("tabs");
      expect(JSON.stringify(manifest)).not.toContain("*://");
      expect(manifest.host_permissions ?? []).toEqual([]);
    });
  }

  test("the welcome page opens on a fresh install only", () => {
    const sw = readFileSync(join(EXT, "background", "service-worker.js"), "utf8");
    expect(sw).toMatch(/if \(details\?\.reason === "install"\)/);
    expect(existsSync(join(EXT, "welcome", "welcome.html"))).toBe(true);
  });

  test("the read button asks for the permission before any await (Firefox gesture rule)", () => {
    // onReadPageClick moved from panel.js to first-run-wiring.js.
    const panel = readFileSync(join(EXT, "panel", "first-run-wiring.js"), "utf8");
    const start = panel.indexOf("function onReadPageClick()");
    const body = panel.slice(start, panel.indexOf("\n}\n", start));
    expect(start).toBeGreaterThan(-1);
    expect(body).not.toContain("await");
    expect(body.indexOf("api.permissions.request")).toBeGreaterThan(-1);
  });

  test("every new G5 file is fingerprinted", () => {
    const fp = readFileSync(join(EXT, "lib", "build-fingerprint.js"), "utf8");
    for (const f of [
      "panel/read-button.js",
      "panel/first-run.js",
      "welcome/welcome.html",
      "welcome/welcome.css",
      "welcome/welcome.js",
      "lib/provider-data.js",
    ]) {
      expect(fp).toContain(`"${f}"`);
    }
  });
});

describe("Settings site list under an \"all sites\" grant (T42)", () => {
  const src = readFileSync(join(EXT, "options", "site-toggles.js"), "utf8");

  test("the way back removes exactly the two all-sites patterns, nothing per-site", () => {
    const start = src.indexOf("function revokeAllSites()");
    const body = src.slice(start, src.indexOf("\n}\n", start));
    expect(start).toBeGreaterThan(-1);
    expect(body).toContain("remove({ origins: ALL_SITES_ORIGINS })");
    expect(src).toContain('import { ALL_SITES_ORIGINS } from "../lib/suggestions-data.js";');
  });

  test("the all-sites patterns are never rows; per-site rows show on and locked", () => {
    expect(src).toMatch(/\.filter\(\s*\(pattern\) => !ALL_SITES_ORIGINS\.includes\(pattern\)/);
    expect(src).toContain("checkbox.checked = allSites || grantedOrigins.includes(pattern);");
    expect(src).toContain("checkbox.disabled = allSites;");
    const html = readFileSync(join(EXT, "options.html"), "utf8");
    expect(html).toContain('id="allSitesText"');
    expect(html).toContain('id="allSitesRevoke"');
  });
});

describe("welcome page waiting for the program (lib/program-probe.js)", () => {
  const flush = async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  };
  const seconds = async (n: number) => {
    for (let i = 0; i < n; i++) {
      jest.advanceTimersByTime(1000);
      await flush();
    }
  };

  // The worker's connect attempt is one native host start per ask.
  function waiting() {
    const host = { starts: 0, up: false };
    const api = {
      runtime: {
        sendNativeMessage: async () => {
          host.starts++;
          return host.up ? { type: "key", v: 1, key: "a".repeat(64) } : { type: "error", code: "broker-not-running" };
        },
      },
    };
    const page = { state: "no-host", probes: 0 };
    const wait = waitForProgram({
      probe: { run: () => void page.probes++ },
      ask: () => void requestBrokerKeyFromHost(api as any).then(() => (page.state = "connected"), () => (page.state = "no-host")),
      idle: () => page.state === "connected",
      missing: () => page.state === "no-host",
    });
    return { host, page, wait };
  }

  test("broker-not-running: a calm pace, the port still watched; a later answer is picked up, at once when the user is back", async () => {
    jest.useFakeTimers();
    try {
      const slow = waiting();
      await seconds(45);
      expect(slow.host.starts).toBeLessThanOrEqual(6); // 24 with a start every 2 s
      expect(slow.page.probes).toBeGreaterThan(20);
      slow.host.up = true;
      await seconds(20);
      expect(slow.page.state).toBe("connected");
      const starts = slow.host.starts;
      await seconds(60);
      expect(slow.host.starts).toBe(starts);

      const back = waiting();
      await seconds(45);
      back.host.up = true;
      back.wait.wake();
      await flush();
      expect(back.page.state).toBe("connected");
    } finally {
      jest.useRealTimers();
    }
  });

  test("a program that starts answering its port is asked once, with no flash of \"sandboxed\"", async () => {
    jest.useFakeTimers();
    const real = { chrome: (globalThis as any).chrome, WebSocket: (globalThis as any).WebSocket };
    const asked: string[] = [];
    let listening = false;
    (globalThis as any).chrome = { runtime: { sendMessage: async (m: any) => (asked.push(m.type), { state: "connecting" }) } };
    (globalThis as any).WebSocket = class {
      onopen: any;
      onmessage: any;
      onerror: any;
      onclose: any;
      constructor() {
        queueMicrotask(() => (listening ? this.onopen() : (this.onerror(), this.onclose())));
      }
      send() {
        queueMicrotask(() => this.onmessage({ data: JSON.stringify({ type: "probe-ok" }) }));
      }
      close() {
        queueMicrotask(() => this.onclose());
      }
    };
    try {
      const findings: unknown[] = [];
      const probe = programProbe(() => findings.push(probe.finding));
      // Asked, the program connects: the page is done.
      waitForProgram({ probe, ask() {}, idle: () => asked.length > 0, missing: () => true });
      await seconds(10);
      expect(asked).toEqual([]);
      listening = true;
      await seconds(6);
      expect(asked).toEqual(["coati:panel-ready"]);
      expect(findings).toEqual([]);
    } finally {
      Object.assign(globalThis, real);
      jest.useRealTimers();
    }
  });

  test("a program that listens while this browser's host finds no key is told too old or not linked, never stopped", () => {
    expect(programState("disconnected", { finding: "outdated" })).toBe("outdated");
    expect(programState("disconnected", { finding: "sandboxed" })).toBe("sandboxed");
    expect(programState("no-host", { finding: "outdated" })).toBe("outdated");
    expect(programState("connecting", { finding: "outdated" })).toBe("connecting");
    programState("connected");
    expect(programState("disconnected")).toBe("disconnected");
  });
});
