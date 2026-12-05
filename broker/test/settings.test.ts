// Integration tests for the settings.get / settings.set protocol messages
// (docs/PROTOCOL.md's dated): the registry is reported in full
// (never hiding an unavailable provider), an unknown provider is rejected at
// the wire with bad-request, and a successful settings.set persists to
// config.json and round-trips on the next settings.get — including across a
// fresh server instance reading the same configDir, proving it actually hit
// disk and not just in-memory state.

import { describe, expect, test, afterEach, beforeEach, spyOn, setSystemTime } from "bun:test";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startServer, testProviderConnection } from "../src/server.ts";
import { initModelChecks, onModelCheckDone } from "../src/providers/model-check.ts";
import type { ModelsCheckedMessage, ServerMessage, SettingsMessage, SettingsTestResultMessage } from "../src/protocol.ts";
import { makeTmpDir } from "./helpers/tmp-dir.ts";
import { __setFetchImplForTests as __setClaudeApiFetch, __resetFetchImplForTests as __resetClaudeApiFetch } from "../src/providers/claude-api.ts";
import { __setFetchImplForTests as __setOllamaFetch, __resetFetchImplForTests as __resetOllamaFetch } from "../src/providers/ollama.ts";
import { __setFetchImplForTests as __setOpenAiFetch, __resetFetchImplForTests as __resetOpenAiFetch } from "../src/providers/openai-compat.ts";
import { connectAndAuthV2OrThrow } from "./helpers/handshake-v2.ts";
import { usdPerQuestion } from "../../extension/lib/setup-data.js";

const ALLOWED_ID = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const KEY = Buffer.from("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcd", "hex");

let servers: ReturnType<typeof startServer>[] = [];

function boot(configDir?: string) {
  const dataDir = makeTmpDir("coati-settings-");
  const server = startServer(
    { port: 0, allowedExtensionIds: [ALLOWED_ID] },
    KEY,
    { dataDir, configDir },
  );
  servers.push(server);
  return server;
}

afterEach(() => {
  for (const s of servers) s.stop(true);
  servers = [];
  __resetClaudeApiFetch();
  __resetOllamaFetch();
  __resetOpenAiFetch();
});

async function connectAndAuth(server: ReturnType<typeof startServer>): Promise<WebSocket> {
  return connectAndAuthV2OrThrow(`ws://127.0.0.1:${server.port}/ws`, `chrome-extension://${ALLOWED_ID}`, KEY);
}

function nextMessage(ws: WebSocket): Promise<ServerMessage> {
  return new Promise((resolve) => {
    const onMessage = (event: MessageEvent) => {
      ws.removeEventListener("message", onMessage);
      resolve(JSON.parse(event.data as string));
    };
    ws.addEventListener("message", onMessage);
  });
}

describe("settings.get", () => {
  test("reports every built-in providers, never hiding an unavailable one", async () => {
    const server = boot();
    const ws = await connectAndAuth(server);
    ws.send(JSON.stringify({ type: "settings.get", id: "s1" }));
    const msg = (await nextMessage(ws)) as SettingsMessage;
    expect(msg.type).toBe("settings");
    expect(msg.id).toBe("s1");
    expect(msg.provider).toBe("ollama"); // untouched default
    expect(msg.available).toHaveLength(4);
    const ids = msg.available.map((p) => p.id).sort();
    expect(ids).toEqual(["chatgpt", "claude-api", "ollama", "openai-compat"]);
    for (const status of msg.available) {
      expect(typeof status.available).toBe("boolean");
      expect(typeof status.configured).toBe("boolean");
      if (!status.available) expect(typeof status.reason).toBe("string");
    }
    ws.close();
  });
});

describe("settings.set", () => {
  // `provider` is an open string — only its SHAPE is
  // rejected at the wire, not membership in a closed list. A well-shaped but
  // unknown id is accepted and persisted; it is reported unavailable
  // (never silently swapped for another provider) rather than refused here.
  test("rejects a malformed provider (empty string) with bad-request, over the wire", async () => {
    const server = boot();
    const ws = await connectAndAuth(server);
    ws.send(JSON.stringify({ type: "settings.set", id: "s2", provider: "" }));
    const msg = await nextMessage(ws);
    expect(msg).toMatchObject({ type: "error", id: "s2", code: "bad-request" });
    ws.close();
  });

  test("accepts a well-shaped but unknown provider id, and reports it absent from `available`", async () => {
    const server = boot();
    const ws = await connectAndAuth(server);
    ws.send(JSON.stringify({ type: "settings.set", id: "s2b", provider: "not-a-real-provider" }));
    const msg = (await nextMessage(ws)) as SettingsMessage;
    expect(msg.type).toBe("settings");
    expect(msg.provider).toBe("not-a-real-provider");
    expect(msg.available.some((p) => p.id === "not-a-real-provider")).toBe(false);
    ws.close();
  });

  test("persists provider + model and round-trips on the next settings.get", async () => {
    const configDir = makeTmpDir("coati-settings-config-");
    const server = boot(configDir);
    const ws = await connectAndAuth(server);

    ws.send(JSON.stringify({ type: "settings.set", id: "s3", provider: "ollama", model: "llama3.2" }));
    const setReply = (await nextMessage(ws)) as SettingsMessage;
    expect(setReply.type).toBe("settings");
    expect(setReply.provider).toBe("ollama");
    expect(setReply.model).toBe("llama3.2");

    ws.send(JSON.stringify({ type: "settings.get", id: "s4" }));
    const getReply = (await nextMessage(ws)) as SettingsMessage;
    expect(getReply.provider).toBe("ollama");
    expect(getReply.model).toBe("llama3.2");
    ws.close();

    // Persisted to disk, 0600, readable by a fresh process/server reading the
    // same configDir — not just held in the first server's memory.
    const onDisk = JSON.parse(readFileSync(join(configDir, "config.json"), "utf8"));
    expect(onDisk.provider).toBe("ollama");
    expect(onDisk.model).toBe("llama3.2");

    const server2 = boot(configDir);
    // startServer doesn't itself call loadConfig (the entrypoint block does) —
    // simulate what the entrypoint does: read config.json before booting.
    // Here we just confirm the file round-trip is what a fresh loadConfig
    // would see, since startServer's config argument is what the caller reads
    // off disk first in real usage (see server.ts's `if (import.meta.main)`).
    const { loadConfig } = await import("../src/config.ts");
    const reloaded = loadConfig({ configDir, dataDir: configDir });
    expect(reloaded.provider).toBe("ollama");
    expect(reloaded.model).toBe("llama3.2");
    void server2;
  });

  test("changing only the model leaves the provider untouched", async () => {
    const server = boot();
    const ws = await connectAndAuth(server);
    ws.send(JSON.stringify({ type: "settings.set", id: "s5", model: "llama3.2" }));
    const msg = (await nextMessage(ws)) as SettingsMessage;
    expect(msg.provider).toBe("ollama");
    expect(msg.model).toBe("llama3.2");
    ws.close();
  });

  test("recentModels: the last 5 models picked on a provider, most recent first, kept on disk", async () => {
    __setOllamaFetch((async () => Response.json({ models: [] })) as unknown as typeof fetch);
    const configDir = makeTmpDir("coati-settings-recent-");
    const server = boot(configDir);
    const ws = await connectAndAuth(server);
    let reply: SettingsMessage | undefined;
    const set = async (patch: Record<string, unknown>) => {
      ws.send(JSON.stringify({ type: "settings.set", id: "r", ...patch }));
      reply = (await nextMessage(ws)) as SettingsMessage;
    };
    await set({ provider: "ollama" });
    expect(reply!.recentModels).toBeUndefined();
    for (const model of ["a", "b", "a", "c", "d", "e", "f"]) await set({ model });
    expect(reply!.recentModels).toEqual(["f", "e", "d", "c", "a"]);
    // Another provider has its own list; switching back without a model adds nothing.
    await set({ provider: "claude-api" });
    expect(reply!.recentModels).toBeUndefined();
    await set({ provider: "ollama" });
    expect(reply!.recentModels).toEqual(["f", "e", "d", "c", "a"]);
    ws.close();

    const { loadConfig } = await import("../src/config.ts");
    expect(loadConfig({ configDir, dataDir: configDir }).recentModels).toEqual({ ollama: ["f", "e", "d", "c", "a"] });
  });

  test("recentModels: each openai-compat service keeps its own list; malformed entries on disk are dropped", async () => {
    __setOpenAiFetch((async () => Response.json({ data: [] })) as unknown as typeof fetch);
    const configDir = makeTmpDir("coati-settings-recent-compat-");
    const server = boot(configDir);
    const ws = await connectAndAuth(server);
    let reply: SettingsMessage | undefined;
    const set = async (patch: Record<string, unknown>) => {
      ws.send(JSON.stringify({ type: "settings.set", id: "rc", ...patch }));
      reply = (await nextMessage(ws)) as SettingsMessage;
    };
    const first = "http://127.0.0.1:1234/v1";
    const second = "http://127.0.0.1:5678/v1";
    await set({ provider: "openai-compat", baseUrl: first, model: "m1" });
    await set({ model: "m2" });
    expect(reply!.recentModels).toEqual(["m2", "m1"]);
    await set({ baseUrl: second });
    expect(reply!.recentModels).toBeUndefined();
    await set({ model: "x1" });
    expect(reply!.recentModels).toEqual(["x1"]);
    await set({ baseUrl: first });
    expect(reply!.recentModels).toEqual(["m2", "m1"]);
    ws.close();

    const { loadConfig } = await import("../src/config.ts");
    const { writeFileSync } = await import("node:fs");
    const path = join(configDir, "config.json");
    const onDisk = JSON.parse(readFileSync(path, "utf8"));
    expect(onDisk.compatServices[1].recentModels).toEqual(["x1"]);
    onDisk.recentModels = { ollama: ["q", 7, "", "q"], "claude-api": "not-a-list" };
    writeFileSync(path, JSON.stringify(onDisk));
    const loaded = loadConfig({ configDir, dataDir: configDir });
    expect(loaded.recentModels).toEqual({ ollama: ["q"] });
    expect(loaded.compatServices?.[0].recentModels).toEqual(["m2", "m1"]);
  });
});

