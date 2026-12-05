// chat / summarize / act streaming — gating (size/budget/concurrency/vision),
// the provider stream loop, and the page-on-demand loop.

import { send } from "../ws-send.ts";
import { timelineCall, runBegin, runClientStep, runCloseStep, runStepNote, runReasoning, runSetLimits } from "../request-timeline.ts";
import { readHostCapacity } from "../host.ts";
import {
  logRequestReceived,
  logRequestCompleted,
  contextTooLarge,
  contextBudgetError,
  MAX_CONTEXT_CHARS,
  MAX_PAGE_CHARS,
} from "../logging.ts";
import { DEFAULT_OLLAMA_URL } from "../config.ts";
import { fetchPsEntries, matchesModel, ollamaContentChars, ollamaPromptChars, listModelEntries as listOllamaModelEntries } from "../providers/ollama.ts";
import { isLoopbackHost } from "../providers/openai-compat.ts";
import type { ModelProvider, ProviderRuntimeOptions } from "../providers/types.ts";
import {
  buildPrompt,
  HISTORY_CHAR_BUDGET,
  isAuthRequiredError,
  isQuotaExceededError,
  isRateLimitedError,
  isModelMissingError,
  isProviderOverloadedError,
  isModelUnavailableError,
  isModelStalledError,
  isVisionUnsupportedError,
  ModelTimeoutError,
  RateLimitedError,
  PageMarkerDetector,
  type BuiltPrompt,
  type PageMarker,
  type PageMarkerPosition,
  type SearchRun,
  searchDeclinedNote,
  openFailedNote,
  SEARCH_BUDGET_NOTE,
  SEARCH_REPEAT_NOTE,
} from "../model.ts";
import {
  SEARCH_MAX_PER_QUESTION,
  SEARCH_MAX_OPENED,
  SEARCH_BUDGET_LOCAL_CHARS,
  SEARCH_BUDGET_ONLINE_CHARS,
  CHAT_MAX_MODEL_TURNS,
  searchContentError,
  openContentError,
  type Context,
  type ReadPart,
  type ChatImage,
  type ChatAbility,
  type HistoryEntry,
  type PageMeta,
  type ErrorCode,
  type SearchBody,
  type SearchDeclineReason,
  type SearchPageEntry,
  type OpenDeclineReason,
  type OpenFailedEntry,
  type RunLimits,
  type RunStep,
} from "../protocol.ts";
import type { Lang } from "../messages.ts";
import type { SettingsCtx } from "./settings.ts";
import type { PagePart } from "../model/build.ts";

// Per-connection cap on simultaneously in-flight model streams. Without it, an
// authenticated client sending N chat/summarize messages back to back
// spawns N provider calls with no limit. See docs/PROTOCOL.md "Limites".
export const MAX_CONCURRENT_STREAMS = 3;

/** Maps a thrown provider error to the wire error code / log outcome —
 * factored out of runStream's own catch block so the page-on-demand loop
 * (handleChatPageOnDemand below) classifies a provider failure the exact
 * same way, for any provider, without duplicating the branching chain. */
function classifyProviderError(err: unknown): { code: ErrorCode; retryAfterSec?: number; outcome: string; message: string; logReason: string } {
  const message = err instanceof Error ? err.message : String(err);
  // The journal never gets a service's own text: an error that carries some names its fixed part.
  const logReason = (err as { logReason?: string } | undefined)?.logReason ?? message;
  const code: ErrorCode = isAuthRequiredError(err)
    ? "auth-required"
    : isQuotaExceededError(err)
      ? "quota-exceeded"
      : isRateLimitedError(err)
        ? "rate-limited"
        : isModelMissingError(err)
          ? "model-missing"
          : isProviderOverloadedError(err)
            ? "provider-overloaded"
            : isModelStalledError(err)
              ? "model-stalled"
              : isVisionUnsupportedError(err)
                ? "vision-unsupported"
                : isModelUnavailableError(err)
                  ? "model-unavailable"
                  : "internal";
  const retryAfterSec = err instanceof RateLimitedError ? err.retryAfterSec : undefined;
  const outcome = err instanceof ModelTimeoutError ? "timeout" : isModelStalledError(err) ? "stalled" : `error:${code}`;
  return { code, retryAfterSec, outcome, message, logReason };
}

/** Gap between two `progress` thinking notifications of one call. */
export const THINKING_PROGRESS_REPEAT_MS = 30_000;

/** Handle a provider call's own in-flight `progress` notifications
 * (Ollama-only, docs/PROTOCOL.md's `progress` message) — factored out of
 * runStream so the page-on-demand loop (runOnDemandCall below) gets the
 * exact same loading/reading/thinking behaviour for every provider call it
 * makes, without duplicating the polling logic. A no-op shell (every method
 * is a harmless no-op) for any non-Ollama provider. */
interface ProgressTracker {
  /** Call on the first real content event of the stream (before forwarding
   * it) — stops the /api/ps poll. Idempotent. */
  markFirstChunk(): void;
  /** Call on a `thinking` event, before any content chunk — emits
   * progress:thinking, repeated at most every THINKING_PROGRESS_REPEAT_MS,
   * never after a content chunk. */
  markThinking(): void;
  /** Call once the stream is done/erroring/cancelled — stops the poll loop
   * for good, whichever way the call ended. */
  stop(): void;
}

/** Progress notifications (Ollama only). Checks
 * /api/ps before the stream starts, emits loading/reading, then polls every
 * 1 s until the model appears in /api/ps or the caller reports the first
 * chunk. Awaited before the stream loop starts, same as the inline version
 * this replaces, so the initial loading/reading notification always
 * precedes any chunk. */
