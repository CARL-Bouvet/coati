// What the `models` reply (docs/PROTOCOL.md) says, as pure helpers: the entries of the local program's
// `models.list`, one model's name, the machine's capacity and each local model's fit. The lists are
// drawn by lib/model-chooser.js from lib/model-choice.js.
//
// No i18n import on purpose: these helpers are unit-tested under bun without a browser, and the
// callers pass `providerLabel` themselves. setup-data.js is pure data, safe to import here.
import { getProviderLinks, LM_STUDIO } from "./setup-data.js";

/** Same model, tolerating Ollama's implicit ":latest" tag. */
export function sameModel(a, b) {
  if (!a || !b) return false;
  const norm = (name) => (name.includes(":") ? name : `${name}:latest`);
  return norm(a) === norm(b);
}

/** Name shown to a human: no ":latest", no "vendor/" prefix (OpenRouter-style
 * ids). The full id stays available as a tooltip. */
export function shortModelName(model) {
  if (typeof model !== "string" || !model) return "";
  let name = model.endsWith(":latest") ? model.slice(0, -":latest".length) : model;
  const slash = name.lastIndexOf("/");
  if (slash !== -1 && slash < name.length - 1) name = name.slice(slash + 1);
  return name;
}

/** Decimal gigabytes (what Ollama and ollama.com print), one decimal, or
 * null when the size is unknown. */
export function sizeInGb(bytes) {
  if (typeof bytes !== "number" || !(bytes > 0)) return null;
  return Math.round(bytes / 1e8) / 10;
}

// --- Machine capacity -------------------------------------------------
//
// COPY of the local program's rule, docs/PROTOCOL.md,
// "Machine capacity and `fit` classification" (broker/src/host.ts,
// FIT_CONSTANTS / computeFit). The local program classifies INSTALLED
// models; the extension needs the same verdict for models not downloaded
// yet (tutorial suggestions). Change both together.
export const FIT_CONSTANTS = {
  OVERHEAD_BYTES: 1.5 * 1e9,
  UNIFIED_RAM_FRACTION: 0.75,
  RAM_SUPPLEMENT_FRACTION: 0.5,
  CPU_RAM_FRACTION: 0.5,
};

/** A usable `host` from a `models` reply, or null (older local program). */
export function readHost(host) {
  if (!host || typeof host !== "object" || typeof host.ramGb !== "number" || !(host.ramGb > 0)) return null;
  return {
    ramGb: host.ramGb,
    vramGb: typeof host.vramGb === "number" && host.vramGb > 0 ? host.vramGb : null,
    unifiedMemory: host.unifiedMemory === true,
  };
}

/** Largest model file (bytes) that fits the graphics card (`gpu`) and that
 * still runs, partly in memory (`shared`). 0 = nothing of that kind fits. */
function fitLimitsBytes(host) {
  const ram = host.ramGb * 1e9;
  const overhead = FIT_CONSTANTS.OVERHEAD_BYTES;
  if (host.unifiedMemory) {
    const gpu = Math.max(0, FIT_CONSTANTS.UNIFIED_RAM_FRACTION * ram - overhead);
    return { gpu, shared: gpu };
  }
  if (host.vramGb !== null) {
    const vram = host.vramGb * 1e9;
    return {
      gpu: Math.max(0, vram - overhead),
      shared: Math.max(0, vram + FIT_CONSTANTS.RAM_SUPPLEMENT_FRACTION * ram - overhead),
    };
  }
  return { gpu: 0, shared: Math.max(0, FIT_CONSTANTS.CPU_RAM_FRACTION * ram - overhead) };
}

/** "gpu" | "shared" | "too-big" — same rule as the local program. */
export function classifyFit(sizeBytes, host) {
  const limits = fitLimitsBytes(host);
  if (sizeBytes <= limits.gpu) return "gpu";
  return sizeBytes <= limits.shared ? "shared" : "too-big";
}

/** The same limits in decimal GB, rounded down to 0.1, for the settings
 * page ("a model up to about N GB"). */
export function fitLimitsGb(host) {
  const { gpu, shared } = fitLimitsBytes(host);
  const floorGb = (bytes) => Math.floor(bytes / 1e8) / 10;
  return { gpu: floorGb(gpu), shared: floorGb(shared) };
}

/** true when `entry` is a local Ollama model that doesn't fully fit the
 * graphics card — slow. A
 * measured GPU share (loaded model) wins over the estimate. */
export function isSlowLocalModel(entry) {
  if (entry?.provider !== "ollama" || entry.local !== true) return false;
  if (typeof entry.gpuPercent === "number") return entry.gpuPercent < 100;
  return entry.fit === "shared" || entry.fit === "too-big";
}

