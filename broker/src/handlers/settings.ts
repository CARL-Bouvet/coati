// settings.get / settings.set / settings.test backend — docs/PROTOCOL.md
// "Model provider" and "settings.test". Split out of server.ts

import {
  DEFAULT_CONFIG,
  resolveApiKey,
  hasCompatKey,
  recentModelsOf,
  type ProviderId,
  type CoatiConfig,
} from "../config.ts";
import { getProviders, getProvider } from "../providers/registry.ts";
import { testCodeOf, type Availability, type Catalog, type ModelProvider, type ProviderRuntimeOptions, type TestConnectionCode } from "../providers/types.ts";
import type { CatalogHidden, CatalogModel, CompatServiceInfo, ErrorMessage, ModelsCheckedMessage, OpenRouterAccount, ChatGptAccount, ProviderStatus, SettingsMessage, SettingsSetMessage } from "../protocol.ts";
import { ensureModelCheck, fetchOpenRouterAccount } from "../providers/openai-compat.ts";
import { account as chatGptAccount, setWelcomed, signOut } from "../chatgpt-auth.ts";
import { isValidKeyFormat } from "../key-format.ts";
import { t, DEFAULT_LANG, type Lang } from "../messages.ts";
import {
  buildPrompt,
  isAuthRequiredError,
  isQuotaExceededError,
  isRateLimitedError,
  isModelMissingError,
  isProviderOverloadedError,
  ModelTimeoutError,
  RateLimitedError,
} from "../model.ts";
import type { ProviderStatusCache } from "../provider-status.ts";

/** Bundles what handleMessage needs beyond the message itself: the provider
 * currently selected (for chat/summarize) and read/write access to the
 * live config (for settings.get/settings.set). Config is process-wide per
 * server instance — one broker serves one user — so `set` mutates the
 * closure in startServer() directly. */
export interface SettingsCtx {
  /** The id of the currently configured provider — always present, even when
   * it names no provider this broker actually knows about (a module that
   * failed to load, a typo). */
  providerId: ProviderId;
  /** `undefined` when `providerId` doesn't match any built-in or
   * successfully loaded module,
   * docs/PROTOCOL.md: reported as unavailable, never silently swapped for
   * another provider. handleStreamingRequest checks this before calling
   * runStream(). */
  provider: ModelProvider | undefined;
  providerOpts: ProviderRuntimeOptions;
  getConfig(): CoatiConfig;
  /** Applies provider/model/apiKey fields from a settings.set message,
   * persists to config.json when a configDir was supplied to startServer,
   * and returns the resulting config. */
  applySettings(
    patch: Pick<
      SettingsSetMessage,
      "provider" | "model" | "apiKey" | "baseUrl" | "clearKey" | "removeBaseUrl"
    >,
  ): CoatiConfig;
  /** Begins a browser sign-in and returns the address to open (oauth.ts); `consent` is ChatGPT only. */
  startOAuth(service: "openrouter" | "chatgpt", consent?: boolean): string;
  /** `provider.status` for the currently active provider, through the
   * broker-wide ProviderStatusCache (see docs/PROTOCOL.md "Provider
   * availability"). */
  getProviderStatus(): ReturnType<ProviderStatusCache["get"]>;
}

/** Probes every known provider's isAvailable() and, for the currently active
 * one, its listModels() (when it has one) — the full payload of a `settings`
 * reply. A provider that errors while probing is reported unavailable rather
 * than crashing the whole response; never hidden (see docs/PROTOCOL.md). */