async function startProgressTracking(
  ws: { send(data: string): unknown },
  id: string,
  provider: ModelProvider,
  providerOpts: ProviderRuntimeOptions,
  signal: AbortSignal,
): Promise<ProgressTracker> {
  let firstChunkSent = false;
  let progressPollingDone = false;
  // Thinking stage: sent before any content when the provider emits thinking
  // events, and repeated so the panel's deadline keeps being pushed back.
  let thinkingSentAt = -Infinity;

  if (provider.id === "ollama") {
    const ollamaUrl = providerOpts.ollamaUrl ?? DEFAULT_OLLAMA_URL;
    const model = providerOpts.model ?? "";
    const psEntries = await fetchPsEntries({ ollamaUrl, signal }).catch(() => [] as Awaited<ReturnType<typeof fetchPsEntries>>);
    if (!signal.aborted) {
      const alreadyLoaded = psEntries.some((e) => matchesModel(e.name, model));
      send(ws, { type: "progress", id, stage: alreadyLoaded ? "reading" : "loading" });
      if (alreadyLoaded) {
        progressPollingDone = true;
      } else {
        // Poll /api/ps every 1 s in background; stop when model appears or stream ends.
        void (async () => {
          while (!progressPollingDone && !firstChunkSent) {
            await new Promise<void>((r) => setTimeout(r, 1000));
            if (progressPollingDone || firstChunkSent) break;
            const ps = await fetchPsEntries({ ollamaUrl, signal }).catch(() => [] as Awaited<ReturnType<typeof fetchPsEntries>>);
            if (ps.some((e) => matchesModel(e.name, model))) {
              if (!firstChunkSent) send(ws, { type: "progress", id, stage: "reading" });
              progressPollingDone = true;
              break;
            }
          }
        })();
      }
    }
  }

  return {
    markFirstChunk() {
      firstChunkSent = true;
      progressPollingDone = true;
    },
    markThinking() {
      const now = Date.now();
      if (!firstChunkSent && now - thinkingSentAt >= THINKING_PROGRESS_REPEAT_MS) {
        thinkingSentAt = now;
        send(ws, { type: "progress", id, stage: "thinking" });
      }
    },
    stop() {
      progressPollingDone = true;
    },
  };
}

async function runStream(
  ws: { send(data: string): unknown },
  active: Map<string, AbortController>,
  id: string,
  built: BuiltPrompt,
  provider: ModelProvider,
  providerOpts: ProviderRuntimeOptions,
  startedAt: number,
  pageReport?: PageReport,
  /** Set for a `chat`: its run log is kept. */
  question?: string,
): Promise<void> {
  const controller = new AbortController();
  active.set(id, controller);
  const progress = await startProgressTracking(ws, id, provider, providerOpts, controller.signal);
  const tally = question !== undefined ? makeRunTally(id, provider, providerOpts) : undefined;
  if (question !== undefined) runBegin(id, { provider: provider.id, model: providerOpts.model ?? "", question });
  let stop: OnDemandCallResult["stop"];
  let stats: OnDemandCallResult["stats"];
  let reasoned = false;

  try {
    let usage: Usage = { inputTokens: 0, outputTokens: 0 };
    // "historique": forwarded verbatim as
    // DoneMessage.historyKept below — undefined stays undefined (no
    // `history` on this request), never coerced to 0.
    let historyKept: number | undefined;
    timelineCall(id);
    for await (const event of provider.streamAnswer(built, { signal: controller.signal, ...providerOpts })) {
      if (controller.signal.aborted) break;
      if (event.kind === "usage") {
        usage = event.usage;
        historyKept = event.historyKept;
        stop = event.stop;
        stats = event.stats;
        continue;
      }
      // Thinking event — emit progress:thinking
      // once (before any content chunk), never forward as text.
      if (event.kind === "thinking") {
        progress.markThinking();
        reasoned = true;
        runReasoning(id, event.text);
        continue;
      }
      progress.markFirstChunk();
      send(ws, { type: "chunk", id, delta: event.text });
    }
    tally?.call({ usage, stop, stats, reasoned });
    runCloseStep(id, {
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      ...(usage.uncounted ? { uncounted: true as const } : {}),
      stop: controller.signal.aborted ? "cancelled" : stop === "length" ? "length" : usage.uncounted ? "cut" : "answer",
    });
    if (controller.signal.aborted) {
      send(ws, { type: "error", id, code: "cancelled", message: "request cancelled", ...(await tally?.end()) });
      logRequestCompleted(id, "cancelled", Date.now() - startedAt);
    } else {
      send(ws, {
        type: "done",
        id,
        usage,
        ...(historyKept !== undefined ? { historyKept } : {}),
        ...(pageReport ? { page: pageReport } : {}),
        ...(await tally?.end()),
      });
      logRequestCompleted(id, "ok", Date.now() - startedAt);
    }
  } catch (err) {
    progress.stop();
    runCloseStep(id, { stop: controller.signal.aborted ? "cancelled" : "error" });
    if (controller.signal.aborted) {
      send(ws, { type: "error", id, code: "cancelled", message: "request cancelled", ...(await tally?.end()) });
      logRequestCompleted(id, "cancelled", Date.now() - startedAt);
    } else {
      const { code, retryAfterSec, outcome, message, logReason } = classifyProviderError(err);
      send(ws, { type: "error", id, code, message, ...(retryAfterSec !== undefined ? { retryAfterSec } : {}), ...(await tally?.end()) });
      logRequestCompleted(id, outcome, Date.now() - startedAt, logReason);
    }
  } finally {
    progress.stop();
    active.delete(id);
  }
}

/**
 * (docs/PROTOCOL.md §4): resolves whether
 * `provider` can see an attached image RIGHT NOW, with `opts` (the active
 * model). Prefers the live, per-model `supportsVision` probe (ollama,
 * openai-compat); falls back to the provider's static `vision` field
 * (claude-api, claude-cli, an external module that declared one); a
 * provider with NEITHER (a module that declared nothing) fails closed —
 * `false`, never `undefined` — per docs/MODULES.md's documented safe
 * default. Never throws: a `supportsVision` rejection is treated as
 * "unknown", not as a hard false (a transient probe failure shouldn't block
 * a request a model may well be able to answer).
 */
async function resolveVisionSupport(
  provider: ModelProvider,
  opts: ProviderRuntimeOptions,
): Promise<boolean | undefined> {
  if (provider.supportsVision) {
    try {
      return await provider.supportsVision(opts);
    } catch {
      return undefined;
    }
  }
  if (provider.vision !== undefined) return provider.vision;
  return false;
}

/** Shared SYNCHRONOUS preamble for every streaming request type
 * (chat/summarize): log receipt, reject an
 * oversized payload, reject a full concurrency cap, reject an unknown
 * configured provider. Returns the resolved provider/opts/startedAt on
 * success, or `undefined` once it has already sent an error and logged the
 * outcome itself (caller just returns in that case). */
