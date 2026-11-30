// The provider facts shared with the extension (extension/lib/provider-data.js, read its header):
// addresses, key prefixes and how each service lists its models. The bundled copy is the
// fallback; useProviderData() swaps in a newer published copy once validateProviderData() accepts
// it. A published copy may change paths and texts, never point anywhere new: every address must
// keep an origin the bundled copy already has (loopback `http` aside, under `local`).

import { PROVIDER_DATA } from "../../extension/lib/provider-data.js";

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
  [field: string]: unknown;
}

export interface ProviderData {
  schema: 1;
  serial: number;
  services: ServiceData[];
  [field: string]: unknown;
}

const LANGS = ["en", "fr", "zh_CN"] as const;
const URL_FIELDS = ["baseUrl", "apiBase", "keysUrl", "limitsUrl", "billingUrl", "planUrl"] as const;
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
const DOTTED = /^[A-Za-z_]\w*(\.[A-Za-z_]\w*)*$/;
// The placeholder is followed by a path or a query, never by a character that could name another host.
const TEMPLATE = /^\{(baseUrl|origin)\}([/?].*)?$/;

const isObject = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === "string" && v.length > 0;

/** Every https origin a copy names, wherever it appears. */
function httpsOrigins(value: unknown, into = new Set<string>()): Set<string> {
  if (typeof value === "string" && value.startsWith("https://")) {
    try {
      into.add(new URL(value).origin);
    } catch {
      // not an address
    }
  } else if (Array.isArray(value)) value.forEach((v) => httpsOrigins(v, into));
  else if (isObject(value)) Object.values(value).forEach((v) => httpsOrigins(v, into));
  return into;
}

const ALLOWED_ORIGINS = httpsOrigins(PROVIDER_DATA);

/** Why `value` cannot be an address of a copy ("" when it can). */
function urlProblem(value: unknown, local: boolean): string {
  if (typeof value !== "string") return "is not a string";
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "does not parse";
  }
  if (url.protocol === "http:" && local && LOOPBACK.has(url.hostname)) return "";
  if (url.protocol !== "https:") return "is not https";
  return ALLOWED_ORIGINS.has(url.origin) ? "" : `names an unknown site (${url.origin})`;
}

/** Every string that looks like an address, wherever it sits, must pass urlProblem(). */
function checkAllUrls(value: unknown, path: string, local: boolean, errors: string[]): void {
  if (typeof value === "string") {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
      const problem = urlProblem(value, local);
      if (problem) errors.push(`${path} ${problem}`);
    }
  } else if (Array.isArray(value)) value.forEach((v, i) => checkAllUrls(v, `${path}[${i}]`, local, errors));
  else if (isObject(value)) for (const [k, v] of Object.entries(value)) checkAllUrls(v, `${path}.${k}`, local, errors);
}

function checkRule(rule: unknown, path: string, errors: string[]): void {
  if (!isObject(rule) || typeof rule.path !== "string" || !DOTTED.test(rule.path)) {
    errors.push(`${path} needs a dotted path`);
    return;
  }
  const hasOk = "has" in rule && isText(rule.has);
  const notOk = "not" in rule && (rule.not === null || ["string", "number", "boolean"].includes(typeof rule.not));
  if (hasOk === notOk) errors.push(`${path} needs exactly one of has (text) or not (a plain value)`);
}

function checkCatalog(catalog: unknown, path: string, errors: string[]): void {
  if (!isObject(catalog)) {
    errors.push(`${path} is not an object`);
    return;
  }
  const oneOf = (field: string, allowed: readonly string[], required: boolean) => {
    const v = catalog[field];
    if (v === undefined ? required : !allowed.includes(v as string)) errors.push(`${path}.${field} must be one of ${allowed.join(", ")}`);
  };
  if (typeof catalog.url !== "string" || !TEMPLATE.test(catalog.url)) errors.push(`${path}.url must start with {baseUrl} or {origin}`);
  oneOf("auth", ["bearer", "x-goog-api-key"], true);
  oneOf("list", ["data", "models"], true);
  oneOf("next", ["nextPageToken"], false);
  oneOf("id", ["id", "name"], true);
  oneOf("name", ["name", "displayName"], false);
  oneOf("maker", ["id-prefix"], false);
  if (catalog.stripPrefix !== undefined && !isText(catalog.stripPrefix)) errors.push(`${path}.stripPrefix is not text`);
  if (catalog.chat !== undefined) checkRule(catalog.chat, `${path}.chat`, errors);
  if (catalog.vision !== undefined) checkRule(catalog.vision, `${path}.vision`, errors);
  if (catalog.price !== undefined) {
    const p = catalog.price;
    if (!isObject(p) || ![p.prompt, p.completion].every((v) => typeof v === "string" && DOTTED.test(v))) {
      errors.push(`${path}.price needs dotted prompt and completion paths`);
    }
  }
}

