// The provider facts (lib/provider-data.js) for the rest of the extension: the only module that
// reads them. No i18n import: lib/model-list.js stays testable under bun.

import { PROVIDER_DATA } from "./provider-data.js";
import { normalizeLang } from "./ui-lang.js";

/** Online services, in display order. */
export const ONLINE_PROVIDERS = PROVIDER_DATA.services;
/** Ollama's pages and its OpenAI-compatible address. */
export const OLLAMA = PROVIDER_DATA.local.ollama;
export const LM_STUDIO = PROVIDER_DATA.local.lmStudio;

/** "Speed up Ollama": flash attention + a q8_0 KV cache, about half the memory the page takes,
 * little quality loss. Two environment variables, set the way each OS's Ollama reads them
 * (OLLAMA.faqUrl). */
export const OLLAMA_SPEEDUP = {
  issueUrl: "https://github.com/CARL-Bouvet/coati/issues/new?template=bug_report.md",
  env: [
    ["OLLAMA_FLASH_ATTENTION", "1"],
    ["OLLAMA_KV_CACHE_TYPE", "q8_0"],
  ],
  linuxEditCommand: "sudo systemctl edit ollama.service",
  linuxRestartCommand: "sudo systemctl restart ollama",
};

/** A service's sentence (`text[field]`) in the page's language, else in English; null when it has none. */
export function serviceText(entry, field) {
  const text = entry?.text?.[field];
  return text ? (text[normalizeLang(globalThis.document?.documentElement.lang)] ?? text.en) : null;
}

/** The services by family, each in display order. */
export function servicesByFamily() {
  return { "free-limited": ONLINE_PROVIDERS.filter((s) => s.family === "free-limited"), paid: ONLINE_PROVIDERS.filter((s) => s.family === "paid") };
}

/** Price in USD of the typical question for a model's rates (`usdPerToken`, docs/PROTOCOL.md). */
export function usdPerQuestion(usdPerToken) {
  return usdPerToken.prompt * PROVIDER_DATA.costBasis.prompt + usdPerToken.completion * PROVIDER_DATA.costBasis.completion;
}

/** Price in USD of `costBasis.questions` typical questions; null when a rate is missing, not a
 * number or negative: an unknown price, never a free one. */
export function pricePer100(usdPerToken) {
  const usable = (rate) => Number.isFinite(rate) && rate >= 0;
  return usable(usdPerToken?.prompt) && usable(usdPerToken?.completion) ? usdPerQuestion(usdPerToken) * PROVIDER_DATA.costBasis.questions : null;
}

/** How many typical questions pricePer100() prices. */
export function pricedQuestions() {
  return PROVIDER_DATA.costBasis.questions;
}

/** Above this price for pricedQuestions() questions, a model is listed folded. */
export function expensivePer100() {
  return PROVIDER_DATA.expensivePer100Usd;
}

/** The service a broker provider id + its configured `baseUrl` belong to: claude-api and chatgpt by
 * provider, openai-compat by address. Undefined for an address no service has (a local server). */
export function serviceFor(providerId, baseUrl) {
  return ONLINE_PROVIDERS.find((p) => (providerId === "openai-compat" ? p.baseUrl && p.baseUrl === baseUrl : p.provider === providerId));
}

/**
 * That service's pages and their labels, for the recovery links.
 * @returns {{ keysUrl?: string, billingUrl?: string, billingLink: string | null, planUrl?: string, planLink: string | null, name: string } | undefined}
 */
export function getProviderLinks(providerId, baseUrl) {
  const service = serviceFor(providerId, baseUrl);
  if (!service) return undefined;
  const { keysUrl, billingUrl, planUrl, name } = service;
  return { keysUrl, billingUrl, billingLink: serviceText(service, "billingLink"), planUrl, planLink: serviceText(service, "planLink"), name };
}

/** The local program holds a key for this service and it is the active service. */
export function keyStoredFor(entry, current) {
  if (current?.provider !== entry.provider) return false;
  if (!entry.baseUrl) return Boolean(current.available?.find((p) => p.id === entry.provider)?.configured);
  return current.baseUrl === entry.baseUrl && Boolean(current.services?.some((svc) => svc.baseUrl === entry.baseUrl && svc.hasKey));
}