export async function buildSettingsPayload(config: CoatiConfig, lang: Lang): Promise<{
  provider: ProviderId;
  model?: string;
  available: ProviderStatus[];
  models?: string[];
  catalog?: CatalogModel[];
  catalogHidden?: CatalogHidden;
  modelsCheckedAt?: number;
  account?: OpenRouterAccount | ChatGptAccount;
  recentModels?: string[];
  baseUrl?: string;
  services?: CompatServiceInfo[];
}> {
  const provider = config.provider ?? DEFAULT_CONFIG.provider!;
  // Each provider gets ONLY its own key — see
  // config.ts's resolveApiKey. Built per-provider-id inside the `available`
  // loop below rather than once, since a single shared `opts` here was
  // exactly the bug: every provider's isAvailable() used to receive whatever
  // key was configured for the currently *active* provider.
  const opts: ProviderRuntimeOptions = {
    model: config.model,
    ollamaUrl: config.ollamaUrl,
    apiKey: resolveApiKey(config, provider),
    baseUrl: config.baseUrl,
    lang,
  };
  const available = await Promise.all(
    getProviders().map(async (p): Promise<ProviderStatus> => {
      const pOpts: ProviderRuntimeOptions = {
        ollamaUrl: config.ollamaUrl,
        apiKey: resolveApiKey(config, p.id as ProviderId),
        baseUrl: config.baseUrl,
        lang,
      };
      // `configured` (task 2) deliberately omits `model`: it answers "does
      // this provider have what it needs at all" (a stored key, a reachable
      // daemon, an installed CLI) — independent of whether the *currently
      // selected* model happens to be valid for it, which `available`
      // (below, with the full opts) already covers. For ollama this turns
      // isAvailable()'s "model X not installed" branch off, leaving only the
      // daemon-reachability check — exactly "its URL answers" per the task
      // brief.
      let first: Availability | undefined;
      try {
        first = await p.isAvailable(pOpts);
      } catch {
        // Handled below: the same failure is reported as `reason`.
      }
      const configured = first?.available ?? false;
      try {
        // Without what the provider needs, the model cannot change the answer: one read serves both.
        const a = first && !first.available ? first : await p.isAvailable({ ...pOpts, model: config.model });
        return { id: p.id as ProviderId, label: p.label, available: a.available, reason: a.reason, configured };
      } catch (err) {
        return {
          id: p.id as ProviderId,
          label: p.label,
          available: false,
          reason: err instanceof Error ? err.message : String(err),
          configured,
        };
      }
    }),
  );
  const active = getProvider(provider);
  const { error: _unread, ...facts } = await readService(active, provider, opts);
  const models = facts.catalog
    ? facts.catalog.map((m) => m.id)
    : active?.listModels && !active.listCatalog
      ? await active.listModels(opts).catch(() => undefined)
      : undefined;
  // baseUrl is NOT a secret (docs/PROTOCOL.md) —
  // unlike apiKey, echoed back, but ONLY for the currently active provider
  // (openai-compat), never for every provider in `available` (which never
  // carries any provider-specific config value beyond id/label/available).
  const baseUrl = provider === "openai-compat" ? config.baseUrl : undefined;
  // Every configured openai-compat service (addresses and models are not secrets; the key is
  // reported as a boolean only).
  const services = config.compatServices?.map((svc) => ({
    baseUrl: svc.baseUrl,
    ...(svc.model ? { model: svc.model } : {}),
    hasKey: hasCompatKey(config, svc.baseUrl),
  }));
  const recentModels = recentModelsOf(config);
  return {
    provider,
    model: config.model,
    available,
    models,
    ...facts,
    ...(recentModels?.length ? { recentModels } : {}),
    baseUrl,
    ...(services?.length ? { services } : {}),
  };
}

/** What one service's list and account give, as `settings` and each `models` service carry them. Only the
 * free requests the service already gets; a list that cannot be read gives `error`, its `settings.test-result`
 * code, and never throws. */
export async function readService(provider: ModelProvider | undefined, id: ProviderId, opts: ProviderRuntimeOptions): Promise<{
  catalog?: CatalogModel[];
  catalogHidden?: CatalogHidden;
  modelsCheckedAt?: number;
  modelsCheckable?: true;
  account?: OpenRouterAccount | ChatGptAccount;
  error?: TestConnectionCode;
}> {
  type Read = { listed?: Catalog; error?: TestConnectionCode };
  const read: Promise<Read> | Read = provider?.listCatalog
    ? provider.listCatalog(opts).then(
        (listed): Read => ({ listed }),
        (err: unknown): Read => ({ error: testCodeOf(err) }),
      )
    : {};
  const [{ listed, error }, account] = await Promise.all([
    read,
    id === "openai-compat" ? fetchOpenRouterAccount(opts) : id === "chatgpt" ? chatGptAccount() : undefined,
  ]);
  return {
    ...(listed ? { catalog: listed.models } : {}),
    ...hiddenOf(listed),
    ...checkedAtOf(listed),
    ...(account ? { account } : {}),
    ...(error ? { error } : {}),
  };
}