function gateStreamingRequest(
  ws: { send(data: string): unknown },
  message: { id: string },
  active: Map<string, AbortController>,
  settingsCtx: SettingsCtx,
  opts: {
    logType: string;
    logContextKind: string | undefined;
    logTextLength: number;
    logPageKind: string | undefined;
    logFactsCount: number;
    logItemsCount: number;
    hasImage: boolean;
    tooLargeText?: string;
    budgetContext?: Context;
  },
): { provider: ModelProvider; providerOpts: ProviderRuntimeOptions; startedAt: number } | undefined {
  const startedAt = Date.now();
  logRequestReceived(
    opts.logType,
    message.id,
    opts.logContextKind,
    opts.logTextLength,
    opts.logPageKind,
    opts.logFactsCount,
    opts.logItemsCount,
    opts.hasImage,
  );
  if (opts.tooLargeText !== undefined && contextTooLarge(opts.tooLargeText)) {
    send(ws, { type: "error", id: message.id, code: "context-too-large", message: `text exceeds ${MAX_CONTEXT_CHARS} characters` });
    logRequestCompleted(message.id, "error:context-too-large", Date.now() - startedAt);
    return undefined;
  }
  const budgetError = contextBudgetError(opts.budgetContext);
  if (budgetError) {
    send(ws, { type: "error", id: message.id, code: "context-too-large", message: budgetError });
    logRequestCompleted(message.id, "error:context-too-large", Date.now() - startedAt);
    return undefined;
  }
  if (active.size >= MAX_CONCURRENT_STREAMS) {
    send(ws, { type: "error", id: message.id, code: "bad-request", message: `too many concurrent requests (max ${MAX_CONCURRENT_STREAMS} per connection)` });
    logRequestCompleted(message.id, "error:bad-request", Date.now() - startedAt);
    return undefined;
  }
  // docs/PROTOCOL.md: a configured provider that
  // isn't known (built in or a module loaded successfully) fails the request
  // as model-unavailable, naming the missing id — it is NEVER silently
  // swapped for another provider.
  if (!settingsCtx.provider) {
    const message2 = `configured provider "${settingsCtx.providerId}" is not available (unknown or failed to load)`;
    send(ws, { type: "error", id: message.id, code: "model-unavailable", message: message2 });
    logRequestCompleted(message.id, "error:model-unavailable", Date.now() - startedAt, message2);
    return undefined;
  }
  return { provider: settingsCtx.provider, providerOpts: settingsCtx.providerOpts, startedAt };
}

/** Gates a request carrying `image` on
 * vision support BEFORE calling the provider (docs/PROTOCOL.md §4). Returns
 * true when the request should proceed (vision known-true, or unknown —
 * left to the provider's own 400), false once it has already sent
 * vision-unsupported and logged the outcome. */
async function gateVisionSupport(
  ws: { send(data: string): unknown },
  message: { id: string },
  provider: ModelProvider,
  providerOpts: ProviderRuntimeOptions,
  startedAt: number,
): Promise<boolean> {
  const vision = await resolveVisionSupport(provider, providerOpts);
  if (vision === false) {
    const message2 = `active model (provider "${provider.id}") does not support image input`;
    send(ws, { type: "error", id: message.id, code: "vision-unsupported", message: message2 });
    logRequestCompleted(message.id, "error:vision-unsupported", Date.now() - startedAt, message2);
    return false;
  }
  return true;
}

/** Shared preamble for the two streaming request types answered without the
 * marker loop (summarize, and a `chat` dispatch.ts routes here): gate, then
 * optionally gate vision, fit `context` to the model's window, then
 * buildPrompt/runStream. `done.page` reports the part that was read. */
export function handleStreamingRequest(
  ws: { send(data: string): unknown },
  message: { id: string },
  active: Map<string, AbortController>,
  settingsCtx: SettingsCtx,
  opts: {
    logType: string;
    logContextKind: string | undefined;
    logTextLength: number;
    logPageKind: string | undefined;
    logFactsCount: number;
    logItemsCount: number;
    tooLargeText?: string;
    budgetContext?: Context;
    image?: ChatImage;
    /** Present with `context`: the part of the page being continued. */
    readPart?: ReadPart;
    hasHistory?: boolean;
    /** `part` is set for a continuation; `context` is the fitted one. */
    build: (context?: Context, part?: PagePart) => BuiltPrompt;
  },
): void {
  const gated = gateStreamingRequest(ws, message, active, settingsCtx, { ...opts, hasImage: opts.image !== undefined });
  if (!gated) return;
  const { provider, providerOpts, startedAt } = gated;
  const chatQuestion = opts.logType === "chat" ? opts.tooLargeText : undefined;
  void (async () => {
    if (opts.image && !(await gateVisionSupport(ws, message, provider, providerOpts, startedAt))) return;
    const context = opts.budgetContext;
    if (!context) {
      void runStream(ws, active, message.id, opts.build(), provider, providerOpts, startedAt, undefined, chatQuestion);
      return;
    }
    const from = opts.readPart?.from ?? 0;
    const partOf = (chars: number) => (from > 0 ? { from, chars } : undefined);
    const fit = await fitPageContent(
      opts.readPart?.level ?? "text",
      context,
      from,
      (c) => opts.build(c, partOf(context.text?.length ?? 0)),
      provider,
      providerOpts,
      opts.hasHistory === true,
    );
    void runStream(ws, active, message.id, opts.build(fit.context, partOf(fit.report.chars)), provider, providerOpts, startedAt, fit.report, chatQuestion);
  })();
}

// ---------------------------------------------------------------------------
// The marker loop — docs/PROTOCOL.md "Page on demand" and "Search". A
// `chat` that carries `page` and no `context` shows the model only the page's
// metadata; a `chat` with abilities may search, open results, or act. When the
// model's streamed answer holds a marker (model/page-marker.ts), the broker asks
// the client (page, search, open), re-runs the same question with the
// answer, and repeats within the per-question caps and CHAT_MAX_MODEL_TURNS.
// ---------------------------------------------------------------------------

/** How long the broker waits for a `page.content`/`page.decline` after
 * sending a `page.request`, before failing the request outright with
 * `page-unavailable` (docs/PROTOCOL.md "Page on demand"). */
export const PAGE_REQUEST_TIMEOUT_MS = 120_000;

/** Same wait for a `search.request`, long enough for the user to answer the
 * panel's Allow / Refuse card (docs/PROTOCOL.md "Search"). */
export const SEARCH_REQUEST_TIMEOUT_MS = 300_000;

// Fitting page content to the ACTIVE model's own context window
// (docs/PROTOCOL.md "Fitting the page"): Ollama's own contextTokens tier when
// the active provider is ollama (the num_ctx the request will use), else a
// per-provider fixed figure. ~3.5 chars/token is the rule of thumb for Latin
// script; never presented to a human as exact.
const PAGE_CHARS_PER_TOKEN = 3.5;
const PAGE_ANSWER_RESERVE_TOKENS = 2000;
// Ollama lookup failure only (daemon unreachable, model not found).
const OLLAMA_FALLBACK_CONTEXT_TOKENS = 8192;
// A part always makes progress, even when the rest of the prompt fills the window.
const MIN_PAGE_ROOM_CHARS = 2000;
// claude-api/claude-cli front Anthropic models: 200k tokens is Claude's own
// documented window. Every other provider (openai-compat, an external module)
// reports no context size to this broker, so 32768 is a conservative guess.
const CLAUDE_CONTEXT_TOKENS = 200_000;
const OTHER_PROVIDER_CONTEXT_TOKENS = 32_768;
// A continuation's range note ("characters a–b of n") is built with an empty
// text while sizing and carries the real end afterwards.
const PART_RANGE_SLACK_CHARS = 16;
// A cut lands on a line break when one falls within this share of the room.
const LINE_BREAK_WINDOW = 0.02;
const MARKER_DRAIN_MS = 2000;

