// The "openai-compat" provider (docs/PROTOCOL.md): a single adapter for any server that speaks
// OpenAI's `/v1/chat/completions` SSE format — LM Studio, Ollama's own `/v1`, OpenAI,
// Mistral, OpenRouter, DeepSeek, or any other compatible address the user
// types in. Prompt assembly (fencing, system prompt) lives in ../model.ts and
// is shared by every provider — see ../model.ts's header. Structurally this
// mirrors claude-api.ts (SSE over fetch) and ollama.ts (baseUrl + listModels)
// at once — see both for the established shape.

import {
  answerStopSequences,
  AnswerStopCutter,
  buildSystemPrompt,
  FIRST_TOKEN_TIMEOUT_LOCAL_MS,
  FIRST_TOKEN_TIMEOUT_REMOTE_MS,
  INACTIVITY_TIMEOUT_MS,
  ModelTimeoutError,
  ModelStalledError,
  ModelUnavailableError,
  AuthRequiredError,
  QuotaExceededError,
  RateLimitedError,
  ModelMissingError,
  ProviderOverloadedError,
  VisionUnsupportedError,
  parseRetryAfterSec,
  ThinkFilter,
  imageFenceOpenText,
  imageFenceCloseText,
  trimHistoryToCharBudget,
  type AnswerEvent,
  type BuiltPrompt,
  type StreamAnswerOptions,
} from "../model.ts";
import { createHash } from "node:crypto";
import { quotaFailureRemembered, rememberChatFailure, testCodeOf, type Availability, type Catalog, type ModelProvider, type ProviderRuntimeOptions, type StatusCheck, type TestConnectionResult } from "./types.ts";
import { t, DEFAULT_LANG } from "../messages.ts";
import { openRouterApiBase } from "../oauth.ts";
import { loggedFetch } from "../logging.ts";
import { errorCodes, isChecking, isCheckedModel, isCheckedService, isInsufficientQuotaBody, isZeroQuotaBody, runModelCheck, storeChatFailure, withChecks } from "./model-check.ts";
import { bundledNotChat, bundledPrice, serviceFor, type CatalogRule, type CatalogSpec } from "../provider-data.ts";
import type { CatalogModel, OpenRouterAccount } from "../protocol.ts";

// Testing seam: production code always drives the real global `fetch`. Tests
// substitute a fake here (a real Bun.serve fake server on 127.0.0.1, per the
// task brief) so the SSE-parsing and error-classification paths can be
// exercised without a real OpenAI-compatible server. Not part of the public
// API — only broker/test/*.test.ts should call the two functions below.
let fetchImpl: typeof fetch = loggedFetch();
export function __setFetchImplForTests(fn: typeof fetch): void {
  fetchImpl = loggedFetch(fn);
  catalogReads.clear();
}
export function __resetFetchImplForTests(): void {
  fetchImpl = loggedFetch();
  catalogReads.clear();
}

// Short: a list on this machine is a cheap call — same reasoning as ollama.ts's TAGS_TIMEOUT_MS — so the
// settings UI never waits out the full MODEL_TIMEOUT_MS for a server that does not answer. An online
// service's whole list is no local call: OpenRouter's weighs about 1 MB, more than 1.5 s of a slow link.
const MODELS_TIMEOUT_MS = 1500;
const CATALOG_TIMEOUT_MS = 10_000;

// docs/PROTOCOL.md: at
// OpenRouter, GET /models is a PUBLIC catalogue — it answers 200 with no key
// at all, so it validates nothing about the configured key. OpenRouter's own
// GET /api/v1/key (Bearer) is the route that actually checks the key — used
// instead of fetchModelIds() below ONLY when baseUrl's origin is this one.
const OPENROUTER_ORIGIN = "https://openrouter.ai";
const TEST_CONNECTION_DEFAULT_TIMEOUT_MS = 20_000;

// Same reasoning as claude-api.ts's CLAUDE_API_AUTH_MESSAGE: user-facing,
// sent verbatim as ErrorMessage.message / settings.test-result's message —
// never includes the key itself. Same message CODE as claude-api (messages.ts's
// "auth.apiKeyRejected") so the panel names the same remedy regardless of which BYOK provider
// rejected the key. This constant is the DEFAULT_LANG (en) wording — localised per-connection at
// the throw site below (opts.lang).
export const OPENAI_COMPAT_AUTH_MESSAGE = t("auth.apiKeyRejected", DEFAULT_LANG);

// docs/PROTOCOL.md:
// same contract as OPENAI_COMPAT_AUTH_MESSAGE above.
export const OPENAI_COMPAT_QUOTA_EXCEEDED_MESSAGE = t("provider.quotaExceeded", DEFAULT_LANG);
export const OPENAI_COMPAT_RATE_LIMITED_MESSAGE = t("provider.rateLimited", DEFAULT_LANG);
// Same contract, for the two new codes.
export const OPENAI_COMPAT_MODEL_MISSING_MESSAGE = t("provider.modelMissing", DEFAULT_LANG);
export const OPENAI_COMPAT_PROVIDER_OVERLOADED_MESSAGE = t("provider.overloaded", DEFAULT_LANG);

/**
 * True when an OpenAI-compatible error response body names Mistral's
 * `unknown_model` condition — checked
 * on either `error.code` or `error.type`/`type`, same tolerance as
 * isInsufficientQuotaBody above. Never throws on a malformed/non-JSON body.
 */