// --- apiKey: write-only end to end (task 2) ---------------------------------
//
// Security rule #1: no secret reaches the extension. A settings.set carrying
// an apiKey must persist it (config.ts already writes config.json at 0600 —
// unchanged here) but the wire reply — and every later settings.get — must
// never contain it, under any key name.
describe("settings.set — apiKey is write-only", () => {
  test("a settings.set reply never echoes the apiKey, even as raw JSON", async () => {
    const server = boot();
    const ws = await connectAndAuth(server);
    ws.send(JSON.stringify({ type: "settings.set", id: "k1", provider: "claude-api", apiKey: "sk-ant-super-secret" }));
    const raw = await new Promise<string>((resolve) => {
      const onMessage = (event: MessageEvent) => {
        ws.removeEventListener("message", onMessage);
        resolve(event.data as string);
      };
      ws.addEventListener("message", onMessage);
    });
    expect(raw).not.toContain("sk-ant-super-secret");
    expect(raw).not.toContain("apiKey");
    const msg = JSON.parse(raw) as SettingsMessage;
    expect(msg.type).toBe("settings");
    expect(msg.provider).toBe("ollama");
    ws.close();
  });

  test("a later settings.get on the same connection still never echoes it", async () => {
    const server = boot();
    const ws = await connectAndAuth(server);
    ws.send(JSON.stringify({ type: "settings.set", id: "k2", apiKey: "sk-ant-another-secret" }));
    await nextMessage(ws);
    ws.send(JSON.stringify({ type: "settings.get", id: "k3" }));
    const raw = await new Promise<string>((resolve) => {
      const onMessage = (event: MessageEvent) => {
        ws.removeEventListener("message", onMessage);
        resolve(event.data as string);
      };
      ws.addEventListener("message", onMessage);
    });
    expect(raw).not.toContain("sk-ant-another-secret");
    expect(raw).not.toContain("apiKey");
    ws.close();
  });

  test("is persisted to config.json (0600) even though never echoed on the wire", async () => {
    const configDir = makeTmpDir("coati-settings-apikey-");
    const server = boot(configDir);
    const ws = await connectAndAuth(server);
    ws.send(JSON.stringify({ type: "settings.set", id: "k4", provider: "claude-api", apiKey: "sk-ant-on-disk" }));
    await nextMessage(ws);
    ws.close();
    const onDisk = JSON.parse(readFileSync(join(configDir, "config.json"), "utf8"));
    expect(onDisk.apiKeys["claude-api"]).toBe("sk-ant-on-disk");
  });

  test("an empty-string apiKey forgets the previously stored key", async () => {
    const configDir = makeTmpDir("coati-settings-apikey-forget-");
    const server = boot(configDir);
    const ws = await connectAndAuth(server);
    ws.send(JSON.stringify({ type: "settings.set", id: "k5", provider: "claude-api", apiKey: "sk-ant-to-forget" }));
    await nextMessage(ws);
    let onDisk = JSON.parse(readFileSync(join(configDir, "config.json"), "utf8"));
    expect(onDisk.apiKeys["claude-api"]).toBe("sk-ant-to-forget");

    ws.send(JSON.stringify({ type: "settings.set", id: "k6", provider: "claude-api", apiKey: "" }));
    await nextMessage(ws);
    onDisk = JSON.parse(readFileSync(join(configDir, "config.json"), "utf8"));
    expect(onDisk.apiKeys).toBeUndefined();
    ws.close();
  });

  test("rejects a non-string apiKey with bad-request", async () => {
    const server = boot();
    const ws = await connectAndAuth(server);
    ws.send(JSON.stringify({ type: "settings.set", id: "k7", apiKey: 12345 }));
    const msg = await nextMessage(ws);
    expect(msg).toMatchObject({ type: "error", id: "k7", code: "bad-request" });
    ws.close();
  });

  // I3: a malformed key must never reach config.json
  // or providers/claude-api.ts's x-api-key header in the first place.
  test("rejects an apiKey containing control characters with bad-request", async () => {
    const server = boot();
    const ws = await connectAndAuth(server);
    ws.send(JSON.stringify({ type: "settings.set", id: "k8", apiKey: "sk-ant-\n-evil" }));
    const msg = await nextMessage(ws);
    expect(msg).toMatchObject({ type: "error", id: "k8", code: "bad-request" });
    ws.close();
  });

  test("rejects an apiKey containing a space with bad-request", async () => {
    const server = boot();
    const ws = await connectAndAuth(server);
    ws.send(JSON.stringify({ type: "settings.set", id: "k9", apiKey: "sk ant" }));
    const msg = await nextMessage(ws);
    expect(msg).toMatchObject({ type: "error", id: "k9", code: "bad-request" });
    ws.close();
  });

  test("an oversized apiKey (over 512 chars) is rejected with bad-request", async () => {
    const server = boot();
    const ws = await connectAndAuth(server);
    ws.send(JSON.stringify({ type: "settings.set", id: "k10", apiKey: "a".repeat(513) }));
    const msg = await nextMessage(ws);
    expect(msg).toMatchObject({ type: "error", id: "k10", code: "bad-request" });
    ws.close();
  });

  test("an empty-string apiKey is still accepted (means: forget the stored key)", async () => {
    const server = boot();
    const ws = await connectAndAuth(server);
    ws.send(JSON.stringify({ type: "settings.set", id: "k11", apiKey: "" }));
    const msg = await nextMessage(ws);
    expect(msg).toMatchObject({ type: "settings", id: "k11" });
    ws.close();
  });
});

