// Provider facts for the way to a model (lib/access-block.js, the settings page) — DATA ONLY,
// no text meant for a human (every sentence lives in _locales/*/messages.json). Kept in this
// one file so verified facts (URLs, prices) can be swapped later without touching the code.
// `cost` follows each service's official pages; the URLs are not all checked.

// --- Local path: Ollama ------------------------------------------------------

/** Official page that always serves the latest version. */
export const OLLAMA = {
  downloadUrl: "https://ollama.com/download",
  cost: "free",
};

/** "Speed up Ollama": flash
 * attention + a q8_0 KV cache, about half the memory the page takes, little
 * quality loss. Two environment variables, set the way each OS's Ollama
 * reads them (https://docs.ollama.com/faq). */
export const OLLAMA_SPEEDUP = {
  faqUrl: "https://docs.ollama.com/faq",
  issueUrl: "https://github.com/CARL-Bouvet/coati/issues/new?template=bug_report.md",
  env: [
    ["OLLAMA_FLASH_ATTENTION", "1"],
    ["OLLAMA_KV_CACHE_TYPE", "q8_0"],
  ],
  linuxEditCommand: "sudo systemctl edit ollama.service",
  linuxRestartCommand: "sudo systemctl restart ollama",
};

/** Where the user finds a model himself (Coati recommends none). */
export const OLLAMA_LIBRARY_URL = "https://ollama.com/search";

// --- Local path: LM Studio ---------------------------------------------------

export const LM_STUDIO = {
  // Same address as the "LM Studio" preset in lib/model-provider-presets.js.
  baseUrl: "http://localhost:1234/v1",
};

// --- Online path ---------------------------------------------------------------
//
// `provider` / `baseUrl` are exactly what the block sends in `settings.set`
// (docs/PROTOCOL.md); no model: the user picks one from the service's list.
// `baseUrl` values match lib/model-provider-presets.js. `group`: "free"
// (OpenRouter's free models), "plan" (a subscription the user signs in with, no
// key), "paid" (Claude, OpenAI), "other". `freeTier`: a free key works (with
// limits), paid use beyond them. `prepaid`: credit bought first, no cap needed.
// `group`, `freeTier` and `prepaid` drive the spending-cap rule; `cost` is what the
// service row tells the client before he invests time: "free" | "limited" (free, with
// limits) | "paid" (credits) | "plan" (a subscription), the access_cost_<cost> keys; access_cost_detail_<id> says more.
// `planUrl` / `planLink`: where a chat subscription's API credit is claimed. `rowLabel`: the
// access block's row title when the name alone mixes up two services (a ChatGPT account is not
// an OpenAI API key); `name` stays the service's own name everywhere else.