/** `catalogHidden` when some of the service's entries are not offered. */
function hiddenOf(listed: Catalog | undefined): { catalogHidden?: CatalogHidden } {
  const { notChat = 0, noPlan = 0, unavailable = 0 } = listed ?? {};
  return notChat || noPlan || unavailable
    ? { catalogHidden: { notChat, ...(noPlan ? { noPlan } : {}), ...(unavailable ? { unavailable } : {}) } }
    : {};
}

const checkedAtOf = (listed: Catalog | undefined): { modelsCheckedAt?: number; modelsCheckable?: true } => ({
  ...(listed?.checkedAt ? { modelsCheckedAt: listed.checkedAt } : {}),
  ...(listed?.checkable ? { modelsCheckable: true as const } : {}),
});

/** The `models.checked` push for the service at `baseUrl`, once its model check has ended; undefined when
 * its list cannot be read or no full check is cached. */
export async function buildModelsChecked(config: CoatiConfig, baseUrl: string): Promise<ModelsCheckedMessage> {
  const tested = { ...config, baseUrl };
  const listed = await getProvider("openai-compat")
    ?.listCatalog?.({ baseUrl, apiKey: resolveApiKey(tested, "openai-compat") })
    .catch(() => undefined);
  return { type: "models.checked", id: "models-check", provider: "openai-compat", baseUrl, catalog: listed?.models ?? [], ...hiddenOf(listed), ...checkedAtOf(listed) };
}

/** `settings.set`: the ChatGPT-specific parts (welcome flag, sign-out, no API key) then the generic
 * patch; the reply is the new `settings`, or a `bad-request` with nothing applied. */
export async function handleSettingsSet(
  message: SettingsSetMessage,
  ctx: SettingsCtx,
  lang: Lang,
): Promise<SettingsMessage | ErrorMessage> {
  const cfg = ctx.getConfig();
  const target = message.provider ?? cfg.provider ?? DEFAULT_CONFIG.provider!;
  const refuse = (text: string): ErrorMessage => ({ type: "error", id: message.id, code: "bad-request", message: text });
  if (message.apiKey) {
    if (target === "chatgpt") return refuse("settings.set: ChatGPT takes no API key, sign in instead");
    if (!isValidKeyFormat(target, message.baseUrl ?? cfg.baseUrl, message.apiKey)) return refuse(t("auth.apiKeyFormat", lang));
  }
  if (message.welcomed) setWelcomed();
  const revokeUnconfirmed = message.clearKey === "chatgpt" && !(await signOut()).revokeConfirmed;
  const updated = ctx.applySettings({
    provider: message.provider,
    model: message.model,
    apiKey: message.apiKey,
    baseUrl: message.baseUrl,
    clearKey: message.clearKey,
    removeBaseUrl: message.removeBaseUrl,
  });
  const payload = await buildSettingsPayload(updated, lang);
  return {
    type: "settings",
    id: message.id,
    ...payload,
    ...(revokeUnconfirmed ? { account: { ...chatGptAccount(), revokeUnconfirmed: true as const } } : {}),
  };
}

// --- settings.test (task 3): "Tester la connexion" backend ------------------
//
// A real, minimal model call — a few tokens, not a summarize — bounded by
// SETTINGS_TEST_TIMEOUT_MS so the panel's button can never hang. Runs
// against whichever provider id the message names, not necessarily the one
// currently selected: the user can test a provider before switching to it.
export const SETTINGS_TEST_TIMEOUT_MS = 20_000;