/** `{id: label}` from a `settings` message's `available` list — the only
 * place a module (an id lib/labels.js doesn't know, e.g. claude-cli) gets
 * its human name. */
export function moduleLabelsFrom(settings) {
  const labels = {};
  for (const provider of Array.isArray(settings?.available) ? settings.available : []) {
    if (typeof provider?.id === "string" && typeof provider.label === "string" && provider.label) {
      labels[provider.id] = provider.label;
    }
  }
  return labels;
}

/**
 * Human name of an entry's provider, never the raw id: the service name
 * from openai-compat's address when it is known (OpenRouter, Mistral…, as
 * the panel's status line does; LM Studio for its local preset), the
 * built-in label (lib/labels.js), the module's own label from `settings`,
 * else `fallback`.
 * @param {(id: string, fallback?: string) => string} providerLabel
 */
export function providerDisplayName(providerId, { providerLabel, moduleLabels, baseUrl, fallback }) {
  if (providerId === "openai-compat" && baseUrl) {
    if (baseUrl === LM_STUDIO.baseUrl) return "LM Studio";
    const service = getProviderLinks(providerId, baseUrl);
    if (service) return service.name;
  }
  const label = providerLabel(providerId, moduleLabels?.[providerId]);
  return label && label !== providerId ? label : fallback;
}

function isEntry(value) {
  return (
    value &&
    typeof value === "object" &&
    typeof value.provider === "string" &&
    typeof value.model === "string" &&
    value.model !== ""
  );
}

/**
 * Normalises a `models` reply into what every view needs.
 * @returns {{
 *   current: {provider: string|null, model: string|null},
 *   currentEntry: object|null,
 *   local: object[], online: object[],
 *   ollamaUnreachable: boolean,
 * }}
 */
export function groupModels(reply) {
  const current = {
    provider: typeof reply?.current?.provider === "string" ? reply.current.provider : null,
    model: typeof reply?.current?.model === "string" && reply.current.model ? reply.current.model : null,
  };
  const entries = Array.isArray(reply?.entries) ? reply.entries.filter(isEntry) : [];
  const marked = entries.map((entry) => ({
    provider: entry.provider,
    model: entry.model,
    local: entry.local === true,
    sizeBytes: typeof entry.sizeBytes === "number" ? entry.sizeBytes : undefined,
    thinks: entry.thinks === true,
    fit: ["gpu", "shared", "too-big"].includes(entry.fit) ? entry.fit : undefined,
    gpuPercent:
      typeof entry.gpuPercent === "number" && entry.gpuPercent >= 0 && entry.gpuPercent <= 100
        ? Math.round(entry.gpuPercent)
        : undefined,
    contextTokens:
      Number.isInteger(entry.contextTokens) && entry.contextTokens > 0 ? entry.contextTokens : undefined,
    // true/false/undefined
    // (unknown) — see ModelEntry.vision's own comment in protocol.ts. Kept
    // as a real tri-state, never coerced to boolean: "unknown" and "false"
    // get different UI treatment (checkbox active vs. greyed).
    vision: entry.vision === true ? true : entry.vision === false ? false : undefined,
    created: Number.isFinite(entry.created) ? entry.created : undefined,
    current: entry.provider === current.provider && sameModel(entry.model, current.model),
  }));
  const sources = Array.isArray(reply?.sources) ? reply.sources : [];
  const ollama = sources.find((source) => source?.provider === "ollama");
  return {
    current,
    currentEntry: marked.find((entry) => entry.current) ?? null,
    local: marked.filter((entry) => entry.local),
    online: marked.filter((entry) => !entry.local),
    ollamaUnreachable: ollama?.state === "unreachable",
    host: readHost(reply?.host),
  };
}

/** Sort order: newest first by the service's `created`; undated after, in the service's order. */
export function newestFirst(a, b) {
  return (a.created === undefined) - (b.created === undefined) || (b.created ?? 0) - (a.created ?? 0);
}

/** true = runs on this computer, false = online. Read from the matching
 * entry when there is one; else from the provider id (Ollama is always
 * local; anything unknown is presumed online, the cautious claim). */
export function isCurrentLocal(grouped) {
  if (grouped.currentEntry) return grouped.currentEntry.local;
  return grouped.current.provider === "ollama";
}

/** true/false/undefined (unknown) for the CURRENT model. No entry
 * at all (older local program, no `models.list`) is also "unknown": the
 * checkbox stays active rather than guessing it's unsupported. */
export function currentModelVision(grouped) {
  return grouped?.currentEntry ? grouped.currentEntry.vision : undefined;
}
