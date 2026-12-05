#!/usr/bin/env node
// scripts/ci/extension-e2e.mjs, "CI end to end": loads the built,
// unpacked Chrome/Brave extension (dist/stage/chrome — pinned ID via
// extension/manifest.json's "key", see docs/PROTOCOL.md)
// in a real Chromium via Playwright, wires the Native Messaging host
// manifest for a throwaway --user-data-dir, starts the broker on the REAL,
// fixed port 8787 (docs/PROTOCOL.md — the extension's CSP
// hard-codes it, COATI_PORT would make it refuse to connect) with a temp
// HOME and the fake provider module fixture, opens the panel page. Outside
// attach mode it first walks a new client's path: the welcome tab opens on
// install and waits, the program is installed and detected with no click,
// "Sign in with ChatGPT" (local stand-in of ChatGPT's auth and API servers)
// and a model are chosen in the welcome tab, and the first answer shows in the
// panel with no first-run card or tour. Then a key saved in Settings, the
// one-click OpenRouter sign-in, and the update of an older program: the last
// release before the program's version reached the extension (OLD_RELEASE,
// downloaded from GitHub once, checked against its SHA256SUMS), first with no
// native host manifest, then installed, then replaced by the current one.
//
// CI-only: needs Playwright's own downloaded Chromium
// (`npx playwright install --with-deps chromium`) and a free port 8787 — a
// normal dev machine typically has a real broker already listening there,
// and may lack a display/network. Only CI can tell whether it passes.
//
// Usage: node scripts/ci/extension-e2e.mjs
// Env:
//   COATI_E2E_BINARY      broker to spawn and to point the host manifest at
//                         (defaults to dist/bin/coati-broker-linux-x64).
//   COATI_E2E_ATTACH=1    the broker was installed and started by the real
//                         installer (scripts/ci/journey.sh): spawn nothing,
//                         write no config or manifest, use the real HOME and
//                         data dir, and leave the broker running. The caller
//                         wrote config.json before installing.
//   COATI_E2E_PROFILE_DIR use this --user-data-dir (kept afterwards) instead
//                         of a temporary one. Chromium reads the per-user
//                         manifest under it, so macOS passes the browser's
//                         default profile to see the installer's manifest.
//   COATI_E2E_CHANNEL     Playwright channel (default "chromium").
//   COATI_E2E_BROKER_LOG  broker log file, quoted in a failure report.
//   COATI_E2E_PORT        the port the broker listens on (default 8787); only the
//                         ChatGPT redirect address check and callback use it.
//   COATI_E2E_CACHE       where OLD_RELEASE's binary is kept (default
//                         ~/.cache/coati-e2e).

import { chromium } from "playwright";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync, existsSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { createHash, generateKeyPairSync, sign } from "node:crypto";

const ROOT = path.resolve(fileURLToPath(import.meta.url), "../../..");
const EXT_DIR = path.join(ROOT, "dist/stage/chrome");
const BINARY = process.env.COATI_E2E_BINARY || path.join(ROOT, "dist/bin/coati-broker-linux-x64");
const ATTACH = process.env.COATI_E2E_ATTACH === "1";
const CHANNEL = process.env.COATI_E2E_CHANNEL || "chromium";
const PORT = Number(process.env.COATI_E2E_PORT || 8787);
const PINNED_ID = "hehlgipomfminodhahcjbencblepjhah";
const FIXTURE = path.join(ROOT, "broker/test/fixtures/modules/valid-provider.ts");
const OLD_RELEASE = "v0.1.5";

function pass(msg) {
  console.log(`PASS: ${msg}`);
}

if (!existsSync(EXT_DIR)) {
  console.error(`FAIL: ${EXT_DIR} missing — run scripts/build.sh first`);
  process.exit(1);
}
if (!ATTACH && !existsSync(BINARY)) {
  console.error(`FAIL: ${BINARY} missing — run scripts/build-binaries.sh first`);
  process.exit(1);
}

// The pages speak the browser's language (or the one chosen), whatever the machine's.
const LOCALES = ["en", "fr", "zh_CN"].map((lang) => JSON.parse(readFileSync(path.join(EXT_DIR, "_locales", lang, "messages.json"), "utf8")));
const says = (text, key, whole = false) => LOCALES.some((m) => (whole ? text === m[key].message : text?.includes(m[key].message)));

/** OLD_RELEASE's linux-x64 program, downloaded once and checked against the release's SHA256SUMS. */
async function oldReleaseBinary() {
  const dir = path.join(process.env.COATI_E2E_CACHE || path.join(homedir(), ".cache", "coati-e2e"), OLD_RELEASE);
  const file = path.join(dir, "coati-broker-linux-x64");
  const base = `https://github.com/CARL-Bouvet/coati/releases/download/${OLD_RELEASE}`;
  const get = async (name) => {
    const res = await fetch(`${base}/${name}`);
    if (!res.ok) throw new Error(`${base}/${name}: HTTP ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  };
  const sums = existsSync(path.join(dir, "SHA256SUMS")) ? readFileSync(path.join(dir, "SHA256SUMS")) : await get("SHA256SUMS");
  const expected = /^([0-9a-f]{64})\s+\*?coati-broker-linux-x64$/m.exec(sums.toString())?.[1];
  const sha = (buf) => createHash("sha256").update(buf).digest("hex");
  if (!existsSync(file) || sha(readFileSync(file)) !== expected) {
    const bin = await get("coati-broker-linux-x64");
    if (sha(bin) !== expected) throw new Error(`${OLD_RELEASE} binary does not match its SHA256SUMS`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "SHA256SUMS"), sums);
    writeFileSync(file, bin, { mode: 0o755 });
  }
  return file;
}
const OLD_BINARY = ATTACH ? null : await oldReleaseBinary();

const home = ATTACH ? homedir() : mkdtempSync(path.join(tmpdir(), "coati-ext-e2e-home-"));
const ownProfile = !process.env.COATI_E2E_PROFILE_DIR;
const userDataDir = process.env.COATI_E2E_PROFILE_DIR || mkdtempSync(path.join(tmpdir(), "coati-ext-e2e-profile-"));
const dataDir = ATTACH
  ? process.env.COATI_DATA_DIR || path.join(home, ".local", "share", "coati")
  : path.join(home, ".local", "share", "coati");
// What the browser (and so the native host) inherits: the test HOME and data
// dir, or the real ones when the installer set everything up.
const childEnv = ATTACH ? process.env : { ...process.env, HOME: home, COATI_DATA_DIR: dataDir };

let broker;
let writeManifests;
let startProgram;
let stopProgram;
let fakeOpenRouter;
const sse = (res) => {
  res.setHeader("content-type", "text/event-stream");
  res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: "OK" } }] })}\n\ndata: [DONE]\n\n`);
};
const refuse = (status, message) => (res) => {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify({ error: { code: status, message } }));
};
// One class of answer per model: 200, 429 with a zero quota, 429 plain, 404, 400, 503.
const MODEL_CHECK_ANSWERS = {
  "e2e/answers:free": sse,
  "e2e/no-plan:free": refuse(429, "Quota exceeded, limit: 0"),
  "e2e/limited:free": refuse(429, "Rate limit reached"),
  "e2e/gone:free": refuse(404, "No endpoints found"),
  "e2e/no-system:free": refuse(400, "Developer instruction is not enabled"),
  "e2e/busy:free": refuse(503, "High demand"),
};
let fakeChatGPT;
const FAKE_MODEL_KEY = "sk-e2e-good";
const SIGNED_IN_KEY = `sk-or-v1-${"e2e0".repeat(16)}`;
const configPath = path.join(home, ".config", "coati", "config.json");
let exchangeBody = "";
let brokerLog = "";
const brokerLogTail = () =>
  process.env.COATI_E2E_BROKER_LOG && existsSync(process.env.COATI_E2E_BROKER_LOG)
    ? readFileSync(process.env.COATI_E2E_BROKER_LOG, "utf8")
    : brokerLog;

