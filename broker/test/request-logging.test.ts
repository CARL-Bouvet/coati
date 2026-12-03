// Integration tests: exactly one journal line on request receipt
// and one on completion, per chat/summarize — never page text, user
// content, or the pairing token in either line (journalctl only had the handshake/listen lines, nothing to diagnose a hung
// or failed request from). Driven against the ollama provider's fake fetch.

import { describe, expect, test, afterEach, mock, spyOn } from "bun:test";
import { startServer } from "../src/server.ts";
import { __setFetchImplForTests, __resetFetchImplForTests } from "../src/providers/ollama.ts";
import { __setFetchImplForTests as setOpenAiFetch, __resetFetchImplForTests as resetOpenAiFetch, openaiCompatProvider } from "../src/providers/openai-compat.ts";
import { loggedFetch } from "../src/logging.ts";
import type { ServerMessage } from "../src/protocol.ts";
import { timelineStart, timelineCall, timelineFinish, formatTimeline, runBegin, runReasoning, runGet } from "../src/request-timeline.ts";
import { makeTmpDir } from "./helpers/tmp-dir.ts";
import { connectAndAuthV2, connectAndAuthV2OrThrow } from "./helpers/handshake-v2.ts";

const ALLOWED_ID = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const KEY = Buffer.from("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcd", "hex");
const SECRET_VALUE = "s3cr3t-page-content-should-never-leak";

let servers: ReturnType<typeof startServer>[] = [];
let logSpy: ReturnType<typeof mock>;
let originalLog: typeof console.log;

function boot() {
  const dataDir = makeTmpDir("coati-logging-");
  const server = startServer(
    { port: 0, allowedExtensionIds: [ALLOWED_ID], provider: "ollama", model: "llama3.2" },
    KEY,
    { dataDir },
  );
  servers.push(server);
  return server;
}

async function connectAndAuth(server: ReturnType<typeof startServer>): Promise<WebSocket> {
  return connectAndAuthV2OrThrow(`ws://127.0.0.1:${server.port}/ws`, `chrome-extension://${ALLOWED_ID}`, KEY);
}

const TAGS_OK = () => new Response(JSON.stringify({ models: [{ name: "llama3.2:latest" }] }), { status: 200 });

function fakeOllamaFetchYielding(text: string): typeof fetch {
  return (async (url: string) => {
    if (String(url).includes("/api/tags")) return TAGS_OK();
    const line = JSON.stringify({ message: { content: text }, done: true, prompt_eval_count: 1, eval_count: 1 });
    return new Response(`${line}\n`, { status: 200 });
  }) as unknown as typeof fetch;
}

afterEach(() => {
  for (const s of servers) s.stop(true);
  servers = [];
  __resetFetchImplForTests();
  console.log = originalLog;
});

function loggedLines(): string[] {
  return logSpy.mock.calls.map((call: unknown[]) => String(call[0]));
}

describe("run log recorder", () => {
  test("reasoning is kept head + tail past the cap, and never reaches the journal line", () => {
    originalLog = console.log;
    timelineStart("rl1");
    runBegin("rl1", { provider: "p", model: "m", question: "Q" });
    timelineCall("rl1");
    runReasoning("rl1", "H".repeat(80_000));
    runReasoning("rl1", "T".repeat(80_000));
    const timeline = timelineFinish("rl1")!;
    expect(formatTimeline(timeline.events, timeline.longestSilenceMs)).toMatch(/^\d\.\d call1 · longest silence after a chunk 0 s$/);
    const step = runGet("rl1")!.steps[0]!;
    expect(step.reasoning).toBe("H".repeat(50_000) + "T".repeat(50_000));
    expect(step.reasoningCut).toBe(true);
  });
});

