// One-click browser sign-in (docs/PROTOCOL.md "OAuth sign-in", "ChatGPT sign-in"): PKCE flow with a
// single pending attempt for either service, completed by `GET /oauth/callback` (OpenRouter) or
// `GET /auth/callback` (ChatGPT). The code and any key or token never appear in the returned page
// or in any log line.

import { randomBytes, timingSafeEqual } from "node:crypto";
import { isValidKeyFormat } from "./key-format.ts";
import { isValidApiKeyFormat } from "./protocol/shared.ts";
import { t, type Lang, type MessageCode } from "./messages.ts";
import { loggedFetch, sanitizeLogValue } from "./logging.ts";
import type { OAuthFailReason } from "./protocol/server-messages.ts";
import { authorizeUrl, ChatGptAuthError, chatGptRedirectUri, DYNAMIC_CLIENT_ID, exchangeCode, issuedClientId, pkceChallenge } from "./chatgpt-auth.ts";

const fetchLogged = loggedFetch();

export const OPENROUTER_API_BASE_URL = "https://openrouter.ai/api/v1";
export const OAUTH_CALLBACK_PATH = "/oauth/callback";
export const OAUTH_TTL_MS = 10 * 60 * 1000;
export const OAUTH_EXCHANGE_TIMEOUT_MS = 15_000;
const MAX_EXCHANGE_BODY_CHARS = 4096;

export type OAuthService = "openrouter" | "chatgpt";
type OnFailed = (reason: OAuthFailReason) => void;

const b64url = (buf: Buffer): string => buf.toString("base64url");

/** OpenRouter API base for the code exchange and the key check; overridable by the environment so an
 * end-to-end run can use a local stand-in. */
export function openRouterApiBase(): string {
  return process.env.COATI_OPENROUTER_API_BASE || OPENROUTER_API_BASE_URL;
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function page(ok: boolean, lang: Lang, code: MessageCode = ok ? "oauth.connected" : "oauth.failed"): Response {
  const text = escapeHtml(t(code, lang));
  const html = `<!doctype html><html lang="${lang === "zh_CN" ? "zh-CN" : lang}"><head><meta charset="utf-8"><title>Coati</title></head><body><p>${text}</p></body></html>`;
  return new Response(html, {
    status: ok ? 200 : 400,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": "default-src 'none'",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
    },
  });
}

interface Pending {
  service: OAuthService;
  state: string;
  verifier: string;
  nonce?: string;
  expiresAt: number;
  lang: Lang;
  /** ChatGPT re-sign-in: the issued client id the callback must come back with. */
  clientId?: string;
}

/** `silent`: a hit that proves nothing about the attempt (no pending one, or a wrong state): static page only. */
type Failure = { why: string; reason: OAuthFailReason; lang: Lang; silent?: true };

