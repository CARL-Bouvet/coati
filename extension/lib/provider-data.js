// What Coati knows about the ways to a model: addresses, how each service bills, and the
// sentences that describe it. Data only (strings, numbers, booleans, null, arrays, plain
// objects), bundled with the extension and read by the local program too. Read only through
// lib/setup-data.js. Prices of models whose service does not publish them come from the
// generated lib/provider-prices.js (scripts/refresh-provider-prices.ts).
//
// costBasis    tokens of a typical question (prompt, completion); prices show per `questions`.
// expensivePer100Usd  above this price per `questions` questions, a model is listed folded.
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
//   text         { field: { en, fr, zh_CN } }: purpose, cost, tag (the cost label), note,
//                planLink (label of planUrl), billingLink (label of billingUrl); all optional
//                but purpose.
//   catalog      openai-compat, optional: how the local program reads the model list (absent:
//                GET {baseUrl}/models, bearer key, data[].id / name / created, a
//                leading "models/" cut from the id):
//                url (starts with {baseUrl} or {origin}), auth ("bearer" | "x-goog-api-key"),
//                list (body field holding the entries), next (body field holding the next page's
//                token, sent back as `pageToken`), id / name (entry fields), stripPrefix (cut from
//                the id), chat (rule: the entry can chat), price ({ prompt, completion }: paths to
//                the USD-per-token rates, in one object whose every field is a price: a model is
//                free only when all are zero), maker ("id-prefix": the `author/` part of the id),
//                vision (rule: the model reads images). A rule is { path, has } (passes unless
//                the value is a list without `has`) or { path, not } (passes unless the value
//                equals `not`); paths are dotted ("architecture.output_modalities").
//   notChatId    openai-compat, optional: a regular expression (a string, matched without regard to
//                case) of the model ids the service lists that cannot chat: embeddings, speech,
//                images, video, moderation, realtime. Such a model is hidden and counted, never asked.
//   Reserved, not read yet: `models` (facts per model).

// A word of the id (split at - _ .) names a kind of model no chat request can use.
const NOT_CHAT_ID = "(^|[-_.])(embed(ding)?s?|tts|whisper|transcribe|transcription|dall-e|images?|imagen|veo|sora|moderation|realtime)(?![a-z])";

export const PROVIDER_DATA = {
  costBasis: { prompt: 3000, completion: 500, questions: 100 },
  expensivePer100Usd: 1.5,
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
      notChatId: `${NOT_CHAT_ID}|(^|[-_.])nano-banana(?![a-z])`,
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
          en: "Google's models. Free key, no card.",
          fr: "Les modèles de Google. Clé gratuite, sans carte.",
          zh_CN: "Google 的模型。免费密钥，无需银行卡。",
        },
        tag: {
          en: "Limits per minute and per day · data rules depend on the country",
          fr: "Limites par minute et par jour · règles de données selon le pays",
          zh_CN: "每分钟和每天有限额 · 数据规则因国家而异",
        },
        cost: {
          en: "Free key, no card, with rate limits. On the free plan, only a few Flash-Lite models answer; the others need billing turned on. With billing turned on, Coati's model check (a one-word question to each model, when the key is saved or on « Check the models again ») is billed. In the European Economic Area, Switzerland and the UK, Google does not use free-tier questions to improve its models. Elsewhere it may, and people may read them.",
          fr: "Clé gratuite, sans carte, avec des limites de débit. Avec l'offre gratuite, seuls quelques modèles Flash-Lite répondent, les autres demandent d'activer la facturation. Si la facturation est activée, la vérification des modèles par Coati (une question d'un mot à chaque modèle, à l'enregistrement de la clé ou sur « Revérifier les modèles ») est facturée. Dans l'Espace économique européen, en Suisse et au Royaume-Uni, Google n'utilise pas les questions de l'offre gratuite pour améliorer ses modèles. Ailleurs, il peut les utiliser et les faire lire par des personnes.",
          zh_CN: "免费密钥，无需银行卡，但有速率限制。免费方案下只有少数 Flash-Lite 模型能回答，其他模型需要开通结算。若已开通结算，Coati 在保存密钥或重新检查模型时向每个模型提一个单字问题，这会产生费用。在欧洲经济区、瑞士和英国，Google 不会用免费方案中的提问改进其模型。在其他地区，Google 可能会使用这些提问，并可能由人工阅读。",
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
          en: "One key for models from many companies, some of them free.",
          fr: "Une clé pour les modèles de nombreuses entreprises, dont certains gratuits.",
          zh_CN: "一个密钥即可使用多家公司的模型，其中部分免费。",
        },
        tag: {
          en: "50 questions a day without credit · free models may keep your texts",
          fr: "50 questions par jour sans crédit · les modèles gratuits peuvent conserver vos textes",
          zh_CN: "无额度时每天 50 次提问 · 免费模型可能保留您的文本",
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
          en: "Sign in with your account, no key.",
          fr: "Connexion avec votre compte, sans clé.",
          zh_CN: "用您的账户登录，无需密钥。",
        },
        tag: {
          en: "Plus or Pro plan · a free account is not enough",
          fr: "Forfait Plus ou Pro · un compte gratuit ne suffit pas",
          zh_CN: "Plus 或 Pro 订阅 · 免费账户不够用",
        },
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
          en: "Anthropic's models. API key, separate from a Claude subscription.",
          fr: "Les modèles d'Anthropic. Clé API, distincte de l'abonnement Claude.",
          zh_CN: "Anthropic 的模型。API 密钥，与 Claude 订阅无关。",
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
      notChatId: NOT_CHAT_ID,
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
      notChatId: NOT_CHAT_ID,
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
      notChatId: `${NOT_CHAT_ID}|(^|[-_.])(babbage|davinci|instruct|deep-research|computer-use)(?![a-z])`,
      text: {
        purpose: {
          en: "Developer key, paid by usage, separate from ChatGPT.",
          fr: "Clé de développeur, payée à l'usage, distincte de ChatGPT.",
          zh_CN: "开发者密钥，按用量付费，与 ChatGPT 无关。",
        },
        note: {
          en: "A ChatGPT subscription (Plus, Pro) does not cover the API: it is billed separately and includes no API credit.",
          fr: "Un abonnement ChatGPT (Plus, Pro) ne couvre pas l'API : elle est facturée à part, sans crédit inclus.",
          zh_CN: "ChatGPT 订阅（Plus、Pro）不包含 API：API 单独计费，不含任何额度。",
        },
      },
    },
  ],
};