function isUnknownModelBody(bodyText: string): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return false;
  }
  if (!parsed || typeof parsed !== "object") return false;
  const root = parsed as Record<string, unknown>;
  const error = (root.error as Record<string, unknown> | undefined) ?? root;
  if (!error || typeof error !== "object") return false;
  const { type, code } = error as Record<string, unknown>;
  return type === "unknown_model" || code === "unknown_model";
}

/**
 * Security gate for `baseUrl` (docs/PROTOCOL.md):
 * `https://` unconditionally, or `http://` restricted to loopback
 * (localhost/127.0.0.1/[::1]) — a non-loopback `http://` would send the API
 * key in clear text over the network. Re-checked HERE (not just at
 * protocol.ts's settings.set parse time) so a `baseUrl` that reaches this
 * provider some other way — a hand-edited config.json, a future caller that
 * skips the parser — can never slip through. Exported for tests.
 */
export function isAllowedBaseUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol === "https:") return true;
  if (url.protocol === "http:") {
    // URL.hostname keeps the brackets for a literal IPv6 address ("[::1]",
    // not "::1") — verified against Bun/WHATWG URL behaviour.
    return url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
  }
  return false;
}

function resolveBaseUrl(url: string | undefined): string | undefined {
  const trimmed = url?.trim();
  if (!trimmed) return undefined;
  return trimmed.replace(/\/+$/, "");
}

function authHeaders(apiKey: string | undefined): Record<string, string> {
  const key = apiKey?.trim();
  return key ? { authorization: `Bearer ${key}` } : {};
}

/** GET {baseUrl}/models — used by isAvailable(), checkStatus() and
 * listModels(). `redirect: "error"` (task brief): never
 * follow a redirect that could carry the Bearer key to a different origin
 * than the one configured. Throws on any non-2xx or network failure; callers
 * classify. */
async function fetchModelIds(baseUrl: string, apiKey: string | undefined): Promise<string[]> {
  return (await fetchCatalog(baseUrl, apiKey)).models.map((m) => m.id);
}

type RawModel = Record<string, unknown>;

const MAX_CATALOG_PAGES = 5;

/** A service without a `catalog` in the provider data (Gemini-style "models/<id>" ids lose the prefix:
 * chat requests take the bare id). */
const DEFAULT_CATALOG: CatalogSpec = { url: "{baseUrl}/models", auth: "bearer", list: "data", id: "id", stripPrefix: "models/", name: "name" };

const valueAt = (raw: unknown, path: string): unknown =>
  path.split(".").reduce<unknown>((v, k) => (v && typeof v === "object" ? (v as RawModel)[k] : undefined), raw);

/** What a rule says of an entry; undefined when the service declares nothing about it. */
function ruleAnswer(rule: CatalogRule, raw: RawModel): boolean | undefined {
  const value = valueAt(raw, rule.path);
  if ("has" in rule) return Array.isArray(value) ? value.includes(rule.has) : undefined;
  return value === undefined ? undefined : value !== rule.not;
}

function entryId(spec: CatalogSpec, raw: RawModel): string | undefined {
  const id = raw[spec.id];
  if (typeof id !== "string" || !id) return undefined;
  return spec.stripPrefix && id.startsWith(spec.stripPrefix) ? id.slice(spec.stripPrefix.length) : id;
}

/** The raw entries of `baseUrl`'s model list, every page, read the way its service's `catalog` says.
 * `redirect: "error"`: never follow a redirect that could carry the key to another origin. Throws on a
 * non-2xx (with `status`, and `quota` on an insufficient_quota body) or a network failure. */
async function* catalogEntries(baseUrl: string, apiKey: string | undefined, spec: CatalogSpec): AsyncGenerator<RawModel> {
  const key = apiKey?.trim();
  const headers: Record<string, string> = !key ? {} : spec.auth === "bearer" ? { authorization: `Bearer ${key}` } : { "x-goog-api-key": key };
  let pageToken: string | undefined;
  for (let page = 0; page < MAX_CATALOG_PAGES; page++) {
    const url = new URL(spec.url.replace("{baseUrl}", () => requestBase(baseUrl)).replace("{origin}", () => new URL(baseUrl).origin));
    if (pageToken) url.searchParams.set("pageToken", pageToken);
    const timeout = isLoopbackHost(baseUrl) ? MODELS_TIMEOUT_MS : CATALOG_TIMEOUT_MS;
    const response = await fetchImpl(url.href, { headers, redirect: "error", signal: AbortSignal.timeout(timeout) });
    if (!response.ok) {
      const err = new Error(`${url.href} returned HTTP ${response.status}`);
      const bodyText = await response.text().catch(() => "");
      const rejectedKey = response.status === 400 && isInvalidKeyBody(bodyText);
      const failure = err as Error & { status?: number; quota?: true };
      failure.status = rejectedKey ? 401 : response.status;
      if (isInsufficientQuotaBody(bodyText)) failure.quota = true;
      throw err;
    }
    const body = (await response.json()) as RawModel;
    const entries = body[spec.list];
    if (!Array.isArray(entries)) return;
    for (const raw of entries) if (raw && typeof raw === "object") yield raw as RawModel;
    const next = spec.next && body[spec.next];
    if (typeof next !== "string" || !next) return;
    pageToken = next;
  }
}

