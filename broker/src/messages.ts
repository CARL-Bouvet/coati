// Central table of every broker-generated, human-readable sentence — one
// entry per stable code, three languages. (docs/PROTOCOL.md
// de la connexion"): the product ships in en (default), fr, zh_CN, following
// the browser UI language the client reports in its `hello`. Callers never
// hand-write a French (or English) sentence inline any more — they look up a
// stable CODE for the given connection's language via t(). The code stays
// stable even when wording changes; nothing outside this file should
// string-match a message's TEXT (tests included — match on `code`/regex
// against the code's own known wording only for the language under test).
//
// This table does NOT cover:
//  - `model-unavailable` / `internal` ErrorMessage.message — that stays raw
//    English technical detail forever, by contract (docs/PROTOCOL.md
//    "Journalisation": "Contrat error.message pour model-unavailable et
//    internal" — the panel picks its own label from `code` alone, never from
//    `message`);
//  - `provider.status-result.reason` and `settings`'s `available[].` — no,
//    wait: `provider.status-result.reason` is a stable, English, non-displayed
//    code by contract (never translated); but `settings`'s
//    `available[].reason` (Availability.reason, providers/types.ts) IS
//    user-visible (extension/options.js shows it verbatim after "Detail:")
//    and IS covered here, via the `availability.*` codes below;
//  - the model's own reply language (see model.ts's buildSystemPrompt/
//    buildPrompt "reply language" instruction, and the per-pageKind summary
//    labels) — prompt-construction concerns, kept local to model.ts since
//    they shape a prompt rather than a wire-protocol sentence.

export type Lang = "en" | "fr" | "zh_CN";
export const DEFAULT_LANG: Lang = "en";
export const SUPPORTED_LANGS: readonly Lang[] = ["en", "fr", "zh_CN"];

/**
 * Normalises a BCP 47 UI-language tag — what the client sends in `hello.lang`,
 * straight from `chrome.i18n.getUILanguage()` (e.g. "fr", "en-US", "zh-CN") —
 * to one of Coati's three shipped languages. docs/PROTOCOL.md
 * connexion": fr* -> fr; zh* -> zh_CN EXCEPT the Traditional-leaning subtags
 * (Hant/TW/HK/MO), which fall through to the "everything else" case below,
 * same as any other unrecognised tag; missing/empty/anything else -> en.
 * Never throws on a malformed tag — worst case, en.
 */
export function normalizeLang(raw: string | null | undefined): Lang {
  if (typeof raw !== "string") return DEFAULT_LANG;
  const lower = raw.trim().toLowerCase();
  if (lower.length === 0) return DEFAULT_LANG;
  if (lower.startsWith("fr")) return "fr";
  if (lower.startsWith("zh")) {
    if (/-(hant|tw|hk|mo)(-|$)/.test(lower)) return DEFAULT_LANG;
    return "zh_CN";
  }
  return DEFAULT_LANG;
}

type Catalog = Record<string, Record<Lang, string>>;

