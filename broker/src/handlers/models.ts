// models.list backend — "Available models list" /
// "Host capacity + fit classification". Split out of
// server.ts.
//
// Builds the payload for a `models` reply: queries the configured sources
// independently (each failure is isolated, reported in `sources`) and returns
// the flat list of usable models, plus each online service's own catalog
// (`services`). The online services are read once, in parallel; the flat
// entries of claude-api, chatgpt and a loopback openai-compat come from that
// same read. Without `all` only the active service is read (the others stay
// in `services`, bare) and sources 2 and 3 cover the active provider alone, so
// a service the user left receives no request. Sources:
//   1. Ollama — always queried, regardless of the active provider.
//   2. openai-compat — if config.baseUrl is loopback, its listed models; if
//      remote with a stored key and a remembered model, one static entry.
//   3. claude-api and loaded module providers — if configured: their own
//      list when they have one (nothing when it fails), else the
//      remembered model. A current model absent from that list is replaced
//      by the full id it names ("sonnet") in `current`; none is ever picked.
// `host: null` when the machine capacity cannot be read.

import { DEFAULT_CONFIG, DEFAULT_OLLAMA_URL, hasCompatKey, resolveApiKey, type ProviderId, type CoatiConfig } from "../config.ts";
import { getProviders, getProvider } from "../providers/registry.ts";
import { fetchOpenAiCompatVisionMap, isLoopbackHost } from "../providers/openai-compat.ts";
import { listModelEntries as listOllamaModelEntries, fetchPsEntries } from "../providers/ollama.ts";
import { readHostCapacity, computeFit } from "../host.ts";
import type { HostCapacity, ModelEntry, ModelSource, ModelsService } from "../protocol.ts";
import { readService } from "./settings.ts";

/** The online services set up, active or not, in this order: claude-api with a key, chatgpt signed in,
 * the openai-compat addresses with a stored key or on this machine. Each one's list is read once, all at
 * the same time (the active one alone unless `all`); a failure stays in that service's `error`. */
async function buildServices(config: CoatiConfig, all: boolean): Promise<ModelsService[]> {
  const active = config.provider ?? DEFAULT_CONFIG.provider!;
  const addresses = [...new Set([...(config.compatServices ?? []).map((svc) => svc.baseUrl), config.baseUrl])];
  const wanted: Array<Pick<ModelsService, "provider" | "baseUrl" | "model" | "active">> = [
    ...(["claude-api", "chatgpt"] as const).map((id) => ({
      provider: id,
      model: config.lastModels?.[id],
      ...(active === id ? { active: true as const } : {}),
    })),
    ...addresses
      .filter((url): url is string => !!url && (hasCompatKey(config, url) || isLoopbackHost(url)))
      .map((baseUrl) => ({
        provider: "openai-compat" as const,
        baseUrl,
        model: config.compatServices?.find((svc) => svc.baseUrl === baseUrl)?.model,
        ...(active === "openai-compat" && baseUrl === config.baseUrl ? { active: true as const } : {}),
      })),
  ];
  const read = await Promise.all(
    wanted.map(async ({ model, ...service }): Promise<ModelsService | undefined> => {
      const provider = getProvider(service.provider);
      const opts = { baseUrl: service.baseUrl, apiKey: resolveApiKey({ ...config, baseUrl: service.baseUrl }, service.provider) };
      if (service.provider !== "openai-compat" && !(await provider?.isAvailable(opts).then((r) => r.available, () => false))) return undefined;
      const listed = { ...service, ...(model ? { model } : {}) };
      return all || service.active ? { ...listed, ...(await readService(provider, service.provider, opts)) } : listed;
    }),
  );
  return read.filter((service): service is ModelsService => service !== undefined);
}

