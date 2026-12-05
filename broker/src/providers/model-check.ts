// The model check: a hosted service lists models its account cannot always use, so each listed model
// that costs nothing is asked one trivial question and the answer is classified (docs/PROTOCOL.md
// "Model check"). Coati never adapts to a model name, it classifies answers. This module holds the
// classifier, the runner, and the per-service cache; openai-compat.ts feeds it the catalogue.

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteFileSync } from "../fs-atomic.ts";
import { sanitizeLogValue } from "../logging.ts";
import { serviceFor } from "../provider-data.ts";
import type { CatalogModel } from "../protocol.ts";
import type { Catalog } from "./types.ts";

export type CheckReason = "no-plan" | "limited" | "unavailable" | "not-chat" | "busy";
export interface CheckClass {
  verdict: "available" | "kept" | "hidden";
  reason?: CheckReason;
  /** The answer's `error.code` / `error.type`, for the journal (errorCodes). */
  codes: string;
}
export interface CheckRecord {
  verdict: "kept" | "hidden";
  reason: CheckReason;
}
interface CheckEntry {
  keyHash: string;
  /** Set by a full check only. */
  checkedAt?: number;
  models: Record<string, CheckRecord>;
}

const CHECK_TIMEOUT_MS = 20_000;
const CHECK_CONCURRENCY = 6;
const FIRST_EVENT_MAX_BYTES = 8192;
const FILE = "model-checks.json";

/** A zero quota (Gemini's free plan on a model outside it): no wait will lift it. */
const ZERO_QUOTA = /limit: 0(?![.\d])|"quotaValue":\s*"0"/;

/** The body names the `insufficient_quota` condition (a billing problem), on `error.code` or `error.type`. */
export function isInsufficientQuotaBody(bodyText: string): boolean {
  const error = firstError(bodyText);
  return error?.type === "insufficient_quota" || error?.code === "insufficient_quota";
}

export const isZeroQuotaBody = (bodyText: string): boolean => ZERO_QUOTA.test(bodyText);

/** The `error` object of a JSON body (an object, or the first element of an array). */
function firstError(bodyText: string): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(bodyText);
    const error = (Array.isArray(parsed) ? parsed[0] : parsed)?.error;
    return error && typeof error === "object" ? (error as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

const IDENTIFIER = /^[\w.:-]{1,64}$/;

/** All the journal keeps of a failed provider call besides its HTTP status: `error.code` and `error.type`
 * of the body (`code=… type=…`), each an integer or an identifier-shaped string that is not a part of the
 * key. Never the message nor the raw body: they can echo the key (masked or not) or the request. */
export function errorCodes(bodyText: string, apiKey: string | undefined): string {
  const error = firstError(bodyText);
  const key = apiKey?.trim();
  const shown = (field: "code" | "type"): string => {
    const value = error?.[field];
    const text = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : typeof value === "string" && IDENTIFIER.test(value) ? sanitizeLogValue(value) : "";
    return text && !(key && (text.includes(key) || key.includes(text))) ? `${field}=${text}` : "";
  };
  return [shown("code"), shown("type")].filter(Boolean).join(" ");
}

/** What an answer to the check request says of the model; `status` is "timeout" or "network" when
 * there was no answer. */
export function classifyAnswer(status: number | "timeout" | "network", body = "", apiKey?: string): CheckClass {
  if (typeof status === "string") return { verdict: "kept", reason: "busy", codes: "" };
  const codes = errorCodes(body, apiKey);
  if (status >= 200 && status < 300) return { verdict: "available", codes };
  if (status === 402 || isInsufficientQuotaBody(body) || (status === 429 && isZeroQuotaBody(body))) return { verdict: "hidden", reason: "no-plan", codes };
  if (status === 429) return { verdict: "kept", reason: "limited", codes };
  if (status === 401 || status === 403 || status === 404) return { verdict: "hidden", reason: "unavailable", codes };
  if (status >= 400 && status < 500) return { verdict: "hidden", reason: "not-chat", codes };
  return { verdict: "kept", reason: "busy", codes };
}

const hashOf = (apiKey: string): string => createHash("sha256").update(apiKey.trim()).digest("hex");
const addressOf = (baseUrl: string): string => baseUrl.trim().replace(/\/+$/, "");

/** A service the check applies to: an address of the provider data, not a local server. */
export function isCheckedService(baseUrl: string | undefined): boolean {
  if (!baseUrl || !serviceFor("openai-compat", baseUrl)) return false;
  const { hostname } = new URL(baseUrl);
  return hostname !== "localhost" && hostname !== "127.0.0.1" && hostname !== "[::1]";
}

/** A model the check may ask, because asking it cannot spend the user's money: on a service with a free
 * tier, its price is known free, or unknown while the service publishes no prices (Gemini). Never on a
 * paid-only service, never a paid model, never an unknown price on a service that publishes its prices
 * (OpenRouter). */
export function isCheckedModel(baseUrl: string, price: CatalogModel["price"]): boolean {
  const service = serviceFor("openai-compat", baseUrl);
  if (service?.family !== "free-limited") return false;
  return price ? price === "free" : !service.catalog?.price;
}

// --- cache: memory + model-checks.json in the config directory -----------------------------------

let configDir: string | undefined;
let cache: Record<string, CheckEntry> | undefined;
const running = new Set<string>();
const priced = new Map<string, Map<string, CatalogModel["price"]>>();
let onDone: ((baseUrl: string) => void) | undefined;

/** Where the cache lives (the broker's config directory); without it the cache stays in memory. */
export function initModelChecks(dir: string | undefined): void {
  configDir = dir;
  cache = undefined;
  running.clear();
  priced.clear();
}

/** Called when a check ends, with the service's address. */
export function onModelCheckDone(listener: ((baseUrl: string) => void) | undefined): void {
  onDone = listener;
}

function entries(): Record<string, CheckEntry> {
  if (cache) return cache;
  cache = {};
  const file = configDir && join(configDir, FILE);
  if (file && existsSync(file)) {
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) cache = parsed;
    } catch {
      // unreadable: starts empty, the next check rewrites it
    }
  }
  return cache;
}