// What the ChatGPT stand-in issued and saw. `problems` collects contract violations it met.
const CHATGPT_CLIENT_ID = "oaiapp_e2e";
const CHATGPT_CODE = "e2e-chatgpt-code";
const CHATGPT_SCOPE = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
const CHATGPT_ANSWER = ["E2E Chat", "GPT answer"];
const BANNED_RESPONSES_FIELDS = ["previous_response_id", "temperature", "top_p", "max_output_tokens", "metadata", "user", "truncation", "prompt"];
const chatgpt = { nonce: "", challenge: "", redirectUri: "", idToken: "", access: [], refresh: [], responses: [], problems: [] };
const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...rsa.publicKey.export({ format: "jwk" }), kid: "e2e-key", alg: "RS256", use: "sig" };
const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");

function signIdToken() {
  const head = b64({ alg: "RS256", kid: jwk.kid, typ: "JWT" });
  const claims = b64({
    iss: "https://auth.openai.com",
    aud: CHATGPT_CLIENT_ID,
    sub: "e2e-subject",
    email: "e2e@example.com",
    nonce: chatgpt.nonce,
    exp: Math.floor(Date.now() / 1000) + 3600,
  });
  return `${head}.${claims}.${sign("sha256", Buffer.from(`${head}.${claims}`), rsa.privateKey).toString("base64url")}`;
}

/** A new access token and a rotated refresh token (and an ID token on the first grant). */
function issueChatGPTTokens(withIdToken) {
  const n = chatgpt.access.length + 1;
  chatgpt.access.push(`e2e-access-${n}`);
  chatgpt.refresh.push(`e2e-refresh-${n}`);
  if (withIdToken) chatgpt.idToken = signIdToken();
  return {
    access_token: chatgpt.access.at(-1),
    refresh_token: chatgpt.refresh.at(-1),
    ...(withIdToken ? { id_token: chatgpt.idToken } : {}),
    scope: CHATGPT_SCOPE,
    expires_in: 3600,
    token_type: "Bearer",
  };
}

function responsesBodyProblems(raw) {
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    return ["body is not JSON"];
  }
  const out = [];
  if (body.store !== false) out.push("store is not false");
  if (body.stream !== true) out.push("stream is not true");
  if (typeof body.instructions !== "string" || !body.instructions.trim()) out.push("no instructions");
  for (const field of BANNED_RESPONSES_FIELDS) if (Object.hasOwn(body, field)) out.push(`banned field ${field}`);
  if (!Array.isArray(body.input) || body.input.some((item) => item?.role === "system")) out.push("input missing or has a system item");
  return out;
}

function createFakeChatGPT() {
  return createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const json = (status, value) => {
        res.statusCode = status;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(value));
      };
      const { pathname } = new URL(req.url, "http://127.0.0.1");
      const bearer = (req.headers.authorization ?? "").replace(/^Bearer /, "");
      if (pathname === "/api/accounts/oauth/token") {
        const form = new URLSearchParams(body);
        if (form.get("grant_type") === "authorization_code") {
          const pkce = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url") === chatgpt.challenge;
          if (form.get("code") !== CHATGPT_CODE || form.get("client_id") !== CHATGPT_CLIENT_ID || form.get("redirect_uri") !== chatgpt.redirectUri || !pkce) {
            chatgpt.problems.push(`bad code exchange (pkce ${pkce}): ${body.replace(/code=[^&]*/, "code=…")}`);
            return json(400, { error: "invalid_grant" });
          }
          return json(200, issueChatGPTTokens(true));
        }
        if (form.get("grant_type") === "refresh_token" && form.get("refresh_token") === chatgpt.refresh.at(-1) && form.get("client_id") === CHATGPT_CLIENT_ID) {
          return json(200, issueChatGPTTokens(false));
        }
        chatgpt.problems.push(`bad token request: grant_type=${form.get("grant_type")} client_id=${form.get("client_id")}`);
        return json(400, { error: "invalid_grant" });
      }
      if (pathname === "/.well-known/jwks.json") return json(200, { keys: [jwk] });
      if (pathname === "/.well-known/openid-configuration") return json(200, { revocation_endpoint: `http://${req.headers.host}/oauth/revoke` });
      if (pathname === "/v1/models" && chatgpt.access.includes(bearer)) {
        return json(200, {
          models: [
            { slug: "e2e-gpt", display_name: "E2E GPT", visibility: "list" },
            { slug: "e2e-hidden", display_name: "Hidden", visibility: "hide" },
          ],
        });
      }
      if (pathname === "/v1/responses" && req.method === "POST") {
        const call = { auth: bearer, body };
        chatgpt.responses.push(call);
        chatgpt.problems.push(...responsesBodyProblems(body).map((p) => `/v1/responses #${chatgpt.responses.length}: ${p}`));
        // The first call is refused: the broker must refresh and retry once, with the new token.
        if (chatgpt.responses.length === 1) return json(401, { error: { code: "token_expired", message: "expired" } });
        res.setHeader("content-type", "text/event-stream");
        for (const delta of CHATGPT_ANSWER) res.write(`data: ${JSON.stringify({ type: "response.output_text.delta", delta })}\n\n`);
        return res.end(`data: ${JSON.stringify({ type: "response.completed", response: { usage: { input_tokens: 5, output_tokens: 3 } } })}\n\n`);
      }
      json(chatgpt.access.includes(bearer) ? 404 : 401, { error: { message: "unexpected" } });
    });
  });
}

