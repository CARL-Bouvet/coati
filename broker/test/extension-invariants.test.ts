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

describe("extension pages", () => {
  test("every page opts out of browser translation (Coati localizes them itself, after load)", () => {
    const pages = listFilesRecursive(EXTENSION_ROOT).filter((f) => f.endsWith(".html"));
    expect(pages.length).toBeGreaterThan(0);
    const offenders = pages.filter((f) => !readFileSync(f, "utf8").includes('name="google" content="notranslate"'));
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

describe("« Connect a model » destination (extension/lib/welcome-tab.js)", () => {
  async function openedWith(target?: unknown, contexts: unknown[] = []) {
    const { openModelSetup } = await import("../../extension/lib/welcome-tab.js");
    const calls: unknown[][] = [];
    const g = globalThis as unknown as { chrome?: unknown };
    const saved = g.chrome;
    g.chrome = {
      runtime: { getURL: (path: string) => `chrome-extension://id/${path}`, getContexts: async () => contexts },
      tabs: { create: (options: object) => calls.push(["create", options]), update: async (id: number, options: object) => calls.push(["update", id, options]) },
    };
    try {
      await openModelSetup(target);
    } finally {
      g.chrome = saved;
    }
    return calls;
  }
  const url = (hash: string) => `chrome-extension://id/options.html#${hash}`;

  test("Settings' row of the provider: a service of the access block by its id, any other by its provider", async () => {
    const hashOf = async (target?: unknown) => (await openedWith(target))[0]?.[1];
    expect(await hashOf()).toEqual({ url: url("setup") });
    expect(await hashOf("setup-ollama-speedup")).toEqual({ url: url("setup-ollama-speedup") });
    expect(await hashOf({ provider: "claude-api" })).toEqual({ url: url("provider-claude") });
    expect(await hashOf({ provider: "ollama" })).toEqual({ url: url("provider-ollama") });
    expect(await hashOf({ provider: "openai-compat", baseUrl: "https://openrouter.ai/api/v1" })).toEqual({ url: url("provider-openrouter") });
    expect(await hashOf({ provider: "openai-compat", baseUrl: "https://llm.example.com/v1" })).toEqual({ url: url("provider-openai-compat") });
    expect(await hashOf({ provider: "claude-cli" })).toEqual({ url: url("provider-claude-cli") });
  });

  test("a Settings tab already open is reused", async () => {
    const open = [{ documentUrl: url("setup"), tabId: 7, windowId: -1 }];
    expect(await openedWith({ provider: "claude-api" }, open)).toEqual([["update", 7, { active: true, url: url("provider-claude") }]]);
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
