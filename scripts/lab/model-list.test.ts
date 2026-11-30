// Pure helpers of extension/lib/model-list.js (goal « modèle visible » (docs/PROTOCOL.md)). The DOM
// renderer itself is exercised by the lab states `model-menu-*` and the Chromium e2e.
import { describe, expect, test } from "bun:test";
import {
  classifyFit,
  currentModelVision,
  FIT_CONSTANTS,
  fitLimitsGb,
  fitNoteKey,
  groupByProvider,
  groupModels,
  isCurrentLocal,
  isSlowLocalModel,
  moduleLabelsFrom,
  providerDisplayName,
  readHost,
  sameModel,
  shortModelName,
  sizeInGb,
} from "../../extension/lib/model-list.js";
import { computeFit, FIT_CONSTANTS as BROKER_FIT_CONSTANTS } from "../../broker/src/host.ts";
import { arrangeLocal, arrangeOnline } from "../../extension/lib/model-choice.js";
import { pricePer100 } from "../../extension/lib/setup-data.js";

const ROMAIN = { ramGb: 16, vramGb: 6.4, unifiedMemory: false };
const MAC_16 = { ramGb: 16, vramGb: null, unifiedMemory: true };
const NO_VRAM_16 = { ramGb: 16, vramGb: null, unifiedMemory: false };

describe("providerDisplayName — never the raw provider id", () => {
  const BUILT_IN: Record<string, string> = { "claude-api": "Claude (clé API)", "openai-compat": "Compatible OpenAI" };
  const providerLabel = (id: string, fallback?: string) => BUILT_IN[id] ?? fallback ?? id;
  const base = { providerLabel, fallback: "service en ligne" };

  test("module label from settings.available", () => {
    const moduleLabels = moduleLabelsFrom({ available: [{ id: "claude-cli", label: "Claude (abonnement)" }] });
    expect(providerDisplayName("claude-cli", { ...base, moduleLabels })).toBe("Claude (abonnement)");
  });

  test("unknown module without a label falls back to the generic words", () => {
    expect(providerDisplayName("claude-cli", base)).toBe("service en ligne");
  });

  test("openai-compat named after its address, else its built-in label", () => {
    expect(providerDisplayName("openai-compat", { ...base, baseUrl: "https://openrouter.ai/api/v1" })).toBe("OpenRouter");
    expect(providerDisplayName("openai-compat", { ...base, baseUrl: "http://localhost:1234/v1" })).toBe("LM Studio");
    expect(providerDisplayName("openai-compat", base)).toBe("Compatible OpenAI");
    expect(providerDisplayName("claude-api", base)).toBe("Claude (clé API)");
  });
});