if (!ATTACH) {
  mkdirSync(path.join(home, ".config", "coati"), { recursive: true });
  writeFileSync(
    path.join(home, ".config", "coati", "config.json"),
    JSON.stringify(
      {
        port: 8787,
        allowedExtensionIds: [PINNED_ID],
        provider: "e2e-fixture",
        modules: [{ path: FIXTURE, options: { id: "e2e-fixture", label: "E2E Fixture" } }],
      },
      null,
      2,
    ),
  );

  // Where Chromium looks for a NativeMessagingHosts manifest for a custom
  // --user-data-dir isn't pinned down (see the module doc comment above) — the
  // manifest is written to every plausible candidate, all pointing at the same
  // binary, so whichever one the CI runner's Chromium actually reads works.
  const manifestTemplate = JSON.parse(
    readFileSync(path.join(ROOT, "packaging", "native-host", "com.getcoati.broker.chromium.json"), "utf8"),
  );
  const candidateDirs = [
    path.join(userDataDir, "NativeMessagingHosts"),
    path.join(home, ".config", "google-chrome", "NativeMessagingHosts"),
    path.join(home, ".config", "chromium", "NativeMessagingHosts"),
  ];
  // What the installer does, called once the welcome tab waits for the program.
  writeManifests = (bin = BINARY) => {
    for (const dir of candidateDirs) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, "com.getcoati.broker.json"), JSON.stringify({ ...manifestTemplate, path: bin }, null, 2));
    }
  };
  startProgram = (bin = BINARY) => {
    broker = spawn(bin, ["--serve"], { env: childEnv, stdio: ["ignore", "pipe", "pipe"] });
    broker.stdout.on("data", (d) => (brokerLog += d));
    broker.stderr.on("data", (d) => (brokerLog += d));
  };
  stopProgram = async () => {
    if (broker.exitCode !== null) return;
    const stopped = new Promise((r) => broker.once("exit", r));
    broker.kill();
    await stopped;
  };

  // Local stand-ins: OpenRouter's code-for-key exchange (one-click sign-in step below) and an
  // OpenAI-compatible model that answers only once its key is saved (first-run step below).
  fakeOpenRouter = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      if (req.url === "/auth/keys") {
        exchangeBody = body;
        res.setHeader("content-type", "application/json");
        return res.end(JSON.stringify({ key: SIGNED_IN_KEY }));
      }
      if (req.url === "/key") {
        res.statusCode = req.headers.authorization === `Bearer ${SIGNED_IN_KEY}` ? 200 : 401;
        return res.end("{}");
      }
      // OpenRouter's own models for the signed-in key: six free ones, each answering one class of the
      // model check on POST /chat/completions.
      if (req.headers.authorization === `Bearer ${SIGNED_IN_KEY}`) {
        if (req.url === "/models") {
          res.setHeader("content-type", "application/json");
          const free = { prompt: "0", completion: "0" };
          return res.end(JSON.stringify({ data: Object.keys(MODEL_CHECK_ANSWERS).map((id) => ({ id, pricing: free, architecture: { output_modalities: ["text"] } })) }));
        }
        if (req.url === "/chat/completions") return (MODEL_CHECK_ANSWERS[JSON.parse(body).model] ?? ((r) => r.end("{}")))(res);
      }
      if (req.headers.authorization !== `Bearer ${FAKE_MODEL_KEY}`) {
        res.statusCode = 401;
        return res.end("{}");
      }
      if (req.url === "/v1/models") {
        res.setHeader("content-type", "application/json");
        return res.end(JSON.stringify({ data: [{ id: "e2e-model" }] }));
      }
      res.setHeader("content-type", "text/event-stream");
      res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: "echo: fake model" } }] })}\n\ndata: [DONE]\n\n`);
    });
  });
  await new Promise((r) => fakeOpenRouter.listen(0, "127.0.0.1", r));
  childEnv.COATI_OPENROUTER_API_BASE = `http://127.0.0.1:${fakeOpenRouter.address().port}`;
  // Start like a new user: an online service chosen, its key not saved yet.
  const config = JSON.parse(readFileSync(configPath, "utf8"));
  writeFileSync(
    configPath,
    JSON.stringify({ ...config, provider: "openai-compat", baseUrl: `http://127.0.0.1:${fakeOpenRouter.address().port}/v1`, model: "e2e-model" }, null, 2),
  );

  fakeChatGPT = createFakeChatGPT();
  await new Promise((r) => fakeChatGPT.listen(0, "127.0.0.1", r));
  childEnv.COATI_CHATGPT_AUTH_BASE = `http://127.0.0.1:${fakeChatGPT.address().port}`;
  childEnv.COATI_CHATGPT_API_BASE = `${childEnv.COATI_CHATGPT_AUTH_BASE}/v1`;
}

let ctx;
function cleanup() {
  if (ATTACH) return;
  broker?.kill();
  fakeOpenRouter.close();
  fakeChatGPT.close();
  rmSync(home, { recursive: true, force: true });
  if (ownProfile) rmSync(userDataDir, { recursive: true, force: true });
}

async function waitFor(predicate, timeoutMs, label) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`timeout waiting for ${label}`);
}