export const ONLINE_PROVIDERS = [
  {
    id: "openrouter",
    cost: "limited",
    group: "free",
    name: "OpenRouter",
    provider: "openai-compat",
    baseUrl: "https://openrouter.ai/api/v1",
    keysUrl: "https://openrouter.ai/settings/keys",
    billingUrl: "https://openrouter.ai/settings/credits",
    oauth: "openrouter",
  },
  {
    // The user's ChatGPT plan through "Sign in with ChatGPT" (Plus or Pro; a free account is
    // refused at sign-in): no key, no address.
    id: "chatgpt",
    cost: "plan",
    group: "plan",
    provider: "chatgpt",
    name: "ChatGPT",
    rowLabel: "access_row_chatgpt",
    oauth: "chatgpt",
    billingUrl: "https://chatgpt.com/settings/usage",
    // Label of the billingUrl link: the plan's usage page, not a page to add credit.
    billingLink: "setup_chatgpt_manage_usage",
  },
  {
    id: "claude",
    cost: "paid",
    group: "paid",
    name: "Claude (Anthropic)",
    provider: "claude-api",
    keysUrl: "https://platform.claude.com/settings/keys",
    limitsUrl: "https://platform.claude.com/settings/limits",
    billingUrl: "https://platform.claude.com/settings/billing",
    planUrl: "https://claude.ai/settings/billing",
    planLink: "setup_online_plan_claude_link",
  },
  {
    id: "openai",
    cost: "paid",
    group: "paid",
    name: "OpenAI",
    rowLabel: "access_row_openai",
    provider: "openai-compat",
    baseUrl: "https://api.openai.com/v1",
    keysUrl: "https://platform.openai.com/api-keys",
    limitsUrl: "https://platform.openai.com/settings/organization/limits",
    billingUrl: "https://platform.openai.com/settings/organization/billing",
  },
  {
    id: "mistral",
    cost: "paid",
    group: "other",
    name: "Mistral",
    provider: "openai-compat",
    baseUrl: "https://api.mistral.ai/v1",
    keysUrl: "https://console.mistral.ai/api-keys",
    limitsUrl: "https://admin.mistral.ai/plateforme/limits",
    // No distinct billing page — the limits page is where Mistral's spend
    // cap/usage lives.
    billingUrl: "https://admin.mistral.ai/plateforme/limits",
  },
  {
    id: "google",
    cost: "limited",
    group: "other",
    name: "Google Gemini",
    provider: "openai-compat",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    keysUrl: "https://aistudio.google.com/apikey",
    limitsUrl: "https://aistudio.google.com/spend",
    billingUrl: "https://aistudio.google.com/billing",
    freeTier: true,
    planUrl: "https://developers.google.com/program",
    planLink: "setup_online_plan_google_link",
  },
  {
    id: "deepseek",
    cost: "paid",
    group: "other",
    name: "DeepSeek",
    provider: "openai-compat",
    baseUrl: "https://api.deepseek.com/v1",
    keysUrl: "https://platform.deepseek.com/api_keys",
    // Prepaid only: no monthly cap page, the balance is the cap — the
    // top-up page doubles as both limitsUrl and billingUrl.
    limitsUrl: "https://platform.deepseek.com/top_up",
    billingUrl: "https://platform.deepseek.com/top_up",
    prepaid: true,
  },
];

/** Tokens sent and received by that typical question. */
const COST_BASIS_TOKENS = { prompt: 3000, completion: 500 };

/** Price in USD of the typical question for a model's rates (`usdPerToken`, docs/PROTOCOL.md). */
export function usdPerQuestion(usdPerToken) {
  return usdPerToken.prompt * COST_BASIS_TOKENS.prompt + usdPerToken.completion * COST_BASIS_TOKENS.completion;
}

/**
 * Maps a broker provider id (docs/PROTOCOL.md, e.g. "claude-api",
 * "openai-compat") + its currently configured `baseUrl` (undefined for
 * claude-api, which has none) to the matching ONLINE_PROVIDERS entry's
 * {keysUrl, billingUrl, name}, built
 * for the panel's "model failure" recovery links (options.js's own
 * `keyInputFor` uses the same match: claude-api by `provider`, everything
 * else by `baseUrl`). Returns undefined when no ONLINE_PROVIDERS entry
 * matches (e.g. ollama, or an openai-compat address this file doesn't know,
 * such as a local LM Studio/Ollama server — neither has a billing page).
 *
 * @param {string} providerId
 * @param {string | undefined} baseUrl
 * @returns {{ keysUrl: string, billingUrl?: string, planUrl?: string, planLink?: string, name: string } | undefined}
 */
export function getProviderLinks(providerId, baseUrl) {
  const service = ONLINE_PROVIDERS.find((p) =>
    providerId === "openai-compat" ? p.baseUrl && p.baseUrl === baseUrl : p.provider === providerId,
  );
  if (!service) return undefined;
  const { keysUrl, billingUrl, billingLink, planUrl, planLink, name } = service;
  return { keysUrl, billingUrl, billingLink, planUrl, planLink, name };
}

/** The local program holds a key for this service and it is the active service. */
export function keyStoredFor(entry, current) {
  if (current?.provider !== entry.provider) return false;
  if (!entry.baseUrl) return Boolean(current.available?.find((p) => p.id === entry.provider)?.configured);
  return current.baseUrl === entry.baseUrl && Boolean(current.services?.some((svc) => svc.baseUrl === entry.baseUrl && svc.hasKey));
}