describe("machine capacity (lot 4) — copy of the local program's rule", () => {
  test("constants match broker/src/host.ts", () => {
    expect(FIT_CONSTANTS).toEqual(BROKER_FIT_CONSTANTS);
  });

  test("classifyFit agrees with the local program's computeFit on a grid", () => {
    const hosts = [ROMAIN, MAC_16, NO_VRAM_16, { ramGb: 8, vramGb: 2, unifiedMemory: false }];
    for (const host of hosts) {
      for (let gb = 0.5; gb <= 30; gb += 0.7) {
        const bytes = gb * 1e9;
        expect(classifyFit(bytes, host)).toBe(computeFit(bytes, { ...host, unifiedMemory: host.unifiedMemory || undefined }));
      }
    }
  });

  test("PROTOCOL reference machine: qwen3:4b gpu, qwen3:8b shared, 17 GB too-big", () => {
    expect(classifyFit(2.5e9, ROMAIN)).toBe("gpu");
    expect(classifyFit(5.2e9, ROMAIN)).toBe("shared");
    expect(classifyFit(17e9, ROMAIN)).toBe("too-big");
  });

  test("readHost rejects an absent or malformed host", () => {
    expect(readHost(null)).toBeNull();
    expect(readHost({ ramGb: "16" })).toBeNull();
    expect(readHost({ ramGb: 16, vramGb: null })).toEqual(NO_VRAM_16);
    expect(readHost({ ramGb: 16, vramGb: null, unifiedMemory: true })).toEqual(MAC_16);
  });

  test("fitLimitsGb: size limits per kind of machine, in GB", () => {
    expect(fitLimitsGb(ROMAIN)).toEqual({ gpu: 4.9, shared: 12.9 });
    expect(fitLimitsGb(MAC_16)).toEqual({ gpu: 10.5, shared: 10.5 });
    expect(fitLimitsGb(NO_VRAM_16)).toEqual({ gpu: 0, shared: 6.5 });
    expect(fitLimitsGb({ ramGb: 2, vramGb: null, unifiedMemory: false })).toEqual({ gpu: 0, shared: 0 });
  });

  test("fitNoteKey: measured gpuPercent wins over the estimate", () => {
    expect(fitNoteKey({ fit: "shared", gpuPercent: 62 })).toBe("model_fit_loaded_percent");
    expect(fitNoteKey({ fit: "gpu" })).toBe("model_fit_gpu");
    expect(fitNoteKey({ fit: "shared" })).toBe("model_fit_shared");
    expect(fitNoteKey({ fit: "too-big" })).toBe("model_fit_too_big");
    expect(fitNoteKey({})).toBeNull();
  });

  test("groupModels keeps fit / gpuPercent / host, drops invalid values", () => {
    const grouped = groupModels({
      current: { provider: "ollama", model: "a" },
      entries: [
        { provider: "ollama", model: "a", local: true, fit: "gpu", gpuPercent: 100 },
        { provider: "ollama", model: "b", local: true, fit: "huge", gpuPercent: 140 },
      ],
      sources: [],
      host: { ramGb: 16, vramGb: 6.4 },
    });
    expect(grouped.local[0].fit).toBe("gpu");
    expect(grouped.local[0].gpuPercent).toBe(100);
    expect(grouped.local[1].fit).toBeUndefined();
    expect(grouped.local[1].gpuPercent).toBeUndefined();
    expect(grouped.host).toEqual(ROMAIN);
  });
});

const REPLY = {
  type: "models",
  id: "x",
  current: { provider: "ollama", model: "qwen3:4b" },
  entries: [
    { provider: "ollama", model: "qwen3:4b", local: true, sizeBytes: 2_600_000_000, thinks: true },
    { provider: "ollama", model: "llama3.2:latest", local: true, sizeBytes: 2_000_000_000 },
    { provider: "claude-cli", model: "claude-sonnet-4-5", local: false },
    { provider: "ollama", model: "", local: true },
    { nonsense: true },
  ],
  sources: [
    { provider: "ollama", state: "ok" },
    { provider: "claude-cli", state: "ok" },
  ],
  host: null,
};