try {
  const brokerKeyWritten = async () => {
    await waitFor(() => existsSync(path.join(dataDir, "broker-key.json")), ATTACH ? 30000 : 10000, "broker-key.json");
    pass(`broker ${ATTACH ? "(started by the installer)" : "started"} on the real port 8787, key file written`);
  };
  if (ATTACH) await brokerKeyWritten();

  // `channel: "chromium"` forces Playwright's full Chrome binary rather than
  // its default, lighter `chromium-headless-shell` for headless runs — the
  // shell build does NOT support extensions at all (verified locally: with
  // it, ctx.serviceWorkers() simply stays empty, no error). The full binary
  // in headless:true uses Chromium's "new" headless mode, which does support
  // extensions. xvfb-run + headless:false is the fallback if a future
  // Chromium/Playwright bump regresses that (see this file's header).
  ctx = await chromium.launchPersistentContext(userDataDir, {
    headless: true,
    channel: CHANNEL,
    // The native host is launched BY Chromium and inherits its environment:
    // without the test HOME/COATI_DATA_DIR it would read the key file of
    // whatever broker belongs to the real account (none on a CI runner →
    // "no-host"; a developer's real broker locally → "broker-untrusted").
    env: childEnv,
    args: [
      `--disable-extensions-except=${EXT_DIR}`,
      `--load-extension=${EXT_DIR}`,
      "--no-sandbox",
      "--disable-dev-shm-usage",
    ],
  });

  let sw = ctx.serviceWorkers()[0];
  if (!sw) sw = await ctx.waitForEvent("serviceworker", { timeout: 15000 });
  const extensionId = new URL(sw.url()).host;
  if (extensionId !== PINNED_ID) {
    throw new Error(
      `extension loaded under id ${extensionId}, expected the pinned id ${PINNED_ID} — ` +
        `did dist/stage/chrome/manifest.json lose its "key" field?`,
    );
  }
  pass(`extension loaded, pinned id confirmed (${extensionId})`);

  // Only the extension's own consoles: the real sign-in pages of OpenAI and OpenRouter, opened
  // during the run, log their own errors and addresses.
  const consoleLines = [];
  ctx.on("console", (m) => {
    const source = m.location()?.url ?? "";
    if (source.startsWith("chrome-extension://")) consoleLines.push(`${source} ${m.text()}`);
  });
  const chatgptFailure = async (err) => {
    throw new Error(`${err.message}\nfake ChatGPT problems: ${chatgpt.problems.join(" | ") || "none"}\n--- broker log ---\n${brokerLogTail()}`);
  };
  // Clicks the open service's sign-in button on `from` and returns the tab the extension opened on `prefix`.
  const openSignInTab = async (from, prefix) => {
    await from.locator(".c-oauth button:visible").click();
    // The real site may already have bounced the tab to its sign-up page, which carries the
    // sign-in address as `redirect_url`.
    const find = () => ctx.pages().find((p) => p.url().startsWith(prefix));
    await waitFor(async () => Boolean(find()), 10_000, "the sign-in tab").catch(async (err) => {
      const status = await from.locator(".c-oauth").innerText().catch(() => "?");
      throw new Error(`${err.message}\ntabs: ${ctx.pages().map((p) => p.url()).join(" | ")}\nblock: ${status}\n--- broker log ---\n${brokerLogTail()}`);
    });
    return find();
  };
  // Opens a service row of the access block on `from`, its family first.
  const pickService = async (from, id, name, family) => {
    const head = from.locator(`.ax-item[data-provider="${id}"] > .ax-prov`);
    await waitFor(
      async () => {
        if (await head.isVisible()) return true;
        await from.locator(`.ax-fam-link[data-family="${family}"]`).click();
        return false;
      },
      10_000,
      `the ${family} family's services`,
    );
    if ((await head.getAttribute("aria-expanded")) !== "true") await head.click();
    if (!(await head.innerText()).includes(name) || (await head.getAttribute("aria-expanded")) !== "true") throw new Error(`${name} did not open`);
  };

  if (!ATTACH) {
    // A new client: the welcome tab opens on install and waits for the local program, which is
    // installed only now; the tab must notice it without a click.
    const findWelcome = () => ctx.pages().find((p) => p.url().includes("/welcome/welcome.html"));
    await waitFor(async () => Boolean(findWelcome()), 15_000, "the welcome tab opened on install");
    const welcome = findWelcome();
    const welcomeErrors = [];
    welcome.on("pageerror", (e) => welcomeErrors.push(String(e)));
    const openStep = () => welcome.evaluate(() => [...document.querySelectorAll(".welcome-step")].findIndex((li) => li.dataset.state === "current"));
    const welcomeFailure = async (err) => {
      const text = await welcome.locator("body").innerText().catch(() => "?");
      throw new Error(`${err.message}\nopen step: ${await openStep().catch(() => "?")}\n--- welcome ---\n${text.slice(-900)}\n--- broker log ---\n${brokerLogTail()}`);
    };
    await waitFor(async () => (await openStep()) === 0 && (await welcome.locator('.welcome-status[data-state="waiting"]').isVisible()), 10_000, "program step open and waiting").catch(welcomeFailure);
    pass("welcome tab opened on install, program step open and waiting for the program");
    // An older program listens and the browser has no manifest to start it (a browser opened for the
    // first time after the program was installed): the step says the program is too old, never the
    // sandbox note.
    startProgram(OLD_BINARY);
    const programText = () => welcome.locator(".welcome-program > .welcome-step-text").first().innerText();
    await waitFor(async () => says(await programText(), "program_outdated"), 15_000, "the step saying the program is too old").catch(welcomeFailure);
    await new Promise((r) => setTimeout(r, 4000));
    if (await welcome.locator("#welcomeSandboxNote").isVisible()) throw new Error("the sandbox note shows for an older program");
    if (!says(await programText(), "program_outdated")) throw new Error("the step stopped saying the program is too old");
    pass(`${OLD_RELEASE} program running, no native host manifest: the step says the program is too old, no sandbox note`);
    await stopProgram();
    // The current program listens and still cannot be started: the note says this browser is not
    // linked yet, with the install command and the waiting line still shown under it.
    startProgram();
    await waitFor(() => welcome.locator("#welcomeSandboxNote").isVisible(), 15_000, "the not-linked note").catch(welcomeFailure);
    const note = await welcome.locator("#welcomeSandboxNote").innerText();
    if (!says(note, "welcome_program_sandbox")) throw new Error(`the note is not the not-linked text: ${note}`);
    const command = await welcome.locator(".welcome-get .setup-command-text").isVisible();
    const waiting = await welcome.locator('.welcome-status[data-state="waiting"]').isVisible();
    if (!command || !waiting) throw new Error(`install command visible: ${command}, waiting line visible: ${waiting}`);
    pass("program running without a native host manifest: the welcome tab says the browser is not linked yet, with the install command under it");
    writeManifests();
    await brokerKeyWritten();
    await waitFor(async () => (await openStep()) === 1, 20_000, "the access step opening by itself").catch(welcomeFailure);
    const programStep = await welcome.evaluate(() => ({
      faded: document.querySelector(".welcome-get")?.inert === true,
      green: document.querySelector(".welcome-status")?.classList.contains("status-ok") === true,
    }));
    if (!programStep.faded || !programStep.green) throw new Error(`program step once detected: ${JSON.stringify(programStep)}`);
    pass("program detected with no click: the command faded under the green line, the welcome tab moved on to the access step");

    // Sign in with ChatGPT from the welcome tab: the browser tab is held on a stub (the real site is
    // never reached), the redirect goes to the broker, and the tokens stay in the broker's own file.
    await ctx.route("https://auth.openai.com/**", (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<title>sign-in</title>" }));
    await pickService(welcome, "chatgpt", "ChatGPT", "paid");
    const chatgptTab = await openSignInTab(welcome, "https://auth.openai.com/api/accounts/authorize?");
    const authorize = new URL(chatgptTab.url());
    await chatgptTab.close();
    const q = (name) => authorize.searchParams.get(name);
    const redirectUri = `http://127.0.0.1:${PORT}/auth/callback`;
    const scopes = (q("scope") ?? "").split(" ");
    const authorizeChecks = {
      redirect_uri: q("redirect_uri") === redirectUri,
      client_id: q("client_id") === "dynamic_agent_client",
      agent_name_hint: q("agent_name_hint") === "Coati",
      ext_agent_host_id: (q("ext_agent_host_id") ?? "").startsWith("urn:uuid:"),
      scope: scopes.includes("chatgpt.tokens.use.direct"),
      resource: Boolean(q("resource")),
      code_challenge_method: q("code_challenge_method") === "S256",
      code_challenge: Boolean(q("code_challenge")),
      state: Boolean(q("state")),
      nonce: Boolean(q("nonce")),
      "no id_token_hint": !authorize.searchParams.has("id_token_hint"),
    };
    const badChecks = Object.keys(authorizeChecks).filter((name) => !authorizeChecks[name]);
    if (badChecks.length) throw new Error(`authorize address fails ${badChecks.join(", ")}: ${authorize}`);
    chatgpt.nonce = q("nonce");
    chatgpt.challenge = q("code_challenge");
    chatgpt.redirectUri = redirectUri;
    pass("ChatGPT sign-in opened the authorize address with the expected parameters and no id_token_hint");

    const chatgptCallback = new URL(redirectUri);
    chatgptCallback.search = new URLSearchParams({ code: CHATGPT_CODE, state: q("state"), client_id: CHATGPT_CLIENT_ID, scope: CHATGPT_SCOPE }).toString();
    const chatgptBack = await ctx.newPage();
    const chatgptResponse = await chatgptBack.goto(chatgptCallback.toString());
    const chatgptPage = `${await chatgptBack.content()}\n${await chatgptBack.locator("body").innerText()}`;
    if (chatgptResponse.status() !== 200) await chatgptFailure(new Error(`ChatGPT callback answered ${chatgptResponse.status()}: ${chatgptPage.slice(0, 300)}`));
    if (/eyJ/.test(chatgptPage) || [...chatgpt.access, ...chatgpt.refresh].some((tok) => chatgptPage.includes(tok))) throw new Error("the callback page carries a token");
    await chatgptBack.close();
    const authFile = path.join(home, ".config", "coati", "chatgpt-auth.json");
    if (!existsSync(authFile)) await chatgptFailure(new Error("chatgpt-auth.json was not written"));
    const authMode = statSync(authFile).mode & 0o777;
    if (authMode !== 0o600) throw new Error(`chatgpt-auth.json mode is ${authMode.toString(8)}, expected 600`);
    const chatgptSaved = JSON.parse(readFileSync(configPath, "utf8"));
    if (chatgptSaved.provider === "chatgpt") throw new Error("the sign-in selected ChatGPT: only picking one of its models does");
    if (chatgptSaved.model !== undefined && chatgptSaved.model !== "e2e-model") throw new Error(`a model was chosen for the user: ${chatgptSaved.model}`);
    pass("ChatGPT callback: 200, no token in the page, chatgpt-auth.json is 0600, nothing selected");

    // Back from a sign-in started in its row, another service in use: the row's own check lists
    // ChatGPT's models at once. The one-time line sits in its open row, its button the only one there.
    const welcomeButton = welcome.locator('.ax-item[data-provider="chatgpt"] .ax-conn-note button:visible');
    await waitFor(async () => (await welcomeButton.count()) > 0, 15_000, "the ChatGPT one-time line").catch(welcomeFailure);
    await welcomeButton.click();
    await waitFor(() => JSON.parse(readFileSync(authFile, "utf8")).welcomed === true, 10_000, "the one-time flag saved");
    // A pick selects it.
    const modelList = welcome.locator('.ax-item[data-provider="chatgpt"] .ax-models:not(#axb-fold-list)');
    const e2eGpt = modelList.locator('.ax-radio[value="e2e-gpt"]');
    await waitFor(async () => (await e2eGpt.count()) > 0, 15_000, "the block offers E2E GPT").catch(welcomeFailure);
    const listText = await modelList.innerText();
    if (!listText.includes("E2E GPT") || listText.includes("Hidden")) throw new Error(`the model list must offer "E2E GPT" and not "Hidden":\n${listText}`);
    await e2eGpt.click();
    await waitFor(() => {
      const picked = JSON.parse(readFileSync(configPath, "utf8"));
      return picked.provider === "chatgpt" && picked.model === "e2e-gpt";
    }, 10_000, "ChatGPT selected with model e2e-gpt");
    await waitFor(async () => (await openStep()) === 2, 10_000, "the first-question step opening by itself").catch(welcomeFailure);
    if (welcomeErrors.length) throw new Error(`welcome page errors:\n${welcomeErrors.join("\n")}`);
    const windows = ctx.pages().map((p) => p.url()).filter((u) => !u.startsWith("about:"));
    if (windows.length !== 1) throw new Error(`the first run should leave one tab, found: ${windows.join(" | ")}`);
    pass("welcome: one-time line dismissed, E2E GPT chosen, first-question step open, a single tab left");
  }

  const page = await ctx.newPage();
  await page.goto(`chrome-extension://${extensionId}/panel/panel.html`);

  await waitFor(
    async () => {
      const cls = await page.locator("#status").getAttribute("class").catch(() => "");
      return (cls || "").includes("status--connected");
    },
    20000,
    "status--connected",
  ).catch(async (err) => {
    const cls = await page.locator("#status").getAttribute("class").catch(() => "?");
    const text = await page.locator("#status").textContent().catch(() => "?");
    const banner = await page.locator("body").innerText().catch(() => "?");
    throw new Error(
      `${err.message}\nstatus class="${cls}" text="${text}"\n--- panel text ---\n${banner.slice(0, 800)}` +
        `\n--- broker log ---\n${brokerLogTail()}`,
    );
  });
  pass("panel reached status--connected (Native Messaging handshake succeeded)");
  // Program and model work: no first-run card, no tour started on its own.
  await waitFor(async () => await page.locator("#firstRun").isHidden(), 10_000, "no first-run card once the welcome is done");
  if (await page.locator(".tour").isVisible().catch(() => false)) throw new Error("the guided tour started on its own");
  pass("panel after the welcome: no first-run card, no guided tour");

  // The panel is opened as a plain tab, so there is no page Coati may read:
  // the question must still go out, without the page (no switch to turn page
  // reading off any more — an unreadable tab never blocks a question).
  async function askPanel(question, expected) {
    await page.locator("#input").fill(question);
    await page.locator("#send").click();
    await waitFor(
      async () => {
        const bubble = page.locator(".message--assistant").last();
        if ((await bubble.count()) === 0) return false;
        const streaming = await page.locator(".message--assistant.message--streaming").count();
        const text = await bubble.textContent().catch(() => "");
        return streaming === 0 && !!text && text.includes(expected);
      },
      30000,
      `assistant answer containing "${expected}"`,
    ).catch(async (err) => {
      const panel = await page.locator("body").innerText().catch(() => "?");
      const html = await page.locator("#messages, main, body").first().innerHTML().catch(() => "?");
      throw new Error(
        `${err.message}\n--- panel text ---\n${panel.slice(0, 800)}\n--- markup ---\n${html.slice(0, 1500)}` +
          `\n--- broker log ---\n${brokerLogTail()}`,
      );
    });
    return page.locator(".message--assistant").last().textContent();
  }

  if (!ATTACH) {
    const chatgptAnswer = await askPanel(`coati chatgpt e2e ${Date.now()}`, CHATGPT_ANSWER.join("")).catch(chatgptFailure);
    const [refused, retried] = chatgpt.responses;
    if (chatgpt.responses.length !== 2 || chatgpt.access.length !== 2 || retried.auth !== chatgpt.access[1] || refused.auth === retried.auth) {
      throw new Error(
        `expected a 401 then one retry with the refreshed token: calls=${chatgpt.responses.length} tokens issued=${chatgpt.access.length} ` +
          `retry used refreshed=${retried?.auth === chatgpt.access[1]}\n--- broker log ---\n${brokerLogTail()}`,
      );
    }
    if (chatgpt.problems.length) throw new Error(`fake ChatGPT saw contract violations:\n${chatgpt.problems.join("\n")}`);
    pass(`first answer in the panel from ChatGPT (${chatgptAnswer.slice(0, 40)}); the 401 triggered one refresh and one retry with the new token; request bodies stateless and minimal`);
  }

  // The settings page loads as a module graph the lab bundle never exercises.
  const options = await ctx.newPage();
  const optionsErrors = [];
  options.on("pageerror", (e) => optionsErrors.push(String(e)));
  await options.goto(`chrome-extension://${extensionId}/options.html`);
  await waitFor(
    async () => (await options.locator("#accessMount .ax-fam-link").count()) === 3,
    15_000,
    "settings page renders the access block",
  );
  if (optionsErrors.length) throw new Error(`settings page errors:\n${optionsErrors.join("\n")}`);
  pass("settings page rendered the access block without errors");

  if (!ATTACH) {
    // A loopback address counts as "on this computer", where the access block shows no key
    // field: send exactly what the key field sends (lib/key-input.js submit()).
    await options.waitForFunction(() => document.getElementById("status")?.className.includes("status--connected"));
    await options.evaluate(
      (key) => chrome.runtime.sendMessage({ type: "coati:client-message", payload: { type: "settings.set", id: "e2e-key", provider: "openai-compat", apiKey: key, model: "e2e-model" } }),
      FAKE_MODEL_KEY,
    );
  }
  const answerText = await askPanel(`coati extension e2e ${Date.now()}`, "echo:");
  pass(`assistant answer received from the ${ATTACH ? "installed" : "key saved in Settings, from the"} fake provider: ${answerText.slice(0, 80)}`);

  if (!ATTACH) {
    // One-click sign-in: the block asks the program for the sign-in address and opens it; the
    // provider then sends the browser back to the program, which exchanges the code for a key.
    await pickService(options, "openrouter", "OpenRouter", "free");
    const signIn = await openSignInTab(options, "https://openrouter.ai/");
    const opened = new URL(signIn.url());
    const authUrl = opened.pathname === "/auth" ? opened : new URL(opened.searchParams.get("redirect_url"));
    await signIn.close();
    const callback = new URL(authUrl.searchParams.get("callback_url"));
    if (authUrl.host !== "openrouter.ai" || callback.hostname !== "localhost") throw new Error(`unexpected sign-in address ${authUrl}`);
    callback.search = new URLSearchParams({ code: "e2e-code", state: authUrl.searchParams.get("state") }).toString();
    const back = await ctx.newPage();
    const response = await back.goto(callback.toString());
    if (response.status() !== 200) throw new Error(`callback answered ${response.status()}: ${await back.locator("body").innerText()}`);
    if (!exchangeBody.includes('"code":"e2e-code"')) throw new Error(`exchange not received: ${exchangeBody}`);
    const config = () => JSON.parse(readFileSync(path.join(home, ".config", "coati", "config.json"), "utf8"));
    const saved = config();
    // The key is stored for OpenRouter; the service in use stays until a model is picked.
    if (!saved.apiKeys?.["openai-compat"]?.["https://openrouter.ai"] || saved.baseUrl === "https://openrouter.ai/api/v1" || saved.model !== "e2e-model") {
      throw new Error(`sign-in changed the service in use or lost the key: provider=${saved.provider} baseUrl=${saved.baseUrl} model=${saved.model}`);
    }
    // The block checks the key on screen ("Key working") and offers OpenRouter's own models, the
    // choice's first control focused (its search, else a model; none when the list is empty).
    const openRouter = options.locator('#accessMount .ax-item[data-provider="openrouter"]');
    await waitFor(async () => (await openRouter.locator(".ax-conn-line .ax-ok").count()) > 0, 15_000, "the block checks the key and offers its models").catch(async (err) => {
      const block = await options.locator("#accessMount").innerText();
      throw new Error(`${err.message}\nblock:\n${block.slice(-600)}\n--- broker log ---\n${brokerLogTail()}`);
    });
    // The models are asked once the key is saved: the list comes back marked, and the models that
    // cannot answer (zero quota, gone, no system prompt) are not offered.
    await waitFor(async () => openRouter.locator('[data-model-check="done"]').isVisible(), 20_000, "the block ends the model check").catch(async (err) => {
      throw new Error(`${err.message}\nblock:\n${(await options.locator("#accessMount").innerText()).slice(-600)}\n--- broker log ---\n${brokerLogTail()}`);
    });
    const row = (id) => openRouter.locator(".ax-model", { has: options.locator(`input[value="${id}"]`) });
    const offered = [];
    for (const id of Object.keys(MODEL_CHECK_ANSWERS)) if ((await row(id).count()) > 0) offered.push(id);
    if (offered.join() !== ["e2e/answers:free", "e2e/limited:free", "e2e/busy:free"].join()) throw new Error(`model check: offered ${offered.join(", ")}`);
    const marks = [await row("e2e/busy:free").getAttribute("data-check"), await row("e2e/limited:free").getAttribute("data-check"), await row("e2e/answers:free").getAttribute("data-check")];
    if (marks.join() !== ["busy", "limited", null].join()) throw new Error(`model check marks: ${marks.join()}`);
    const focus = await openRouter.locator(".ax-choice").evaluate((node) => ({
      controls: [...node.querySelectorAll("input")].some((input) => input.offsetParent),
      focused: node.contains(document.activeElement),
    }));
    if (focus.controls && !focus.focused) throw new Error("the block's model choice is not focused");
    // Picking a model selects the service (the list is OpenRouter's live catalog: send what a
    // row sends); the service left keeps its own model.
    await options.evaluate(() => chrome.runtime.sendMessage({ type: "coati:client-message", payload: { type: "settings.set", id: "e2e-pick", provider: "openai-compat", baseUrl: "https://openrouter.ai/api/v1", model: "e2e/free-model" } }));
    await waitFor(async () => config().model === "e2e/free-model", 10_000, "the picked model selects OpenRouter");
    const picked = config();
    const left = picked.compatServices?.find((svc) => svc.baseUrl !== "https://openrouter.ai/api/v1");
    if (picked.baseUrl !== "https://openrouter.ai/api/v1" || left?.model !== "e2e-model") {
      throw new Error(`model pick: baseUrl=${picked.baseUrl}, the service left has model ${left?.model}`);
    }
    if ((await openRouter.locator('a[href="https://openrouter.ai/settings/keys"]').count()) < 1) {
      throw new Error("the block's OpenRouter row has no link to its keys page");
    }
    pass("one-click OpenRouter sign-in: callback on localhost, code exchanged, key saved and checked without changing the service in use, models asked (busy and limited kept and marked, the other three hidden), model choice focused; a model pick selects OpenRouter");

    // The panel's model menu is the block's list: same models, same order, for the same service; its
    // « Connect a model » brings the Settings tab already open to the front, on the block.
    await page.locator("#modelPill").click();
    const fold = page.locator("#modelMenu .model-menu-group", { hasText: "OpenRouter" });
    await waitFor(async () => (await fold.locator(".ax-radio").count()) > 0, 15_000, "OpenRouter's fold in the panel's model menu");
    const values = (radios) => radios.evaluateAll((inputs) => inputs.filter((i) => i.offsetParent).map((i) => i.value).join());
    const [inMenu, inBlock] = [await values(fold.locator(".ax-radio")), await values(openRouter.locator(".ax-radio"))];
    if (inMenu !== inBlock) throw new Error(`the panel's menu lists ${inMenu}, the block ${inBlock}`);
    // The services not in use are read as the menu opens: the service left lists its model there too.
    await waitFor(async () => (await page.locator('#modelMenu .ax-radio[value="e2e-model"]').count()) > 0, 15_000, "the service left in the panel's model menu");
    const settingsOpen = () => ctx.pages().filter((p) => p.url().includes("/options.html")).length;
    const openBefore = settingsOpen();
    await options.evaluate(() => scrollTo(0, document.body.scrollHeight));
    await page.locator("#modelMenu .model-menu-add").click();
    const onBlock = () => options.evaluate(() => {
      const r = document.getElementById("accessMount").getBoundingClientRect();
      return location.hash === "" && r.bottom > 0 && r.top < innerHeight;
    });
    await waitFor(onBlock, 10_000, "Settings on the access block");
    if (settingsOpen() !== openBefore) throw new Error("« Connect a model » opened another Settings tab");
    pass("the panel's model menu lists OpenRouter's models as the block does, and the service left's; « Connect a model » reuses the Settings tab, on the block");

    // No ChatGPT token reaches the extension: not its storage, not its consoles.
    const stored = await options.evaluate(async () => JSON.stringify({ local: await chrome.storage.local.get(null), session: await chrome.storage.session.get(null) }));
    const secrets = [...chatgpt.access, ...chatgpt.refresh, chatgpt.idToken, CHATGPT_CODE];
    const leaks = (text) => /eyJ/.test(text) || secrets.some((secret) => text.includes(secret));
    if (leaks(stored)) throw new Error("a ChatGPT token or code shows up in chrome.storage");
    const leaked = consoleLines.filter(leaks).map((line) => line.replace(/eyJ[\w.-]*/g, "eyJ…").slice(0, 200));
    if (leaked.length) throw new Error(`a ChatGPT token or code shows up in the extension console:\n${leaked.join("\n")}`);
    pass(`no ChatGPT token in chrome.storage.local/session or in ${consoleLines.length} console messages`);

    // The older program installed (OLD_RELEASE, its manifest written): the open service says so with
    // its Update instead of an empty list, and Update leads to Settings' local program line, which
    // gives the update for this system (Linux here: the install command); once the current program
    // replaces it, the line says it is connected, no setting changed.
    const CURRENT = JSON.parse(readFileSync(path.join(ROOT, "broker/package.json"), "utf8")).version;
    const installProgram = async (bin) => {
      await stopProgram();
      writeManifests(bin);
      startProgram(bin);
    };
    // An older program's hello-ok carries no version.
    const connectedVersion = () =>
      options.evaluate(() => chrome.runtime.sendMessage({ type: "coati:panel-ready" }).then((r) => (r?.state === "connected" ? (r.version ?? "none") : null)));
    const blockFailure = async (err) => {
      throw new Error(`${err.message}\nblock:\n${(await options.locator("#accessMount").innerText()).slice(-600)}\n--- broker log ---\n${brokerLogTail()}`);
    };
    await installProgram(OLD_BINARY);
    await waitFor(async () => (await connectedVersion()) === "none", 20_000, `the ${OLD_RELEASE} program connected`).catch(blockFailure);
    await options.reload();
    await pickService(options, "openrouter", "OpenRouter", "free");
    const updateLine = openRouter.locator(".ax-update");
    await waitFor(() => updateLine.isVisible(), 15_000, "the update line in the open service").catch(blockFailure);
    const choice = await openRouter.locator(".ax-choice").evaluate((node) => ({ shown: !node.hidden, models: node.querySelectorAll(".ax-radio").length }));
    if (choice.shown && choice.models === 0) throw new Error("an empty model list next to the update line");
    if (!says(await options.locator("#setupProgram").innerText(), "common_status_outdated")) throw new Error("Settings does not say the program needs an update");
    await waitFor(() => page.locator("#updateProgram").isVisible(), 15_000, "the panel's Update button");
    pass(`${OLD_RELEASE} program installed: the open service shows the update line (no empty list), Settings and the panel say it`);

    const savedBefore = JSON.parse(readFileSync(configPath, "utf8"));
    const findLine = () => ctx.pages().find((p) => p.url().endsWith("/options.html#setup-program"));
    const lineFailure = (from) => async (err) => {
      const text = await from()?.locator("#setup-program").innerText().catch(() => "?");
      throw new Error(`${err.message}\ntabs: ${ctx.pages().map((p) => p.url()).join(" | ")}\n--- program line ---\n${text ?? "none"}\n--- broker log ---\n${brokerLogTail()}`);
    };
    // The line's update in view: the install command, and no install link.
    const showsUpdate = async (from) => {
      const shown = await from.evaluate(() => {
        const section = document.getElementById("setup-program");
        const box = section.getBoundingClientRect();
        const command = section.querySelector(".setup-update .setup-command-text");
        return Boolean(command?.offsetParent) && command.textContent.includes("getcoati.com/install.sh") && box.top < innerHeight && box.bottom > 0;
      });
      return shown && !says(await from.locator("#setupProgram").innerText(), "program_install");
    };
    const settingsTabs = () => ctx.pages().filter((p) => p.url().includes("/options.html")).length;
    const tabsBefore = settingsTabs();
    await updateLine.locator("a").click();
    await waitFor(() => showsUpdate(options), 10_000, "Settings scrolled to its program line's update").catch(lineFailure(() => options));
    if (settingsTabs() !== tabsBefore) throw new Error("the access block's Update in Settings opened another tab");
    await page.locator("#updateProgram").click();
    await waitFor(async () => Boolean(findLine()) && (await showsUpdate(findLine()).catch(() => false)), 15_000, "the panel's Update on Settings' program line").catch(lineFailure(findLine));
    const lineTab = findLine();
    const lineErrors = [];
    lineTab.on("pageerror", (e) => lineErrors.push(String(e)));
    pass("Update (access block in Settings, then panel) leads to Settings' program line, which gives the install command to update it");

    await installProgram(BINARY);
    await waitFor(async () => (await connectedVersion()) === CURRENT, 30_000, `the ${CURRENT} program connected`).catch(lineFailure(() => lineTab));
    // Its update stays in place, faded and inert, under a green line that says it worked.
    const updatedLook = () =>
      lineTab.evaluate(() => {
        const means = document.querySelector("#setup-program .setup-update");
        const line = document.querySelector("#setup-program .status-ok");
        return { faded: Boolean(means?.offsetParent) && means.inert && means.classList.contains("is-done"), line: line?.offsetParent ? line.textContent : "" };
      });
    await waitFor(
      async () => {
        const look = await updatedLook();
        return says(await lineTab.locator("#setupProgram").innerText(), "common_status_connected") && look.faded && says(look.line, "setup_program_updated", true);
      },
      15_000,
      "the program line saying it is connected, its update faded under the green line",
    ).catch(lineFailure(() => lineTab));
    const savedAfter = JSON.parse(readFileSync(configPath, "utf8"));
    if (["provider", "baseUrl", "model"].some((k) => savedAfter[k] !== savedBefore[k])) throw new Error("the update changed a setting");
    if (lineErrors.length) throw new Error(`program line tab errors:\n${lineErrors.join("\n")}`);
    pass(`program back to ${CURRENT}: the program line says it is connected, its update faded under the green line, no setting changed`);
  }
  console.log("== scripts/ci/extension-e2e.mjs: ALL PASS ==");
} catch (err) {
  console.error(`FAIL: ${err.stack || err}`);
  if (process.env.GITHUB_ACTIONS) {
    // Job logs need a signed-in account; annotations are public.
    const enc = (s) => String(s).replace(/%/g, "%25").replace(/\r/g, "").replace(/\n/g, "%0A");
    const body = `${err.stack || err}\n--- broker log (tail) ---\n${brokerLogTail().split("\n").slice(-25).join("\n")}`;
    console.log(`::error title=scripts/ci/extension-e2e.mjs::${enc(body).slice(0, 6000)}`);
  }
  process.exitCode = 1;
} finally {
  if (ctx) await ctx.close().catch(() => {});
  cleanup();
}