function save(): void {
  if (configDir) atomicWriteFileSync(join(configDir, FILE), JSON.stringify(entries(), null, 2), 0o600);
}

function entryFor(baseUrl: string, apiKey: string | undefined): CheckEntry | undefined {
  const key = apiKey?.trim();
  const entry = Object.hasOwn(entries(), addressOf(baseUrl)) ? entries()[addressOf(baseUrl)] : undefined;
  return key && entry?.keyHash === hashOf(key) ? entry : undefined;
}


export const isChecking = (baseUrl: string): boolean => running.has(addressOf(baseUrl));

/** The catalogue as the cached answers leave it: hidden models dropped and counted by reason, kept
 * ones marked. Remembers the prices for `storeChatFailure`. */
export function withChecks(baseUrl: string, apiKey: string | undefined, catalog: Catalog): Catalog {
  priced.set(addressOf(baseUrl), new Map(catalog.models.map((m) => [m.id, m.price])));
  const entry = entryFor(baseUrl, apiKey);
  const checks = {
    ...(entry?.checkedAt ? { checkedAt: entry.checkedAt } : {}),
    ...(apiKey?.trim() && isCheckedService(baseUrl) && catalog.models.some((m) => isCheckedModel(baseUrl, m.price)) ? { checkable: true as const } : {}),
  };
  if (!entry || !Object.keys(entry.models).length) return { ...catalog, ...checks };
  const out: Catalog = { models: [], ...checks };
  const counts = { notChat: catalog.notChat ?? 0, noPlan: 0, unavailable: 0 };
  for (const m of catalog.models) {
    const record = Object.hasOwn(entry.models, m.id) ? entry.models[m.id] : undefined;
    if (record?.verdict === "hidden") {
      if (record.reason === "no-plan") counts.noPlan++;
      else if (record.reason === "unavailable") counts.unavailable++;
      else counts.notChat++;
    } else {
      out.models.push(record ? { ...m, check: record.reason as "busy" | "limited" } : m);
    }
  }
  if (counts.notChat) out.notChat = counts.notChat;
  if (counts.noPlan) out.noPlan = counts.noPlan;
  if (counts.unavailable) out.unavailable = counts.unavailable;
  return out;
}

/** A chat on a listed model the check may ask, on a checked service, that ended with a lasting refusal:
 * its own answer, classified like a check answer, joins the cache (no request). */
