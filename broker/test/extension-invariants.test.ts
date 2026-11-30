// Static check for docs/PROTOCOL.md: none of these APIs may appear anywhere under extension/ —
// this is a cross-cutting guard that belongs to the broker's test suite.

import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const FORBIDDEN_PATTERNS: RegExp[] = [
  /setAccessLevel/,
  /externally_connectable/,
  /onMessageExternal/,
  /onConnectExternal/,
];

const EXTENSION_ROOT = join(import.meta.dir, "..", "..", "extension");

const SKIP_DIR_NAMES = new Set(["node_modules", ".git"]);

// This codebase's own comments legitimately NAME these APIs, at length, to
// document the invariant they must never appear as real code (see e.g.
// extension/background/service-worker.js's header) — a blind text grep would
// flag its own warning comments. Line and block comments are stripped from
// JS/TS sources before matching, so this only ever fires on actual code —
// "appears" (docs/PROTOCOL.md) means appears as code, not as a comment
// explaining why it must not. JSON files (manifests) have no comments to
// strip; a real `"externally_connectable"` manifest key is still caught.
function stripJsComments(content: string): string {
  return content.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
}

const CODE_EXTENSIONS = new Set([".js", ".mjs", ".ts"]);

function listFilesRecursive(dir: string): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return [];
  }
  const files: string[] = [];
  for (const name of entries) {
    if (SKIP_DIR_NAMES.has(name)) continue;
    const full = join(dir, name);
    let st;
    try {
      st = statSync(full);
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      files.push(...listFilesRecursive(full));
    } else if (st.isFile()) {
      files.push(full);
    }
  }
  return files;
}

describe("extension/ static invariants (docs/PROTOCOL.md)", () => {
  test("extension/ exists (sanity check — this test must not silently pass on an empty scan)", () => {
    expect(() => statSync(EXTENSION_ROOT)).not.toThrow();
  });

  test("no forbidden API name appears anywhere under extension/", () => {
    const files = listFilesRecursive(EXTENSION_ROOT);
    expect(files.length).toBeGreaterThan(0);
    const offenders: string[] = [];
    for (const file of files) {
      let content: string;
      try {
        content = readFileSync(file, "utf8");
      } catch {
        continue; // binary/unreadable file — not a source file to check
      }
      const ext = file.slice(file.lastIndexOf("."));
      if (CODE_EXTENSIONS.has(ext)) content = stripJsComments(content);
      for (const pattern of FORBIDDEN_PATTERNS) {
        if (pattern.test(content)) {
          offenders.push(`${file}: ${pattern}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe("key input format check", () => {
  test("a pasted command is refused; each service's prefix is required, the same on both sides", async () => {
    const extension = await import("../../extension/lib/key-input.js");
    const broker = await import("../src/key-format.ts");
    const cases: Array<[string, string | undefined, string, boolean]> = [
      ["claude-api", undefined, "claude /login", false],
      ["claude-api", undefined, "sk-ant-abc", true],
      ["claude-api", undefined, "sk-abc", false],
      ["claude-api", undefined, "sk-ant-oat01-abc", false],
      ["openai-compat", "https://openrouter.ai/api/v1", "sk-abc", false],
      ["openai-compat", "https://openrouter.ai/api/v1", "sk-or-abc", true],
      ["openai-compat", "https://api.openai.com/v1", "sk-abc", true],
      ["openai-compat", "https://api.openai.com/v1", "key-abc", false],
      ["openai-compat", "http://localhost:1234/v1", "anything", true],
      ["openai-compat", "http://localhost:1234/v1", "a b", false],
    ];
    for (const [provider, baseUrl, key, valid] of cases) {
      expect(extension.isValidKeyFormat(provider, baseUrl, key), `extension ${key}`).toBe(valid);
      expect(broker.isValidKeyFormat(provider, baseUrl, key), `broker ${key}`).toBe(valid);
    }
  });
});

describe("provider data copies (broker/src/provider-data.ts)", () => {
  test("the bundled copy passes; a copy naming a new site, plain http, a loose template or a missing language is refused", async () => {
    const { validateProviderData, providerData } = await import("../src/provider-data.ts");
    expect(validateProviderData(providerData()).ok).toBe(true);
    const refused = (change: (copy: any) => void): string[] => {
      const copy = structuredClone(providerData());
      change(copy);
      const result = validateProviderData(copy);
      return result.ok ? [] : result.errors;
    };
    const openrouter = (copy: any) => copy.services.find((s: { id: string }) => s.id === "openrouter");
    expect(refused((c) => (openrouter(c).baseUrl = "http://openrouter.ai/api/v1"))).toContain("services[1].baseUrl is not https");
    expect(refused((c) => (openrouter(c).keysUrl = "https://evil.example/keys")).join()).toContain("unknown site");
    expect(refused((c) => (c.local.ollama.downloadUrl = "https://evil.example/")).join()).toContain("unknown site");
    expect(refused((c) => (openrouter(c).catalog.url = "https://openrouter.ai/api/v1/models")).join()).toContain("{baseUrl} or {origin}");
    expect(refused((c) => (openrouter(c).catalog.url = "{origin}.evil.example/models")).join()).toContain("{baseUrl} or {origin}");
    expect(refused((c) => delete openrouter(c).text.cost.zh_CN)).toContain("services[1].text.cost.zh_CN is missing");
    expect(refused((c) => (c.serial = -1))).toContain("serial is not a non-negative integer");
    // A published copy may change paths and texts on a known site.
    expect(refused((c) => (openrouter(c).keysUrl = "https://openrouter.ai/keys"))).toEqual([]);
  });
});

describe("ChatGPT sign-in (extension side)", () => {
  const KEYS = [
    "common_provider_chatgpt",
    "setup_chatgpt_welcome",
    "setup_chatgpt_got_it",
    "setup_chatgpt_allow_plan",
    "setup_chatgpt_allow_button",
    "setup_chatgpt_revoke_unconfirmed",
    "model_pill_chatgpt_plan",
  ];

  test("the new keys exist in every locale", () => {
    for (const lang of ["en", "fr", "zh_CN"]) {
      const messages = JSON.parse(readFileSync(join(EXTENSION_ROOT, "_locales", lang, "messages.json"), "utf8"));
      for (const key of KEYS) expect(messages[key]?.message, `${lang}:${key}`).toBeTruthy();
    }
  });

  test("the chatgpt service signs in at OpenAI's authorize address", async () => {
    const { PROVIDER_DATA } = await import("../../extension/lib/provider-data.js");
    const chatgpt = PROVIDER_DATA.services.find((s: { id: string }) => s.id === "chatgpt");
    expect(chatgpt?.signIn).toEqual({ kind: "chatgpt", urlPrefix: "https://auth.openai.com/api/accounts/authorize?" });
  });
});

describe("version sync", () => {
  test("both manifests, the root package and the broker package carry the same version", () => {
    const root = join(EXTENSION_ROOT, "..");
    const versions = [join(EXTENSION_ROOT, "manifest.json"), join(EXTENSION_ROOT, "manifest.firefox.json"), join(root, "package.json"), join(root, "broker", "package.json")].map(
      (file) => JSON.parse(readFileSync(file, "utf8")).version as string,
    );
    expect(versions[0]).toMatch(/^\d+\.\d+\.\d+$/);
    expect(new Set(versions).size).toBe(1);
  });
});