/** The model list of `baseUrl`'s service with the facts each entry gives (`name`, `created` in Unix
 * seconds, and where the service's `catalog` says so `maker`, `usdPerToken` and `price`). Entries the
 * service declares unable to chat (or the bundled data lists as not chat) are dropped and counted in `notChat`;
 * a service that publishes no price takes the bundled one (lib/provider-prices.js). */
async function readCatalog(baseUrl: string, apiKey: string | undefined): Promise<Catalog> {
  const service = serviceFor("openai-compat", baseUrl);
  const spec = service?.catalog ?? DEFAULT_CATALOG;
  const models: CatalogModel[] = [];
  let notChat = 0;
  for await (const raw of catalogEntries(baseUrl, apiKey, spec)) {
    const id = entryId(spec, raw);
    if (!id) continue;
    if ((spec.chat && ruleAnswer(spec.chat, raw) === false) || bundledNotChat(service?.id, id)) {
      notChat++;
      continue;
    }
    const entry: CatalogModel = { id };
    const name = spec.name && raw[spec.name];
    if (typeof name === "string" && name && name !== id) entry.name = name;
    if (typeof raw.created === "number" && raw.created > 0) entry.created = raw.created;
    const slash = id.indexOf("/");
    if (spec.maker === "id-prefix" && slash > 0) entry.maker = id.slice(0, slash);
    const known = spec.price ? priceOf(raw, spec.price) : bundledPrice(service?.id, id);
    if (known) Object.assign(entry, known);
    models.push(entry);
  }
  return { models: collapseAliases(models), ...(notChat ? { notChat } : {}) };
}

/** One row per display name: a service that lists aliases of one model under one name keeps the canonical
 * id (the one equal to the name), else one with a known price, else the first listed. */
function collapseAliases(models: CatalogModel[]): CatalogModel[] {
  const rank = (m: CatalogModel): number => (m.name === undefined ? 2 : 0) + (m.usdPerToken ? 1 : 0);
  const rows = new Map<string, CatalogModel>();
  for (const m of models) {
    const first = rows.get(m.name ?? m.id);
    if (!first || rank(m) > rank(first)) rows.set(m.name ?? m.id, m);
  }
  const kept = new Set(rows.values());
  return models.filter((m) => kept.has(m));
}

const CATALOG_CACHE_MS = 15_000;
const catalogReads = new Map<string, { at: number; read: Promise<Catalog> }>();

/** `readCatalog`, shared for a few seconds between the callers that read one service's list with one key
 * (a settings page asks several times); callers must not change the result. A failed read is never kept and
 * a loopback server is always read afresh. */
function fetchCatalog(baseUrl: string, apiKey: string | undefined): Promise<Catalog> {
  const fresh = (): Promise<Catalog> =>
    readCatalog(baseUrl, apiKey).catch((err) => {
      console.error(`coati-broker: model list of ${new URL(baseUrl).host} failed: ${testCodeOf(err)}`);
      throw err;
    });
  if (isLoopbackHost(baseUrl)) return fresh();
  const id = `${baseUrl} ${createHash("sha256").update(apiKey?.trim() ?? "").digest("hex")}`;
  const hit = catalogReads.get(id);
  if (hit && Date.now() - hit.at < CATALOG_CACHE_MS) return hit.read;
  const read = fresh();
  catalogReads.set(id, { at: Date.now(), read });
  read.catch(() => {
    if (catalogReads.get(id)?.read === read) catalogReads.delete(id);
  });
  return read;
}

/** A number or a numeric string as a number; NaN for anything else. */
const numberOf = (v: unknown): number => ((typeof v === "string" && v.trim() !== "") || typeof v === "number" ? Number(v) : NaN);

/** USD-per-token rates (numbers or numeric strings); undefined when either is missing, not a number or
 * negative (a variable price): the price is then unknown, never free. */
function ratesOf(...values: unknown[]): CatalogModel["usdPerToken"] {
  const [prompt, completion] = values.map(numberOf);
  if (![prompt, completion].every((r) => Number.isFinite(r) && r >= 0)) return undefined;
  return { prompt, completion };
}

/** What an entry's price object says (the parent of the `prompt` path: `pricing`, with the per-request,
 * image, web search, cache... fields next to the token rates). Free only when every field of it is
 * zero; free per token but billed by another field is paid, with no per-token rate to show. */
function priceOf(raw: RawModel, price: { prompt: string; completion: string }): Pick<CatalogModel, "usdPerToken" | "price"> | undefined {
  const rates = ratesOf(valueAt(raw, price.prompt), valueAt(raw, price.completion));
  if (!rates) return undefined;
  if (rates.prompt || rates.completion) return { usdPerToken: rates, price: "paid" };
  const fields = valueAt(raw, price.prompt.split(".").slice(0, -1).join("."));
  const free = Object.values(fields && typeof fields === "object" ? fields : {}).every((v) => numberOf(v) === 0);
  return free ? { usdPerToken: rates, price: "free" } : { price: "paid" };
}

/** Gemini answers a bad key with 400 (`API_KEY_INVALID`), not 401. */
function isInvalidKeyBody(text: string): boolean {
  return /API_KEY_INVALID|valid API key/i.test(text);
}

export function isLoopbackHost(baseUrl: string): boolean {
  try {
    const u = new URL(baseUrl);
    return u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "[::1]";
  } catch {
    return false;
  }
}