// `providerId` is an open string (built-ins + external
// modules, docs/PROTOCOL.md), so these can no longer be exhaustive switches.
// Built-in providers keep their own French wording; anything else — an
// external module — gets a generic message naming the provider's own
// `label`, since the broker has no fixed text for an id it doesn't own.
function settingsTestSuccessMessage(providerId: ProviderId, lang: Lang): string {
  switch (providerId) {
    case "claude-api":
      return t("settingsTest.success.claude-api", lang);
    case "ollama":
      return t("settingsTest.success.ollama", lang);
    case "openai-compat":
      return t("settingsTest.success.openai-compat", lang);
    default:
      return t("settingsTest.success.default", lang);
  }
}

/** Names the remedy, in the connection's language — never the raw error text
 * (which is English and provider-internal), per task brief: wrong key, Ollama
 * not running, expired session. */
function settingsTestFailureMessage(providerId: ProviderId, err: unknown, lang: Lang): string {
  if (
    isAuthRequiredError(err) ||
    isQuotaExceededError(err) ||
    isRateLimitedError(err) ||
    isModelMissingError(err) ||
    isProviderOverloadedError(err)
  ) {
    // Already localised and already names the remedy (e.g. the
    // "auth.apiKeyRejected"/"provider.quotaExceeded"/"provider.rateLimited"/
    // "provider.modelMissing"/"provider.overloaded" message thrown by
    // claude-api/openai-compat with this same lang, or an external module's
    // own text).
    return (err as Error).message;
  }
  if (err instanceof ModelTimeoutError) {
    return t("settingsTest.timeout", lang);
  }
  switch (providerId) {
    case "claude-api":
      return t("settingsTest.failure.claude-api", lang);
    case "ollama":
      return t("settingsTest.failure.ollama", lang);
    case "openai-compat":
      return t("settingsTest.failure.openai-compat", lang);
    default:
      return t("settingsTest.failure.default", lang);
  }
}

/** Maps a provider's TestConnectionResult.code (providers/types.ts) to the
 * localised sentence shown verbatim in settings.test-result.message —
 * reusing the SAME codes/wording as chat/summarize's own error messages
 * (auth.apiKeyRejected, provider.quotaExceeded, provider.rateLimited) so the
 * panel names the same remedy everywhere, per docs/PROTOCOL.md "settings.test"
 * `model-unavailable` falls back to each
 * provider's own existing settingsTest.failure.* text. `model-missing`
 * (now also raised by claude-api and
 * openai-compat, not just ollama) keeps ollama's own "pull it" wording for
 * ollama and uses the generic "pick another model" text for every other
 * provider. `provider-overloaded` is the same sentence for every provider —
 * no settings action applies. */
function settingsTestFailureMessageForCode(providerId: ProviderId, code: TestConnectionCode | undefined, lang: Lang): string {
  switch (code) {
    case "auth-required":
      return t("auth.apiKeyRejected", lang);
    case "auth-expired":
      return t("auth.chatgpt.expired", lang);
    case "quota-exceeded":
      return t("provider.quotaExceeded", lang);
    case "rate-limited":
      return t("provider.rateLimited", lang);
    case "provider-overloaded":
      return t("provider.overloaded", lang);
    case "model-missing":
      return providerId === "ollama"
        ? t("settingsTest.failure.ollama.modelMissing", lang)
        : t("provider.modelMissing", lang);
    case "model-unavailable":
    default: {
      switch (providerId) {
        case "claude-api":
          return t("settingsTest.failure.claude-api", lang);
        case "ollama":
          return t("settingsTest.failure.ollama", lang);
        case "openai-compat":
          return t("settingsTest.failure.openai-compat", lang);
        default:
          return t("settingsTest.failure.default", lang);
      }
    }
  }
}

