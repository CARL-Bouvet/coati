// What Coati knows about the ways to a model: addresses, how each service bills, and the
// sentences that describe it. Data only (strings, numbers, booleans, null, arrays, plain
// objects), so a copy can travel as JSON: the local program may later hand the extension a
// signed, newer copy (`serial` counts up), and this bundled one is the fallback. Read only
// through lib/setup-data.js.
//
// schema       version of this layout.
// serial       0 for the bundled copy; each published copy counts up.
// costBasis    tokens of a typical question (prompt, completion); prices show per `questions`.
// local        loopback addresses and pages of the local runtimes (Ollama, LM Studio).
// services[]   in display order:
//   id, name
//   family       "free-limited" (a free key works, within limits) | "paid"
//   billing      "credits" (spend with a cap to set) | "plan" (a subscription, signed in) |
//                "prepaid" (credit bought first, the balance is the cap)
//   provider     broker provider id sent in settings.set ("openai-compat" | "claude-api" | "chatgpt")
//   baseUrl      openai-compat address (absent: the provider has a single address)
//   apiBase      claude-api: the address the local program calls (not a baseUrl: the extension
//                matches openai-compat services by baseUrl)
//   keysUrl, limitsUrl, billingUrl, planUrl   the service's own pages (each optional)
//   keyPrefix    an API key of this service starts with it (optional)
//   rejectPrefix a token starting with it is not an API key (optional)
//   signIn       { kind, urlPrefix }: one-click sign-in; the program's sign-in address must
//                start with urlPrefix (optional)
//   text         { field: { en, fr, zh_CN } }: purpose, cost, tag (the cost label), rowLabel
//                (row title when the name alone is ambiguous), note, planLink (label of
//                planUrl), billingLink (label of billingUrl); all optional but purpose.
//   catalog      openai-compat, optional: how the local program reads the model list (absent:
//                GET {baseUrl}/models, bearer key, data[].id / name / created, a
//                leading "models/" cut from the id):
//                url (starts with {baseUrl} or {origin}), auth ("bearer" | "x-goog-api-key"),
//                list (body field holding the entries), next (body field holding the next page's
//                token, sent back as `pageToken`), id / name (entry fields), stripPrefix (cut from
//                the id), chat (rule: the entry can chat), price ({ prompt, completion }: paths to
//                the USD-per-token rates), maker ("id-prefix": the `author/` part of the id),
//                vision (rule: the model reads images). A rule is { path, has } (passes unless
//                the value is a list without `has`) or { path, not } (passes unless the value
//                equals `not`); paths are dotted ("architecture.output_modalities").
//   Reserved, not read yet: `models` (facts per model).
//
// A published copy may change paths and texts but never name a new site: every address keeps an
// origin this bundled copy already has (broker/src/provider-data.ts checks it).