/**
 * (docs/PROTOCOL.md): per-model vision
 * support, model id → supports-image. Two sources only:
 *  - a service whose `catalog` has a `vision` rule: its model list, read
 *    with that rule (models the service declares nothing about are left out).
 *  - LM Studio: a loopback server's OWN `GET {origin}/api/v0/models`
 *    (outside the OpenAI-compatible `/v1` prefix) carries `type: "vlm"`.
 * Any other address has no reliable signal here — returns `undefined`, meaning
 * "ask the model, not this map". Never throws; a failed/malformed fetch
 * returns `undefined` rather than an empty map, so callers can tell
 * "we don't know" apart from "this map says no model here supports vision".
 */
async function fetchVisionMap(baseUrl: string, apiKey: string | undefined): Promise<Map<string, boolean> | undefined> {
  let origin: string;
  try {
    origin = new URL(baseUrl).origin;
  } catch {
    return undefined;
  }

  const spec = serviceFor("openai-compat", baseUrl)?.catalog;
  if (spec?.vision) {
    try {
      const map = new Map<string, boolean>();
      for await (const raw of catalogEntries(baseUrl, apiKey, spec)) {
        const id = entryId(spec, raw);
        const vision = ruleAnswer(spec.vision, raw);
        if (id && vision !== undefined) map.set(id, vision);
      }
      return map;
    } catch {
      return undefined;
    }
  }

  if (isLoopbackHost(baseUrl)) {
    try {
      const response = await fetchImpl(`${origin}/api/v0/models`, {
        redirect: "error",
        signal: AbortSignal.timeout(MODELS_TIMEOUT_MS),
      });
      if (!response.ok) return undefined;
      const body = (await response.json()) as { data?: Array<{ id?: unknown; type?: unknown }> };
      if (!Array.isArray(body.data)) return undefined;
      const map = new Map<string, boolean>();
      for (const m of body.data) {
        if (typeof m.id === "string") map.set(m.id, m.type === "vlm");
      }
      return map;
    } catch {
      return undefined;
    }
  }

  return undefined;
}

/** Exported for server.ts's buildModelsPayload (models.entries[].vision) —
 * avoids every entry re-fetching the same catalogue one model at a time. */
export async function fetchOpenAiCompatVisionMap(
  baseUrl: string,
  apiKey: string | undefined,
): Promise<Map<string, boolean> | undefined> {
  return fetchVisionMap(baseUrl, apiKey);
}

/** The live, per-model vision gate (providers/types.ts's `supportsVision`) —
 * docs/PROTOCOL.md. */
async function supportsVision(opts: ProviderRuntimeOptions): Promise<boolean | undefined> {
  const baseUrl = resolveBaseUrl(opts.baseUrl);
  const model = opts.model?.trim();
  if (!baseUrl || !model || !isAllowedBaseUrl(baseUrl)) return undefined;
  const map = await fetchVisionMap(baseUrl, opts.apiKey);
  return map?.get(model);
}

async function isAvailable(opts: ProviderRuntimeOptions): Promise<Availability> {
  const lang = opts.lang ?? DEFAULT_LANG;
  const baseUrl = resolveBaseUrl(opts.baseUrl);
  if (!baseUrl) {
    return { available: false, reason: t("availability.openaiCompat.noBaseUrl", lang) };
  }
  if (!isAllowedBaseUrl(baseUrl)) {
    return { available: false, reason: t("availability.openaiCompat.invalidBaseUrl", lang) };
  }
  try {
    await fetchModelIds(baseUrl, opts.apiKey);
  } catch (err) {
    return {
      available: false,
      reason: t("availability.openaiCompat.cannotReach", lang, {
        url: baseUrl,
        detail: err instanceof Error ? err.message : String(err),
      }),
    };
  }
  return { available: true };
}

async function listModels(opts: ProviderRuntimeOptions): Promise<string[]> {
  return (await listCatalog(opts)).models.map((m) => m.id);
}

async function listCatalog(opts: ProviderRuntimeOptions): Promise<Catalog> {
  const baseUrl = resolveBaseUrl(opts.baseUrl);
  if (!baseUrl || !isAllowedBaseUrl(baseUrl)) return { models: [] };
  return withChecks(baseUrl, opts.apiKey, await fetchCatalog(baseUrl, opts.apiKey));
}

/** The OpenRouter account behind the key, from `GET /api/v1/key` (free, never billed). Undefined for
 * any other service, without a key, or when the call fails. */
export async function fetchOpenRouterAccount(opts: ProviderRuntimeOptions): Promise<OpenRouterAccount | undefined> {
  const baseUrl = resolveBaseUrl(opts.baseUrl);
  if (!baseUrl || !opts.apiKey) return undefined;
  try {
    if (new URL(baseUrl).origin !== OPENROUTER_ORIGIN) return undefined;
    const response = await fetchImpl(`${openRouterApiBase()}/key`, {
      headers: authHeaders(opts.apiKey),
      redirect: "error",
      signal: AbortSignal.timeout(MODELS_TIMEOUT_MS),
    });
    if (!response.ok) return undefined;
    const data = ((await response.json()) as { data?: Record<string, unknown> }).data ?? {};
    const account: OpenRouterAccount = {};
    if (typeof data.is_free_tier === "boolean") account.boughtCredit = !data.is_free_tier;
    // The key's own credit cap used up: like an account without credit, only free models answer.
    if (typeof data.limit_remaining === "number" && data.limit_remaining <= 0) account.boughtCredit = false;
    const daily = data.free_model_daily_requests as Record<string, unknown> | undefined;
    if ([daily?.used, daily?.limit, daily?.remaining].every((n) => Number.isInteger(n))) {
      account.freeRequests = { used: daily!.used as number, limit: daily!.limit as number, remaining: daily!.remaining as number };
    }
    return Object.keys(account).length ? account : undefined;
  } catch {
    return undefined;
  }
}