function checkService(s: unknown, path: string, ids: Set<string>, errors: string[]): void {
  if (!isObject(s)) {
    errors.push(`${path} is not an object`);
    return;
  }
  if (!isText(s.id) || ids.has(s.id)) errors.push(`${path}.id is missing or repeated`);
  else ids.add(s.id);
  if (!isText(s.name)) errors.push(`${path}.name is missing`);
  if (!["free-limited", "paid"].includes(s.family as string)) errors.push(`${path}.family is not free-limited or paid`);
  if (!["credits", "plan", "prepaid"].includes(s.billing as string)) errors.push(`${path}.billing is not credits, plan or prepaid`);
  if (!["openai-compat", "claude-api", "chatgpt"].includes(s.provider as string)) errors.push(`${path}.provider is unknown`);
  if (s.provider === "openai-compat" && s.baseUrl === undefined) errors.push(`${path}.baseUrl is required for openai-compat`);
  if (s.provider !== "openai-compat" && s.baseUrl !== undefined) errors.push(`${path}.baseUrl is for openai-compat only`);
  if (s.provider === "claude-api" && s.apiBase === undefined) errors.push(`${path}.apiBase is required for claude-api`);
  for (const field of URL_FIELDS) {
    if (s[field] === undefined) continue;
    const problem = urlProblem(s[field], false);
    if (problem) errors.push(`${path}.${field} ${problem}`);
  }
  for (const field of ["keyPrefix", "rejectPrefix"]) {
    if (s[field] !== undefined && !isText(s[field])) errors.push(`${path}.${field} is not text`);
  }
  if (s.signIn !== undefined) {
    const signIn = s.signIn;
    if (!isObject(signIn) || !isText(signIn.kind) || urlProblem(signIn.urlPrefix, false)) errors.push(`${path}.signIn needs a kind and an allowed urlPrefix`);
  }
  if (s.catalog !== undefined) {
    if (s.provider !== "openai-compat") errors.push(`${path}.catalog is for openai-compat only`);
    checkCatalog(s.catalog, `${path}.catalog`, errors);
  }
  if (!isObject(s.text) || s.text.purpose === undefined) errors.push(`${path}.text.purpose is missing`);
  else {
    for (const [field, text] of Object.entries(s.text)) {
      for (const lang of LANGS) {
        if (!isObject(text) || !isText(text[lang])) errors.push(`${path}.text.${field}.${lang} is missing`);
      }
    }
  }
}

/** Accepts a copy of the provider data only when every rule above holds; else lists what fails. */
export function validateProviderData(value: unknown): { ok: true; data: ProviderData } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  if (!isObject(value)) return { ok: false, errors: ["not an object"] };
  if (value.schema !== 1) errors.push("schema is not 1");
  if (!Number.isInteger(value.serial) || (value.serial as number) < 0) errors.push("serial is not a non-negative integer");
  const cost = value.costBasis;
  if (!isObject(cost) || !["prompt", "completion", "questions"].every((k) => typeof cost[k] === "number" && (cost[k] as number) > 0)) {
    errors.push("costBasis needs positive prompt, completion and questions");
  }
  const local = value.local;
  if (!isObject(local) || !isObject(local.ollama) || !isObject(local.lmStudio)) errors.push("local needs ollama and lmStudio");
  else {
    for (const [k, v] of Object.entries(local.ollama)) if (urlProblem(v, true)) errors.push(`local.ollama.${k} ${urlProblem(v, true)}`);
    if (urlProblem(local.lmStudio.baseUrl, true)) errors.push(`local.lmStudio.baseUrl ${urlProblem(local.lmStudio.baseUrl, true)}`);
  }
  if (!Array.isArray(value.services) || value.services.length === 0) errors.push("services is not a list");
  else {
    const ids = new Set<string>();
    value.services.forEach((s, i) => checkService(s, `services[${i}]`, ids, errors));
  }
  for (const [k, v] of Object.entries(value)) checkAllUrls(v, k, k === "local", errors);
  return errors.length ? { ok: false, errors: [...new Set(errors)] } : { ok: true, data: value as unknown as ProviderData };
}

let current = PROVIDER_DATA as unknown as ProviderData;

/** The copy in use: the bundled one until useProviderData() swaps in a newer one. */
export function providerData(): ProviderData {
  return current;
}

/** Puts a copy validateProviderData() accepted in use. */
export function useProviderData(validated: ProviderData): void {
  current = validated;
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