/** Exported for tests. Pure: characters of page text that fit the model's
 * window next to `overheadChars` of other prompt (instructions, question,
 * facts/items/elements, system prompt). Ollama grows its context step to hold
 * the history; other providers reserve HISTORY_CHAR_BUDGET when history is sent. */
export function pageContentRoom(
  contextTokens: number | undefined,
  overheadChars: number,
  opts: { ollama: boolean; hasHistory: boolean },
): number {
  const room = opts.ollama
    ? ollamaContentChars(contextTokens ?? OLLAMA_FALLBACK_CONTEXT_TOKENS, overheadChars)
    : Math.floor(((contextTokens ?? OTHER_PROVIDER_CONTEXT_TOKENS) - PAGE_ANSWER_RESERVE_TOKENS) * PAGE_CHARS_PER_TOKEN) -
      overheadChars -
      (opts.hasHistory ? HISTORY_CHAR_BUDGET : 0);
  return Math.min(Math.max(room, MIN_PAGE_ROOM_CHARS), MAX_PAGE_CHARS);
}

/** The active model's own context window, in tokens, when this broker can
 * tell — Ollama reports a real per-model figure (models.list/model.warmup
 * use the same lookup), `undefined` on any lookup failure (daemon
 * unreachable, model not found), in which case pageContentRoom's own
 * Ollama fallback applies. Every other provider gets a fixed per-provider
 * estimate (CLAUDE_CONTEXT_TOKENS/OTHER_PROVIDER_CONTEXT_TOKENS above) —
 * never `undefined`, since nothing is actually probed. Never throws.
 * Exported for tests. */
export async function resolveActiveContextTokens(
  provider: ModelProvider,
  providerOpts: ProviderRuntimeOptions,
): Promise<number | undefined> {
  if (provider.id !== "ollama") {
    return provider.id === "claude-api" || provider.id === "claude-cli"
      ? CLAUDE_CONTEXT_TOKENS
      : OTHER_PROVIDER_CONTEXT_TOKENS;
  }
  try {
    const ollamaUrl = providerOpts.ollamaUrl ?? DEFAULT_OLLAMA_URL;
    const entries = await listOllamaModelEntries({ ollamaUrl });
    const entry = entries.find((e) => matchesModel(e.name, providerOpts.model ?? ""));
    return entry?.contextTokens;
  } catch {
    return undefined;
  }
}

/** What the client answered to a `page.request`, `search.request` or `open.request`. */
export type ClientAnswer =
  | { kind: "content"; level: "text" | "dev"; context: Context }
  | { kind: "decline" }
  | { kind: "search"; content: SearchBody }
  | { kind: "search-decline"; reason: SearchDeclineReason }
  | { kind: "open"; pages: SearchPageEntry[]; failed: OpenFailedEntry[] }
  | { kind: "open-decline"; reason: OpenDeclineReason };

/** Per-connection state this module needs beyond `active` — a slice of
 * handshake.ts's ConnData, kept narrow so tests can pass a bare object
 * literal rather than a full connection. */
export interface PageOnDemandConnState {
  closed: boolean;
  clientRequests: Map<string, (answer: ClientAnswer) => void>;
}

/** Resolves once an answer naming `id` as its `target` arrives (dispatch.ts
 * calls the resolver this registers), the wait times out
 * (`timeoutMs`), or `signal` aborts (connection closed, or a
 * `cancel` for this id). Removes its own entry from `clientRequests` exactly
 * once, however it resolves — never leaves a stale resolver behind. */
function awaitClientAnswer(
  connState: PageOnDemandConnState,
  id: string,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<ClientAnswer | "timeout" | "aborted"> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => finish("timeout"), timeoutMs);
    function finish(result: ClientAnswer | "timeout" | "aborted"): void {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      connState.clientRequests.delete(id);
      resolve(result);
    }
    function onAbort(): void {
      finish("aborted");
    }
    signal.addEventListener("abort", onAbort);
    connState.clientRequests.set(id, (answer) => finish(answer));
  });
}

export type PageReport = { level: "text" | "dev"; chars: number; from: number; sentChars: number; truncated: boolean };

/** Fits page content to the active model's window: reads `context.text` from
 * `from`, keeps what fits next to the rest of the prompt (measured by
 * building it with an empty text) and cuts at a line break when one is near.
 * Never refuses: what does not fit is reported (`truncated`) and read in a
 * later part. A continuation (`from > 0`) drops facts, items and elements,
 * already read in the first part. `build` must be the prompt the content
 * will be spliced into. */
export async function fitPageContent(
  level: "text" | "dev",
  context: Context,
  from: number,
  build: (context: Context) => BuiltPrompt,
  provider: ModelProvider,
  providerOpts: ProviderRuntimeOptions,
  hasHistory: boolean,
): Promise<{ context: Context; report: PageReport }> {
  const text = context.text ?? "";
  const base: Context = from > 0 ? { ...context, facts: undefined, items: undefined, elements: undefined } : context;
  const empty = build({ ...base, text: "" });
  const overhead = ollamaPromptChars(empty) + (from > 0 ? PART_RANGE_SLACK_CHARS : 0);
  const contextTokens = await resolveActiveContextTokens(provider, providerOpts);
  const room = pageContentRoom(contextTokens, overhead, { ollama: provider.id === "ollama", hasHistory });
  let end = Math.min(text.length, from + room);
  if (end < text.length) {
    const lineBreak = text.lastIndexOf("\n", end - 1);
    if (lineBreak > end - room * LINE_BREAK_WINDOW && lineBreak >= from) end = lineBreak + 1;
  }
  return {
    context: { ...base, text: text.slice(from, end) },
    report: { level, chars: text.length, from, sentChars: end - from, truncated: end < text.length },
  };
}

interface OnDemandCallResult {
  outcome: "ok" | "cancelled" | "error" | "marker";
  usage: { inputTokens: number; outputTokens: number; uncounted?: true };
  historyKept?: number;
  marker?: { marker: PageMarker; position: PageMarkerPosition };
  err?: unknown;
  /** "ok" with no visible text: the reply was only markers that were stripped. */
  empty?: boolean;
  /** The provider stopped this call on length. */
  stop?: "length";
  stats?: { numCtx?: number; evalMs?: number; promptMs?: number; loadMs?: number };
  /** The call received reasoning text. */
  reasoned?: true;
}