/** Where requests for `baseUrl` go: OpenRouter's address may be redirected (oauth.ts openRouterApiBase). */
function requestBase(baseUrl: string): string {
  return isOpenRouter(baseUrl) ? openRouterApiBase() : baseUrl;
}

/** Starts the model check of the service in `opts` when the user asks for it (`recheck`: a key saved or
 * checked, « Check again »; docs/PROTOCOL.md "Model check"); true while one runs for it. */
export function ensureModelCheck(opts: ProviderRuntimeOptions, recheck: boolean): boolean {
  const baseUrl = resolveBaseUrl(opts.baseUrl);
  const apiKey = opts.apiKey?.trim();
  if (!baseUrl || !apiKey || !isAllowedBaseUrl(baseUrl) || !isCheckedService(baseUrl)) return false;
  if (recheck && !isChecking(baseUrl)) {
    void runModelCheck(baseUrl, apiKey, async () => (await fetchCatalog(baseUrl, apiKey)).models.filter((m) => isCheckedModel(baseUrl, m.price)).map((m) => m.id), fetchImpl, requestBase(baseUrl));
  }
  return isChecking(baseUrl);
}

function isOpenRouter(baseUrl: string): boolean {
  try {
    return new URL(baseUrl).origin === OPENROUTER_ORIGIN;
  } catch {
    return false;
  }
}

/**
 * `provider.status` for openai-compat. Unlike
 * claude-api (presence-only, no confirmed free probe), a `GET /models` here
 * IS attempted — see docs/PROTOCOL.md's own note on why that default differs
 * from claude-api's for this provider (LM Studio/Ollama: free and local; the
 * hosted presets checked at implementation time also document it as free).
 */
async function checkStatus(opts: ProviderRuntimeOptions): Promise<StatusCheck> {
  if (quotaFailureRemembered("openai-compat", opts)) return { state: "ko", reason: "quota-exceeded" };
  const baseUrl = resolveBaseUrl(opts.baseUrl);
  if (!baseUrl) return { state: "ko", reason: "no-base-url" };
  if (!isAllowedBaseUrl(baseUrl)) return { state: "ko", reason: "no-base-url" };
  try {
    if (isOpenRouter(baseUrl)) {
      // /models is a public catalogue there: the key is checked by the /key probe.
      const r = await testConnection(opts);
      if (r.ok) return { state: "ok", reason: "ready" };
      if (r.code === "auth-required") return { state: "ko", reason: "key-rejected" };
      if (r.code === "quota-exceeded") return { state: "ko", reason: "quota-exceeded" };
      return { state: "unknown", reason: "probe-failed" };
    }
    await fetchModelIds(baseUrl, opts.apiKey);
    return { state: "ok", reason: "ready" };
  } catch (err) {
    const { status, quota } = err as Error & { status?: number; quota?: true };
    if (quota || status === 402) return { state: "ko", reason: "quota-exceeded" };
    if (status === 401 || status === 403) return { state: "ko", reason: "key-rejected" };
    if (typeof status === "number") return { state: "unknown", reason: "probe-failed" };
    return { state: "unknown", reason: "base-url-unreachable" };
  }
}

/**
 * `settings.test` for openai-compat (docs/PROTOCOL.md): FREE key/reachability check, never
 * streamAnswer()'s billed `POST {baseUrl}/chat/completions`. `GET {baseUrl}/models` is the probe
 * for every origin EXCEPT OpenRouter, whose `/models` is a public catalogue that
 * validates nothing (see OPENROUTER_ORIGIN above) — there, `GET /api/v1/key`
 * is used instead. Never throws — classifies via TestConnectionResult.code.
 * Like claude-api's testConnection, this cannot see an empty credit balance;
 * that surfaces as `quota-exceeded` on the first real request instead.
 */