// zh_CN is a verbatim copy of the English wording for every key below except
// where a comment says otherwise — machine-placeholder, pending a translator
// pass (see docs/README.md's existing "traduction automatique" disclosure
// convention for the extension; the broker side needs the same treatment).
// KEYS STILL NEEDING A REAL zh_CN TRANSLATION: every key in this file.
const MESSAGES: Catalog = {
  // --- auth-required (docs/PROTOCOL.md: shown
  // verbatim to a human, unlike model-unavailable/internal) ---------------
  "auth.apiKeyRejected": {
    en: "API key rejected — check it in settings.",
    fr: "Clé API refusée — vérifiez-la dans les réglages.",
    zh_CN: "API 密钥被拒绝 — 请在设置中检查。",
  },

  "auth.apiKeyFormat": {
    en: "This does not look like an API key for this service: check that you pasted the key itself.",
    fr: "Ce texte ne ressemble pas à une clé API de ce service : vérifiez que vous avez collé la clé elle-même.",
    zh_CN: "这看起来不是该服务的 API 密钥:请确认粘贴的是密钥本身。",
  },

  // --- OAuth sign-in return page (docs/PROTOCOL.md "OAuth sign-in") ---------
  "oauth.connected": {
    en: "Coati is connected. You can close this tab.",
    fr: "Coati est connecté. Vous pouvez fermer cet onglet.",
    zh_CN: "Coati 已连接。您可以关闭此标签页。",
  },
  "oauth.chatgpt-denied": {
    en: "ChatGPT sign-in was cancelled. Close this tab; you can try again from Coati.",
    fr: "La connexion à ChatGPT a été annulée. Fermez cet onglet ; vous pouvez réessayer depuis Coati.",
    zh_CN: "ChatGPT 登录已取消。请关闭此标签页；您可以在 Coati 中重试。",
  },
  "oauth.chatgpt-no-plan": {
    en: "You are signed in to ChatGPT, but plan usage was not allowed for Coati. Close this tab and allow it from Coati.",
    fr: "Vous êtes connecté à ChatGPT, mais l'utilisation de votre forfait n'a pas été autorisée pour Coati. Fermez cet onglet et autorisez-la depuis Coati.",
    zh_CN: "您已登录 ChatGPT，但未允许 Coati 使用您的套餐。请关闭此标签页，并在 Coati 中允许。",
  },
  "oauth.failed": {
    en: "The connection did not complete. Close this tab and try again from Coati.",
    fr: "La connexion n'a pas abouti. Fermez cet onglet et réessayez depuis Coati.",
    zh_CN: "连接未完成。请关闭此标签页，然后在 Coati 中重试。",
  },

  // --- quota-exceeded / rate-limited (docs/PROTOCOL.md) — same contract as
  // auth.apiKeyRejected above: shown verbatim to a human, never
  // model-unavailable/internal's raw English technical detail. -------------
  "provider.quotaExceeded": {
    en: "This model needs credits. Add credits on the service's website, then try again.",
    fr: "Ce modèle demande des crédits. Ajoutez-en sur le site du service, puis réessayez.",
    zh_CN: "此模型需要额度。请在该服务的网站充值后重试。",
  },
  "provider.rateLimited": {
    en: "The provider is receiving too many requests right now. Wait a moment and try again.",
    fr: "Le fournisseur reçoit trop de requêtes en ce moment. Patientez un instant puis réessayez.",
    zh_CN: "该提供商当前请求过多。请稍等片刻后重试。",
  },

  // --- model-missing / provider-overloaded ("model failure path") — same contract as
  // provider.quotaExceeded above: shown verbatim to a human. -------------
  "provider.modelMissing": {
    en: "This model isn't available on your account — pick another one in settings.",
    fr: "Ce modèle n'est pas disponible sur votre compte — choisissez-en un autre dans les réglages.",
    zh_CN: "该模型在您的账户上不可用 — 请在设置中选择另一个模型。",
  },
  "provider.overloaded": {
    en: "The provider is overloaded right now. Try again shortly.",
    fr: "Le fournisseur est surchargé en ce moment. Réessayez dans un instant.",
    zh_CN: "该提供商当前负载过高。请稍后重试。",
  },
  // --- ChatGPT plan sign-in: same contract, shown verbatim to a human. -------
  "auth.chatgpt.notSignedIn": {
    en: "Sign in with ChatGPT in Coati settings.",
    fr: "Connectez-vous avec ChatGPT dans les réglages de Coati.",
    zh_CN: "请在 Coati 设置中使用 ChatGPT 登录。",
  },
  "auth.chatgpt.planUsageOff": {
    en: "Allow Coati to use your ChatGPT plan",
    fr: "Autorisez Coati à utiliser votre forfait ChatGPT",
    zh_CN: "允许 Coati 使用您的 ChatGPT 套餐",
  },
  "auth.chatgpt.notEligible": {
    en: "This ChatGPT account cannot be used in Coati",
    fr: "Ce compte ChatGPT ne peut pas être utilisé dans Coati",
    zh_CN: "此 ChatGPT 账户无法在 Coati 中使用",
  },
  "auth.chatgpt.signedOut": {
    en: "Reconnect with ChatGPT",
    fr: "Reconnectez-vous avec ChatGPT",
    zh_CN: "请重新连接 ChatGPT",
  },
  "auth.chatgpt.expired": {
    en: "Your ChatGPT session has expired. Reconnect with ChatGPT.",
    fr: "Votre session ChatGPT a expiré. Reconnectez-vous avec ChatGPT.",
    zh_CN: "您的 ChatGPT 会话已过期。请重新连接 ChatGPT。",
  },
  "provider.chatgpt.usageLimit": {
    en: "You have reached the usage limit of your ChatGPT plan. Check your usage on chatgpt.com, then try again.",
    fr: "Vous avez atteint la limite d'utilisation de votre forfait ChatGPT. Consultez votre utilisation sur chatgpt.com, puis réessayez.",
    zh_CN: "您已达到 ChatGPT 套餐的使用上限。请在 chatgpt.com 查看用量，然后重试。",
  },
  "availability.chatgpt.notSignedIn": {
    en: "not signed in with ChatGPT",
    fr: "non connecté avec ChatGPT",
    zh_CN: "未使用 ChatGPT 登录",
  },

  // --- settings.test-result (docs/PROTOCOL.md) -----------
  "settingsTest.success.claude-api": {
    en: "Connection to the Anthropic API succeeded.",
    fr: "Connexion à l'API Anthropic réussie.",
    zh_CN: "连接到 Anthropic API 成功。",
  },
  "settingsTest.success.ollama": {
    en: "Connection to Ollama succeeded.",
    fr: "Connexion à Ollama réussie.",
    zh_CN: "连接到 Ollama 成功。",
  },
  "settingsTest.success.openai-compat": {
    en: "Connection to the server succeeded.",
    fr: "Connexion au serveur réussie.",
    zh_CN: "连接到服务器成功。",
  },
  "settingsTest.success.default": {
    en: "Connection succeeded.",
    fr: "Connexion réussie.",
    zh_CN: "连接成功。",
  },
  "settingsTest.timeout": {
    en: "The check timed out — try again.",
    fr: "La vérification a dépassé le délai imparti — réessayez.",
    zh_CN: "检查超时 — 请重试。",
  },
  "settingsTest.failure.claude-api": {
    en: "Could not reach the Anthropic API — check your key or your network connection.",
    fr: "Impossible de joindre l'API Anthropic — vérifiez la clé ou votre connexion réseau.",
    zh_CN: "无法连接到 Anthropic API — 请检查密钥或网络连接。",
  },
  "settingsTest.failure.ollama": {
    en: "Ollama isn't responding — check that it's running on this machine.",
    fr: "Ollama ne répond pas — vérifiez qu'il est bien lancé sur cette machine.",
    zh_CN: "Ollama 无响应 — 请确认其在本机上运行。",
  },
  "settingsTest.failure.openai-compat": {
    en: "Could not reach the server — check the address and your network connection.",
    fr: "Impossible de joindre le serveur — vérifiez l'adresse et votre connexion réseau.",
    zh_CN: "无法连接到服务器 — 请检查地址和网络连接。",
  },
  "settingsTest.failure.default": {
    en: "Could not reach this provider.",
    fr: "Impossible de joindre ce fournisseur.",
    zh_CN: "无法连接到此提供商。",
  },
  // --- settings.test-result's `code: "model-missing"` (docs/PROTOCOL.md) — ollama only: the daemon
  // answered but the configured model isn't installed, distinct from "ollama isn't
  // responding" (settingsTest.failure.ollama above). ---------------------
  "settingsTest.failure.ollama.modelMissing": {
    en: "This model isn't installed in Ollama — pull it or pick another in settings.",
    fr: "Ce modèle n'est pas installé dans Ollama — téléchargez-le ou choisissez-en un autre dans les réglages.",
    zh_CN: "该模型未在 Ollama 中安装 — 请拉取该模型或在设置中选择其他模型。",
  },

  // --- testProviderConnection's own pre-flight checks (settings.test,
  // before any network call is even attempted) ----------------------------
  "testConnection.unknownProvider": {
    en: "Unknown provider.",
    fr: "Fournisseur inconnu.",
    zh_CN: "未知提供商。",
  },
  "testConnection.noApiKey": {
    en: "No API key configured — add one in settings.",
    fr: "Aucune clé API configurée — ajoutez-la dans les réglages.",
    zh_CN: "未配置 API 密钥 — 请在设置中添加。",
  },
  "testConnection.noOllamaModel": {
    en: "No Ollama model configured — pick one in settings.",
    fr: "Aucun modèle Ollama configuré — choisissez-en un dans les réglages.",
    zh_CN: "未配置 Ollama 模型 — 请在设置中选择。",
  },
  "testConnection.noBaseUrl": {
    en: "No server address configured — add one in settings.",
    fr: "Aucune adresse de serveur configurée — ajoutez-en une dans les réglages.",
    zh_CN: "未配置服务器地址 — 请在设置中添加。",
  },
  "testConnection.noModel": {
    en: "No model configured — pick one in settings.",
    fr: "Aucun modèle configuré — choisissez-en un dans les réglages.",
    zh_CN: "未配置模型 — 请在设置中选择。",
  },
  // Appended to a successful testConnection's message when the free probe cannot see the account's
  // credit balance — every built-in provider's check. Rendered by the options page
  // as its own line, never folded into the success sentence above.
  "testConnection.creditUnchecked": {
    en: "This check cannot see your remaining credit.",
    fr: "Cette vérification ne permet pas de voir votre crédit restant.",
    zh_CN: "此检查无法查看您剩余的额度。",
  },

  // --- Availability.reason (settings's available[].reason — shown verbatim
  // by extension/options.js after "Detail: ") ----------------------------
  "availability.claudeApi.noKey": {
    en: "no Anthropic API key configured",
    fr: "aucune clé API Anthropic configurée",
    zh_CN: "未配置 Anthropic API 密钥",
  },
  "availability.ollama.unreachable": {
    en: "Ollama unreachable at {url}",
    fr: "Ollama injoignable sur {url}",
    zh_CN: "Ollama 在 {url} 不可访问",
  },
  "availability.ollama.modelNotFound": {
    en: 'model "{model}" not found in Ollama (ollama pull {model})',
    fr: 'modèle « {model} » introuvable dans Ollama (ollama pull {model})',
    zh_CN: '在 Ollama 中未找到模型 "{model}"（ollama pull {model}）',
  },
  "availability.openaiCompat.noBaseUrl": {
    en: "no base URL configured",
    fr: "aucune adresse de serveur configurée",
    zh_CN: "未配置服务器地址",
  },
  "availability.openaiCompat.invalidBaseUrl": {
    en: "base URL must be https://, or http:// restricted to loopback",
    fr: "l'adresse doit être en https://, ou en http:// restreinte à la boucle locale",
    zh_CN: "地址必须为 https://，或 http:// 且仅限回环地址",
  },
  "availability.openaiCompat.cannotReach": {
    en: "cannot reach {url}: {detail}",
    fr: "impossible de joindre {url} : {detail}",
    zh_CN: "无法连接到 {url}：{detail}",
  },
};

export type MessageCode = keyof typeof MESSAGES;

/** Every registered code — used by the parity test ("every code has
 * fr/en/zh_CN") and by anything that wants to iterate the
 * whole catalog. */
export function messageCodes(): MessageCode[] {
  return Object.keys(MESSAGES) as MessageCode[];
}

/** Looks up `code` for `lang`, falling back to DEFAULT_LANG if somehow the
 * requested language is missing an entry (never happens for a code in this
 * file — TypeScript's Record<Lang, string> already guarantees every language
 * has one — but keeps this function total for a future catalog that might
 * not). `params` are substituted as `{name}` — every param must be provided,
 * a leftover `{name}` in the output signals a caller bug, not a runtime
 * failure (never throws). */
export function t(code: MessageCode, lang: Lang, params?: Record<string, string>): string {
  const entry = MESSAGES[code];
  let text = entry[lang] ?? entry[DEFAULT_LANG];
  if (params) {
    for (const [key, value] of Object.entries(params)) {
      text = text.split(`{${key}}`).join(value);
    }
  }
  return text;
}