/**
 * Runs exactly ONE provider call for the page-on-demand loop below, through
 * the shared marker detector (model/page-marker.ts) — the ONE place a
 * streamed answer is scanned for markers, regardless of which provider is
 * active (docs/PROTOCOL.md "Page on demand": "all providers, one shared
 * place — not per provider"). Thinking/reasoning events are never fed to
 * the detector — same treatment as the plain chat path above. `canTrigger`
 * is the caller's own cap policy: a marker it returns false for is still
 * never forwarded as text, but does NOT abort the stream — it is stripped,
 * handed to `onIgnored`, and the rest of the stream keeps flowing. Ollama's
 * `progress` notifications (startProgressTracking above) fire for every
 * call the on-demand loop makes.
 */
async function runOnDemandCall(
  ws: { send(data: string): unknown },
  active: Map<string, AbortController>,
  id: string,
  built: BuiltPrompt,
  provider: ModelProvider,
  providerOpts: ProviderRuntimeOptions,
  detectorOpts: { allowDev: boolean; allowSearch: boolean; refs?: ReadonlySet<string> },
  canTrigger: (marker: PageMarker) => boolean,
  onIgnored: (marker: PageMarker) => void,
): Promise<OnDemandCallResult> {
  const controller = new AbortController();
  active.set(id, controller);
  const progress = await startProgressTracking(ws, id, provider, providerOpts, controller.signal);
  const detector = new PageMarkerDetector(detectorOpts);
  let usage: Usage = { inputTokens: 0, outputTokens: 0 };
  let historyKept: number | undefined;
  let stop: OnDemandCallResult["stop"];
  let stats: OnDemandCallResult["stats"];
  let reasoned = false;
  let sent = false;
  const sendText = (text: string) => {
    if (text.length === 0) return;
    if (text.trim()) sent = true;
    send(ws, { type: "chunk", id, delta: text });
  };
  const base = () => ({ usage, historyKept, stop, stats, ...(reasoned ? { reasoned: true as const } : {}) });
  // A triggering marker: the rest of the stream is dropped, but the call is left to end on its own for
  // MARKER_DRAIN_MS so the server reports its count (models stop right after a marker); cut after that.
  let pending: OnDemandCallResult["marker"];
  let counted = false;
  let drainExpired = false;
  let drainTimer: ReturnType<typeof setTimeout> | undefined;
  const markerResult = (): OnDemandCallResult => ({
    ...base(),
    outcome: "marker",
    usage: counted ? usage : { ...usage, uncounted: true },
    marker: pending,
  });
  try {
    timelineCall(id);
    for await (const event of provider.streamAnswer(built, { signal: controller.signal, ...providerOpts })) {
      if (controller.signal.aborted) break;
      if (event.kind === "usage") {
        usage = event.usage;
        historyKept = event.historyKept;
        stop = event.stop;
        stats = event.stats;
        counted = true;
        if (pending) break;
        continue;
      }
      if (pending) continue;
      if (event.kind === "thinking") {
        progress.markThinking();
        reasoned = true;
        runReasoning(id, event.text);
        continue; // never scanned, never forwarded
      }
      progress.markFirstChunk();
      for (const ev of detector.feed(event.text)) {
        if (ev.kind === "text") {
          sendText(ev.text);
          continue;
        }
        if (canTrigger(ev.marker)) {
          pending = { marker: ev.marker, position: ev.position };
          drainTimer = setTimeout(() => {
            drainExpired = true;
            controller.abort();
          }, MARKER_DRAIN_MS);
          break;
        }
        // Beyond the caps: stripped and ignored — keep consuming the rest of
        // this same stream, never aborting, never requesting again.
        onIgnored(ev.marker);
      }
    }
    if (pending && (drainExpired || !controller.signal.aborted)) return markerResult();
    if (controller.signal.aborted) return { ...base(), outcome: "cancelled" };
    for (const ev of detector.flush()) {
      if (ev.kind === "text") sendText(ev.text);
      else if (canTrigger(ev.marker)) return { ...base(), outcome: "marker", marker: { marker: ev.marker, position: ev.position } };
      else onIgnored(ev.marker);
    }
    return { ...base(), outcome: "ok", empty: !sent };
  } catch (err) {
    if (pending && drainExpired) return markerResult();
    if (controller.signal.aborted) return { ...base(), outcome: "cancelled" };
    return { ...base(), outcome: "error", err };
  } finally {
    clearTimeout(drainTimer);
    progress.stop();
    if (active.get(id) === controller) active.delete(id);
  }
}

type Usage = { inputTokens: number; outputTokens: number; uncounted?: true };

function addUsage(a: Usage, b: Usage): Usage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    ...(a.uncounted || b.uncounted ? { uncounted: true as const } : {}),
  };
}

/** What the page-on-demand loop needs from a `chat`. */
export interface OnDemandChat {
  id: string;
  text: string;
  page?: PageMeta;
  context?: Context;
  devMode?: boolean;
  history?: HistoryEntry[];
  abilities?: ChatAbility[];
  searchQuery?: string;
  pageUnreadable?: boolean;
}

/**
 * Entry point for a `chat` the model may answer by asking for the page or a
 * web search — see handleMessage's "chat" case (handlers/dispatch.ts), the
 * only caller. Gates exactly like any other chat/summarize (size,
 * concurrency, provider), then hands off to the async loop below.
 */
export function handleChatPageOnDemand(
  ws: { send(data: string): unknown },
  message: OnDemandChat,
  active: Map<string, AbortController>,
  settingsCtx: SettingsCtx,
  lang: Lang,
  connState: PageOnDemandConnState,
): void {
  const gated = gateStreamingRequest(ws, message, active, settingsCtx, {
    logType: "chat",
    logContextKind: message.context ? message.context.kind : "page",
    logTextLength: message.text.length,
    logPageKind: message.page?.kind ?? message.context?.pageKind,
    logFactsCount: 0,
    logItemsCount: 0,
    hasImage: false,
    tooLargeText: message.text,
    budgetContext: message.context,
  });
  if (!gated) return;
  const { provider, providerOpts, startedAt } = gated;
  void runChatPageOnDemandLoop(ws, message, active, provider, providerOpts, lang, connState, startedAt);
}

type RefusalReason = NonNullable<RunLimits["refused"]>[number]["reason"];

/** What a `chat` ran into, call by call; `end()` gives the closing message's
 * `limits` / `reasoned` and stores `limits` in the run log. One /api/ps read
 * after the last call gives the share of an Ollama model in the graphics card. */