export const PROVIDER_DATA = {
  schema: 1,
  serial: 0,
  costBasis: { prompt: 3000, completion: 500, questions: 100 },
  local: {
    ollama: {
      downloadUrl: "https://ollama.com/download",
      libraryUrl: "https://ollama.com/search",
      faqUrl: "https://docs.ollama.com/faq",
      compatBaseUrl: "http://localhost:11434/v1",
    },
    lmStudio: { baseUrl: "http://localhost:1234/v1" },
  },
  services: [
    {
      id: "google",
      name: "Google Gemini",
      family: "free-limited",
      billing: "credits",
      provider: "openai-compat",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
      keysUrl: "https://aistudio.google.com/apikey",
      limitsUrl: "https://aistudio.google.com/spend",
      billingUrl: "https://aistudio.google.com/billing",
      planUrl: "https://developers.google.com/program",
      catalog: {
        // Its OpenAI-compatible /models declares no capability; the native list does.
        url: "{origin}/v1beta/models?pageSize=1000",
        auth: "x-goog-api-key",
        list: "models",
        next: "nextPageToken",
        id: "name",
        stripPrefix: "models/",
        name: "displayName",
        chat: { path: "supportedGenerationMethods", has: "generateContent" },
      },
      text: {
        purpose: {
          en: "The models of Google, Gemini.",
          fr: "Les modèles de Google, Gemini.",
          zh_CN: "Google 的模型，Gemini。",
        },
        cost: {
          en: "Free key, no card, with rate limits. In the European Economic Area, Switzerland and the UK, Google does not use free-tier questions to improve its models. Elsewhere it may, and people may read them.",
          fr: "Clé gratuite, sans carte, avec des limites de débit. Dans l'Espace économique européen, en Suisse et au Royaume-Uni, Google n'utilise pas les questions de l'offre gratuite pour améliorer ses modèles. Ailleurs, il peut les utiliser et les faire lire par des personnes.",
          zh_CN: "免费密钥，无需银行卡，但有速率限制。在欧洲经济区、瑞士和英国，Google 不会用免费方案中的提问改进其模型。在其他地区，Google 可能会使用这些提问，并可能由人工阅读。",
        },
        planLink: {
          en: "Google Developer Program",
          fr: "Google Developer Program",
          zh_CN: "Google Developer Program",
        },
      },
    },
    {
      id: "openrouter",
      name: "OpenRouter",
      family: "free-limited",
      billing: "credits",
      provider: "openai-compat",
      baseUrl: "https://openrouter.ai/api/v1",
      keysUrl: "https://openrouter.ai/settings/keys",
      billingUrl: "https://openrouter.ai/settings/credits",
      keyPrefix: "sk-or-",
      signIn: { kind: "openrouter", urlPrefix: "https://openrouter.ai/auth?" },
      catalog: {
        url: "{baseUrl}/models",
        auth: "bearer",
        list: "data",
        id: "id",
        name: "name",
        chat: { path: "architecture.output_modalities", has: "text" },
        price: { prompt: "pricing.prompt", completion: "pricing.completion" },
        maker: "id-prefix",
        vision: { path: "architecture.input_modalities", has: "image" },
      },
      text: {
        purpose: {
          en: "Many models from several companies behind one key, some free. Free models may keep your texts.",
          fr: "De nombreux modèles de plusieurs entreprises avec une seule clé, dont certains gratuits. Les modèles gratuits peuvent conserver vos textes.",
          zh_CN: "一个密钥即可使用多家公司的众多模型，部分免费。免费模型可能会保留您的文本。",
        },
        cost: {
          en: "Free with the models marked free (50 questions a day without credit); the others need credits.",
          fr: "Gratuit avec les modèles marqués gratuits (50 questions par jour sans crédit) ; les autres demandent des crédits.",
          zh_CN: "标为免费的模型可免费使用（无额度时每天 50 次提问）；其他模型需要额度。",
        },
      },
    },
    {
      id: "chatgpt",
      name: "ChatGPT",
      family: "paid",
      billing: "plan",
      provider: "chatgpt",
      billingUrl: "https://chatgpt.com/settings/usage",
      signIn: { kind: "chatgpt", urlPrefix: "https://auth.openai.com/api/accounts/authorize?" },
      text: {
        purpose: {
          en: "Sign in with your ChatGPT Plus or Pro account, no key.",
          fr: "Connexion avec votre compte ChatGPT Plus ou Pro, sans clé.",
          zh_CN: "使用您的 ChatGPT Plus 或 Pro 账户登录，无需密钥。",
        },
        cost: {
          en: "A free ChatGPT account is not enough.",
          fr: "Un compte ChatGPT gratuit ne suffit pas.",
          zh_CN: "免费的 ChatGPT 账户不够用。",
        },
        tag: {
          en: "Paid: Plus or Pro plan",
          fr: "Payant : forfait Plus ou Pro",
          zh_CN: "付费：Plus 或 Pro 订阅",
        },
        rowLabel: { en: "ChatGPT account", fr: "Compte ChatGPT", zh_CN: "ChatGPT 账户" },
        billingLink: { en: "Manage usage", fr: "Gérer l'utilisation", zh_CN: "管理用量" },
      },
    },
    {
      id: "claude",
      name: "Claude (Anthropic)",
      family: "paid",
      billing: "credits",
      provider: "claude-api",
      apiBase: "https://api.anthropic.com",
      keysUrl: "https://platform.claude.com/settings/keys",
      limitsUrl: "https://platform.claude.com/settings/limits",
      billingUrl: "https://platform.claude.com/settings/billing",
      planUrl: "https://claude.ai/settings/billing",
      keyPrefix: "sk-ant-",
      rejectPrefix: "sk-ant-oat",
      text: {
        purpose: {
          en: "Anthropic's own models, Claude.",
          fr: "Les modèles d'Anthropic, Claude.",
          zh_CN: "Anthropic 自家的模型 Claude。",
        },
        note: {
          en: "A Claude Pro or Max subscription cannot be used in Coati. Anthropic reserves it for its own apps; Coati needs an API key, which is separate from the subscription.",
          fr: "Un abonnement Claude Pro ou Max ne peut pas être utilisé dans Coati. Anthropic le réserve à ses propres applications ; Coati a besoin d'une clé API, distincte de l'abonnement.",
          zh_CN: "Claude Pro 或 Max 订阅无法在 Coati 中使用。Anthropic 仅允许在自家应用中使用它；Coati 需要 API 密钥，它与订阅相互独立。",
        },
        planLink: {
          en: "Claim your plan's API credit",
          fr: "Récupérer le crédit API de l'abonnement",
          zh_CN: "领取订阅的 API 额度",
        },
      },
    },
    {
      id: "deepseek",
      name: "DeepSeek",
      family: "paid",
      billing: "prepaid",
      provider: "openai-compat",
      baseUrl: "https://api.deepseek.com/v1",
      keysUrl: "https://platform.deepseek.com/api_keys",
      limitsUrl: "https://platform.deepseek.com/top_up",
      billingUrl: "https://platform.deepseek.com/top_up",
      text: {
        purpose: {
          en: "The models of DeepSeek, a Chinese company.",
          fr: "Les modèles de DeepSeek, une entreprise chinoise.",
          zh_CN: "中国公司 DeepSeek 的模型。",
        },
      },
    },
    {
      id: "mistral",
      name: "Mistral",
      family: "paid",
      billing: "credits",
      provider: "openai-compat",
      baseUrl: "https://api.mistral.ai/v1",
      keysUrl: "https://console.mistral.ai/api-keys",
      limitsUrl: "https://admin.mistral.ai/plateforme/limits",
      billingUrl: "https://admin.mistral.ai/plateforme/limits",
      catalog: {
        url: "{baseUrl}/models",
        auth: "bearer",
        list: "data",
        id: "id",
        name: "name",
        chat: { path: "capabilities.completion_chat", not: false },
      },
      text: {
        purpose: {
          en: "The models of Mistral AI, a French company.",
          fr: "Les modèles de Mistral AI, une entreprise française.",
          zh_CN: "法国公司 Mistral AI 的模型。",
        },
        cost: {
          en: "Mistral's free plan covers only its chat. The API needs billing turned on.",
          fr: "L'offre gratuite de Mistral couvre seulement son chat. Pour l'API, il faut activer la facturation.",
          zh_CN: "Mistral 的免费方案只包括其聊天应用。使用 API 需要开通计费。",
        },
      },
    },
    {
      id: "openai",
      name: "OpenAI",
      family: "paid",
      billing: "credits",
      provider: "openai-compat",
      baseUrl: "https://api.openai.com/v1",
      keysUrl: "https://platform.openai.com/api-keys",
      limitsUrl: "https://platform.openai.com/settings/organization/limits",
      billingUrl: "https://platform.openai.com/settings/organization/billing",
      keyPrefix: "sk-",
      text: {
        purpose: {
          en: "Developer key, paid by usage, separate from a ChatGPT subscription.",
          fr: "Clé de développeur, payée à l'usage, indépendante de l'abonnement ChatGPT.",
          zh_CN: "开发者密钥，按用量付费，与 ChatGPT 订阅无关。",
        },
        rowLabel: { en: "OpenAI API key", fr: "Clé API OpenAI", zh_CN: "OpenAI API 密钥" },
        note: {
          en: "A ChatGPT subscription (Plus, Pro) does not cover the API: it is billed separately and includes no API credit.",
          fr: "Un abonnement ChatGPT (Plus, Pro) ne couvre pas l'API : elle est facturée à part, sans crédit inclus.",
          zh_CN: "ChatGPT 订阅（Plus、Pro）不包含 API：API 单独计费，不含任何额度。",
        },
      },
    },
  ],
};
