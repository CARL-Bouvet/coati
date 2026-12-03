// Pure helpers of extension/lib/model-list.js (goal « modèle visible » (docs/PROTOCOL.md)). The DOM
// renderer itself is exercised by the lab states `model-menu-*` and the Chromium e2e.
import { describe, expect, test } from "bun:test";
import {
  classifyFit,
  currentModelVision,
  FIT_CONSTANTS,
  fitLimitsGb,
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
import {
  accessFamilies,
  formatUsd,
  formatUsdRange,
  localChoice,
  menuGroups,
  onlineChoice,
  priceLabel,
  serviceRange,
  serviceState,
  visibleModels,
} from "../../extension/lib/model-choice.js";
import { PROVIDER_PRICES } from "../../extension/lib/provider-prices.js";
import { expensivePer100, ONLINE_PROVIDERS, pricePer100 } from "../../extension/lib/setup-data.js";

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
});

describe("access view data (lib/model-choice.js) — what does not work is hidden, nothing is ranked", () => {
  const DAY = 86400;
  // USD per token for a price of `per100` USD for 100 typical questions (3000 tokens read, 500 written).
  const costing = (per100: number) => ({ prompt: per100 / 100 / 3500, completion: per100 / 100 / 3500 });
  const entry = (id: string, created: number | undefined, per100: number | null, extra = {}) => ({
    id,
    name: id.toUpperCase(),
    ...(created === undefined ? {} : { created: created * DAY }),
    ...(per100 === null ? {} : { price: per100 === 0 ? "free" : "paid", usdPerToken: costing(per100) }),
    ...extra,
  });
  const ids = (models: { id: string }[]) => models.map((m) => m.id);
  const service = (id: string) => ONLINE_PROVIDERS.find((s: { id: string }) => s.id === id);
  const spaces = (text: string) => text.replace(/\s/g, " ");

  test("families: local, free, paid; services by displayed name", () => {
    const families = accessFamilies();
    expect(families.map((f) => f.id)).toEqual(["local", "free", "paid"]);
    expect(families[0].providers).toEqual(["ollama"]);
    const names = (f: { providers: string[] }) => f.providers.map((id) => service(id).name);
    for (const f of families.slice(1)) expect(names(f)).toEqual([...names(f)].sort((a, b) => a.localeCompare(b)));
    expect(families.slice(1).flatMap((f) => f.providers).sort()).toEqual(ONLINE_PROVIDERS.map((s: { id: string }) => s.id).sort());
  });

  test("online: each model's cost, newest first, the maker apart from OpenRouter's name", () => {
    const choice = onlineChoice([
      entry("a/old", 100, 0.3),
      entry("a/new:free", 300, 0, { name: "Maker A: New (free)", maker: "a" }),
      entry("router/auto", undefined, null, { usdPerToken: { prompt: -1, completion: -1 } }),
      entry("b/cheap", 200, 0.004),
      { name: "no id" },
    ]);
    expect(ids(choice.models)).toEqual(["a/new:free", "b/cheap", "a/old", "router/auto"]);
    expect(choice.models[0]).toMatchObject({ name: "New", maker: "Maker A", cost: "free", per100: 0, expensive: false });
    expect(choice.models.map((m) => m.cost)).toEqual(["free", "paid", "paid", "unknown"]);
    expect(choice.models[3]).toMatchObject({ name: "ROUTER/AUTO", maker: "", per100: null });
    expect(choice).toMatchObject({ sorts: ["newest", "cheapest"], labels: true, caption: true, search: false, preselect: null, hidden: [], checked: null });
    // A plan includes every model; a list without any known price shows none (Google Gemini).
    expect(onlineChoice([entry("p", 1, 2)], { plan: true }).models[0]).toMatchObject({ cost: "plan", per100: null, expensive: false });
    expect(onlineChoice([entry("x", 1, null), entry("y", 2, null)])).toMatchObject({ sorts: ["newest"], labels: false, caption: false });
    expect(onlineChoice([entry("f", 1, 0), entry("g", 2, 0)]).sorts).toEqual(["newest"]);
    expect(onlineChoice(Array.from({ length: 9 }, (_, i) => entry(`m${i}`, i, null))).search).toBe(true);
  });

  test("online: an account without credit lists the free models, counts the rest; the model in use stays", () => {
    const catalog = [entry("free1", 3, 0), entry("paid1", 2, 0.3), entry("unknown1", 1, null)];
    const out = onlineChoice(catalog, { account: { boughtCredit: false }, catalogHidden: { notChat: 7, unavailable: 3, noPlan: 24 } });
    expect(ids(out.models)).toEqual(["free1"]);
    expect(out.hidden).toEqual([
      { reason: "needs-credit", count: 2 },
      { reason: "no-plan", count: 24 },
      { reason: "unavailable", count: 3 },
      { reason: "not-chat", count: 7 },
    ]);
    const inUse = onlineChoice(catalog, { account: { boughtCredit: false }, current: "paid1" });
    expect(ids(inUse.models)).toEqual(["free1", "paid1"]);
    expect(inUse).toMatchObject({ hidden: [{ reason: "needs-credit", count: 1 }], checked: "paid1" });
    expect(onlineChoice(catalog, { account: { boughtCredit: true }, catalogHidden: { notChat: 0 }, current: "gone" })).toMatchObject({ hidden: [], checked: null });
    expect(onlineChoice(undefined)).toMatchObject({ models: [], hidden: [], sorts: ["newest"], labels: false });
  });

  test("online: the models that answered come first, then those the check got no answer from, marked; any other mark is dropped", () => {
    const out = onlineChoice([entry("busy", 5, 0.1, { check: "busy" }), entry("ok", 4, 0.3), entry("limited", 3, 0.05, { check: "limited" }), entry("odd", 1, 0.2, { check: "hidden" })]);
    expect(out.models.map((m) => [m.id, m.check])).toEqual([["ok", undefined], ["odd", undefined], ["busy", "busy"], ["limited", "limited"]]);
    expect(ids(visibleModels(out, { sort: "cheapest" }).rows)).toEqual(["odd", "ok", "limited", "busy"]);
    expect(out).toMatchObject({ hidden: [], preselect: null, checked: null });
  });

  test("six models or fewer all show; past that five, then « Show all N »; the checked one stays in sight", () => {
    const list = (n: number) => onlineChoice(Array.from({ length: n }, (_, i) => entry(`m${i}`, 100 - i, 0.1 * (i + 1))));
    expect(visibleModels(list(6))).toMatchObject({ more: null, fold: null, matches: null, sort: true });
    expect(visibleModels(list(6)).rows).toHaveLength(6);
    const long = list(9);
    expect(ids(visibleModels(long).rows)).toEqual(["m0", "m1", "m2", "m3", "m4"]);
    expect(visibleModels(long)).toMatchObject({ more: { count: 9, open: false }, sort: false });
    expect(ids(visibleModels(long, { selected: "m8" }).rows)).toEqual(["m0", "m1", "m2", "m3", "m4", "m8"]);
    expect(visibleModels(long, { showAll: true }).rows).toHaveLength(9);
    expect(visibleModels(long, { showAll: true, revealed: true })).toMatchObject({ more: { count: 9, open: true }, sort: true });
  });

  test("dearer models fold under one line; a search lists them too; cheapest puts free first, unknown last", () => {
    const limit = expensivePer100();
    const choice = onlineChoice([
      entry("dear1", 9, limit * 4),
      entry("cheap1", 8, limit / 2),
      entry("at-limit", 7, limit),
      entry("dear2", 6, limit * 2),
      entry("free1", 5, 0),
      entry("unknown1", 4, null),
    ]);
    expect(choice.models.filter((m) => m.expensive).map((m) => m.id)).toEqual(["dear1", "dear2"]);
    const closed = visibleModels(choice);
    expect(ids(closed.rows)).toEqual(["cheap1", "at-limit", "free1", "unknown1"]);
    expect(closed).toMatchObject({ fold: { count: 2, rows: [] }, more: null, sort: false });
    expect(ids(visibleModels(choice, { foldOpen: true, sort: "cheapest" }).fold!.rows)).toEqual(["dear2", "dear1"]);
    expect(ids(visibleModels(choice, { sort: "cheapest" }).rows)).toEqual(["free1", "cheap1", "at-limit", "unknown1"]);
    expect(ids(visibleModels(choice, { selected: "dear2" }).rows)).toEqual(["cheap1", "at-limit", "free1", "unknown1", "dear2"]);
    expect(ids(visibleModels(choice, { selected: "dear2", foldOpen: true }).rows)).toEqual(["cheap1", "at-limit", "free1", "unknown1"]);
    const searched = visibleModels(choice, { query: " DEAR " });
    expect(ids(searched.rows)).toEqual(["dear1", "dear2"]);
    expect(searched).toMatchObject({ fold: null, matches: 2 });
    expect(visibleModels(choice, { query: "zzz" })).toMatchObject({ rows: [], matches: 0 });
    // The search also reads the maker and the id, accents ignored.
    const named = onlineChoice([entry("x/1", 1, null, { name: "Mistral: Ménestrel", maker: "x" })]);
    for (const query of ["MENEST", "mistral", "x/1"]) expect(visibleModels(named, { query }).matches).toBe(1);
  });

  test("prices: ≈ one significant digit, under a cent « < 0,01 », the threshold with two digits, a range", () => {
    const label = (per100: number | null, cost = "paid") => priceLabel({ cost, per100 });
    expect(label(0, "free")).toEqual({ key: "model_price_free" });
    expect(label(null, "plan")).toEqual({ key: "model_price_plan" });
    expect(label(null, "unknown")).toEqual({ key: "model_price_unknown" });
    expect(label(0.004)).toEqual({ key: "model_price_below", amount: 0.01 });
    expect(label(0.34)).toEqual({ key: "model_price_approx", amount: 0.34 });
    expect(spaces(formatUsd(0.34, "fr"))).toBe("0,3 $US");
    expect(formatUsd(0.01, "en")).toBe("$0.01");
    expect(spaces(formatUsd(expensivePer100(), "fr", 2))).toBe("1,5 $US");
    expect(spaces(formatUsdRange({ lo: 0.055, hi: 5.5 }, "fr"))).toBe("0,06–6 $US");
    expect(formatUsdRange({ lo: 0.041, hi: 0.044 }, "en")).toBe("$0.04");
  });

  test("a paid service's range: its listed models once checked, before that the bundled prices", () => {
    const claude = service("claude");
    const bundled = Object.values(PROVIDER_PRICES.services.claude.prices as Record<string, [number, number]>)
      .map(([i, o]) => pricePer100({ prompt: i / 1e6, completion: o / 1e6 }) as number)
      .filter((v) => v > 0);
    expect(serviceRange(claude)).toEqual({ lo: Math.min(...bundled), hi: Math.max(...bundled) });
    const listed = onlineChoice([entry("a", 1, 0.2), entry("b", 2, 3), entry("c", 3, 0), entry("d", 4, null)]).models;
    expect(serviceRange(claude, listed)).toEqual({ lo: 0.2, hi: 3 });
    expect(serviceRange(claude, onlineChoice([entry("d", 4, null)]).models)).toBe("unknown");
    expect(serviceRange(service("deepseek"))).not.toBeNull();
    for (const id of ["chatgpt", "google", "openrouter"]) expect(serviceRange(service(id))).toBeNull();
  });

  test("a service's state: an error replaces the choice, a notice stands above it", () => {
    expect(serviceState(null, { problem: "unreachable" })).toEqual({ status: "error", error: { key: "access_ollama_unreachable", action: "access_retry" }, notice: null });
    expect(serviceState(service("claude"), { problem: "invalid" }).error).toEqual({ key: "access_key_refused", action: "access_change_key" });
    expect(serviceState(service("chatgpt"), { problem: "expired" }).error).toEqual({ key: "access_chatgpt_expired", action: null });
    expect(serviceState(service("claude"), { problem: "no-credit" })).toEqual({ status: "ready", error: null, notice: { key: "access_no_credit", action: "access_add_credit" } });
    expect(serviceState(service("chatgpt"), { problem: "no-credit" }).notice).toEqual({ key: "access_chatgpt_limit", action: null });
    expect(serviceState(service("google"), { loading: true })).toEqual({ status: "loading", error: null, notice: null });
    expect(serviceState(null).status).toBe("ready");
  });

  const local = (model: string, fit?: string, extra = {}) => ({ provider: "ollama", model, local: true, fit, thinks: false, ...extra });
  const fresh = { provider: "ollama", model: null };

  test("local: every installed model in the program's order, with its verdict, the too big ones too", () => {
    const entries = [local("qwen3:4b", "gpu", { sizeBytes: 2_500_000_000, thinks: true }), local("big:70b", "too-big"), local("llama3.2:latest", "shared")];
    const out = localChoice(entries, { current: { provider: "ollama", model: "llama3.2" } });
    expect(ids(out.models)).toEqual(["qwen3:4b", "big:70b", "llama3.2:latest"]);
    expect(out.models[0]).toEqual({ id: "qwen3:4b", name: "qwen3:4b", maker: "", cost: "local", per100: null, expensive: false, sizeGb: 2.5, fit: "gpu", thinks: true });
    expect(out.models[2]).toMatchObject({ name: "llama3.2", sizeGb: null });
    expect(out).toMatchObject({ checked: "llama3.2:latest", preselect: null, sorts: ["newest"], hidden: [], caption: false });
    expect(localChoice([local("a")]).models[0].fit).toBeNull();
    expect(localChoice(undefined).models).toEqual([]);
  });

  test("local preselect: a fresh install's only model known to fit, nothing otherwise", () => {
    const one = [local("qwen3:4b", "shared"), local("big:70b", "too-big")];
    expect(localChoice(one, { current: fresh })).toMatchObject({ preselect: { id: "qwen3:4b", reason: "model_preselect_only_fit" }, checked: "qwen3:4b" });
    expect(localChoice([local("a", "gpu"), local("b", "shared")], { current: fresh }).preselect).toBeNull();
    expect(localChoice(one, { current: { provider: "ollama", model: "qwen3:4b" } }).preselect).toBeNull();
    expect(localChoice(one, { current: { provider: "openai-compat", model: null } })).toMatchObject({ preselect: null, checked: null });
    expect(localChoice([local("a", "gpu"), local("b")], { current: fresh }).preselect).toBeNull();
    expect(localChoice([local("a")], { current: fresh }).preselect).toBeNull();
    expect(localChoice([local("big:70b", "too-big")], { current: fresh })).toMatchObject({ preselect: null, checked: null });
  });
});