export async function buildModelsPayload(config: CoatiConfig, all = false): Promise<{
  current: { provider: ProviderId; model: string | undefined };
  entries: ModelEntry[];
  sources: ModelSource[];
  host: HostCapacity | null;
  services?: ModelsService[];
  all?: true;
}> {
  const currentProvider = config.provider ?? DEFAULT_CONFIG.provider!;
  const entries: ModelEntry[] = [];
  const sources: ModelSource[] = [];
  let currentModel = config.model;
  // Started now, so the services answer while Ollama does.
  const servicesRead = buildServices(config, all).catch(() => [] as ModelsService[]);

  // --- Source 1: Ollama — always queried -----------------------------------
  try {
    const ollamaEntries = await listOllamaModelEntries({ ollamaUrl: config.ollamaUrl ?? DEFAULT_OLLAMA_URL });
    for (const e of ollamaEntries) {
      const hasThinking = Array.isArray(e.capabilities) && e.capabilities.includes("thinking");
      // thinks:true = thinking-capable but cannot disable it (think:false ineffective).
      const thinks: true | undefined = hasThinking && !e.canDisableThinking ? true : undefined;
      // Vision from the same /api/show
      // capabilities array already fetched for this entry — true/false when
      // the array is present, absent (unknown) when the daemon's /api/show
      // doesn't report capabilities at all (older Ollama).
      const vision: boolean | undefined = Array.isArray(e.capabilities)
        ? e.capabilities.includes("vision")
        : undefined;
      entries.push({
        provider: "ollama",
        model: e.name,
        local: true,
        ...(e.sizeBytes > 0 ? { sizeBytes: e.sizeBytes } : {}),
        ...(thinks ? { thinks } : {}),
        ...(e.contextTokens !== undefined ? { contextTokens: e.contextTokens } : {}),
        ...(vision !== undefined ? { vision } : {}),
      });
    }
    sources.push({ provider: "ollama", state: "ok" });
  } catch {
    sources.push({ provider: "ollama", state: "unreachable" });
  }

  // --- Source 2: openai-compat ---------------------------------------------
  if (config.baseUrl && (all || currentProvider === "openai-compat")) {
    if (isLoopbackHost(config.baseUrl)) {
      const listed = (await servicesRead).find((s) => s.provider === "openai-compat" && s.baseUrl === config.baseUrl);
      if (!listed || listed.error) {
        sources.push({ provider: "openai-compat", state: "unreachable" });
      } else {
        // One shared fetch for the whole
        // batch (OpenRouter's /models or LM Studio's /api/v0/models),
        // instead of a per-entry round trip — absent map (unknown origin)
        // simply leaves `vision` off every entry.
        const visionMap = await fetchOpenAiCompatVisionMap(config.baseUrl, resolveApiKey(config, "openai-compat")).catch(() => undefined);
        for (const { id } of listed.catalog ?? []) {
          const vision = visionMap?.get(id);
          entries.push({ provider: "openai-compat", model: id, local: true, ...(vision !== undefined ? { vision } : {}) });
        }
        sources.push({ provider: "openai-compat", state: "ok" });
      }
    } else {
      // Remote openai-compat: one static entry if key + remembered model.
      const hasKey = !!resolveApiKey(config, "openai-compat");
      const remembered = config.lastModels?.["openai-compat"];
      if (hasKey && remembered) {
        entries.push({ provider: "openai-compat", model: remembered, local: false });
        sources.push({ provider: "openai-compat", state: "ok" });
      } else {
        sources.push({ provider: "openai-compat", state: "not-configured" });
      }
    }
  }

  // --- Sources 3+: claude-api and loaded module providers ------------------
  for (const p of getProviders()) {
    if (p.id === "ollama" || p.id === "openai-compat" || (!all && p.id !== currentProvider)) continue;
    const pOpts = {
      ollamaUrl: config.ollamaUrl,
      apiKey: resolveApiKey(config, p.id as ProviderId),
      baseUrl: config.baseUrl,
    };
    const configured = await p.isAvailable(pOpts).then((r) => r.available).catch(() => false);
    if (!configured) continue;
    const vision = p.vision !== undefined ? { vision: p.vision } : {};
    if (p.listModels) {
      // The provider's own list is the whole menu for it: a failing list
      // (refused key, unreachable service) offers nothing.
      const service = (await servicesRead).find((s) => s.provider === p.id);
      const listed = service ? (service.catalog ?? []).map((m) => m.id) : await p.listModels(pOpts).catch(() => []);
      if (listed.length === 0) {
        sources.push({ provider: p.id, state: "unreachable" });
        continue;
      }
      for (const model of listed) entries.push({ provider: p.id, model, local: false, ...vision });
      sources.push({ provider: p.id, state: "ok" });
      // An alias the list spells out in full ("sonnet" -> "claude-sonnet-5-5") keeps its choice.
      const model = config.model;
      if (p.id === currentProvider && model && !listed.includes(model)) {
        currentModel = listed.find((id) => id.split("-").includes(model)) ?? model;
      }
      continue;
    }
    const model = config.lastModels?.[p.id];
    if (model) {
      entries.push({ provider: p.id, model, local: false, ...vision });
      sources.push({ provider: p.id, state: "ok" });
    } else {
      sources.push({ provider: p.id, state: "not-configured" });
    }
  }

  // --- host capacity + /api/ps + fit classification -------------------
  const ollamaUrl = config.ollamaUrl ?? DEFAULT_OLLAMA_URL;
  const [host, psEntries] = await Promise.all([
    readHostCapacity().catch(() => null as HostCapacity | null),
    fetchPsEntries({ ollamaUrl }).catch(() => [] as Awaited<ReturnType<typeof fetchPsEntries>>),
  ]);

  // Build a map of currently-loaded model name → gpuPercent.
  const psMap = new Map<string, number>();
  for (const ps of psEntries) {
    if (ps.size > 0) {
      psMap.set(ps.name, Math.round((100 * ps.size_vram) / ps.size));
    }
  }

  // Annotate entries: fit (local Ollama with known size) + gpuPercent (from /api/ps).
  for (const entry of entries) {
    if (entry.local && host && typeof entry.sizeBytes === "number") {
      entry.fit = computeFit(entry.sizeBytes, host);
    }
    const gpu = psMap.get(entry.model);
    if (gpu !== undefined) {
      entry.gpuPercent = gpu;
    }
  }

  // The active service shows the model in use, alias resolved.
  const services = (await servicesRead).map((s) => (s.active && currentModel ? { ...s, model: currentModel } : s));
  return {
    current: { provider: currentProvider, model: currentModel },
    entries,
    sources,
    host,
    ...(services.length ? { services } : {}),
    ...(all ? { all: true as const } : {}),
  };
}