// --- configured flag (task 2) -----------------------------------------------
describe("settings — the `configured` flag", () => {
  test("claude-api starts unconfigured (no key) and becomes configured once a key is set", async () => {
    const server = boot();
    const ws = await connectAndAuth(server);

    ws.send(JSON.stringify({ type: "settings.get", id: "c1" }));
    const before = (await nextMessage(ws)) as SettingsMessage;
    const beforeStatus = before.available.find((p) => p.id === "claude-api")!;
    expect(beforeStatus.configured).toBe(false);

    ws.send(JSON.stringify({ type: "settings.set", id: "c2", provider: "claude-api", apiKey: "sk-ant-now-configured" }));
    const after = (await nextMessage(ws)) as SettingsMessage;
    const afterStatus = after.available.find((p) => p.id === "claude-api")!;
    expect(afterStatus.configured).toBe(true);
    ws.close();
  });

  test("ollama is configured when its daemon answers, independent of the chosen model being installed", async () => {
    __setOllamaFetch((async (url: string) => {
      if (url.endsWith("/api/tags")) {
        return new Response(JSON.stringify({ models: [{ name: "llama3.2:latest" }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error(`unexpected fetch: ${url}`);
    }) as unknown as typeof fetch);

    const server = boot();
    const ws = await connectAndAuth(server);
    // A model that is NOT in the fake /api/tags list — available should be
    // false (model not installed) while configured stays true (daemon answers).
    ws.send(JSON.stringify({ type: "settings.set", id: "c3", provider: "ollama", model: "not-installed-model" }));
    const msg = (await nextMessage(ws)) as SettingsMessage;
    const status = msg.available.find((p) => p.id === "ollama")!;
    expect(status.configured).toBe(true);
    expect(status.available).toBe(false);
    ws.close();
  });
});

// --- settings.test / settings.test-result (task 3) --------------------------
describe("settings.test", () => {
  test("claude-api: a successful FREE key check (GET /v1/models) reports ok, no code", async () => {
    let calledUrl = "";
    let calledMethod = "";
    __setClaudeApiFetch((async (url: string, init?: RequestInit) => {
      calledUrl ||= String(url);
      calledMethod = init?.method ?? "GET";
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    }) as unknown as typeof fetch);

    const server = boot();
    const ws = await connectAndAuth(server);
    ws.send(JSON.stringify({ type: "settings.set", id: "t0", provider: "claude-api", apiKey: "sk-ant-works" }));
    await nextMessage(ws);
    ws.send(JSON.stringify({ type: "settings.test", id: "t1", provider: "claude-api" }));
    const msg = (await nextMessage(ws)) as SettingsTestResultMessage;
    expect(msg.type).toBe("settings.test-result");
    expect(msg.provider).toBe("claude-api");
    expect(msg.ok).toBe(true);
    expect(msg.code).toBeUndefined();
    expect(msg.message).toMatch(/[Aa]nthropic/);
    // docs/PROTOCOL.md: the
    // FREE GET /v1/models probe, never the billed POST /v1/messages.
    expect(calledUrl).toBe("https://api.anthropic.com/v1/models");
    expect(calledMethod).toBe("GET");
    ws.close();
  });

  // "parcours panne modèle": the FREE
  // GET /v1/models probe also checks the CONFIGURED model is actually in the
  // list this key can see — a wrong/retired model name must surface here
  // (model-missing), not only on the first real, billed chat request.
  test("claude-api: a successful key check whose configured model isn't listed reports model-missing", async () => {
    __setClaudeApiFetch((async () =>
      Response.json({ data: [{ id: "claude-opus-5" }] })) as unknown as typeof fetch);

    const server = boot();
    const ws = await connectAndAuth(server);
    ws.send(
      JSON.stringify({ type: "settings.set", id: "t0b", provider: "claude-api", apiKey: "sk-ant-works", model: "claude-retired-model" }),
    );
    await nextMessage(ws);
    ws.send(JSON.stringify({ type: "settings.test", id: "t1b", provider: "claude-api" }));
    const msg = (await nextMessage(ws)) as SettingsTestResultMessage;
    expect(msg.ok).toBe(false);
    expect(msg.code).toBe("model-missing");
    ws.close();
  });

  test("claude-api: no key configured fails immediately, without a network call, naming the remedy", async () => {
    let fetchCalled = false;
    __setClaudeApiFetch((async () => {
      fetchCalled = true;
      throw new Error("should not be called");
    }) as unknown as typeof fetch);

    const server = boot();
    const ws = await connectAndAuth(server);
    ws.send(JSON.stringify({ type: "settings.test", id: "t2", provider: "claude-api" }));
    const msg = (await nextMessage(ws)) as SettingsTestResultMessage;
    expect(msg.ok).toBe(false);
    expect(msg.code).toBe("auth-required");
    // Default lang (no `hello.lang` sent by this test's helper) is
    // now English — see messages.ts's DEFAULT_LANG.
    expect(msg.message).toMatch(/api key/i);
    expect(fetchCalled).toBe(false);
    ws.close();
  });

  test("claude-api: a refused key (401) fails with the auth remedy and code, key never in the message", async () => {
    __setClaudeApiFetch((async () => new Response("nope", { status: 401 })) as unknown as typeof fetch);

    const server = boot();
    const ws = await connectAndAuth(server);
    ws.send(JSON.stringify({ type: "settings.set", id: "t3", apiKey: "sk-ant-bad-key-value" }));
    await nextMessage(ws);
    ws.send(JSON.stringify({ type: "settings.test", id: "t4", provider: "claude-api" }));
    const msg = (await nextMessage(ws)) as SettingsTestResultMessage;
    expect(msg.ok).toBe(false);
    expect(msg.code).toBe("auth-required");
    expect(msg.message).toMatch(/api key/i);
    expect(msg.message).not.toContain("sk-ant-bad-key-value");
    ws.close();
  });

  test("ollama: no model configured fails immediately, naming the remedy", async () => {
    const server = boot();
    const ws = await connectAndAuth(server);
    ws.send(JSON.stringify({ type: "settings.test", id: "t5", provider: "ollama" }));
    const msg = (await nextMessage(ws)) as SettingsTestResultMessage;
    expect(msg.ok).toBe(false);
    expect(msg.message).toMatch(/model/i);
    ws.close();
  });

  test("a key or a check never selects a service; picking a model in it does", async () => {
    const B = "http://127.0.0.1:1234/v1";
    __setOpenAiFetch((async () => Response.json({ data: [{ id: "m1" }, { id: "m2" }] })) as unknown as typeof fetch);
    const server = boot();
    const ws = await connectAndAuth(server);
    ws.send(JSON.stringify({ type: "settings.set", id: "nm0", provider: "openai-compat", baseUrl: "http://127.0.0.1:5678/v1", model: "old-m" }));
    await nextMessage(ws);
    ws.send(JSON.stringify({ type: "settings.set", id: "nm1", provider: "ollama", model: "llama3.2" }));
    await nextMessage(ws);
    ws.send(JSON.stringify({ type: "settings.set", id: "nm2", provider: "openai-compat", baseUrl: B, apiKey: "sk-oc-no-model" }));
    const keyed = (await nextMessage(ws)) as SettingsMessage;
    expect(keyed).toMatchObject({ provider: "ollama", model: "llama3.2" });
    expect(keyed.baseUrl).toBeUndefined();
    expect(keyed.services).toContainEqual({ baseUrl: B, hasKey: true });
    ws.send(JSON.stringify({ type: "settings.test", id: "nm3", provider: "openai-compat", baseUrl: B }));
    const tested = (await nextMessage(ws)) as SettingsTestResultMessage;
    expect(tested.ok).toBe(true);
    expect(tested.catalog?.map((m) => m.id)).toEqual(["m1", "m2"]);
    ws.send(JSON.stringify({ type: "settings.set", id: "nm4", provider: "openai-compat", baseUrl: B, model: "m2" }));
    const picked = (await nextMessage(ws)) as SettingsMessage;
    expect(picked).toMatchObject({ provider: "openai-compat", baseUrl: B, model: "m2" });
    expect(picked.services).toContainEqual({ baseUrl: "http://127.0.0.1:5678/v1", model: "old-m", hasKey: false });
    // Moving from the active service to another with a model leaves the one left with its own model.
    ws.send(JSON.stringify({ type: "settings.set", id: "nm4b", provider: "openai-compat", baseUrl: "http://127.0.0.1:5678/v1", model: "new-m" }));
    const moved = (await nextMessage(ws)) as SettingsMessage;
    expect(moved.services).toContainEqual({ baseUrl: B, model: "m2", hasKey: true });
    expect(moved.services).toContainEqual({ baseUrl: "http://127.0.0.1:5678/v1", model: "new-m", hasKey: false });
    // A provider switch never carries the old model.
    ws.send(JSON.stringify({ type: "settings.set", id: "nm5", provider: "claude-api" }));
    expect(((await nextMessage(ws)) as SettingsMessage).model).toBeUndefined();
    ws.close();
  });

  test("the settings reply carries each catalogue model's facts and the OpenRouter account state", async () => {
    __setOpenAiFetch((async (url: string) =>
      String(url).endsWith("/key")
        ? Response.json({ data: { is_free_tier: true, free_model_daily_requests: { used: 12, limit: 50, remaining: 38 } } })
        : Response.json({
            data: [
              { id: "maker-a/model-1:free", name: "Maker A: Model 1 (free)", created: 1760000000, pricing: { prompt: "0", completion: "0" } },
              { id: "maker-b/model-2", created: 1750000000, pricing: { prompt: "0.000001", completion: "0" } },
              { id: "maker-c/router", pricing: { prompt: "-1", completion: "-1" } },
              { id: "maker-d/painter", architecture: { output_modalities: ["image"] } },
              { id: "maker-e/odd", pricing: { prompt: "0", completion: "n/a" } },
              { id: "maker-f/per-request", pricing: { prompt: "0", completion: "0", request: "0.01", image: "0" } },
            ],
          })) as unknown as typeof fetch);
    __setClaudeApiFetch((async () =>
      Response.json({ data: [{ id: "claude-x-1", display_name: "Claude X 1", created_at: "2026-01-02T00:00:00Z" }] })) as unknown as typeof fetch);
    const server = boot();
    const ws = await connectAndAuth(server);
    ws.send(JSON.stringify({ type: "settings.set", id: "cat0", provider: "openai-compat", baseUrl: "https://openrouter.ai/api/v1", apiKey: "sk-or-v1-catalog-test" }));
    await nextMessage(ws);
    ws.send(JSON.stringify({ type: "settings.set", id: "cat1", provider: "openai-compat", baseUrl: "https://openrouter.ai/api/v1", model: "maker-a/model-1:free" }));
    const openRouter = (await nextMessage(ws)) as SettingsMessage;
    expect(openRouter.models).toEqual(["maker-a/model-1:free", "maker-b/model-2", "maker-c/router", "maker-e/odd", "maker-f/per-request"]);
    expect(openRouter.catalog).toEqual([
      { id: "maker-a/model-1:free", name: "Maker A: Model 1 (free)", maker: "maker-a", created: 1760000000, price: "free", usdPerToken: { prompt: 0, completion: 0 } },
      { id: "maker-b/model-2", maker: "maker-b", created: 1750000000, price: "paid", usdPerToken: { prompt: 0.000001, completion: 0 } },
      // A negative (variable) or non-numeric rate: price unknown, never free.
      { id: "maker-c/router", maker: "maker-c" },
      { id: "maker-e/odd", maker: "maker-e" },
      // Zero per token but billed per request: paid, with no per-token rate.
      { id: "maker-f/per-request", maker: "maker-f", price: "paid" },
    ]);
    expect(openRouter.catalogHidden).toEqual({ notChat: 1 });
    ws.send(JSON.stringify({ type: "settings.test", id: "cat1t", provider: "openai-compat", baseUrl: "https://openrouter.ai/api/v1" }));
    const opened = (await nextMessage(ws)) as SettingsTestResultMessage;
    expect(opened.catalogHidden).toEqual({ notChat: 1 });
    // Never checked: nothing is asked until the user asks.
    expect(opened.checking).toBeUndefined();
    expect(opened.modelsCheckable).toBe(true);
    ws.send(JSON.stringify({ type: "settings.test", id: "cat1r", provider: "openai-compat", baseUrl: "https://openrouter.ai/api/v1", recheck: true }));
    // The free models are asked, the paid one never is; the end is pushed to every connection.
    expect(((await nextMessage(ws)) as SettingsTestResultMessage).checking).toBe(true);
    const pushed = (await nextMessage(ws)) as ModelsCheckedMessage;
    expect(pushed).toMatchObject({ type: "models.checked", id: "models-check", baseUrl: "https://openrouter.ai/api/v1", catalogHidden: { notChat: 1 } });
    expect(pushed.catalog).toEqual(openRouter.catalog);
    expect(typeof pushed.modelsCheckedAt).toBe("number");
    // The settings page turns the rates into the price of the guide's typical question (3,000 tokens in).
    expect(usdPerQuestion(openRouter.catalog![1].usdPerToken!)).toBeCloseTo(0.003, 9);
    expect(openRouter.account).toEqual({ boughtCredit: false, freeRequests: { used: 12, limit: 50, remaining: 38 } });
    ws.send(JSON.stringify({ type: "settings.set", id: "cat2", provider: "claude-api", apiKey: "sk-ant-catalog-test", model: "claude-x-1" }));
    const claude = (await nextMessage(ws)) as SettingsMessage;
    expect(claude.catalog).toEqual([{ id: "claude-x-1", name: "Claude X 1", created: 1767312000 }]);
    expect(claude.account).toBeUndefined();
    expect(claude.catalogHidden).toBeUndefined();
    ws.close();
  });

  test("ollama: unreachable daemon fails, naming Ollama as the remedy", async () => {
    __setOllamaFetch((async () => {
      throw new Error("fetch failed: connect ECONNREFUSED 127.0.0.1:11434");
    }) as unknown as typeof fetch);

    const server = boot();
    const ws = await connectAndAuth(server);
    ws.send(JSON.stringify({ type: "settings.set", id: "t6", provider: "ollama", model: "llama3.2" }));
    await nextMessage(ws);
    ws.send(JSON.stringify({ type: "settings.test", id: "t7", provider: "ollama" }));
    const msg = (await nextMessage(ws)) as SettingsTestResultMessage;
    expect(msg.ok).toBe(false);
    expect(msg.code).toBe("model-unavailable");
    expect(msg.message).toMatch(/Ollama/);
    ws.close();
  });

  // docs/PROTOCOL.md: a
  // free GET /api/tags check — never calls /api/chat (not stubbed here on
  // purpose: a call to it would throw and fail this test).
  test("ollama: a successful FREE check (GET /api/tags only) reports ok, no code", async () => {
    __setOllamaFetch((async (url: string) => {
      if (String(url).endsWith("/api/tags")) {
        return new Response(JSON.stringify({ models: [{ name: "llama3.2:latest" }] }), { status: 200 });
      }
      throw new Error("should not call anything other than /api/tags");
    }) as unknown as typeof fetch);

    const server = boot();
    const ws = await connectAndAuth(server);
    ws.send(JSON.stringify({ type: "settings.set", id: "t8a", provider: "ollama", model: "llama3.2" }));
    await nextMessage(ws);
    ws.send(JSON.stringify({ type: "settings.test", id: "t8", provider: "ollama" }));
    const msg = (await nextMessage(ws)) as SettingsTestResultMessage;
    expect(msg.ok).toBe(true);
    expect(msg.code).toBeUndefined();
    ws.close();
  });

  test("ollama: configured model not pulled reports model-missing, distinct from an unreachable daemon", async () => {
    __setOllamaFetch((async () =>
      new Response(JSON.stringify({ models: [{ name: "mistral:latest" }] }), { status: 200 })) as unknown as typeof fetch);

    const server = boot();
    const ws = await connectAndAuth(server);
    ws.send(JSON.stringify({ type: "settings.set", id: "t8b", provider: "ollama", model: "llama3.2" }));
    await nextMessage(ws);
    ws.send(JSON.stringify({ type: "settings.test", id: "t8c", provider: "ollama" }));
    const msg = (await nextMessage(ws)) as SettingsTestResultMessage;
    expect(msg.ok).toBe(false);
    expect(msg.code).toBe("model-missing");
    ws.close();
  });

  // A settings.test naming a provider unknown to this
  // broker (not built in, no module loaded it) fails with a generic message,
  // never a crash — mirrors testProviderConnection's own contract. English by default
  // (messages.ts's "testConnection.unknownProvider").
  test("an unknown provider id fails with 'Unknown provider.'", async () => {
    const server = boot();
    const ws = await connectAndAuth(server);
    ws.send(JSON.stringify({ type: "settings.test", id: "t9", provider: "not-a-real-provider" }));
    const msg = (await nextMessage(ws)) as SettingsTestResultMessage;
    expect(msg.ok).toBe(false);
    expect(msg.message).toMatch(/unknown/i);
    ws.close();
  });

  test("a malformed provider (empty string) is rejected at the wire with bad-request", async () => {
    const server = boot();
    const ws = await connectAndAuth(server);
    ws.send(JSON.stringify({ type: "settings.test", id: "t10", provider: "" }));
    const msg = await nextMessage(ws);
    expect(msg).toMatchObject({ type: "error", id: "t10", code: "bad-request" });
    ws.close();
  });
});

describe("settings.test — model check", () => {
  const base = "https://generativelanguage.googleapis.com/v1beta/openai";
  const key = "AIza-secret-key";
  const body = (code: number, message: string) => JSON.stringify([{ error: { code, message } }]);
  const answers: Record<string, () => Response> = {
    "gem-ok": () => new Response('data: {"choices":[]}\n\n'),
    "gem-busy": () => new Response(body(503, "high demand"), { status: 503 }),
    "gem-quota": () => new Response(body(429, `quota for key ${key}, limit: 0, model: x`), { status: 429 }),
    "gem-limited": () => new Response(body(429, "slow down"), { status: 429 }),
    "gem-gone": () => new Response(body(404, "no longer available"), { status: 404 }),
    "gem-text": () => new Response(body(400, "Developer instruction is not enabled"), { status: 400 }),
    "gem-inband": () => new Response('data: {"error":{"code":429,"message":"limit: 0"}}\n\n'),
  };
  const list = { models: Object.keys(answers).map((id) => ({ name: `models/${id}`, supportedGenerationMethods: ["generateContent"] })) };
  const config = { provider: "openai-compat" as const, baseUrl: base, apiKeys: { "openai-compat": { "https://generativelanguage.googleapis.com": key } } };
  let chats: string[] = [];
  let gate: Promise<void> | undefined;
  let dir: string;

  const ended = () => new Promise<string>((resolve) => onModelCheckDone(resolve));
  const test_ = (recheck = false, withConfig: typeof config = config) => testProviderConnection("openai-compat", withConfig, "en", base, recheck);

  beforeEach(() => {
    dir = makeTmpDir("coati-checks-");
    initModelChecks(dir);
    chats = [];
    gate = undefined;
    __setOpenAiFetch((async (url: string, init?: RequestInit) => {
      if (!String(url).endsWith("/chat/completions")) return Response.json(list);
      const model = JSON.parse(String(init?.body)).model as string;
      chats.push(model);
      await gate;
      return answers[model]!();
    }) as unknown as typeof fetch);
  });
  afterEach(() => onModelCheckDone(undefined));

  test("a check asked for asks every model once, hides what cannot answer, marks what is busy, and logs without the key", async () => {
    const opened = await test_();
    expect(opened.checking).toBeUndefined();
    expect(opened.modelsCheckable).toBe(true);
    expect(chats).toEqual([]);
    const log = spyOn(console, "error").mockImplementation(() => {});
    const done = ended();
    const first = await test_(true);
    expect(first.checking).toBe(true);
    expect(first.catalog?.length).toBe(7);
    expect(await done).toBe(base);
    const lines = log.mock.calls.map((c) => String(c[0]));
    log.mockRestore();
    const origin = "coati-broker: model check https://generativelanguage.googleapis.com";
    expect(lines[0]).toBe(`${origin}: started, 7 models`);
    expect(lines).toContain(`${origin} gem-quota: HTTP 429 hidden no-plan code=429`);
    expect(lines).toContain(`${origin} gem-busy: HTTP 503 kept busy code=503`);
    expect(lines).toContain(`${origin} gem-ok: HTTP 200 available -`);
    expect(lines).toContain(`${origin} gem-inband: HTTP 200/429 hidden no-plan code=429`);
    expect(lines.at(-1)).toMatch(new RegExp(`^${origin}: done in \\d+\\.\\d s, 1 available, 2 kept, 4 hidden$`));
    expect(lines.join("\n")).not.toContain(key);

    const second = await test_();
    expect(second.checking).toBeUndefined();
    expect(second.catalog).toEqual([{ id: "gem-ok" }, { id: "gem-busy", check: "busy" }, { id: "gem-limited", check: "limited" }]);
    expect(second.catalogHidden).toEqual({ notChat: 1, noPlan: 2, unavailable: 1 });
    expect(typeof second.modelsCheckedAt).toBe("number");
  });

  test("the cache is private, tied to the key, reused without recheck and replaced by a recheck", async () => {
    const log = spyOn(console, "error").mockImplementation(() => {});
    let done = ended();
    await test_(true);
    await done;
    const file = join(dir, "model-checks.json");
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, "utf8")).not.toContain(key);
    expect(Object.keys(JSON.parse(readFileSync(file, "utf8"))[base].models).sort()).toEqual(["gem-busy", "gem-gone", "gem-inband", "gem-limited", "gem-quota", "gem-text"]);

    chats = [];
    expect((await test_()).checking).toBeUndefined();
    expect(chats).toEqual([]);

    // another key: no cache, every model listed until the user asks
    const other = { ...config, apiKeys: { "openai-compat": { "https://generativelanguage.googleapis.com": "AIza-other-key" } } };
    const changed = await test_(false, other);
    expect(changed.checking).toBeUndefined();
    expect(changed.catalog?.length).toBe(7);
    expect(changed.modelsCheckedAt).toBeUndefined();
    expect(chats).toEqual([]);

    // recheck: a new run even with a cache; the answers replace the cached ones
    answers["gem-busy"] = () => new Response('data: {"choices":[]}\n\n');
    chats = [];
    done = ended();
    expect((await test_(true)).checking).toBe(true);
    await done;
    log.mockRestore();
    expect(chats.length).toBe(7);
    expect((await test_()).catalog?.map((m) => m.id)).toEqual(["gem-ok", "gem-busy", "gem-limited"]);
    expect((await test_()).catalog?.find((m) => m.id === "gem-busy")).toEqual({ id: "gem-busy" });
  });

  test("one run per service at a time", async () => {
    const log = spyOn(console, "error").mockImplementation(() => {});
    const done = ended();
    let open!: () => void;
    gate = new Promise((resolve) => (open = resolve));
    const [a, b] = [await test_(true), await test_(true)];
    expect([a.checking, b.checking]).toEqual([true, true]);
    open();
    await done;
    log.mockRestore();
    expect(chats.length).toBe(7);
  });
});

// --- apiKeys: per-provider isolation (ter) ---------
//
// Before this fix, CoatiConfig had ONE global `apiKey` field shared by every
// provider: switching claude-api -> openai-compat sent the Anthropic key as
// a Bearer token to whatever baseUrl was configured, and moving baseUrl from
// one host to another carried the previous host's key along. A secret must
// only ever reach the service it was entered for — see config.ts's
// resolveApiKey/setApiKey and docs/PROTOCOL.md.
describe("apiKeys — per-provider isolation", () => {
  test("switching claude-api -> openai-compat never sends the claude-api key to the new server", async () => {
    let capturedAuth: string | null = null;
    __setOpenAiFetch((async (_url: string, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string> | undefined;
      capturedAuth = headers?.authorization ?? null;
      return new Response(JSON.stringify({ data: [{ id: "m1" }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch);

    const server = boot();
    const ws = await connectAndAuth(server);
    ws.send(
      JSON.stringify({ type: "settings.set", id: "iso1", provider: "claude-api", apiKey: "sk-ant-should-not-leak" }),
    );
    await nextMessage(ws);
    ws.send(
      JSON.stringify({
        type: "settings.set",
        id: "iso2",
        provider: "openai-compat",
        baseUrl: "http://127.0.0.1:1234/v1",
      }),
    );
    await nextMessage(ws);
    // The probe above already ran fetchModelIds against the fake server —
    // it must never have carried the claude-api key.
    expect(capturedAuth).toBeFalsy();
    ws.close();
  });

  test("moving openai-compat's baseUrl keeps the first service's key, bound to its own origin", async () => {
    __setOpenAiFetch((async () =>
      new Response(JSON.stringify({ data: [{ id: "m1" }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof fetch);

    const configDir = makeTmpDir("coati-settings-origin-change-");
    const server = boot(configDir);
    const ws = await connectAndAuth(server);
    ws.send(
      JSON.stringify({
        type: "settings.set",
        id: "org1",
        provider: "openai-compat",
        baseUrl: "http://127.0.0.1:1234/v1",
        model: "m-first",
        apiKey: "sk-oc-first-host",
      }),
    );
    await nextMessage(ws);
    ws.send(JSON.stringify({ type: "settings.set", id: "org2", baseUrl: "http://127.0.0.1:5678/v1" }));
    const second = (await nextMessage(ws)) as SettingsMessage;
    expect(second.model).toBeUndefined();
    expect(second.services).toEqual([
      { baseUrl: "http://127.0.0.1:1234/v1", model: "m-first", hasKey: true },
      { baseUrl: "http://127.0.0.1:5678/v1", hasKey: false },
    ]);
    let onDisk = JSON.parse(readFileSync(join(configDir, "config.json"), "utf8"));
    expect(onDisk.apiKeys["openai-compat"]).toEqual({ "http://127.0.0.1:1234": "sk-oc-first-host" });

    // Switching back restores the first service's model; its key is still there.
    ws.send(JSON.stringify({ type: "settings.set", id: "org3", baseUrl: "http://127.0.0.1:1234/v1" }));
    const back = (await nextMessage(ws)) as SettingsMessage;
    expect(back.model).toBe("m-first");
    expect(back.baseUrl).toBe("http://127.0.0.1:1234/v1");

    // Removal is explicit, per service, and takes only that service's key.
    ws.send(JSON.stringify({ type: "settings.set", id: "org4", removeBaseUrl: "http://127.0.0.1:1234/v1" }));
    const removed = (await nextMessage(ws)) as SettingsMessage;
    expect(removed.services).toEqual([{ baseUrl: "http://127.0.0.1:5678/v1", hasKey: false }]);
    expect(removed.baseUrl).toBeUndefined();
    onDisk = JSON.parse(readFileSync(join(configDir, "config.json"), "utf8"));
    expect(onDisk.apiKeys).toBeUndefined();
    ws.close();
  });

  test("a settings.set carrying both a new baseUrl and a new apiKey binds the key to the new origin only", async () => {
    __setOpenAiFetch((async () =>
      new Response(JSON.stringify({ data: [{ id: "m1" }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof fetch);

    const configDir = makeTmpDir("coati-settings-rebind-");
    const server = boot(configDir);
    const ws = await connectAndAuth(server);
    ws.send(
      JSON.stringify({
        type: "settings.set",
        id: "rb1",
        provider: "openai-compat",
        baseUrl: "http://127.0.0.1:1234/v1",
        apiKey: "sk-oc-old-host",
      }),
    );
    await nextMessage(ws);
    ws.send(
      JSON.stringify({
        type: "settings.set",
        id: "rb2",
        baseUrl: "http://127.0.0.1:9999/v1",
        apiKey: "sk-oc-new-host",
      }),
    );
    await nextMessage(ws);
    const onDisk = JSON.parse(readFileSync(join(configDir, "config.json"), "utf8"));
    expect(onDisk.apiKeys["openai-compat"]).toEqual({
      "http://127.0.0.1:1234": "sk-oc-old-host",
      "http://127.0.0.1:9999": "sk-oc-new-host",
    });
    ws.close();
  });

  test("a config.json with the single openai-compat key slot becomes one service, key kept", async () => {
    const { loadConfig, resolveApiKey } = await import("../src/config.ts");
    const { mkdirSync, writeFileSync } = await import("node:fs");
    const configDir = makeTmpDir("coati-settings-slot-migration-");
    mkdirSync(configDir, { recursive: true });
    writeFileSync(
      join(configDir, "config.json"),
      JSON.stringify({
        provider: "openai-compat",
        model: "deepseek-chat",
        baseUrl: "https://api.deepseek.com/v1",
        apiKeys: { "openai-compat": { key: "sk-ds", origin: "https://api.deepseek.com" } },
      }),
      { mode: 0o600 },
    );
    const loaded = loadConfig({ configDir, dataDir: configDir });
    expect(loaded.compatServices).toEqual([{ baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat" }]);
    expect(loaded.apiKeys?.["openai-compat"]).toEqual({ "https://api.deepseek.com": "sk-ds" });
    expect(resolveApiKey(loaded, "openai-compat")).toBe("sk-ds");
    // Another origin never receives it.
    expect(resolveApiKey({ ...loaded, baseUrl: "https://api.openai.com/v1" }, "openai-compat")).toBeUndefined();
  });

  // Unit-level, not through startServer: startServer(config, ...) takes an
  // already-built CoatiConfig literal (see server.ts's own comment above
  // `currentConfig`) — it never reads config.json itself. Migration is
  // config.ts's loadConfig's job, so it's tested directly against it.
  test("a legacy config.json (global apiKey) is migrated to apiKeys['claude-api'] on load", async () => {
    const { loadConfig, saveConfig } = await import("../src/config.ts");
    const { mkdirSync, writeFileSync, readFileSync: readFile } = await import("node:fs");
    const configDir = makeTmpDir("coati-settings-legacy-migration-");
    mkdirSync(configDir, { recursive: true });
    writeFileSync(
      join(configDir, "config.json"),
      JSON.stringify({
        port: 8787,
        allowedExtensionIds: [ALLOWED_ID],
        provider: "claude-api",
        apiKey: "sk-ant-legacy-global",
      }),
      { mode: 0o600 },
    );

    const loaded = loadConfig({ configDir, dataDir: configDir });
    expect(loaded.apiKeys?.["claude-api"]).toBe("sk-ant-legacy-global");
    expect((loaded as unknown as { apiKey?: string }).apiKey).toBeUndefined();

    // The next save persists the migrated shape — the legacy field is gone
    // from disk for good.
    saveConfig({ configDir }, loaded);
    const onDisk = JSON.parse(readFile(join(configDir, "config.json"), "utf8"));
    expect(onDisk.apiKey).toBeUndefined();
    expect(onDisk.apiKeys["claude-api"]).toBe("sk-ant-legacy-global");
  });
});

// --- OAuth sign-in (docs/PROTOCOL.md "OAuth sign-in") -----------------------
describe("oauth.start + /oauth/callback", () => {
  const OR_KEY = "sk-or-v1-0123456789abcdef";
  let exchanges: Record<string, unknown>[] = [];
  let exchangeStatus = 200;
  let fakeOpenRouter: ReturnType<typeof Bun.serve>;
  const savedBase = process.env.COATI_OPENROUTER_API_BASE;

  function bootOAuth() {
    exchanges = [];
    __setOpenAiFetch((async () => new Response(JSON.stringify({ data: [] }), { status: 200 })) as unknown as typeof fetch);
    fakeOpenRouter = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        exchanges.push((await req.json()) as Record<string, unknown>);
        return exchangeStatus === 200 ? Response.json({ key: OR_KEY }) : new Response("no", { status: exchangeStatus });
      },
    });
    process.env.COATI_OPENROUTER_API_BASE = `http://127.0.0.1:${fakeOpenRouter.port}`;
    const configDir = makeTmpDir("coati-oauth-cfg-");
    return { server: boot(configDir), configDir };
  }

  async function start(ws: WebSocket): Promise<URL> {
    const reply = nextMessage(ws);
    ws.send(JSON.stringify({ type: "oauth.start", id: "o1", service: "openrouter" }));
    const msg = (await reply) as unknown as { type: string; id: string; url: string };
    expect(msg.type).toBe("oauth.started");
    return new URL(msg.url);
  }

  function callback(server: { port: number }, query: string, host = `localhost:${server.port}`) {
    return fetch(`http://127.0.0.1:${server.port}/oauth/callback?${query}`, { headers: { Host: host }, redirect: "manual" });
  }

  afterEach(() => {
    fakeOpenRouter?.stop(true);
    exchangeStatus = 200;
    setSystemTime();
    if (savedBase === undefined) delete process.env.COATI_OPENROUTER_API_BASE;
    else process.env.COATI_OPENROUTER_API_BASE = savedBase;
  });

  test("builds the authorization URL, then a valid callback stores the key without selecting the service and pushes settings", async () => {
    const { server, configDir } = bootOAuth();
    const ws = await connectAndAuth(server);
    const url = await start(ws);
    expect(url.origin + url.pathname).toBe("https://openrouter.ai/auth");
    expect(url.searchParams.get("callback_url")).toBe(`http://localhost:${server.port}/oauth/callback`);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");

    const pushed = nextMessage(ws);
    const res = await callback(server, `code=THE-CODE&state=${url.searchParams.get("state")}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-security-policy")).toBe("default-src 'none'");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    const html = await res.text();
    expect(html).not.toContain(OR_KEY);
    expect(html).not.toContain("THE-CODE");

    expect(exchanges).toHaveLength(1);
    expect(exchanges[0]!.code).toBe("THE-CODE");
    expect(exchanges[0]!.code_challenge_method).toBe("S256");
    const challenge = new Bun.CryptoHasher("sha256").update(exchanges[0]!.code_verifier as string).digest("base64url");
    expect(challenge).toBe(url.searchParams.get("code_challenge"));

    const settings = (await pushed) as SettingsMessage;
    expect(settings.type).toBe("settings");
    expect(settings.provider).toBe("ollama");
    expect(settings.services).toEqual([{ baseUrl: "https://openrouter.ai/api/v1", hasKey: true }]);
    expect(JSON.stringify(settings)).not.toContain(OR_KEY);
    expect(readFileSync(join(configDir, "config.json"), "utf8")).toContain(OR_KEY);

    // single use
    const again = await callback(server, `code=THE-CODE&state=${url.searchParams.get("state")}`);
    expect(again.status).toBe(400);
    expect(exchanges).toHaveLength(1);
    ws.close();
  });

  test("unknown or expired state gets the generic error page and no exchange", async () => {
    const { server } = bootOAuth();
    const ws = await connectAndAuth(server);
    expect((await callback(server, "code=c&state=nope")).status).toBe(400);
    const url = await start(ws);
    setSystemTime(Date.now() + 11 * 60 * 1000);
    expect((await callback(server, `code=c&state=${url.searchParams.get("state")}`)).status).toBe(400);
    expect(exchanges).toHaveLength(0);
    ws.close();
  });

  test("a hit with no pending attempt or a wrong state is silent and keeps the attempt; an expired one is cleared", async () => {
    const { server } = bootOAuth();
    const ws = await connectAndAuth(server);
    const lines: string[] = [];
    const spy = spyOn(console, "error").mockImplementation((...a: unknown[]) => void lines.push(a.join(" ")));
    const messages: unknown[] = [];
    ws.addEventListener("message", (e) => messages.push(JSON.parse(String(e.data))));
    expect((await callback(server, "code=c&state=nope")).status).toBe(400);
    const url = await start(ws);
    expect((await callback(server, "code=c&state=nope")).status).toBe(400);
    expect((await callback(server, "code=c&state=nope")).status).toBe(400);
    expect(lines.filter((l) => l.includes("sign-in failed"))).toEqual([]);
    expect(lines.filter((l) => l.includes("sign-in callback ignored"))).toEqual(["coati-broker: openrouter sign-in callback ignored: no pending attempt"]);
    expect(messages.filter((m) => (m as { type: string }).type === "oauth.failed")).toEqual([]);
    expect((await callback(server, `code=c&state=${url.searchParams.get("state")}`)).status).toBe(200);
    spy.mockRestore();
    ws.close();
  });

  test("an expired attempt is not pending and a hit clears it", () => {
    const flow = createOAuthFlow();
    flow.start("openrouter", 8787, "en");
    expect(flow.hasPending()).toBe(true);
    setSystemTime(Date.now() + 11 * 60 * 1000);
    expect(flow.hasPending()).toBe(false);
    void flow.complete(new URLSearchParams("state=nope"), () => {}, () => {});
    expect(flow.hasPending()).toBe(false);
  });

  test("a refused exchange logs one line and pushes oauth.failed to the clients", async () => {
    const { server } = bootOAuth();
    const ws = await connectAndAuth(server);
    const url = await start(ws);
    exchangeStatus = 401;
    const lines: string[] = [];
    const spy = spyOn(console, "error").mockImplementation((...a: unknown[]) => void lines.push(a.join(" ")));
    const pushed = nextMessage(ws);
    expect((await callback(server, `code=THE-CODE&state=${url.searchParams.get("state")}`)).status).toBe(400);
    spy.mockRestore();
    expect(await pushed).toEqual({ type: "oauth.failed", id: "oauth", service: "openrouter", reason: "refused" } as never);
    expect(lines).toContain("coati-broker: openrouter sign-in failed: exchange rejected (401)");
    ws.close();
  });

  test("callback needs an allowed Host; the Origin exemption covers that path only", async () => {
    const { server } = bootOAuth();
    expect((await callback(server, "code=c&state=x", "evil.example:80")).status).toBe(403);
    expect((await callback(server, "code=c&state=x", `127.0.0.1:${server.port}`)).status).toBe(400);
    const other = await fetch(`http://127.0.0.1:${server.port}/other`);
    expect(other.status).toBe(403);
  });
});

// --- ChatGPT sign-in (docs/PROTOCOL.md "ChatGPT sign-in") -------------------
import { chmodSync, statSync } from "node:fs";
import { spyOn } from "bun:test";
import { t } from "../src/messages.ts";
import { createOAuthFlow } from "../src/oauth.ts";
import { chatgptProvider } from "../src/providers/chatgpt.ts";
import { account, accessToken, forceRefresh, hasPlanUsage, initChatGptAuth, sessionExpired, setWelcomed, signOut } from "../src/chatgpt-auth.ts";

describe("oauth.start chatgpt + /auth/callback", () => {
  const PLAN = "chatgpt.tokens.use.direct";
  const ALL_SCOPES = `openid profile email offline_access resource.invoke ${PLAN}`;
  const CLIENT = "oaiapp_test";
  const b64 = (v: ArrayBuffer | string): string => Buffer.from(typeof v === "string" ? v : new Uint8Array(v)).toString("base64url");

  let fakeAuth: ReturnType<typeof Bun.serve>;
  let keyPair: CryptoKeyPair;
  let calls: { tokens: URLSearchParams[]; accepts: Array<string | null>; revocations: URLSearchParams[]; jwks: number };
  let fake: {
    kid: string;
    nonce: string;
    iss: string;
    scope: string;
    expiresIn: number;
    earliestRefreshAt?: number;
    refreshCount: number;
    refreshDelayMs: number;
    refreshReply?: { status: number; body: Record<string, unknown> };
    revokeStatus: number;
    tokenReply?: (form: URLSearchParams) => { status: number; body: Record<string, unknown> };
    revocationEndpoint?: string;
    audOverride?: string;
    badSignature: boolean;
  };
  const savedBase = process.env.COATI_CHATGPT_AUTH_BASE;
  let logged: string[] = [];
  let spies: Array<{ mockRestore(): void }> = [];

  async function publicJwk(): Promise<Record<string, unknown>> {
    return { ...(await crypto.subtle.exportKey("jwk", keyPair.publicKey)), kid: fake.kid, alg: "RS256", use: "sig" };
  }

  async function makeIdToken(clientId: string): Promise<string> {
    const header = b64(JSON.stringify({ alg: "RS256", kid: fake.kid, typ: "JWT" }));
    const payload = b64(
      JSON.stringify({ iss: fake.iss, aud: fake.audOverride ?? clientId, sub: "sub-123", email: "me@example.com", exp: Math.floor(Date.now() / 1000) + 3600, nonce: fake.nonce }),
    );
    const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", keyPair.privateKey, Buffer.from(`${header}.${payload}`));
    const sigPart = fake.badSignature ? b64(new Uint8Array(sig).reverse().buffer as ArrayBuffer) : b64(sig);
    return `${header}.${payload}.${sigPart}`;
  }

  async function bootChatGpt(configDir = makeTmpDir("coati-chatgpt-cfg-")) {
    calls = { tokens: [], accepts: [], revocations: [], jwks: 0 };
    fake = { kid: "k1", nonce: "", iss: "https://auth.openai.com", scope: ALL_SCOPES, expiresIn: 3600, refreshCount: 0, refreshDelayMs: 0, revokeStatus: 200, badSignature: false };
    keyPair = (await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
    fakeAuth = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const path = new URL(req.url).pathname;
        const base = `http://127.0.0.1:${fakeAuth.port}`;
        if (path === "/.well-known/jwks.json") {
          calls.jwks++;
          return Response.json({ keys: [await publicJwk()] });
        }
        if (path === "/.well-known/openid-configuration") {
          return Response.json({ revocation_endpoint: fake.revocationEndpoint ?? `${base}/api/accounts/oauth/revoke` });
        }
        if (path === "/api/accounts/oauth/revoke") {
          calls.revocations.push(new URLSearchParams(await req.text()));
          return new Response("", { status: fake.revokeStatus });
        }
        if (path === "/api/accounts/oauth/token") {
          const form = new URLSearchParams(await req.text());
          calls.tokens.push(form);
          calls.accepts.push(req.headers.get("accept"));
          if (form.get("grant_type") === "refresh_token") {
            fake.refreshCount++;
            if (fake.refreshDelayMs) await Bun.sleep(fake.refreshDelayMs);
            if (fake.refreshReply) return Response.json(fake.refreshReply.body, { status: fake.refreshReply.status });
            return Response.json({ access_token: `AT-R${fake.refreshCount}`, refresh_token: `RT-R${fake.refreshCount}`, expires_in: 3600, scope: fake.scope });
          }
          if (fake.tokenReply) {
            const reply = fake.tokenReply(form);
            return Response.json(reply.body, { status: reply.status });
          }
          return Response.json({
            access_token: "AT-0",
            refresh_token: "RT-0",
            id_token: await makeIdToken(form.get("client_id")!),
            token_type: "Bearer",
            expires_in: fake.expiresIn,
            scope: fake.scope,
            earliest_refresh_at: fake.earliestRefreshAt,
          });
        }
        if (path === "/models") return Response.json({ models: [{ slug: "gpt-x", display_name: "GPT X", visibility: "list" }] });
        return new Response("nope", { status: 404 });
      },
    });
    process.env.COATI_CHATGPT_AUTH_BASE = `http://127.0.0.1:${fakeAuth.port}`;
    process.env.COATI_CHATGPT_API_BASE = process.env.COATI_CHATGPT_AUTH_BASE;
    __setOpenAiFetch((async () => new Response(JSON.stringify({ data: [] }), { status: 200 })) as unknown as typeof fetch);
    logged = [];
    spies = (["log", "error", "warn"] as const).map((m) => spyOn(console, m).mockImplementation((...a: unknown[]) => void logged.push(a.join(" "))));
    return { server: boot(configDir), configDir };
  }

  async function start(ws: WebSocket, extra: Record<string, unknown> = {}): Promise<URL> {
    const reply = nextMessage(ws);
    ws.send(JSON.stringify({ type: "oauth.start", id: "c1", service: "chatgpt", ...extra }));
    const msg = (await reply) as unknown as { type: string; url: string };
    expect(msg.type).toBe("oauth.started");
    const url = new URL(msg.url);
    fake.nonce = url.searchParams.get("nonce")!;
    return url;
  }

  function callback(server: { port: number }, query: string, host?: string) {
    return fetch(`http://127.0.0.1:${server.port}/auth/callback?${query}`, { headers: host ? { Host: host } : {}, redirect: "manual" });
  }

  const ok = (url: URL, extra = `&client_id=${CLIENT}`) => `code=CODE-SECRET&state=${url.searchParams.get("state")}${extra}`;

  /** Runs one full first sign-in and returns what the tests below inspect. */
  async function firstSignIn(extra = "") {
    const { server, configDir } = await bootChatGpt();
    const ws = await connectAndAuth(server);
    const url = await start(ws);
    const pushed = nextMessage(ws);
    const res = await callback(server, ok(url, `&client_id=${CLIENT}${extra}`));
    return { server, configDir, ws, url, res, pushed };
  }

  afterEach(() => {
    for (const s of spies) s.mockRestore();
    spies = [];
    fakeAuth?.stop(true);
    setSystemTime();
    if (savedBase === undefined) delete process.env.COATI_CHATGPT_AUTH_BASE;
    else process.env.COATI_CHATGPT_AUTH_BASE = savedBase;
    delete process.env.COATI_CHATGPT_API_BASE;
  });

  test("first sign-in: authorize URL, exchange on the real port, 0600 file, settings pushed, ChatGPT not selected, no secret leaks", async () => {
    const { server, configDir, ws, url, res, pushed } = await firstSignIn();
    expect(url.origin + url.pathname).toBe("https://auth.openai.com/api/accounts/authorize");
    const q = url.searchParams;
    expect(q.get("response_type")).toBe("code");
    expect(q.get("client_id")).toBe("dynamic_agent_client");
    expect(q.get("agent_name_hint")).toBe("Coati");
    expect(q.get("ext_agent_host_id")).toMatch(/^urn:uuid:[0-9a-f-]{36}$/);
    expect(q.get("redirect_uri")).toBe(`http://127.0.0.1:${server.port}/auth/callback`);
    expect(q.get("scope")).toBe(ALL_SCOPES);
    expect(q.get("resource")).toBe("https://api.openai.com/v1");
    expect(q.get("code_challenge_method")).toBe("S256");
    expect(q.has("login_hint") || q.has("id_token_hint") || q.has("prompt")).toBe(false);

    expect(res.status).toBe(200);
    expect(res.headers.get("content-security-policy")).toBe("default-src 'none'");
    expect(res.headers.get("cache-control")).toBe("no-store");
    const html = await res.text();
    expect(html).not.toMatch(/eyJ|CODE-SECRET|AT-0|RT-0/);

    const form = calls.tokens[0]!;
    expect(calls.accepts[0]).toBe("application/json");
    expect(form.get("grant_type")).toBe("authorization_code");
    expect(form.get("client_id")).toBe(CLIENT);
    expect(form.get("redirect_uri")).toBe(q.get("redirect_uri")!);
    expect(form.get("resource")).toBe("https://api.openai.com/v1");
    expect(new Bun.CryptoHasher("sha256").update(form.get("code_verifier")!).digest("base64url")).toBe(q.get("code_challenge")!);

    const file = join(configDir, "chatgpt-auth.json");
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600); // Windows has no POSIX modes
    const stored = JSON.parse(readFileSync(file, "utf8"));
    expect(stored).toMatchObject({ hostId: q.get("ext_agent_host_id"), clientId: CLIENT, subject: "sub-123", email: "me@example.com", accessToken: "AT-0", refreshToken: "RT-0", welcomed: false });

    const settings = (await pushed) as SettingsMessage;
    // Only picking one of its models makes ChatGPT the active service.
    expect(settings.provider).not.toBe("chatgpt");
    expect(JSON.stringify(settings)).not.toMatch(/eyJ|AT-0|RT-0/);
    const tested = nextMessage(ws);
    ws.send(JSON.stringify({ type: "settings.test", id: "t1", provider: "chatgpt" }));
    expect(await tested).toMatchObject({
      type: "settings.test-result",
      ok: true,
      account: { signedIn: true, email: "me@example.com", planUsage: true, welcomed: false },
      catalog: [{ id: "gpt-x", name: "GPT X" }],
    });
    expect(account()).toEqual({ signedIn: true, email: "me@example.com", planUsage: true, welcomed: false });
    expect(hasPlanUsage()).toBe(true);
    setWelcomed();
    expect(account().welcomed).toBe(true);
    expect(logged.join("\n")).not.toMatch(/eyJ|CODE-SECRET|AT-0|RT-0/);

    // state is single use
    expect((await callback(server, ok(url))).status).toBe(400);
    expect(calls.tokens).toHaveLength(1);
    ws.close();
  });

  test("re-sign-in: issued client id, login_hint, no agent_name_hint, same host id; consent; client-id mismatch rejected", async () => {
    const { server, configDir, ws, url, pushed } = await firstSignIn();
    await pushed;
    const hostId = url.searchParams.get("ext_agent_host_id");
    const again = await start(ws, { consent: true });
    const q = again.searchParams;
    expect(q.get("client_id")).toBe(CLIENT);
    expect(q.has("agent_name_hint")).toBe(false);
    expect(q.get("login_hint")).toBe("me@example.com");
    expect(q.has("id_token_hint")).toBe(false);
    expect(q.get("prompt")).toBe("consent");
    expect(q.get("ext_agent_host_id")).toBe(hostId);
    expect(q.get("redirect_uri")).toBe(`http://127.0.0.1:${server.port}/auth/callback`);

    const before = calls.tokens.length;
    const failed = nextMessage(ws); // read the failure push here, or the next start() may receive it
    expect((await callback(server, ok(again, "&client_id=oaiapp_other"))).status).toBe(400);
    expect(await failed).toMatchObject({ type: "oauth.failed", service: "chatgpt" });
    expect(calls.tokens).toHaveLength(before);

    const third = await start(ws);
    expect((await callback(server, ok(third, `&client_id=${CLIENT}`))).status).toBe(200);
    ws.close();

    // a new broker on the same config dir keeps the host id and client id
    const second = boot(configDir);
    const ws2 = await connectAndAuth(second);
    expect((await start(ws2)).searchParams.get("ext_agent_host_id")).toBe(hostId);
    ws2.close();
  });

  test("expired state and unknown state: failure page, no exchange", async () => {
    const { server } = await bootChatGpt();
    const ws = await connectAndAuth(server);
    expect((await callback(server, "code=c&state=nope")).status).toBe(400);
    const url = await start(ws);
    setSystemTime(Date.now() + 11 * 60 * 1000);
    expect((await callback(server, ok(url))).status).toBe(400);
    expect(calls.tokens).toHaveLength(0);
    ws.close();
  });

  const forgeries: Array<[string, () => void]> = [
    ["nonce mismatch", () => void (fake.nonce = "other")],
    ["bad signature", () => void (fake.badSignature = true)],
    ["wrong issuer", () => void (fake.iss = "https://evil.example")],
    ["wrong audience", () => void (fake.audOverride = "oaiapp_someone_else")],
  ];
  for (const [name, tamper] of forgeries) {
    test(`ID token check: ${name} stores nothing and does not switch provider`, async () => {
      const { server, configDir } = await bootChatGpt();
      const ws = await connectAndAuth(server);
      const url = await start(ws);
      tamper();
      const res = await callback(server, ok(url));
      expect(res.status).toBe(400);
      expect(account().signedIn).toBe(false);
      expect(readFileSync(join(configDir, "chatgpt-auth.json"), "utf8")).not.toContain("AT-0");
      ws.close();
    });
  }

  test("JWKS is cached by kid and refetched once on an unknown kid", async () => {
    const { server, ws, pushed } = await firstSignIn();
    await pushed;
    expect(calls.jwks).toBe(1);
    for (const kid of ["k1", "k2"]) {
      fake.kid = kid;
      const url = await start(ws);
      const next = nextMessage(ws);
      expect((await callback(server, ok(url))).status).toBe(200);
      await next;
      expect(calls.jwks).toBe(kid === "k1" ? 1 : 2);
    }
    ws.close();
  });

  test("access_denied: own page, nothing exchanged or stored", async () => {
    const { server } = await bootChatGpt();
    const ws = await connectAndAuth(server);
    const url = await start(ws);
    const res = await callback(server, `error=access_denied&state=${url.searchParams.get("state")}`);
    expect(res.status).toBe(400);
    expect(await res.text()).toContain(t("oauth.chatgpt-denied", "en"));
    expect(calls.tokens).toHaveLength(0);
    expect(account().signedIn).toBe(false);
    ws.close();
  });

  test("missing plan scope: tokens kept, planUsage false, provider unchanged, own page", async () => {
    const { server } = await bootChatGpt();
    const ws = await connectAndAuth(server);
    const url = await start(ws);
    fake.scope = "openid profile email offline_access";
    const pushed = nextMessage(ws);
    const res = await callback(server, ok(url));
    expect(await res.text()).toContain(t("oauth.chatgpt-no-plan", "en"));
    expect(account()).toMatchObject({ signedIn: true, email: "me@example.com", planUsage: false });
    expect(((await pushed) as SettingsMessage).provider).not.toBe("chatgpt");
    const tested = nextMessage(ws);
    ws.send(JSON.stringify({ type: "settings.test", id: "t1", provider: "chatgpt" }));
    const result = (await tested) as Record<string, unknown>;
    expect(result).toMatchObject({ ok: false, code: "auth-required", account: { signedIn: true, planUsage: false } });
    expect(result.catalog).toBeUndefined();
    ws.close();
  });

  test("new registration without a usable client_id is a failure; dynamic_agent_client is never saved", async () => {
    const { server, configDir } = await bootChatGpt();
    const ws = await connectAndAuth(server);
    for (const extra of ["", "&client_id=dynamic_agent_client"]) {
      const url = await start(ws);
      const pushed = nextMessage(ws);
      expect((await callback(server, ok(url, extra))).status).toBe(400);
      expect((await pushed).type).toBe("oauth.failed");
    }
    expect(calls.tokens).toHaveLength(0);
    expect(readFileSync(join(configDir, "chatgpt-auth.json"), "utf8")).not.toContain("clientId");
    ws.close();
  });

  test("every failed callback logs one distinct line, pushes oauth.failed, and no line carries a secret", async () => {
    const { server } = await bootChatGpt();
    const ws = await connectAndAuth(server);
    const secrets = ["CODE-SECRET"];
    const failed = async (query: string, line: string, reason: string, service = "chatgpt") => {
      const before = logged.length;
      const pushed = nextMessage(ws);
      expect((await callback(server, query)).status).toBe(400);
      expect(await pushed).toEqual({ type: "oauth.failed", id: "oauth", service, reason } as never);
      expect(logged.slice(before).filter((l) => l.includes("sign-in failed"))).toEqual([`coati-broker: ${service} sign-in failed: ${line}`]);
    };
    const begin = async (extra: Record<string, unknown> = {}): Promise<string> => {
      const url = await start(ws, extra);
      secrets.push(...["state", "nonce"].flatMap((k) => url.searchParams.get(k) ?? []));
      return url.searchParams.get("state")!;
    };

    let st = await begin();
    setSystemTime(Date.now() + 11 * 60 * 1000);
    await failed(`code=CODE-SECRET&state=${st}&client_id=${CLIENT}`, "attempt expired", "expired");
    setSystemTime();
    st = await begin({ service: "openrouter" });
    await failed(`code=CODE-SECRET&state=${st}&client_id=${CLIENT}`, "pending attempt is for the other service", "invalid");
    st = await begin();
    await failed(`error=access_denied&error_description=user%20said%20no&state=${st}`, "callback error=access_denied", "denied");
    st = await begin();
    await failed(`error=server_error&state=${st}`, "callback error=server_error", "invalid");
    st = await begin();
    await failed(`state=${st}&client_id=${CLIENT}`, "callback without code", "invalid");
    st = await begin();
    await failed(`code=CODE-SECRET&state=${st}`, "callback without client_id", "invalid");
    st = await begin();
    await failed(`code=CODE-SECRET&state=${st}&client_id=dynamic_agent_client`, "callback returned dynamic_agent_client", "invalid");
    expect(calls.tokens).toHaveLength(0);

    // The exchange is refused: OpenAI's own words come back with the code and verifier masked, and the issued id is kept.
    fake.tokenReply = (form) => ({ status: 400, body: { error: "invalid_grant", error_reason: "code_spent", error_description: `code ${form.get("code")} verifier ${form.get("code_verifier")} spent` } });
    st = await begin();
    await failed(`code=CODE-SECRET&state=${st}&client_id=${CLIENT}`, "code exchange rejected (400 invalid_grant: code_spent)", "refused");
    secrets.push(calls.tokens[0]!.get("code_verifier")!);
    expect(calls.tokens[0]!.get("code")).toBe("CODE-SECRET");
    expect(await start(ws).then((u) => u.searchParams.get("client_id"))).toBe(CLIENT);

    st = await begin();
    await failed(`code=CODE-SECRET&state=${st}&client_id=oaiapp_other`, "client_id mismatch", "invalid");

    st = await begin();
    fakeAuth.stop(true);
    const before = logged.length;
    const pushed = nextMessage(ws);
    expect((await callback(server, `code=CODE-SECRET&state=${st}&client_id=${CLIENT}`)).status).toBe(400);
    expect(((await pushed) as unknown as { reason: string }).reason).toBe("unreachable");
    expect(logged.slice(before).join("\n")).toMatch(/chatgpt sign-in failed: token endpoint unreachable \(\w+\)/);

    for (const line of logged) {
      for (const secret of secrets) expect(line).not.toContain(secret);
      expect(line).not.toMatch(/https?:\/\/\S*[?&]|eyJ/);
    }
    ws.close();
  });

  test("a token endpoint answer without tokens or an error names the status", async () => {
    const { server } = await bootChatGpt();
    const ws = await connectAndAuth(server);
    fake.tokenReply = () => ({ status: 200, body: {} });
    const st = (await start(ws)).searchParams.get("state");
    expect((await callback(server, `code=CODE-SECRET&state=${st}&client_id=${CLIENT}`)).status).toBe(400);
    expect(logged).toContain("coati-broker: chatgpt sign-in failed: code exchange rejected (200 no tokens)");
    ws.close();
  });

  test("/auth/callback refuses Host localhost; /oauth/callback keeps accepting it; wrong method is not a callback", async () => {
    const { server } = await bootChatGpt();
    expect((await callback(server, "code=c&state=x", `localhost:${server.port}`)).status).toBe(403);
    expect((await callback(server, "code=c&state=x", `127.0.0.1:${server.port}`)).status).toBe(400);
    expect((await fetch(`http://127.0.0.1:${server.port}/auth/callback`, { method: "POST" })).status).toBe(403);
    const oauthRoute = await fetch(`http://127.0.0.1:${server.port}/oauth/callback?code=c&state=x`, { headers: { Host: `localhost:${server.port}` } });
    expect(oauthRoute.status).toBe(400);
  });

  test("refresh: single-flight, rotation, before earliest_refresh_at nothing happens", async () => {
    const { configDir, ws } = await firstSignInShort();
    fake.refreshDelayMs = 50;
    const tokens = await Promise.all([accessToken(), accessToken(), forceRefresh()]);
    expect(fake.refreshCount).toBe(1);
    expect(tokens).toEqual(["AT-R1", "AT-R1", "AT-R1"]);
    const form = calls.tokens.find((f) => f.get("grant_type") === "refresh_token")!;
    expect(form.get("refresh_token")).toBe("RT-0");
    expect(form.get("client_id")).toBe(CLIENT);
    expect(form.get("resource")).toBe("https://api.openai.com/v1");
    expect(form.has("scope")).toBe(false);
    expect(JSON.parse(readFileSync(join(configDir, "chatgpt-auth.json"), "utf8"))).toMatchObject({ accessToken: "AT-R1", refreshToken: "RT-R1", clientId: CLIENT });
    // now fresh for an hour: no further refresh
    expect(await accessToken()).toBe("AT-R1");
    expect(fake.refreshCount).toBe(1);
    expect(logged.join("\n")).not.toMatch(/eyJ|AT-|RT-/);
    ws.close();
  });

  test("refresh is held back until earliest_refresh_at", async () => {
    const { ws } = await firstSignInShort(Math.floor(Date.now() / 1000) + 600);
    expect(await accessToken()).toBe("AT-0");
    expect(fake.refreshCount).toBe(0);
    ws.close();
  });

  test("terminal refresh error clears the tokens and keeps the identity", async () => {
    const { configDir, ws } = await firstSignInShort();
    fake.refreshReply = { status: 400, body: { error: "invalid_grant" } };
    expect(await accessToken()).toBeUndefined();
    const stored = JSON.parse(readFileSync(join(configDir, "chatgpt-auth.json"), "utf8"));
    expect(stored.accessToken).toBeUndefined();
    expect(stored.refreshToken).toBeUndefined();
    expect(stored).toMatchObject({ clientId: CLIENT, subject: "sub-123", email: "me@example.com" });
    expect(account().signedIn).toBe(false);
    expect(sessionExpired()).toBe(false);
    ws.close();
  });

  test("a refresh answered refresh_token_expired marks the session expired until the next sign-in or sign-out", async () => {
    const { ws } = await firstSignInShort();
    fake.refreshReply = { status: 400, body: { error: "invalid_grant", error_reason: "refresh_token_expired" } };
    expect(await accessToken()).toBeUndefined();
    expect(sessionExpired()).toBe(true);
    expect(logged).toContain("coati-broker: chatgpt refresh refused, signed out (400 invalid_grant refresh_token_expired)");
    expect(await chatgptProvider.testConnection!({})).toMatchObject({ ok: false, code: "auth-expired" });
    expect(await chatgptProvider.checkStatus({})).toEqual({ state: "ko", reason: "session-expired" });
    ws.close();
  });

  test("a refresh answered token_expired is terminal and marks the session expired", async () => {
    const { ws } = await firstSignInShort();
    fake.refreshReply = { status: 400, body: { error: "token_expired" } };
    expect(await accessToken()).toBeUndefined();
    expect(account().signedIn).toBe(false);
    expect(sessionExpired()).toBe(true);
    ws.close();
  });

  test("sign-out revokes at the discovered endpoint, then clears tokens and keeps host/client/subject/email", async () => {
    const { configDir, ws } = await firstSignIn();
    expect(await signOut()).toEqual({ revokeConfirmed: true });
    expect(calls.revocations[0]!.get("token")).toBe("RT-0");
    expect(calls.revocations[0]!.get("token_type_hint")).toBe("refresh_token");
    expect(calls.revocations[0]!.get("client_id")).toBe(CLIENT);
    const stored = JSON.parse(readFileSync(join(configDir, "chatgpt-auth.json"), "utf8"));
    expect(stored.accessToken).toBeUndefined();
    expect(stored.refreshToken).toBeUndefined();
    expect(stored).toMatchObject({ clientId: CLIENT, subject: "sub-123", email: "me@example.com" });
    expect(stored.hostId).toMatch(/^urn:uuid:/);
    ws.close();
  });

  test("sign-out waits for a refresh in flight and revokes the rotated token; a refresh answered after the session changed is dropped", async () => {
    const { configDir, ws } = await firstSignInShort();
    fake.refreshDelayMs = 80;
    const pending = accessToken();
    await Bun.sleep(20);
    expect(await signOut()).toEqual({ revokeConfirmed: true });
    await pending;
    expect(calls.revocations[0]!.get("token")).toBe("RT-R1");
    expect(account().signedIn).toBe(false);

    await firstSignInShort();
    const inFlight = accessToken();
    await Bun.sleep(20);
    initChatGptAuth(configDir);
    await inFlight;
    expect(await accessToken()).toBeUndefined();
    ws.close();
  });

  test("the identity token is not stored, an old file holding one still loads, and the file is re-chmodded", async () => {
    const { configDir, ws } = await firstSignIn();
    const file = join(configDir, "chatgpt-auth.json");
    expect(readFileSync(file, "utf8")).not.toContain("idToken");
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), idToken: "OLD-ID-TOKEN" }));
    if (process.platform !== "win32") chmodSync(file, 0o644);
    initChatGptAuth(configDir);
    expect(account()).toMatchObject({ signedIn: true, email: "me@example.com" });
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    setWelcomed();
    expect(readFileSync(file, "utf8")).not.toContain("OLD-ID-TOKEN");
    ws.close();
  });

  test("sign-out: a failed or foreign revocation endpoint is reported unconfirmed and tokens are cleared anyway", async () => {
    const first = await firstSignIn();
    fake.revokeStatus = 500;
    expect(await signOut()).toEqual({ revokeConfirmed: false });
    expect(account().signedIn).toBe(false);
    first.ws.close();
    fakeAuth.stop(true);

    const second = await firstSignIn();
    fake.revocationEndpoint = "https://evil.example/revoke";
    expect(await signOut()).toEqual({ revokeConfirmed: false });
    expect(calls.revocations).toHaveLength(0);
    second.ws.close();
  });

  /** First sign-in whose access token is already inside the 5-minute refresh window. */
  async function firstSignInShort(earliestRefreshAt?: number) {
    const { server, configDir } = await bootChatGpt();
    fake.expiresIn = 60;
    fake.earliestRefreshAt = earliestRefreshAt;
    const ws = await connectAndAuth(server);
    const url = await start(ws);
    expect((await callback(server, ok(url))).status).toBe(200);
    return { server, configDir, ws };
  }
});

describe("chatgpt settings: account, welcome flag, sign-out, no API key", () => {
  let fakeAuth: ReturnType<typeof Bun.serve> | undefined;
  let revoked: URLSearchParams[] = [];
  let revokeStatus = 200;
  const savedBase = process.env.COATI_CHATGPT_AUTH_BASE;

  afterEach(() => {
    fakeAuth?.stop(true);
    fakeAuth = undefined;
    if (savedBase === undefined) delete process.env.COATI_CHATGPT_AUTH_BASE;
    else process.env.COATI_CHATGPT_AUTH_BASE = savedBase;
    delete process.env.COATI_CHATGPT_API_BASE;
  });

  /** A server whose config dir already holds a signed-in account; the auth and API stand-in is one local server. */
  async function bootSignedIn(scopes = ["openid", "chatgpt.tokens.use.direct"]) {
    revoked = [];
    revokeStatus = 200;
    fakeAuth = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const path = new URL(req.url).pathname;
        if (path === "/.well-known/openid-configuration") {
          return Response.json({ revocation_endpoint: `http://127.0.0.1:${fakeAuth!.port}/api/accounts/oauth/revoke` });
        }
        if (path === "/api/accounts/oauth/revoke") {
          revoked.push(new URLSearchParams(await req.text()));
          return new Response("", { status: revokeStatus });
        }
        return new Response("nope", { status: 404 });
      },
    });
    process.env.COATI_CHATGPT_AUTH_BASE = `http://127.0.0.1:${fakeAuth.port}`;
    process.env.COATI_CHATGPT_API_BASE = process.env.COATI_CHATGPT_AUTH_BASE;
    const configDir = makeTmpDir("coati-chatgpt-set-");
    writeFileSync(
      join(configDir, "chatgpt-auth.json"),
      JSON.stringify({
        hostId: "urn:uuid:11111111-1111-4111-8111-111111111111",
        issuer: "https://auth.openai.com",
        clientId: "oaiapp_t",
        email: "me@example.com",
        accessToken: "AT-seed",
        refreshToken: "RT-seed",
        expiresAt: Date.now() + 3_600_000,
        scopes,
        welcomed: false,
      }),
    );
    const ws = await connectAndAuth(boot(configDir));
    return { ws, configDir };
  }

  async function call(ws: WebSocket, message: Record<string, unknown>): Promise<ServerMessage> {
    const reply = nextMessage(ws);
    ws.send(JSON.stringify({ id: "x1", ...message }));
    return reply;
  }

  test("account while chatgpt is active: sign-in state only, never a token", async () => {
    const { ws } = await bootSignedIn();
    const reply = await call(ws, { type: "settings.set", provider: "chatgpt" });
    const msg = reply as SettingsMessage;
    expect(msg.provider).toBe("chatgpt");
    expect(msg.account).toEqual({ signedIn: true, email: "me@example.com", planUsage: true, welcomed: false });
    expect(JSON.stringify(reply)).not.toMatch(/AT-seed|RT-seed/);
    expect(msg.available.find((p) => p.id === "chatgpt")?.available).toBe(true);
    ws.close();
  });

  test("a grant without the plan scope reports planUsage false and the provider unavailable", async () => {
    const { ws } = await bootSignedIn(["openid"]);
    const msg = (await call(ws, { type: "settings.set", provider: "chatgpt" })) as SettingsMessage;
    expect(msg.account).toMatchObject({ signedIn: true, planUsage: false });
    expect(msg.available.find((p) => p.id === "chatgpt")).toMatchObject({ available: false, configured: false });
    ws.close();
  });

  test("welcomed:true is stored and echoed in account", async () => {
    const { ws, configDir } = await bootSignedIn();
    const msg = (await call(ws, { type: "settings.set", provider: "chatgpt", welcomed: true })) as SettingsMessage;
    expect(msg.account).toMatchObject({ welcomed: true });
    expect(JSON.parse(readFileSync(join(configDir, "chatgpt-auth.json"), "utf8")).welcomed).toBe(true);
    const bad = (await call(ws, { type: "settings.set", welcomed: false })) as unknown as { code: string };
    expect(bad.code).toBe("bad-request");
    ws.close();
  });

  test("clearKey chatgpt revokes the refresh token then clears the tokens", async () => {
    const { ws, configDir } = await bootSignedIn();
    const msg = (await call(ws, { type: "settings.set", provider: "chatgpt", clearKey: "chatgpt" })) as SettingsMessage;
    expect(revoked).toHaveLength(1);
    expect(revoked[0]!.get("token")).toBe("RT-seed");
    expect(msg.account).toEqual({ signedIn: false, email: "me@example.com", planUsage: false, welcomed: false });
    const file = readFileSync(join(configDir, "chatgpt-auth.json"), "utf8");
    expect(file).not.toMatch(/AT-seed|RT-seed/);
    ws.close();
  });

  test("clearKey chatgpt with a failed revocation clears anyway and flags revokeUnconfirmed", async () => {
    const { ws } = await bootSignedIn();
    revokeStatus = 500;
    const msg = (await call(ws, { type: "settings.set", provider: "chatgpt", clearKey: "chatgpt" })) as SettingsMessage;
    expect(msg.account).toMatchObject({ signedIn: false, revokeUnconfirmed: true });
    const later = (await call(ws, { type: "settings.get" })) as SettingsMessage;
    expect(later.account).not.toHaveProperty("revokeUnconfirmed");
    ws.close();
  });

  test("an apiKey for chatgpt, active or named in the same message, is refused and nothing is applied", async () => {
    const { ws } = await bootSignedIn();
    const named = (await call(ws, { type: "settings.set", provider: "chatgpt", apiKey: "sk-abc123" })) as unknown as { code: string };
    expect(named.code).toBe("bad-request");
    expect(((await call(ws, { type: "settings.get" })) as SettingsMessage).provider).not.toBe("chatgpt");
    await call(ws, { type: "settings.set", provider: "chatgpt" });
    const active = (await call(ws, { type: "settings.set", apiKey: "sk-abc123", model: "m1" })) as unknown as { code: string };
    expect(active.code).toBe("bad-request");
    expect(((await call(ws, { type: "settings.get" })) as SettingsMessage).model).toBeUndefined();
    ws.close();
  });
});