describe("model-list helpers", () => {
  test("sameModel tolerates Ollama's implicit :latest", () => {
    expect(sameModel("llama3.2", "llama3.2:latest")).toBe(true);
    expect(sameModel("qwen3:4b", "qwen3:8b")).toBe(false);
    expect(sameModel(null, "x")).toBe(false);
  });

  test("shortModelName drops :latest and a vendor/ prefix", () => {
    expect(shortModelName("llama3.2:latest")).toBe("llama3.2");
    expect(shortModelName("meta-llama/llama-3.3-70b-instruct:free")).toBe("llama-3.3-70b-instruct:free");
    expect(shortModelName("qwen3:4b")).toBe("qwen3:4b");
    expect(shortModelName(undefined)).toBe("");
  });

  test("sizeInGb rounds to one decimal, null when unknown", () => {
    expect(sizeInGb(2_600_000_000)).toBe(2.6);
    expect(sizeInGb(2_049_999_999)).toBe(2);
    expect(sizeInGb(undefined)).toBeNull();
    expect(sizeInGb(0)).toBeNull();
  });

  test("groupModels splits local/online, drops malformed entries, marks current and thinks", () => {
    const grouped = groupModels(REPLY);
    expect(grouped.local.map((e) => e.model)).toEqual(["qwen3:4b", "llama3.2:latest"]);
    expect(grouped.online.map((e) => e.model)).toEqual(["claude-sonnet-4-5"]);
    expect(grouped.currentEntry?.model).toBe("qwen3:4b");
    expect(grouped.local[0].thinks).toBe(true);
    expect(grouped.local[1].thinks).toBe(false);
    expect(grouped.ollamaUnreachable).toBe(false);
    expect(isCurrentLocal(grouped)).toBe(true);
  });

  test("current matches across :latest", () => {
    const grouped = groupModels({ ...REPLY, current: { provider: "ollama", model: "llama3.2" } });
    expect(grouped.currentEntry?.model).toBe("llama3.2:latest");
  });

  test("Ollama unreachable is reported; an unknown current provider is presumed online", () => {
    const grouped = groupModels({
      current: { provider: "openai-compat", model: "gpt-x" },
      entries: [],
      sources: [{ provider: "ollama", state: "unreachable" }],
    });
    expect(grouped.ollamaUnreachable).toBe(true);
    expect(grouped.currentEntry).toBeNull();
    expect(isCurrentLocal(grouped)).toBe(false);
  });

  test("a missing or empty reply yields empty groups, no throw", () => {
    const grouped = groupModels(null);
    expect(grouped.local).toEqual([]);
    expect(grouped.online).toEqual([]);
    expect(grouped.current).toEqual({ provider: null, model: null });
  });
});

// Vision is a real
// tri-state (true/false/undefined), never coerced to a plain boolean.
describe("vision (Lot B3) — tri-state, never coerced", () => {
  function replyWith(vision: unknown) {
    return {
      current: { provider: "ollama", model: "m" },
      entries: [{ provider: "ollama", model: "m", local: true, ...(vision === undefined ? {} : { vision }) }],
      sources: [],
      host: null,
    };
  }

  test("vision: true passes through", () => {
    expect(currentModelVision(groupModels(replyWith(true)))).toBe(true);
  });

  test("vision: false passes through (greys the checkbox out)", () => {
    expect(currentModelVision(groupModels(replyWith(false)))).toBe(false);
  });

  test("vision absent on the entry: undefined (unknown — checkbox stays active)", () => {
    expect(currentModelVision(groupModels(replyWith(undefined)))).toBeUndefined();
  });

  test("no current entry at all (older local program, no models.list): undefined", () => {
    expect(currentModelVision(groupModels(null))).toBeUndefined();
    expect(currentModelVision(groupModels({ current: { provider: "openai-compat", model: "gpt-x" }, entries: [], sources: [], host: null }))).toBeUndefined();
  });
});