function makeRunTally(id: string, provider: ModelProvider, providerOpts: ProviderRuntimeOptions) {
  const refused = new Map<string, NonNullable<RunLimits["refused"]>[number]>();
  let memoryFull: RunLimits["memoryFull"];
  let cut = false;
  let answerNow = false;
  let reasoned = false;
  let numCtx: number | undefined;
  let evalMs = 0;
  let evalTokens = 0;
  return {
    refuse(kind: "search" | "open" | "read", reason: RefusalReason, limit?: number) {
      const entry = refused.get(`${kind}:${reason}`);
      if (entry) entry.count++;
      else refused.set(`${kind}:${reason}`, { kind, reason, count: 1, ...(limit !== undefined ? { limit } : {}) });
    },
    forcedAnswer() {
      answerNow = true;
    },
    call(r: Pick<OnDemandCallResult, "usage" | "stop" | "stats"> & { reasoned?: boolean; cut?: boolean }) {
      reasoned ||= r.reasoned === true;
      cut ||= r.cut === true;
      if (r.stats?.numCtx !== undefined) numCtx = r.stats.numCtx;
      if (r.stats?.evalMs && !r.usage.uncounted) {
        evalMs += r.stats.evalMs;
        evalTokens += r.usage.outputTokens;
      }
      // Past num_ctx, Ollama drops the oldest tokens and keeps going instead of stopping on length.
      const total = r.usage.inputTokens + r.usage.outputTokens;
      if (r.stop === "length" || (r.stats?.numCtx !== undefined && !r.usage.uncounted && total > r.stats.numCtx)) {
        memoryFull = { tokens: total, ...(r.stats?.numCtx !== undefined ? { contextTokens: r.stats.numCtx } : {}) };
      }
    },
    async end(): Promise<{ limits?: RunLimits; reasoned?: true }> {
      let local: RunLimits["local"];
      if (provider.id === "ollama" && numCtx !== undefined) {
        const model = providerOpts.model?.trim();
        const [ps, host] = await Promise.all([
          fetchPsEntries({ ollamaUrl: providerOpts.ollamaUrl, signal: AbortSignal.timeout(PS_TIMEOUT_MS) }).catch(() => []),
          readHostCapacity().catch(() => null),
        ]);
        const loaded = model ? ps.find((e) => e.size > 0 && matchesModel(e.name, model)) : undefined;
        local = {
          ...(loaded ? { gpuPercent: Math.round((100 * loaded.size_vram) / loaded.size) } : {}),
          contextTokens: numCtx,
          ...(evalMs > 0 ? { tokensPerSec: Math.round((evalTokens * 10000) / evalMs) / 10 } : {}),
          ...(host?.vramGb != null ? { vramGb: host.vramGb } : {}),
          ...(host?.unifiedMemory ? { unifiedMemory: true as const } : {}),
        };
      }
      const limits: RunLimits = {
        ...(refused.size > 0 ? { refused: [...refused.values()] } : {}),
        ...(memoryFull ? { memoryFull } : {}),
        ...(cut ? { cut: true as const } : {}),
        ...(answerNow ? { answerNow: true as const } : {}),
        ...(local ? { local } : {}),
      };
      runSetLimits(id, limits);
      return { ...(Object.keys(limits).length > 0 ? { limits } : {}), ...(reasoned ? { reasoned: true as const } : {}) };
    },
  };
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

/** Page reads (one per level) a question may trigger. */
const PAGE_READS_MAX = 2;
/** Bound on the one /api/ps read that closes a run. */
const PS_TIMEOUT_MS = 1500;

const OPEN_FAILED_TEXT: Record<OpenFailedEntry["reason"], string> = { http: "HTTP error", empty: "no text", failed: "unreachable" };

type SearchReport = { queries: string[]; results: number; pages: number; chars: number; capped?: true };

/** The per-question budget of snippet and page characters: the smaller one for
 * a local model (Ollama, or an openai-compat server on a loopback address).
 * Exported for tests. */
export function searchCharBudget(provider: ModelProvider, providerOpts: ProviderRuntimeOptions): number {
  const local = provider.id === "ollama" || (provider.id === "openai-compat" && isLoopbackHost(providerOpts.baseUrl ?? ""));
  return local ? SEARCH_BUDGET_LOCAL_CHARS : SEARCH_BUDGET_ONLINE_CHARS;
}

/** Keeps the entries that still fit in `room` characters, in order; never cuts one. */
function fitBudget<T>(items: readonly T[], size: (t: T) => number, room: number): { kept: T[]; used: number; dropped: number } {
  const kept: T[] = [];
  let used = 0;
  for (const it of items) {
    if (used + size(it) > room) continue;
    kept.push(it);
    used += size(it);
  }
  return { kept, used, dropped: items.length - kept.length };
}

async function runChatPageOnDemandLoop(
  ws: { send(data: string): unknown },
  message: OnDemandChat,
  active: Map<string, AbortController>,
  provider: ModelProvider,
  providerOpts: ProviderRuntimeOptions,
  lang: Lang,
  connState: PageOnDemandConnState,
  startedAt: number,
): Promise<void> {
  const devMode = message.devMode === true;
  const canSearch = message.abilities?.includes("search") === true || message.searchQuery !== undefined;
  let totalUsage: Usage = { inputTokens: 0, outputTokens: 0 };
  let historyKept: number | undefined;
  let calls = 0;
  let reads = 0;
  let searches = 0;
  const usedLevels = new Set<"text" | "dev">();
  runBegin(message.id, { provider: provider.id, model: providerOpts.model ?? "", question: message.text });

  // Search state: S<n> numbers are the broker's, continuous over the question.
  const budget = searchCharBudget(provider, providerOpts);
  let searchChars = 0;
  const runs: SearchRun[] = [];
  const pages: SearchPageEntry[] = [];
  const queries: string[] = [];
  const resultUrls = new Map<number, string>();
  let resultCount = 0;
  const opened = new Set<number>();
  const searchNotes: string[] = [];
  let capped = false;

  const tally = makeRunTally(message.id, provider, providerOpts);
  /** The first marker the current call had refused. */
  const callRefused: { marker: PageMarker; reason: RefusalReason }[] = [];

  // The last model call allowed is offered no marker, and any it writes is stripped.
  // `answerNow`: a reply made only of stripped markers gets one more call, offered none.
  let answerNow = false;
  const turnsLeft = () => !answerNow && calls < CHAT_MAX_MODEL_TURNS - 1;
  const roomLeft = () => searchChars < budget;
  const canTriggerRead = (level: "text" | "dev") => reads < PAGE_READS_MAX && !usedLevels.has(level);
  const openable = (refs: readonly number[]) =>
    refs.filter((n) => resultUrls.has(n) && !opened.has(n)).slice(0, Math.max(0, SEARCH_MAX_OPENED - opened.size));
  const canTrigger = (m: PageMarker) => {
    if (!turnsLeft()) return false;
    if (m.type === "read") return canTriggerRead(m.level);
    if (m.type === "search") return searches < SEARCH_MAX_PER_QUESTION && roomLeft();
    return openable(m.refs).length > 0 && roomLeft();
  };

  /** Why `canTrigger` said no, from the same predicates and in the same order. */
  const refusal = (m: PageMarker): { reason: RefusalReason; limit?: number } => {
    if (!turnsLeft()) return { reason: "turns", limit: CHAT_MAX_MODEL_TURNS };
    if (m.type === "read") return { reason: "reads", limit: PAGE_READS_MAX };
    if (m.type === "search" && searches >= SEARCH_MAX_PER_QUESTION) return { reason: "searches", limit: SEARCH_MAX_PER_QUESTION };
    if (m.type === "open") {
      if (!m.refs.some((n) => resultUrls.has(n) && !opened.has(n))) return { reason: "unknown-ref" };
      if (opened.size >= SEARCH_MAX_OPENED) return { reason: "pages", limit: SEARCH_MAX_OPENED };
    }
    return { reason: "budget", limit: budget };
  };
  const noteRefused = (m: PageMarker) => {
    if (answerNow) return; // the forced answer call is offered no marker: not a cap
    const { reason, limit } = refusal(m);
    tally.refuse(m.type, reason, limit);
    if (callRefused.length === 0) callRefused.push({ marker: m, reason });
  };

  const fail = async (code: ErrorCode, text: string, logOutcome: string, extra: { retryAfterSec?: number } = {}, logReason?: string) => {
    send(ws, { type: "error", id: message.id, code, message: text, ...extra, ...(await tally.end()) });
    logRequestCompleted(message.id, logOutcome, Date.now() - startedAt, logReason);
  };

  // What the re-run prompt is made of; every answer below updates one field.
  let pageContext = message.context;
  let pageRead = false;
  let declinedPageRead = false;
  let pageReport: PageReport | undefined;
  let suggest: string | undefined;

  const noteBudget = () => {
    if (!searchNotes.includes(SEARCH_BUDGET_NOTE)) searchNotes.push(SEARCH_BUDGET_NOTE);
  };

  // The prompt of the next call; the page-fitting step builds with the page part it is sizing.
  const rebuild = (context = pageContext, read = pageRead) =>
    buildPrompt(
      {
        kind: "chat",
        text: message.text,
        page: context || declinedPageRead ? undefined : message.page,
        context,
        devMode,
        declinedPageRead,
        // After a text read, still offer the dev marker when devMode allows
        // it and dev hasn't been used yet; never after a dev read.
        offerDevRead: turnsLeft() && read && devMode && canTriggerRead("dev"),
        search: runs.length > 0 ? { searches: runs, pages } : undefined,
        searchNotes,
        offerSearch: canSearch && turnsLeft() && searches < SEARCH_MAX_PER_QUESTION && roomLeft(),
        offerOpen: canSearch && turnsLeft() && openable([...resultUrls.keys()]).length > 0 && roomLeft(),
        history: message.history,
        pageUnreadable: message.pageUnreadable,
      },
      lang,
    );

  // Page content, sent up front or in a page.content, is fitted to the model's window and reported in done.page.
  const fitPage = (level: "text" | "dev", context: Context, read: boolean) =>
    fitPageContent(level, context, 0, (c) => rebuild(c, read), provider, providerOpts, (message.history?.length ?? 0) > 0);
  if (message.context) {
    const fit = await fitPage("text", message.context, false);
    pageContext = fit.context;
    pageReport = fit.report;
  }

  // A search the user asked for (the button) skips the first model call.
  let forced: PageMarker | undefined = message.searchQuery !== undefined ? { type: "search", query: message.searchQuery } : undefined;
  let built = rebuild();

  while (calls < CHAT_MAX_MODEL_TURNS) {
    let marker: PageMarker;
    let position: PageMarkerPosition = "start";
    if (forced) {
      marker = forced;
      forced = undefined;
    } else {
      callRefused.length = 0;
      const result = await runOnDemandCall(
        ws,
        active,
        message.id,
        built,
        provider,
        providerOpts,
        { allowDev: devMode, allowSearch: canSearch },
        canTrigger,
        (ignored) => {
          noteRefused(ignored);
          if (ignored.type === "search") {
            capped = true;
            if (suggest === undefined) suggest = ignored.query;
          } else if (ignored.type === "open" && ignored.refs.some((n) => resultUrls.has(n) && !opened.has(n))) {
            capped = true;
          }
        },
      );
      calls++;
      totalUsage = addUsage(totalUsage, result.usage);
      if (result.historyKept !== undefined) historyKept = result.historyKept;
      const cutCall = result.outcome === "ok" && result.usage.uncounted === true;
      tally.call({ ...result, cut: cutCall });
      const marked = result.outcome === "marker" ? result.marker!.marker : undefined;
      const noted = marked ?? callRefused[0]?.marker;
      runCloseStep(message.id, {
        inputTokens: result.usage.inputTokens,
        outputTokens: result.usage.outputTokens,
        ...(result.usage.uncounted ? { uncounted: true as const } : {}),
        stop: result.outcome !== "ok" ? result.outcome : result.stop === "length" ? "length" : cutCall ? "cut" : "answer",
        ...(noted
          ? {
              marker: noted.type === "read" ? { type: "read", level: noted.level } : noted.type === "search" ? { type: "search", query: noted.query } : { type: "open", refs: noted.refs },
              decision: marked ? "accepted" : "refused",
              ...(marked ? {} : { reason: callRefused[0]!.reason }),
            }
          : {}),
      } satisfies Partial<RunStep>);

      if (result.outcome === "cancelled") {
        if (!connState.closed) await fail("cancelled", "request cancelled", "cancelled");
        else logRequestCompleted(message.id, "cancelled", Date.now() - startedAt);
        return;
      }
      if (result.outcome === "error") {
        const { code, retryAfterSec, outcome, message: msg, logReason } = classifyProviderError(result.err);
        await fail(code, msg, outcome, retryAfterSec !== undefined ? { retryAfterSec } : {}, logReason);
        return;
      }
      if (result.outcome === "ok" && result.empty && !answerNow && calls < CHAT_MAX_MODEL_TURNS && (runs.length > 0 || pageRead)) {
        answerNow = true;
        tally.forcedAnswer();
        built = rebuild();
        continue;
      }
      if (result.outcome === "ok" && result.empty) {
        await fail("model-empty", "the model gave no usable answer", "error:model-empty");
        return;
      }
      if (result.outcome === "ok") {
        const searchReport: SearchReport | undefined =
          queries.length > 0
            ? { queries, results: resultUrls.size, pages: pages.length, chars: searchChars, ...(capped ? { capped: true as const } : {}) }
            : undefined;
        send(ws, {
          type: "done",
          id: message.id,
          usage: totalUsage,
          ...(historyKept !== undefined ? { historyKept } : {}),
          ...(pageReport ? { page: pageReport } : {}),
          ...(searchReport ? { search: searchReport } : {}),
          ...(suggest !== undefined ? { suggest: { search: suggest } } : {}),
          ...(await tally.end()),
        });
        logRequestCompleted(message.id, "ok", Date.now() - startedAt);
        return;
      }
      marker = result.marker!.marker;
      position = result.marker!.position;
    }

    // A marker: ask the client for the page, the search or the pages.
    let openRefs: number[] = [];
    let searchQuery = "";
    if (marker.type === "read") {
      reads++;
      usedLevels.add(marker.level);
    } else if (marker.type === "search") {
      searches++;
      searchQuery = marker.query;
    } else {
      openRefs = openable(marker.refs);
      for (const n of openRefs) opened.add(n);
    }
    if (connState.closed) {
      logRequestCompleted(message.id, "cancelled", Date.now() - startedAt);
      return;
    }
    runClientStep(message.id, marker.type);
    const discard = position === "mid" ? { discard: true as const } : {};
    send(
      ws,
      marker.type === "read"
        ? { type: "page.request", id: message.id, level: marker.level, ...discard }
        : marker.type === "search"
          ? { type: "search.request", id: message.id, query: marker.query, ...discard }
          : { type: "open.request", id: message.id, refs: openRefs.map((n) => ({ n, url: resultUrls.get(n)! })), ...discard },
    );

    const waitController = new AbortController();
    active.set(message.id, waitController);
    const answer = await awaitClientAnswer(
      connState,
      message.id,
      waitController.signal,
      marker.type === "search" ? SEARCH_REQUEST_TIMEOUT_MS : PAGE_REQUEST_TIMEOUT_MS,
    );
    if (active.get(message.id) === waitController) active.delete(message.id);
    runCloseStep(message.id, typeof answer === "string" ? { answer: "failed" } : {});

    if (answer === "timeout") {
      await fail("page-unavailable", "the client did not answer the request in time", "error:page-unavailable");
      return;
    }
    if (answer === "aborted" || connState.closed) {
      if (!connState.closed) await fail("cancelled", "request cancelled", "cancelled");
      else logRequestCompleted(message.id, "cancelled", Date.now() - startedAt);
      return;
    }

    // Protocol breach: an answer of the wrong kind, or a page level other than
    // the one requested — never silently accepted or coerced, same stance as
    // every other wire-shape mismatch (docs/PROTOCOL.md "bad-request").
    const mismatch =
      marker.type === "read"
        ? answer.kind === "content"
          ? answer.level !== marker.level && `page.content level "${answer.level}" does not match the requested level "${marker.level}"`
          : answer.kind !== "decline" && "expected page.content or page.decline"
        : marker.type === "search"
          ? answer.kind !== "search" && answer.kind !== "search-decline" && "expected search.content or search.decline"
          : answer.kind !== "open" && answer.kind !== "open-decline" && "expected open.content or open.decline";
    if (mismatch) {
      await fail("bad-request", mismatch, "error:bad-request");
      return;
    }

    if (answer.kind === "decline") {
      declinedPageRead = true;
      runStepNote(message.id, { answer: "declined" });
    } else if (answer.kind === "search-decline") {
      searchNotes.push(searchDeclinedNote(answer.reason));
      runStepNote(message.id, { answer: "declined", declineReason: answer.reason });
    } else if (answer.kind === "open-decline") {
      searchNotes.push(openFailedNote(openRefs, answer.reason));
      runStepNote(message.id, { answer: "declined", declineReason: answer.reason });
    } else if (answer.kind === "search") {
      const error = searchContentError(answer.content);
      if (error) {
        await fail("context-too-large", error, "error:context-too-large");
        return;
      }
      // Every result received takes a number, shown or not, so the client
      // can number its sources the same way (results received so far + rank).
      const numbered = answer.content.results.map((r, i) => ({ ...r, n: resultCount + i + 1 }));
      resultCount += numbered.length;
      const fit = fitBudget(numbered, (r) => r.snippet.length, budget - searchChars);
      searchChars += fit.used;
      if (fit.dropped > 0) noteBudget();
      const results = fit.kept;
      runStepNote(message.id, { answer: "results", results: results.length });
      for (const r of results) resultUrls.set(r.n, r.url);
      runs.push({ query: searchQuery, results });
      if (numbered.length === 0) searchNotes.push(SEARCH_REPEAT_NOTE);
      if (results.length > 0 || numbered.length === 0) queries.push(searchQuery);
    } else if (answer.kind === "open") {
      const error = openContentError(answer.pages, openRefs, answer.failed);
      if (error) {
        await fail(error.code, error.message, `error:${error.code}`);
        return;
      }
      const fit = fitBudget(answer.pages, (p) => p.text.length, budget - searchChars);
      searchChars += fit.used;
      runStepNote(message.id, {
        answer: fit.kept.length > 0 ? "pages" : "failed",
        pages: fit.kept.map((p) => ({ n: p.n, title: p.title, host: hostOf(p.url), chars: p.text.length })),
      });
      pages.push(...fit.kept);
      if (fit.dropped > 0) noteBudget();
      for (const f of answer.failed) searchNotes.push(openFailedNote([f.n], f.status ? `HTTP ${f.status}` : OPEN_FAILED_TEXT[f.reason]));
      const missing = openRefs.filter((n) => !answer.pages.some((p) => p.n === n) && !answer.failed.some((f) => f.n === n));
      if (missing.length > 0) searchNotes.push(openFailedNote(missing, "not read"));
    } else {
      const error = contextBudgetError(answer.context);
      if (error) {
        await fail("context-too-large", error, "error:context-too-large");
        return;
      }
      const fit = await fitPage(answer.level, answer.context, true);
      pageReport = fit.report;
      runStepNote(message.id, { answer: "page", chars: fit.report.sentChars });
      pageContext = fit.context;
      pageRead = true;
    }
    built = rebuild();
  }
  // Unreachable: the last allowed call can trigger nothing, so it ends the loop above.
  await fail("internal", "too many model calls for one question", "error:internal");
}