export function storeChatFailure(baseUrl: string, apiKey: string | undefined, model: string, status: number, body: string): void {
  const key = apiKey?.trim();
  const price = priced.get(addressOf(baseUrl));
  if (!key || !isCheckedService(baseUrl) || !price?.has(model) || !isCheckedModel(baseUrl, price.get(model))) return;
  const answer = classifyAnswer(status, body, apiKey);
  if (answer.verdict !== "hidden") return;
  const address = addressOf(baseUrl);
  const entry = entryFor(baseUrl, key) ?? (entries()[address] = { keyHash: hashOf(key), models: {} });
  entry.models[model] = { verdict: "hidden", reason: answer.reason! };
  save();
}

// --- runner -----------------------------------------------------------------------------------

const REQUEST = {
  stream: true,
  stream_options: { include_usage: true },
  messages: [
    { role: "system", content: "Answer with one word." },
    { role: "user", content: "Say OK." },
  ],
};

/** The first `data:` line of an SSE body (at most 8 KiB), then the body is cancelled. */
async function firstEvent(body: ReadableStream<Uint8Array>): Promise<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  try {
    while (text.length < FIRST_EVENT_MAX_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
      const line = text.split("\n").find((l, i, all) => i < all.length - 1 && l.startsWith("data:"));
      if (line !== undefined) return line;
    }
    return text.split("\n").find((l) => l.startsWith("data:")) ?? "";
  } finally {
    await reader.cancel().catch(() => {});
  }
}

async function askModel(fetchFn: typeof fetch, requestBase: string, apiKey: string, model: string): Promise<{ status: string; answer: CheckClass }> {
  try {
    const response = await fetchFn(`${requestBase}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${apiKey.trim()}` },
      body: JSON.stringify({ model, ...REQUEST }),
      redirect: "error",
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      return { status: String(response.status), answer: classifyAnswer(response.status, body, apiKey) };
    }
    const line = response.body ? await firstEvent(response.body) : "";
    const error = (() => {
      try {
        return JSON.parse(line.slice(5)).error;
      } catch {
        return undefined;
      }
    })();
    if (!error) return { status: "200", answer: classifyAnswer(200) };
    const code = Number((error as Record<string, unknown>).code);
    const status = Number.isInteger(code) && code >= 400 ? code : 500;
    return { status: `200/${status}`, answer: classifyAnswer(status, line.slice(5), apiKey) };
  } catch (err) {
    const timeout = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
    return { status: timeout ? "timeout" : "network", answer: classifyAnswer(timeout ? "timeout" : "network") };
  }
}

/** Asks every model `list` returns once (six at a time, 20 s each), stores the answers as the service's
 * full check and tells the listener. One run per service at a time: false when one is running. */
export function runModelCheck(
  baseUrl: string,
  apiKey: string,
  list: () => Promise<string[]>,
  fetchFn: typeof fetch,
  requestBase: string,
): Promise<void> | false {
  const address = addressOf(baseUrl);
  if (running.has(address)) return false;
  running.add(address);
  const origin = new URL(address).origin;
  const started = Date.now();
  const result: Record<string, CheckRecord> = {};
  const count = { available: 0, kept: 0, hidden: 0 };
  return (async () => {
    const queue = await list();
    console.error(`coati-broker: model check ${origin}: started, ${queue.length} models`);
    const worker = async () => {
      for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
        const { status, answer } = await askModel(fetchFn, requestBase, apiKey, id);
        count[answer.verdict]++;
        if (answer.verdict !== "available") result[id] = { verdict: answer.verdict, reason: answer.reason! } as CheckRecord;
        console.error(`coati-broker: model check ${origin} ${sanitizeLogValue(id)}: HTTP ${status} ${answer.verdict} ${answer.reason ?? "-"}${answer.codes && ` ${answer.codes}`}`);
      }
    };
    await Promise.all(Array.from({ length: CHECK_CONCURRENCY }, worker));
    entries()[address] = { keyHash: hashOf(apiKey), checkedAt: Date.now(), models: result };
    save();
    console.error(`coati-broker: model check ${origin}: done in ${((Date.now() - started) / 1000).toFixed(1)} s, ${count.available} available, ${count.kept} kept, ${count.hidden} hidden`);
  })()
    .catch((err) => console.error(`coati-broker: model check ${origin}: failed: ${sanitizeLogValue(String(err))}`))
    .finally(() => {
      running.delete(address);
      onDone?.(address);
    });
}