describe("slow model advice (plan-ollama-rapide-07-10.md, points 4 and 6)", () => {
  const reply = {
    current: { provider: "ollama", model: "qwen3:8b" },
    entries: [
      { provider: "ollama", model: "qwen3:8b", local: true, sizeBytes: 5_225_387_923, fit: "shared", contextTokens: 8192 },
      { provider: "ollama", model: "qwen3:4b", local: true, sizeBytes: 2_600_000_000, fit: "gpu" },
      { provider: "ollama", model: "qwen3.5:4b", local: true, sizeBytes: 3_300_000_000, fit: "gpu" },
      { provider: "ollama", model: "gemma3:27b", local: true, sizeBytes: 17_396_936_315, fit: "too-big" },
      { provider: "claude-cli", model: "claude-sonnet-4-5", local: false },
    ],
  };

  test("isSlowLocalModel: shared / too-big Ollama models, measured share wins", () => {
    const grouped = groupModels(reply);
    const byName = (name: string) => grouped.local.find((e) => e.model === name);
    expect(isSlowLocalModel(byName("qwen3:8b"))).toBe(true);
    expect(isSlowLocalModel(byName("gemma3:27b"))).toBe(true);
    expect(isSlowLocalModel(byName("qwen3:4b"))).toBe(false);
    expect(isSlowLocalModel({ provider: "ollama", local: true, fit: "shared", gpuPercent: 100 })).toBe(false);
    expect(isSlowLocalModel({ provider: "ollama", local: true, fit: "gpu", gpuPercent: 68 })).toBe(true);
    expect(isSlowLocalModel(grouped.online[0])).toBe(false);
    expect(isSlowLocalModel(null)).toBe(false);
  });

  test("contextTokens is kept on Ollama entries", () => {
    expect(groupModels(reply).currentEntry?.contextTokens).toBe(8192);
    expect(groupModels(reply).local[1].contextTokens).toBeUndefined();
  });

  test("groupByProvider: each service flat, newest first by date, else in its own order", () => {
    const e = (provider: string, model: string, created?: number) => ({ provider, model, created });
    const groups = groupByProvider(
      [
        e("claude-api", "b", 100),
        e("claude-api", "undated"),
        e("claude-api", "a", 300),
        e("ollama", "qwen3:8b"),
        e("ollama", "gemma3:12b"),
      ],
      (entry) => (entry.provider === "ollama" ? "Ollama" : "Claude"),
    );
    expect(groups.map((g) => g.label)).toEqual(["Claude", "Ollama"]);
    expect(groups.map((g) => g.entries.map((x) => x.model))).toEqual([["a", "b", "undated"], ["qwen3:8b", "gemma3:12b"]]);
  });
});

