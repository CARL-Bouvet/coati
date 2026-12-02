// The program listening on 127.0.0.1:8787 while this browser cannot start it ("no-host"), asked
// over its WebSocket (docs/PROTOCOL.md "Handshake `v: 2`"): a recent program answers the probe,
// an older one refuses it. One refusal: a program too old for this extension. Two answers, each
// after a failed start: a browser that cannot start it (Snap, Flatpak); two, so a normal install,
// which answers before the browser can start it, does not flash it. After a first answer the
// browser tries once more, then the program is asked again. Shared by the welcome page, the
// panel and Settings: each runs it on every "no-host".

import { api } from "./browser-compat.js";

const CONFIRM_MS = 2000;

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

/** The state every page tells (lib/labels.js) for a connection state: too old, what the probe found
 * while the program is missing, and a program that never answered this browser missing, not stopped. */
export function programState(state, { outdated = false, finding = null } = {}) {
  if (state === "connected") {
    answered = true;
    return outdated ? "outdated" : "connected";
  }
  const shown = state === "disconnected" && !answered ? "no-host" : state;
  return shown === "no-host" && finding ? finding : shown;
}

/** @param {() => void} onChange  called when `finding` changes */
export function programProbe(onChange) {
  let probing = false;
  let answers = 0;
  /** @type {null | "outdated" | "sandboxed"} */
  let finding = null;
  const settle = (next) => {
    if (next === finding) return;
    finding = next;
    onChange();
  };
  function run() {
    if (probing) return;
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
      setTimeout(() => {
        api.runtime
          .sendMessage({ type: "coati:panel-ready" })
          .then((status) => status?.state === "no-host" && run())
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
