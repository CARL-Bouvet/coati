// The provider facts shared with the extension (extension/lib/provider-data.js, read its header):
// addresses, key prefixes and how each service lists its models.

import { PROVIDER_DATA } from "../../extension/lib/provider-data.js";
import { PROVIDER_PRICES } from "../../extension/lib/provider-prices.js";

/** A rule on one value of a raw catalog entry (`path` dotted): `has` passes unless the value is a list
 * without it; `not` passes unless the value equals it. Anything the service does not declare passes. */
export type CatalogRule = { path: string; has: string } | { path: string; not: string | number | boolean | null };

/** How a service lists its models (docs/PROTOCOL.md "settings"). */
export interface CatalogSpec {
  url: string;
  auth: "bearer" | "x-goog-api-key";
  list: "data" | "models";
  next?: "nextPageToken";
  id: "id" | "name";
  stripPrefix?: string;
  name?: "name" | "displayName";
  chat?: CatalogRule;
  price?: { prompt: string; completion: string };
  maker?: "id-prefix";
  vision?: CatalogRule;
}

export interface ServiceData {
  id: string;
  name: string;
  family: "free-limited" | "paid";
  billing: "credits" | "plan" | "prepaid";
  provider: "openai-compat" | "claude-api" | "chatgpt";
  baseUrl?: string;
  apiBase?: string;
  keyPrefix?: string;
  rejectPrefix?: string;
  catalog?: CatalogSpec;
  notChatId?: string;
  [field: string]: unknown;
}

export interface ProviderData {
  services: ServiceData[];
  [field: string]: unknown;
}

const current = PROVIDER_DATA as unknown as ProviderData;

/** The bundled provider data. */
export function providerData(): ProviderData {
  return current;
}

/** The service a provider id + its `baseUrl` belong to: openai-compat by the address's origin, the
 * others by provider. Undefined for an address no service has (a local server). */
export function serviceFor(provider: string, baseUrl?: string): ServiceData | undefined {
  if (provider !== "openai-compat") return current.services.find((s) => s.provider === provider);
  let origin: string;
  try {
    origin = new URL(baseUrl ?? "").origin;
  } catch {
    return undefined;
  }
  return current.services.find((s) => s.provider === "openai-compat" && s.baseUrl && new URL(s.baseUrl).origin === origin);
}

const BUNDLED_PRICES = PROVIDER_PRICES.services as Record<string, { prices: Record<string, [number, number]>; notChat?: string[] }>;

/** The bundled price of a model whose service publishes none (USD per token, `price` "free" when both
 * are 0), or undefined when the data does not know the model. */
export function bundledPrice(serviceId: string | undefined, modelId: string): { usdPerToken: { prompt: number; completion: number }; price: "free" | "paid" } | undefined {
  const prices = serviceId && Object.hasOwn(BUNDLED_PRICES, serviceId) ? BUNDLED_PRICES[serviceId]!.prices : undefined;
  const rates = prices && Object.hasOwn(prices, modelId) ? prices[modelId] : undefined;
  if (!rates) return undefined;
  const [prompt, completion] = rates.map((perMTok) => perMTok / 1e6);
  return { usdPerToken: { prompt, completion }, price: prompt === 0 && completion === 0 ? "free" : "paid" };
}

const NOT_CHAT_IDS = new Map(current.services.flatMap((s) => (s.notChatId ? [[s.id, new RegExp(s.notChatId, "i")] as const] : [])));

/** True when the model is one the service offers but that cannot chat: the bundled data lists it, or its
 * id says so (the service's `notChatId`). */
export function bundledNotChat(serviceId: string | undefined, modelId: string): boolean {
  if (!serviceId) return false;
  return Boolean(BUNDLED_PRICES[serviceId]?.notChat?.includes(modelId) || NOT_CHAT_IDS.get(serviceId)?.test(modelId));
}