export async function testProviderConnection(
  providerId: ProviderId,
  config: CoatiConfig,
  lang: Lang = DEFAULT_LANG,
  baseUrl?: string,
  recheck = false,
): Promise<{
  ok: boolean;
  message: string;
  code?: TestConnectionCode;
  creditUnchecked?: boolean;
  catalog?: CatalogModel[];
  catalogHidden?: CatalogHidden;
  modelsCheckedAt?: number;
  modelsCheckable?: true;
  checking?: true;
  account?: OpenRouterAccount | ChatGptAccount;
}> {
  const provider = getProvider(providerId);
  if (!provider) return { ok: false, message: t("testConnection.unknownProvider", lang) };
  // openai-compat tests the named service, active or not, with that service's own key.
  const tested = providerId === "openai-compat" && baseUrl !== undefined ? { ...config, baseUrl } : config;
  const isActive =
    providerId === (config.provider ?? DEFAULT_CONFIG.provider) && tested.baseUrl === config.baseUrl;

  if (providerId === "claude-api" && !resolveApiKey(tested, providerId)) {
    return { ok: false, message: t("testConnection.noApiKey", lang), code: "auth-required" };
  }
  if (providerId === "ollama" && !config.model) {
    return { ok: false, message: t("testConnection.noOllamaModel", lang), code: "model-unavailable" };
  }
  if (providerId === "openai-compat" && !tested.baseUrl) {
    return { ok: false, message: t("testConnection.noBaseUrl", lang), code: "model-unavailable" };
  }

  const opts: ProviderRuntimeOptions = {
    // A service that is not the active one is tested without a model: the active model belongs to
    // another service. Ollama cannot be tested without one and keeps the configured model.
    model: isActive || providerId === "ollama" ? config.model : undefined,
    ollamaUrl: config.ollamaUrl,
    apiKey: resolveApiKey(tested, providerId),
    baseUrl: tested.baseUrl,
    lang,
  };

  // docs/PROTOCOL.md "settings.test": a
  // FREE probe, when the provider offers one — never the billed streamAnswer
  // call below, which is now only a fallback for a provider (necessarily an
  // external module — every built-in implements testConnection) that hasn't
  // been updated to offer a free check of its own.
  if (provider.testConnection) {
    const result = await provider.testConnection({ ...opts, timeoutMs: SETTINGS_TEST_TIMEOUT_MS });
    // A working key brings the service's models (and OpenRouter's account), active or not; ChatGPT
    // always says how its sign-in stands.
    const keyWorks = result.ok || result.code === "model-missing" || result.code === "quota-exceeded";
    // A key that answers has its service's models asked once (docs/PROTOCOL.md "Model check").
    const checking = providerId === "openai-compat" && (result.ok || result.code === "model-missing") && ensureModelCheck(opts, recheck);
    const [listed, account] = keyWorks
      ? await Promise.all([
          provider.listCatalog?.(opts).catch(() => undefined),
          providerId === "openai-compat" ? fetchOpenRouterAccount(opts) : providerId === "chatgpt" ? chatGptAccount() : undefined,
        ])
      : [undefined, providerId === "chatgpt" ? chatGptAccount() : undefined];
    const extra = {
      ...(listed ? { catalog: listed.models } : {}),
      ...hiddenOf(listed),
      ...checkedAtOf(listed),
      ...(checking ? { checking: true as const } : {}),
      ...(account ? { account } : {}),
    };
    if (result.ok) {
      return {
        ok: true,
        message: settingsTestSuccessMessage(providerId, lang),
        ...(result.creditUnchecked ? { creditUnchecked: true } : {}),
        ...extra,
      };
    }
    return {
      ok: false,
      code: result.code,
      message: result.message ?? settingsTestFailureMessageForCode(providerId, result.code, lang),
      ...extra,
    };
  }

  // Internal probe text, discarded (draining only, no chunk reaches the
  // client) — never shown to a human, so it stays English regardless of
  // `lang` (scaffolding, not a message — see messages.ts's own header).
  const built = buildPrompt({ kind: "chat", text: "Reply with exactly one word: ok." }, lang);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SETTINGS_TEST_TIMEOUT_MS);
  try {
    for await (const _event of provider.streamAnswer(built, {
      ...opts,
      signal: controller.signal,
      timeoutMs: SETTINGS_TEST_TIMEOUT_MS,
    })) {
      // Draining only — a minimal connectivity probe, no chunk reaches the
      // client (the extension only cares about ok/message, see PROTOCOL.md).
    }
    return { ok: true, message: settingsTestSuccessMessage(providerId, lang) };
  } catch (err) {
    return { ok: false, message: settingsTestFailureMessage(providerId, err, lang) };
  } finally {
    clearTimeout(timer);
  }
}