describe("the panel's model menu (menuGroups) — the access block's choices, from one `models` reply", () => {
  const openrouter = ONLINE_PROVIDERS.find((s: { name: string }) => s.name === "OpenRouter");
  const ids = (models: { id: string }[]) => models.map((m) => m.id);
  const claude = ONLINE_PROVIDERS.find((s: { provider: string }) => s.provider === "claude-api");
  const labelOf = (provider: string) => (provider === "claude-cli" ? "Claude (abonnement)" : provider === "ollama" ? "Ollama" : provider);
  const catalog = [
    { id: "a/free:free", name: "A: Free (free)", maker: "a", created: 300, price: "free" },
    { id: "b/paid", name: "B: Paid", maker: "b", created: 200, price: "paid", usdPerToken: { prompt: 1e-6, completion: 2e-6 } },
    { id: "c/busy:free", name: "C: Busy (free)", maker: "c", created: 100, price: "free", check: "busy" },
  ];
  const reply = (over = {}) => ({
    current: { provider: "openai-compat", model: "a/free:free" },
    entries: [{ provider: "ollama", model: "qwen3:4b", local: true, sizeBytes: 2.6e9, fit: "gpu" }],
    sources: [{ provider: "ollama", state: "ok" }],
    services: [
      { provider: "claude-api", model: "claude-sonnet-4-5", catalog: [{ id: "claude-sonnet-4-5" }] },
      { provider: "openai-compat", baseUrl: openrouter.baseUrl, model: "a/free:free", active: true, catalog, account: { boughtCredit: false }, catalogHidden: { notChat: 2 } },
    ],
    ...over,
  });

  test("Ollama first, then each service: the block's own choice, the service in use checked", () => {
    const groups = menuGroups(reply(), labelOf);
    expect(groups.map((g) => g.name)).toEqual(["Ollama", claude.name, "OpenRouter"]);
    const [ollama, anthropic, router] = groups;
    expect(ollama.choice).toEqual(localChoice([{ model: "qwen3:4b", sizeBytes: 2.6e9, fit: "gpu" }], {}));
    expect([ollama.current, anthropic.current, router.current]).toEqual([false, false, true]);
    expect([ollama.selected, anthropic.selected, router.selected]).toEqual([null, null, "a/free:free"]);
    expect(router.choice).toEqual(onlineChoice(catalog, { account: { boughtCredit: false }, catalogHidden: { notChat: 2 }, current: "a/free:free" }));
    expect(ids(router.choice.models)).toEqual(["a/free:free", "c/busy:free"]);
    expect(router.choice.hidden.map((h: { reason: string }) => h.reason)).toEqual(["needs-credit", "not-chat"]);
    expect(router.baseUrl).toBe(openrouter.baseUrl);
  });

  test("a service that cannot be read says why, in the block's words where it has them", () => {
    const line = (provider: string, error: string) => menuGroups(reply({ services: [{ provider, error }] }), labelOf)[1].line;
    expect(line("claude-api", "auth-required")).toBe("access_key_refused");
    expect(line("chatgpt", "auth-required")).toBe("access_chatgpt_expired");
    expect(line("claude-api", "quota-exceeded")).toBe("access_no_credit");
    expect(line("claude-api", "rate-limited")).toBe("common_error_rate_limited");
    const down = menuGroups(reply({ sources: [{ provider: "ollama", state: "unreachable" }] }), labelOf)[0];
    expect(down.line).toBe("access_ollama_unreachable");
  });

  test("an address no service has is named by its host, LM Studio by its name", () => {
    const names = (baseUrl: string) => menuGroups(reply({ services: [{ provider: "openai-compat", baseUrl }] }), labelOf)[1].name;
    expect(names("https://llm.example.org/v1")).toBe("llm.example.org");
    expect(names("http://localhost:1234/v1")).toBe("LM Studio");
  });

  test("an empty catalog offers nothing, not the remembered model; a service without catalog offers it", () => {
    const models = (service: object) => menuGroups(reply({ services: [{ provider: "claude-api", model: "claude-x", ...service }] }), labelOf)[1].choice.models;
    expect(models({ catalog: [] })).toEqual([]);
    expect(ids(models({}))).toEqual(["claude-x"]);
  });

  test("a program without `services`: bare ids, a module named by its label; a fresh install checks nothing", () => {
    const old = reply({
      current: { provider: "claude-cli", model: "sonnet" },
      entries: [{ provider: "claude-cli", model: "sonnet", local: false }, { provider: "claude-cli", model: "opus", local: false }],
      services: undefined,
    });
    const [, module] = menuGroups(old, labelOf);
    expect([module.name, module.current, module.selected, ids(module.choice.models)]).toEqual(["Claude (abonnement)", true, "sonnet", ["sonnet", "opus"]]);
    const fresh = reply({ current: { provider: "ollama" }, services: undefined });
    expect(menuGroups(fresh, labelOf)[0]).toMatchObject({ selected: null, current: true });
  });
});