export function createOAuthFlow() {
  let pending: Pending | null = null;
  let lastIgnoredLog = 0;

  /** Consumes the pending attempt (single use) when `state` matches in constant time, the attempt is live and is for `service`.
   * An expired attempt is cleared whatever the state; a hit with another state leaves a live attempt untouched. */
  function take(params: URLSearchParams, service: OAuthService): Pending | Failure {
    const attempt = pending;
    if (!attempt) return { why: "no pending attempt", reason: "expired", lang: "en", silent: true };
    const expired = Date.now() > attempt.expiresAt;
    if (expired) pending = null;
    const stateBuf = Buffer.from(params.get("state") ?? "");
    const expectedBuf = Buffer.from(attempt.state);
    if (stateBuf.length !== expectedBuf.length || !timingSafeEqual(stateBuf, expectedBuf)) return { why: "state mismatch", reason: "expired", lang: attempt.lang, silent: true };
    pending = null;
    if (expired) return { why: "attempt expired", reason: "expired", lang: attempt.lang };
    if (attempt.service !== service) return { why: "pending attempt is for the other service", reason: "invalid", lang: attempt.lang };
    return attempt;
  }

  /** The one log line of a failed callback (never a code, verifier, state, token or URL), the push to the clients and the failure page. */
  function fail(service: OAuthService, f: Failure, onFailed: OnFailed, code?: MessageCode): Response {
    if (!f.silent) {
      console.error(`coati-broker: ${service} sign-in failed: ${f.why}`);
      onFailed(f.reason);
    } else if (Date.now() - lastIgnoredLog >= 60_000) {
      lastIgnoredLog = Date.now();
      console.error(`coati-broker: ${service} sign-in callback ignored: ${f.why}`);
    }
    return page(false, f.lang, code);
  }

  return {
    hasPending: (): boolean => pending !== null && Date.now() <= pending.expiresAt,

    /** Starts an attempt (replacing any previous one) and returns the URL to open. */
    start(service: OAuthService, port: number, lang: Lang, consent = false): string {
      const verifier = b64url(randomBytes(32));
      const state = b64url(randomBytes(32));
      const challenge = pkceChallenge(verifier);
      pending = { service, state, verifier, expiresAt: Date.now() + OAUTH_TTL_MS, lang };
      if (service === "chatgpt") {
        pending.nonce = b64url(randomBytes(32));
        pending.clientId = issuedClientId();
        return authorizeUrl({ redirectUri: chatGptRedirectUri(port), state, challenge, nonce: pending.nonce, consent });
      }
      const query = new URLSearchParams({
        callback_url: `http://localhost:${port}${OAUTH_CALLBACK_PATH}`,
        code_challenge: challenge,
        code_challenge_method: "S256",
        state,
      });
      return `https://openrouter.ai/auth?${query}`;
    },

    /** OpenRouter return: exchanges the code and hands the key to `onKey`. Any failure is the generic page, one log line and `onFailed`. */
    async complete(params: URLSearchParams, onKey: (key: string) => void | Promise<void>, onFailed: OnFailed): Promise<Response> {
      const attempt = take(params, "openrouter");
      if ("why" in attempt) return fail("openrouter", attempt, onFailed);
      const code = params.get("code");
      if (!code) return fail("openrouter", { why: "callback without code", reason: "invalid", lang: attempt.lang }, onFailed);
      const failure = (why: string, reason: OAuthFailReason): Response => fail("openrouter", { why, reason, lang: attempt.lang }, onFailed);
      let res: Response;
      try {
        res = await fetchLogged(`${openRouterApiBase()}/auth/keys`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ code, code_verifier: attempt.verifier, code_challenge_method: "S256" }),
          redirect: "error",
          signal: AbortSignal.timeout(OAUTH_EXCHANGE_TIMEOUT_MS),
        });
      } catch (err) {
        return failure(`exchange unreachable (${err instanceof Error ? err.name : "error"})`, "unreachable");
      }
      if (!res.ok) return failure(`exchange rejected (${res.status})`, "refused");
      try {
        const body = JSON.parse((await res.text()).slice(0, MAX_EXCHANGE_BODY_CHARS)) as { key?: unknown };
        const key = typeof body.key === "string" ? body.key.trim() : "";
        if (!isValidApiKeyFormat(key) || !isValidKeyFormat("openai-compat", OPENROUTER_API_BASE_URL, key)) return failure("exchange returned no usable key", "invalid");
        await onKey(key);
      } catch (err) {
        return failure(`exchange answer unusable (${err instanceof Error ? err.name : "error"})`, "invalid");
      }
      return page(true, attempt.lang);
    },

    /** ChatGPT return: checks the client id, exchanges the code (tokens are stored by chatgpt-auth) and calls `onSignedIn`. */
    async completeChatGpt(params: URLSearchParams, port: number, onSignedIn: () => void, onFailed: OnFailed): Promise<Response> {
      const attempt = take(params, "chatgpt");
      if ("why" in attempt) return fail("chatgpt", attempt, onFailed);
      const failure = (why: string, reason: OAuthFailReason = "invalid", code?: MessageCode): Response => fail("chatgpt", { why, reason, lang: attempt.lang }, onFailed, code);
      const error = params.get("error");
      if (error) {
        const description = params.get("error_description");
        const why = `callback error=${sanitizeLogValue(error)}${description ? ` (${sanitizeLogValue(description)})` : ""}`;
        return error === "access_denied" ? failure(why, "denied", "oauth.chatgpt-denied") : failure(why);
      }
      const code = params.get("code");
      const returned = params.get("client_id") ?? "";
      // Re-sign-in: the issued id must come back unchanged. New registration: the callback must carry the issued id.
      const clientId = attempt.clientId ?? returned;
      if (!code) return failure("callback without code");
      if (!clientId) return failure("callback without client_id");
      if (clientId === DYNAMIC_CLIENT_ID || returned === DYNAMIC_CLIENT_ID) return failure("callback returned dynamic_agent_client");
      if (attempt.clientId && returned && returned !== attempt.clientId) return failure("client_id mismatch");
      try {
        const { planUsage } = await exchangeCode({
          clientId,
          code,
          verifier: attempt.verifier,
          nonce: attempt.nonce!,
          redirectUri: chatGptRedirectUri(port),
          scope: params.get("scope") ?? undefined,
        });
        onSignedIn();
        return planUsage ? page(true, attempt.lang) : page(false, attempt.lang, "oauth.chatgpt-no-plan");
      } catch (err) {
        return err instanceof ChatGptAuthError ? failure(err.message, err.reason) : failure(`unexpected error (${err instanceof Error ? err.name : "error"})`);
      }
    },
  };
}

export type OAuthFlow = ReturnType<typeof createOAuthFlow>;