describe("one journal line per request sent to a service", () => {
  test("method, host and path only: never the query, a header, the body or the key", async () => {
    const log = spyOn(console, "error").mockImplementation(() => {});
    const inner = (async () => Response.json({ data: [] })) as unknown as typeof fetch;
    try {
      await loggedFetch(inner)("https://user:pw@api.example.test:8443/v1/chat/completions?key=AIza-secret#top", { method: "post", headers: { authorization: "Bearer sk-secret" }, body: "sk-secret" });
      await loggedFetch(inner)(new URL("https://api.example.test/v1/models"));
      setOpenAiFetch(inner);
      await openaiCompatProvider.listCatalog!({ baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", apiKey: "AIza-secret" });
    } finally {
      resetOpenAiFetch();
    }
    const lines = log.mock.calls.map((c) => String(c[0]));
    log.mockRestore();
    expect(lines).toEqual([
      "coati-broker: outgoing POST api.example.test:8443/v1/chat/completions",
      "coati-broker: outgoing GET api.example.test/v1/models",
      "coati-broker: outgoing GET generativelanguage.googleapis.com/v1beta/models",
    ]);
  });
});

describe("A2 — one journal line per request", () => {
  test("a successful chat logs one 'received' and one 'completed: ok' line, without leaking text", async () => {
    originalLog = console.log;
    logSpy = mock(() => {});
    console.log = logSpy as unknown as typeof console.log;

    __setFetchImplForTests(fakeOllamaFetchYielding("réponse"));
    const server = boot();
    const ws = await connectAndAuth(server);

    const done = new Promise<ServerMessage>((resolve) => {
      const onMessage = (event: MessageEvent) => {
        const msg = JSON.parse(event.data as string);
        if (msg.type === "done") {
          ws.removeEventListener("message", onMessage);
          resolve(msg);
        }
      };
      ws.addEventListener("message", onMessage);
    });
    ws.send(JSON.stringify({ type: "chat", id: "log-1", text: SECRET_VALUE }));
    await done;
    ws.close();

    const lines = loggedLines();
    const received = lines.filter((l) => l.includes("request received") && l.includes("id=log-1"));
    const completed = lines.filter((l) => l.includes("request completed") && l.includes("id=log-1"));
    expect(received).toHaveLength(1);
    expect(completed).toHaveLength(1);
    expect(received[0]).toContain("type=chat");
    expect(completed[0]).toContain("outcome=ok");
    expect(completed[0]).toMatch(/elapsedMs=\d+/);

    // Never the request's own text content or the broker key.
    for (const line of lines) {
      expect(line).not.toContain(SECRET_VALUE);
      expect(line).not.toContain(KEY.toString("hex"));
    }
  });

  test("a context-too-large chat is rejected and logged as completed immediately, no model call", async () => {
    originalLog = console.log;
    logSpy = mock(() => {});
    console.log = logSpy as unknown as typeof console.log;

    let fetchCalled = false;
    __setFetchImplForTests((async () => {
      fetchCalled = true;
      return TAGS_OK();
    }) as unknown as typeof fetch);
    const server = boot();
    const ws = await connectAndAuth(server);

    const errorMsg = new Promise<ServerMessage>((resolve) => {
      const onMessage = (event: MessageEvent) => {
        const msg = JSON.parse(event.data as string);
        if (msg.type === "error" && msg.id === "log-2") {
          ws.removeEventListener("message", onMessage);
          resolve(msg);
        }
      };
      ws.addEventListener("message", onMessage);
    });
    ws.send(JSON.stringify({ type: "chat", id: "log-2", text: "x".repeat(40_001) }));
    await errorMsg;
    ws.close();

    expect(fetchCalled).toBe(false);
    const lines = loggedLines();
    const completed = lines.find((l) => l.includes("request completed") && l.includes("id=log-2"));
    expect(completed).toBeDefined();
    expect(completed).toContain("outcome=error:context-too-large");
  });

  // docs/PROTOCOL.md: the completed line for a model
  // error carries `reason="…"` — a provider's own captured explanation, not
  // just the bare outcome code. Before this, a failed request left nothing in
  // the journal to tell one failure apart from another.
  test('a model-unavailable error\'s completed line carries reason="…" naming the HTTP status', async () => {
    originalLog = console.log;
    logSpy = mock(() => {});
    console.log = logSpy as unknown as typeof console.log;

    __setFetchImplForTests((async (url: string) => {
      if (String(url).includes("/api/tags")) return TAGS_OK();
      return new Response("internal error", { status: 500 });
    }) as unknown as typeof fetch);
    const server = boot();
    const ws = await connectAndAuth(server);

    const errorMsg = new Promise<ServerMessage>((resolve) => {
      const onMessage = (event: MessageEvent) => {
        const msg = JSON.parse(event.data as string);
        if (msg.type === "error" && msg.id === "log-reason") {
          ws.removeEventListener("message", onMessage);
          resolve(msg);
        }
      };
      ws.addEventListener("message", onMessage);
    });
    ws.send(JSON.stringify({ type: "chat", id: "log-reason", text: "hello" }));
    const msg = await errorMsg;
    ws.close();

    expect(msg).toMatchObject({ code: "model-unavailable" });
    expect((msg as any).message).toContain("HTTP 500");
    const lines = loggedLines();
    const completed = lines.find((l) => l.includes("request completed") && l.includes("id=log-reason"));
    expect(completed).toBeDefined();
    expect(completed).toContain("outcome=error:model-unavailable");
    expect(completed).toContain('reason="Ollama returned HTTP 500');
  });

  // L4: `id` is entirely client-supplied — a control
  // character or newline in it must not forge a fake journal line.
  test("a control-character-laden id is sanitized in both the received and completed lines", async () => {
    originalLog = console.log;
    logSpy = mock(() => {});
    console.log = logSpy as unknown as typeof console.log;

    __setFetchImplForTests(fakeOllamaFetchYielding("réponse"));
    const server = boot();
    const ws = await connectAndAuth(server);

    const hostileId = "log-3\ncoati-broker: grant via=secret origin=forged\x1b[31m";
    const done = new Promise<ServerMessage>((resolve) => {
      const onMessage = (event: MessageEvent) => {
        const msg = JSON.parse(event.data as string);
        if (msg.type === "done") {
          ws.removeEventListener("message", onMessage);
          resolve(msg);
        }
      };
      ws.addEventListener("message", onMessage);
    });
    ws.send(JSON.stringify({ type: "chat", id: hostileId, text: "hi" }));
    await done;
    ws.close();

    const lines = loggedLines();
    for (const line of lines) {
      expect(line).not.toContain("\n");
      expect(line).not.toContain("\x1b");
    }
    expect(lines.some((l) => l.includes("request received") && l.includes("id=log-3?coati-broker"))).toBe(true);
    expect(lines.some((l) => l.includes("request completed") && l.includes("id=log-3?coati-broker"))).toBe(true);
  });
});

// Item 7 + grant lines
// must go to stderr — same as every reject* line already does — per
// docs/PROTOCOL.md ("le broker écrit sur sa sortie
// d'erreur"), never console.log (stdout).
describe("grant — stderr, not stdout", () => {
  let errorSpy: ReturnType<typeof mock>;
  let originalError: typeof console.error;

  afterEach(() => {
    console.error = originalError;
  });

  test("a successful v: 2 handshake logs 'grant via=native' to console.error, never console.log", async () => {
    originalLog = console.log;
    logSpy = mock(() => {});
    console.log = logSpy as unknown as typeof console.log;
    originalError = console.error;
    errorSpy = mock(() => {});
    console.error = errorSpy as unknown as typeof console.error;

    const server = boot();
    const ws = await connectAndAuth(server);
    ws.close();

    const errorLines = errorSpy.mock.calls.map((call: unknown[]) => String(call[0]));
    const logLines = logSpy.mock.calls.map((call: unknown[]) => String(call[0]));
    expect(errorLines.some((l) => l.includes("grant via=native"))).toBe(true);
    expect(logLines.some((l) => l.includes("grant"))).toBe(false);
  });

  test("a moz-extension origin with a valid proof also authenticates (no pinning)", async () => {
    const server = boot();
    const uuid = "12345678-1234-1234-1234-123456789abc";
    const result = await connectAndAuthV2(`ws://127.0.0.1:${server.port}/ws`, `moz-extension://${uuid}`, KEY);
    expect(result.ok).toBe(true);
    result.ws.close();
  });
});