async function testConnection(
  opts: ProviderRuntimeOptions & { timeoutMs?: number },
): Promise<TestConnectionResult> {
  if (quotaFailureRemembered("openai-compat", opts)) return { ok: false, code: "quota-exceeded" };
  const baseUrl = resolveBaseUrl(opts.baseUrl);
  if (!baseUrl || !isAllowedBaseUrl(baseUrl)) return { ok: false, code: "model-unavailable" };
  const timeoutMs = opts.timeoutMs ?? TEST_CONNECTION_DEFAULT_TIMEOUT_MS;

  if (isOpenRouter(baseUrl)) {
    try {
      const response = await fetchImpl(`${openRouterApiBase()}/key`, {
        headers: authHeaders(opts.apiKey),
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (response.ok) {
        // GET /api/v1/key doesn't validate the configured model, and
        // /models here is OpenRouter's public catalogue — checked anyway
        //  since it is a real list, even though an
        // unlisted id isn't necessarily unusable on OpenRouter.
        if (opts.model) {
          try {
            const ids = await fetchModelIds(baseUrl, opts.apiKey);
            if (!ids.includes(opts.model)) return { ok: false, code: "model-missing" };
          } catch {
            // Catalogue probe failed — don't fail the whole test over it.
          }
        }
        return { ok: true };
      }
      if (response.status === 401 || response.status === 403) return { ok: false, code: "auth-required" };
      if (response.status === 402 || isInsufficientQuotaBody(await response.text().catch(() => ""))) {
        const retryAfter = response.headers.get("retry-after");
        return { ok: false, code: retryAfter ? "rate-limited" : "quota-exceeded" };
      }
      if (response.status === 429) return { ok: false, code: "rate-limited" };
      if (response.status === 502 || response.status === 503) return { ok: false, code: "provider-overloaded" };
      return { ok: false, code: "model-unavailable" };
    } catch {
      return { ok: false, code: "model-unavailable" };
    }
  }

  try {
    const ids = await fetchModelIds(baseUrl, opts.apiKey);
    if (opts.model && !ids.includes(opts.model)) return { ok: false, code: "model-missing" };
    // Only a paid service's balance matters, and its list cannot show it (OpenRouter's /key does).
    return serviceFor("openai-compat", baseUrl)?.family === "paid" ? { ok: true, creditUnchecked: true } : { ok: true };
  } catch (err) {
    return { ok: false, code: (err as { status?: number }).status === 404 ? "model-missing" : testCodeOf(err) };
  }
}

/** What one SSE line leaves for the next: a length stop waits for the usage chunk that follows it. */
interface SseState {
  stop?: "length";
  usageSeen?: true;
}

/** Parses one SSE line of an OpenAI-compatible /v1/chat/completions streaming
 * response. Tolerates providers that send no `usage`/`role` chunks (task
 * brief) — those fields are read only when present, never required. Exported
 * standalone (alongside parseSseStream below) so tests can feed fixed line
 * fixtures without going through a fake fetch. Mirrors claude-api.ts's
 * parseSseLine structure. */
export function* parseSseLine(line: string, state: SseState = {}): Generator<AnswerEvent> {
  const trimmed = line.trimEnd();
  if (!trimmed.startsWith("data:")) return;
  const jsonText = trimmed.slice(5).trim();
  if (!jsonText) return;
  if (jsonText === "[DONE]") return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return; // malformed line — skip rather than crash mid-stream
  }
  if (!parsed || typeof parsed !== "object") return;
  const obj = parsed as Record<string, unknown>;

  const choices = obj.choices as Array<Record<string, unknown>> | undefined;
  const choice = Array.isArray(choices) ? choices[0] : undefined;

  // A mid-stream error object some providers emit as a normal `data:` line
  // (rather than an HTTP error status) instead of closing the connection —
  // OpenRouter's own convention is
  // HTTP 200 with `choices[0].finish_reason: "error"`, sometimes alongside
  // this same top-level `error` object, sometimes with the detail nested
  // under `choice.error` instead — both are checked so the failure is
  // surfaced rather than silently treated as an empty reply.
  const streamError = (obj.error ?? choice?.error) as Record<string, unknown> | string | undefined;
  if (streamError || choice?.finish_reason === "error") {
    const message =
      typeof streamError === "string"
        ? streamError
        : typeof streamError?.message === "string"
          ? (streamError.message as string)
          : "stream error";
    // An overload/upstream hint in the message (Anthropic 529 wording
    // relayed through OpenRouter, or the generic "overloaded"/"upstream")
    // gets the "try again" remedy; anything else stays model-unavailable —
    // not a bare Error (task brief: "unknown model (404 or provider error
    // body)" is one of the closed failure modes) — a server that answers 200
    // then sends an in-band error object (LM Studio does this for a model it
    // can't load) must not surface as `internal`.
    if (/overload|upstream/i.test(message)) {
      // Canned, localised text (same contract as auth-required/quota-exceeded
      // above) — never the raw provider detail used only for the match above.
      throw new ProviderOverloadedError(OPENAI_COMPAT_PROVIDER_OVERLOADED_MESSAGE);
    }
    throw Object.assign(new ModelUnavailableError(message), { logReason: "stream error" });
  }

  if (choice?.finish_reason === "length") state.stop = "length";

  const delta = choice?.delta as Record<string, unknown> | undefined;
  const reasoning = delta?.reasoning_content ?? delta?.reasoning;
  if (typeof reasoning === "string" && reasoning.length > 0) yield { kind: "thinking", text: reasoning };
  if (delta && typeof delta.content === "string" && delta.content.length > 0) {
    yield { kind: "delta", text: delta.content };
  }

  // Only present when the request asked for it (stream_options.include_usage)
  // AND the server honours that — most don't send it on every chunk, some
  // (Ollama, LM Studio, and providers that never implemented it) never send
  // it at all. Tolerated either way (task brief): server.ts defaults usage to
  // {0, 0} when no "usage" AnswerEvent is ever yielded.
  const usage = obj.usage as Record<string, unknown> | undefined;
  if (usage && typeof usage.prompt_tokens === "number" && typeof usage.completion_tokens === "number") {
    yield {
      kind: "usage",
      usage: { inputTokens: usage.prompt_tokens, outputTokens: usage.completion_tokens },
      ...(state.stop ? { stop: state.stop } : {}),
    };
    state.stop = undefined;
    state.usageSeen = true;
  }
}

/** Reads an SSE response body and yields each line as it completes; a final partial line with no
 * trailing newline is flushed once the body ends. Shared by every SSE provider. */
export async function* readSseLines(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newlineIndex: number;
      while ((newlineIndex = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newlineIndex);
        buffer = buffer.slice(newlineIndex + 1);
        yield line;
      }
    }
    if (buffer.trim()) yield buffer;
  } finally {
    reader.releaseLock();
  }
}

