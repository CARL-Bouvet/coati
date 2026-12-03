// The program listening on 127.0.0.1:8787 while this browser cannot reach it ("no-host", or
// "disconnected": its host is installed but finds no key, as with a program too old to leave one
// for a Snap or Flatpak browser), asked over its WebSocket (docs/PROTOCOL.md "Handshake `v: 2`"):
// a recent program answers the probe, an older one refuses it. One refusal: a program too old for
// this extension. Two answers, each after a failed start: a browser that cannot reach it (Snap,
// Flatpak); two, so a normal start, which answers before the browser connects, does not flash it.
// After a first answer the browser tries once more, then the program is asked again. Shared by the
// welcome page, the panel and Settings: each runs it on every such state; the welcome page also
// while it waits.

import { api } from "./browser-compat.js";

const CONFIRM_MS = 2000;
const POLL_MS = 2000;
// Ticks (POLL_MS each) between two asks to the browser to start the program: 4 s, 6 s, 10 s, then 20 s.
const ASK_AFTER = [2, 3, 5, 10];

// storage.local: true once the program has answered this browser (background/service-worker.js) — a
// fact, never a secret. With the first-run facts that imply it, read once per page, then kept.
export const PROGRAM_ANSWERED_KEY = "coati:programAnswered";
const ANSWER_FACTS = [PROGRAM_ANSWERED_KEY, "coati:firstRunDone", "coati:modelEverAnswered"];
let answered = false;

/** Resolves once this page knows whether the program has ever answered this browser. */
export function readProgramAnswered() {
  return Promise.resolve()
    .then(() => api.storage.local.get(ANSWER_FACTS))
    .then((stored) => {
      answered ||= ANSWER_FACTS.some((key) => stored?.[key] === true);
    })
    .catch(() => {});
}

/** A connection state in which the program may still be listening: the probe asks it. */
export const unreached = (state) => state === "no-host" || state === "disconnected";

/** The state every page tells (lib/labels.js) for a connection state: too old, what the probe found
 * while the program is not reached, and a program that never answered this browser missing, not stopped. */
export function programState(state, { outdated = false, finding = null } = {}) {
  if (state === "connected") {
    answered = true;
    return outdated ? "outdated" : "connected";
  }
  if (finding && unreached(state)) return finding;
  return state === "disconnected" && !answered ? "no-host" : state;
}

/** @param {() => void} onChange  called when `finding` changes */
export function programProbe(onChange) {
  let probing = false;
  let answers = 0;
  /** @type {null | "outdated" | "sandboxed"} */
  let finding = null;
  let confirm = null;
  const settle = (next) => {
    if (next === finding) return;
    finding = next;
    onChange();
  };
  function run() {
    if (probing || confirm) return;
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
      answers = reply?.type === "probe-ok" ? answers + 1 : 0;
      settle(answers === 0 ? "outdated" : answers >= 2 ? "sandboxed" : null);
      if (answers !== 1) return;
      confirm = setTimeout(() => {
        confirm = null;
        api.runtime
          .sendMessage({ type: "coati:panel-ready" })
          .then((status) => unreached(status?.state) && run())
          .catch(() => {});
      }, CONFIRM_MS);
    };
    ws.onerror = () => {
      answers = 0;
      settle(null);
    };
    ws.onclose = () => (probing = false);
  }
  return {
    get finding() {
      return finding;
    },
    run,
  };
}

/**
 * The welcome page while the program is not reached. Every POLL_MS the port is probed (cheap; a
 * program that starts answering is then asked for its key by the probe itself), and the browser is
 * asked to start the program (one host process per ask) after a growing delay while it stays
 * unreached, "sandboxed" included: a host that starts and fails is a process each time.
 * @param {{ probe: { run(): void }, ask(): void, idle(): boolean, missing(): boolean }} page
 *   `idle`: nothing to do now (done, or the tab is hidden); `missing`: the last answer was unreached().
 * @returns {{ wake(): void }} `wake`: the user is back — ask at once, then the pace starts over.
 */
export function waitForProgram({ probe, ask, idle, missing }) {
  let asked = 0;
  let ticks = 0;
  let gap = 0;
  function tick() {
    if (idle()) return;
    if (missing()) probe.run();
    if (++ticks < gap) return;
    ticks = 0;
    gap = ASK_AFTER[Math.min(asked++, ASK_AFTER.length - 1)];
    ask();
  }
  tick();
  setInterval(tick, POLL_MS);
  return {
    wake() {
      asked = gap = 0;
      tick();
    },
  };
}