describe("model choice (lib/model-choice.js) — what does not work is hidden, nothing is ranked", () => {
  const DAY = 86400;
  const rates = (prompt: unknown, completion: unknown) => ({ prompt, completion });
  const catalog = [
    { id: "a/paid-old", name: "Paid Old", created: 100 * DAY, price: "paid", usdPerToken: rates(1e-6, 2e-6) },
    { id: "a/free-new:free", name: "Free New", created: 300 * DAY, price: "free", usdPerToken: rates(0, 0) },
    { id: "router/auto", name: "Router" },
    { id: "b/cheap", name: "Cheap", created: 200 * DAY, price: "paid", usdPerToken: rates(1e-7, 2e-7) },
    { id: "b/broken", created: 250 * DAY, price: "paid", usdPerToken: rates(-1, -1) },
    { id: "c/undated:free", price: "free" },
    { name: "no id" },
  ];
  const ids = (out: { models: { id: string }[] }) => out.models.map((m) => m.id);

  test("newest first, undated after in the service's order; the label is the name, else the id", () => {
    const out = arrangeOnline(catalog);
    expect(ids(out)).toEqual(["a/free-new:free", "b/broken", "b/cheap", "a/paid-old", "router/auto", "c/undated:free"]);
    expect(out.models.find((m) => m.id === "b/broken")?.label).toBe("b/broken");
    expect(out.hidden).toEqual([]);
    expect(out.sorts).toEqual(["newest", "cheapest"]);
  });

  test("cheapest: free at 0 first, then by price, an unknown price last (never free, never negative)", () => {
    const out = arrangeOnline(catalog, { sort: "cheapest" });
    expect(ids(out)).toEqual(["a/free-new:free", "c/undated:free", "b/cheap", "a/paid-old", "b/broken", "router/auto"]);
    const price = (id: string) => out.models.find((m) => m.id === id)?.pricePer100;
    expect(price("c/undated:free")).toBe(0);
    expect(price("b/cheap")).toBeCloseTo(0.04, 9);
    expect(price("b/broken")).toBeNull();
    expect(price("router/auto")).toBeNull();
    for (const bad of [undefined, rates(1e-6, undefined), rates("0.000001", "0.000002"), rates(Number.NaN, 0), rates(0, -1e-6)]) {
      expect(pricePer100(bad)).toBeNull();
    }
  });

  test("no price known: only the newest sort, a cheapest request ignored", () => {
    const plain = [{ id: "x", created: 1 }, { id: "y", created: 2 }];
    const out = arrangeOnline(plain, { sort: "cheapest" });
    expect(out.sorts).toEqual(["newest"]);
    expect(ids(out)).toEqual(["y", "x"]);
    expect(out.models[0]).toEqual({ id: "y", label: "y", price: null, pricePer100: null, created: 2 });
  });

  test("search by id or name, case-insensitive; the hidden counts do not move", () => {
    expect(ids(arrangeOnline(catalog, { query: " CHEAP " }))).toEqual(["b/cheap"]);
    expect(ids(arrangeOnline(catalog, { query: "paid old" }))).toEqual(["a/paid-old"]);
    expect(ids(arrangeOnline(catalog, { query: "zzz" }))).toEqual([]);
    const searched = arrangeOnline(catalog, { query: "zzz", account: { boughtCredit: false } });
    expect(searched.hidden).toEqual([{ reason: "needs-credit", count: 4 }]);
  });

  test("an account without credit: only free models, the rest counted (unknown price included); the model in use stays", () => {
    const out = arrangeOnline(catalog, { account: { boughtCredit: false }, catalogHidden: { notChat: 7 } });
    expect(ids(out)).toEqual(["a/free-new:free", "c/undated:free"]);
    expect(out.hidden).toEqual([{ reason: "not-chat", count: 7 }, { reason: "needs-credit", count: 4 }]);
    const inUse = arrangeOnline(catalog, { account: { boughtCredit: false }, current: "a/paid-old" });
    expect(ids(inUse)).toContain("a/paid-old");
    expect(inUse.hidden).toEqual([{ reason: "needs-credit", count: 3 }]);
    expect(arrangeOnline(catalog, { account: { boughtCredit: true }, catalogHidden: { notChat: 0 } }).hidden).toEqual([]);
    expect(arrangeOnline(undefined)).toEqual({ models: [], hidden: [], sorts: ["newest"] });
  });

  const local = (model: string, fit?: string, extra = {}) => ({ provider: "ollama", model, local: true, fit, ...extra });
  const fresh = { provider: "ollama", model: null };

  test("local: a model too big for this computer is counted, unless loaded or in use", () => {
    const entries = [local("qwen3:4b", "gpu"), local("big:70b", "too-big"), local("big2:70b", "too-big", { gpuPercent: 40 })];
    const out = arrangeLocal(entries, { current: fresh });
    expect(out.models.map((e) => e.model)).toEqual(["qwen3:4b", "big2:70b"]);
    expect(out.hidden).toEqual([{ reason: "too-big", count: 1 }]);
    const inUse = arrangeLocal(entries, { current: { provider: "ollama", model: "big:70b" } });
    expect(inUse.models.map((e) => e.model)).toContain("big:70b");
    expect(inUse.hidden).toEqual([]);
  });

  test("local preselect: a fresh install's only model known to fit, nothing otherwise", () => {
    const one = [local("qwen3:4b", "shared"), local("big:70b", "too-big")];
    expect(arrangeLocal(one, { current: fresh }).preselect).toEqual({ model: "qwen3:4b", reason: "only-fit" });
    expect(arrangeLocal([local("a", "gpu"), local("b", "shared")], { current: fresh }).preselect).toBeNull();
    expect(arrangeLocal(one, { current: { provider: "ollama", model: "qwen3:4b" } }).preselect).toBeNull();
    expect(arrangeLocal(one, { current: { provider: "openai-compat", model: null } }).preselect).toBeNull();
    expect(arrangeLocal([local("a", "gpu"), local("b")], { current: fresh }).preselect).toBeNull();
    expect(arrangeLocal([local("a")], { current: fresh }).preselect).toBeNull();
    expect(arrangeLocal([local("big:70b", "too-big")], { current: fresh })).toEqual({ models: [], hidden: [{ reason: "too-big", count: 1 }], preselect: null });
  });
});