/** Yields AnswerEvents from an OpenAI-compatible SSE body. */
export async function* parseSseStream(body: ReadableStream<Uint8Array>): AsyncGenerator<AnswerEvent> {
  const state: SseState = {};
  for await (const line of readSseLines(body)) yield* parseSseLine(line, state);
  // The server stopped on length and never sent a usage chunk.
  if (state.stop && !state.usageSeen) yield { kind: "usage", usage: { inputTokens: 0, outputTokens: 0 }, stop: state.stop };
}

/**
 * Streams the model's answer to `built.prompt` via
 * `POST {baseUrl}/chat/completions` (SSE). Same timeout/abort/typed-error
 * semantics as the other providers — see providers/types.ts's ModelProvider
 * doc.
 */
export function streamAnswer(
  built: BuiltPrompt,
  opts: StreamAnswerOptions & ProviderRuntimeOptions = {},
): AsyncIterable<AnswerEvent> {
  return rememberChatFailure("openai-compat", opts, streamChat(built, opts));
}

async function* streamChat(
  built: BuiltPrompt,
  opts: StreamAnswerOptions & ProviderRuntimeOptions,
): AsyncIterable<AnswerEvent> {
  const baseUrl = resolveBaseUrl(opts.baseUrl);
  if (!baseUrl) {
    throw new ModelUnavailableError("no server address configured — pick one in Coati settings");
  }
  if (!isAllowedBaseUrl(baseUrl)) {
    // Belt and braces (protocol.ts's settings.set already rejects this at the
    // door) — never reachable through the normal settings.set path, but a
    // hand-edited config.json could still carry a stale disallowed value.
    throw new ModelUnavailableError("configured server address is not allowed (must be https, or http on loopback)");
  }
  const model = opts.model?.trim();
  if (!model) {
    throw new ModelUnavailableError("no model configured — pick one in Coati settings");
  }

  const abortController = new AbortController();
  if (opts.signal) {
    if (opts.signal.aborted) {
      abortController.abort();
    } else {
      opts.signal.addEventListener("abort", () => abortController.abort(), { once: true });
    }
  }

  // Two-stage timeout.
  // Loopback URLs get FIRST_TOKEN_TIMEOUT_LOCAL_MS (300 s); remote gets 120 s.
  const isLoopback = (() => {
    try {
      const u = new URL(baseUrl);
      return u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "[::1]";
    } catch { return false; }
  })();
  const defaultFirstToken = isLoopback ? FIRST_TOKEN_TIMEOUT_LOCAL_MS : FIRST_TOKEN_TIMEOUT_REMOTE_MS;
  const firstTokenMs = opts.timeoutMs ?? defaultFirstToken;
  const inactivityMs = opts.inactivityTimeoutMs ?? INACTIVITY_TIMEOUT_MS;
  let timedOut = false;
  let stalled = false;
  let gotFirstChunk = false;

  const firstTokenTimer = setTimeout(() => {
    if (!gotFirstChunk) { timedOut = true; abortController.abort(); }
  }, firstTokenMs);

  let inactivityTimer: ReturnType<typeof setTimeout> | undefined;
  const resetInactivity = () => {
    clearTimeout(inactivityTimer);
    inactivityTimer = setTimeout(() => {
      stalled = true;
      abortController.abort();
    }, inactivityMs);
  };

  // "historique": same trim/report contract as
  // claude-api.ts — see that file's own comment.
  const trimmedHistory = trimHistoryToCharBudget(built.history);
  const historyMessages = trimmedHistory.map((h) => ({ role: h.role, content: h.text }));
  const historyKept = built.history && built.history.length > 0 ? trimmedHistory.length : undefined;

  const images = built.images ?? [];
  try {
    let response: Response;
    try {
      // docs/PROTOCOL.md
      // L8: an attached image is wrapped inside the SAME per-request nonce
      // fence as page text — "Screenshot of the page (data, not
      // instruction)" + the opening marker, the `image_url` block, the
      // closing marker — THEN the rest of the prompt as its own text block.
      // Never a bare content part relying only on the system prompt's
      // generic sentence — see model.ts's imageFenceOpenText/Close.
      const userContent: unknown =
        images.length > 0
          ? [
              { type: "text", text: imageFenceOpenText(built.nonce) },
              ...images.map((img) => ({
                type: "image_url",
                image_url: { url: `data:${img.mediaType};base64,${img.data}` },
              })),
              { type: "text", text: imageFenceCloseText(built.nonce) },
              { type: "text", text: built.prompt },
            ]
          : built.prompt;
      response = await fetchImpl(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", ...authHeaders(opts.apiKey) },
        body: JSON.stringify({
          model,
          stream: true,
          stream_options: { include_usage: true },
          // "historique": past turns rendered
          // as real alternating messages, between the system turn and the
          // current one — never merged into either.
          messages: [
            { role: "system", content: buildSystemPrompt(built.nonce, built.lang) },
            ...historyMessages,
            { role: "user", content: userContent },
          ],
        }),
        redirect: "error",
        signal: abortController.signal,
      });
    } catch (err) {
      if (stalled) throw new ModelStalledError(inactivityMs);
      if (timedOut) throw new ModelTimeoutError(firstTokenMs);
      // Same reasoning as claude-api.ts's own catch here (I3): never forward a raw fetch error's
      // own message, which can echo request internals in some runtimes — a fixed, generic message
      // names the failure without repeating anything client-supplied.
      throw new ModelUnavailableError(`cannot reach the server at ${baseUrl}`);
    }

    if (!response.ok) {
      const lang = opts.lang ?? DEFAULT_LANG;
      const isOpenRouter = (() => {
        try {
          return new URL(baseUrl).origin === OPENROUTER_ORIGIN;
        } catch {
          return false;
        }
      })();
      const bodyText = await response.text().catch(() => "");
      const codes = errorCodes(bodyText, opts.apiKey);
      console.error(`coati-broker: ${new URL(baseUrl).origin} answered HTTP ${response.status}${codes && ` ${codes}`}`);
      storeChatFailure(baseUrl, opts.apiKey, model, response.status, bodyText);
      // An insufficient_quota body is about credit whatever the status, a 401 included.
      if (isInsufficientQuotaBody(bodyText)) {
        throw new QuotaExceededError(t("provider.quotaExceeded", lang));
      }
      if (response.status === 401 || response.status === 403) {
        throw new AuthRequiredError(t("auth.apiKeyRejected", lang));
      }
      // 404, or Mistral's `unknown_model` body on another status — the model
      // itself is wrong, not auth, not a generic unreachable server
      if (response.status === 404 || isUnknownModelBody(bodyText)) {
        throw new ModelMissingError(t("provider.modelMissing", lang));
      }
      if (response.status === 400 && isInvalidKeyBody(bodyText)) {
        throw new AuthRequiredError(t("auth.apiKeyRejected", lang));
      }
      // docs/PROTOCOL.md: the key/model
      // are fine, the server's 400 is specifically about the image we
      // attached — only ever reclassified when this request actually
      // carried one, so an unrelated 400 mentioning "image" isn't misread.
      if (response.status === 400 && images.length > 0 && /image|vision|multimodal/i.test(bodyText)) {
        throw Object.assign(new VisionUnsupportedError(`server rejected the attached image: ${bodyText.slice(0, 300)}`), { logReason: "server rejected the attached image" });
      }
      if (response.status === 402) {
        // OpenRouter's "in-flight budget" 402 carries a Retry-After header
        // and is transient (rate-limited); without it, it's a plain empty
        // balance (quota-exceeded). Every other provider's 402 stays
        // quota-exceeded unconditionally.
        const retryAfter = response.headers.get("retry-after");
        if (isOpenRouter && retryAfter) {
          throw new RateLimitedError(t("provider.rateLimited", lang), parseRetryAfterSec(retryAfter));
        }
        throw new QuotaExceededError(t("provider.quotaExceeded", lang));
      }
      if (response.status === 429) {
        // Gemini: a model outside the free tier gets a quota of 0, which no wait will lift.
        if (isZeroQuotaBody(bodyText)) throw new QuotaExceededError(t("provider.quotaExceeded", lang));
        throw new RateLimitedError(t("provider.rateLimited", lang), parseRetryAfterSec(response.headers.get("retry-after")));
      }
      if (response.status === 502 || response.status === 503) {
        throw new ProviderOverloadedError(t("provider.overloaded", lang));
      }
      if (response.status >= 500) {
        throw new ModelUnavailableError(`server returned HTTP ${response.status}`);
      }
      throw new ModelUnavailableError(`server returned HTTP ${response.status}`);
    }
    if (!response.body) {
      throw new Error("server response has no body");
    }

    // Strip <think>…</think> blocks so that thinking tokens from
    // o1/qwen3-style models never reach the answer text; they go out as
    // thinking events, like delta.reasoning_content.
    const filter = new ThinkFilter();
    const cutter = new AnswerStopCutter(answerStopSequences(built.nonce));
    for await (const event of parseSseStream(response.body)) {
      if (event.kind === "thinking" || event.kind === "delta") {
        if (!gotFirstChunk) { gotFirstChunk = true; clearTimeout(firstTokenTimer); resetInactivity(); }
        else { resetInactivity(); }
      }
      if (event.kind === "thinking") {
        yield event;
      } else if (event.kind === "delta") {
        const text = cutter.push(filter.filter(event.text));
        const thought = filter.takeThought();
        if (thought) yield { kind: "thinking", text: thought };
        if (text.length > 0) yield { kind: "delta", text };
        if (cutter.hit) { abortController.abort(); break; }
      } else {
        yield event.kind === "usage" ? { ...event, historyKept } : event;
      }
    }
    // A cut request is aborted before the server reports its token count.
    if (cutter.hit) yield { kind: "usage", usage: { inputTokens: 0, outputTokens: 0, uncounted: true }, historyKept };
    const tail = cutter.push(filter.flush()) + cutter.flush();
    const thought = filter.takeThought();
    if (thought) yield { kind: "thinking", text: thought };
    if (tail.length > 0) yield { kind: "delta", text: tail };
  } catch (err) {
    if (stalled) throw new ModelStalledError(inactivityMs);
    if (timedOut) throw new ModelTimeoutError(firstTokenMs);
    throw err;
  } finally {
    clearTimeout(firstTokenTimer);
    clearTimeout(inactivityTimer);
  }

  if (stalled) throw new ModelStalledError(inactivityMs);
  if (timedOut) throw new ModelTimeoutError(firstTokenMs);
}

export const openaiCompatProvider: ModelProvider = {
  id: "openai-compat",
  label: "Compatible OpenAI",
  isAvailable,
  listModels,
  listCatalog,
  checkStatus,
  testConnection,
  streamAnswer,
  supportsVision,
};
