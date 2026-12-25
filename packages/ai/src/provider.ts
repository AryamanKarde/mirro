import type { AiJobType } from "@mirro/shared";
import OpenAI from "openai";
import { ZodError, z } from "zod";
import { DEFAULT_AI_MODEL, DEFAULT_AI_REQUEST_TIMEOUT_MS } from "./constants.js";
import { AiOutputValidationError } from "./validation.js";

export interface AiUsageMetrics {
  readonly model: string;
  readonly promptTokens: number | null;
  readonly completionTokens: number | null;
  readonly totalTokens: number | null;
}

export interface StructuredGenerationRequest<T = unknown> {
  readonly type: AiJobType;
  readonly systemPrompt: string;
  readonly userMessage: string;
  readonly schema: z.ZodType<T>;
  readonly schemaName: string;
  readonly maxOutputTokens: number;
  readonly signal?: AbortSignal;
}

export interface StructuredGenerationResponse<T = unknown> {
  readonly output: T;
  readonly usage: AiUsageMetrics;
}

/**
 * Abstraction over LLM completion execution so worker logic stays fully
 * testable without live OpenAI network calls.
 */
export interface AiCompletionProvider {
  generateStructured<T>(
    request: StructuredGenerationRequest<T>,
  ): Promise<StructuredGenerationResponse<T>>;
}

export class AiExecutionError extends Error {
  constructor(
    public readonly code: string,
    public readonly safeMessage: string,
    public readonly retryable: boolean,
    options?: { cause?: unknown },
  ) {
    super(safeMessage, options);
    this.name = "AiExecutionError";
  }
}

export interface OpenAiStructuredProviderOptions {
  readonly apiKey: string | undefined;
  readonly baseURL?: string | undefined;
  readonly model?: string;
  readonly timeoutMs?: number;
}

const QUOTA_EXHAUSTED_CODES = new Set([
  "insufficient_quota",
  "credit_balance_exhausted",
  "billing_hard_limit_reached",
]);

function isQuotaExhaustedError(error: {
  readonly type?: string | undefined;
  readonly code?: string | null | undefined;
  readonly error?: unknown;
}): boolean {
  if (error.type && QUOTA_EXHAUSTED_CODES.has(error.type)) {
    return true;
  }
  if (error.code && QUOTA_EXHAUSTED_CODES.has(error.code)) {
    return true;
  }
  if (error.error && typeof error.error === "object") {
    const body = error.error as {
      type?: unknown;
      code?: unknown;
      error?: { type?: unknown; code?: unknown };
    };
    const nestedType =
      typeof body.type === "string"
        ? body.type
        : typeof body.error?.type === "string"
          ? body.error.type
          : undefined;
    const nestedCode =
      typeof body.code === "string"
        ? body.code
        : typeof body.error?.code === "string"
          ? body.error.code
          : undefined;
    if (nestedType && QUOTA_EXHAUSTED_CODES.has(nestedType)) {
      return true;
    }
    if (nestedCode && QUOTA_EXHAUSTED_CODES.has(nestedCode)) {
      return true;
    }
  }
  return false;
}

export function classifyOpenAiError(error: unknown, signal?: AbortSignal): AiExecutionError {
  if (error instanceof AiExecutionError) {
    return error;
  }
  if (error instanceof AiOutputValidationError) {
    return new AiExecutionError(error.code, error.message, false, { cause: error });
  }
  if (error instanceof ZodError) {
    return new AiExecutionError(
      "AI_INVALID_OUTPUT",
      "Model output did not match the expected structured schema.",
      false,
      { cause: error },
    );
  }
  if (signal?.aborted || (error instanceof Error && error.name === "AbortError")) {
    return new AiExecutionError("AI_JOB_CANCELLED", "AI job was cancelled.", false, {
      cause: error,
    });
  }

  if (error instanceof OpenAI.APIConnectionTimeoutError) {
    return new AiExecutionError(
      "AI_PROVIDER_TIMEOUT",
      "The AI provider timed out while processing the request.",
      true,
      { cause: error },
    );
  }
  if (error instanceof OpenAI.APIConnectionError) {
    return new AiExecutionError(
      "AI_PROVIDER_UNAVAILABLE",
      "Unable to reach the AI provider. Please try again.",
      true,
      { cause: error },
    );
  }
  if (error instanceof OpenAI.RateLimitError) {
    if (isQuotaExhaustedError(error)) {
      return new AiExecutionError(
        "AI_PROVIDER_QUOTA_EXCEEDED",
        "The AI provider quota or credit balance is exhausted. Add credits or check billing on the server OpenAI account.",
        false,
        { cause: error },
      );
    }
    return new AiExecutionError(
      "AI_PROVIDER_RATE_LIMITED",
      "The AI provider rate limit was reached. Retrying shortly.",
      true,
      { cause: error },
    );
  }
  if (error instanceof OpenAI.InternalServerError) {
    return new AiExecutionError(
      "AI_PROVIDER_ERROR",
      "The AI provider encountered a temporary error.",
      true,
      { cause: error },
    );
  }
  if (error instanceof OpenAI.AuthenticationError) {
    return new AiExecutionError(
      "AI_PROVIDER_AUTH_FAILED",
      "AI provider authentication failed. Check server configuration.",
      false,
      { cause: error },
    );
  }
  if (error instanceof OpenAI.APIError) {
    if (isQuotaExhaustedError(error)) {
      return new AiExecutionError(
        "AI_PROVIDER_QUOTA_EXCEEDED",
        "The AI provider quota or credit balance is exhausted. Add credits or check billing on the server OpenAI account.",
        false,
        { cause: error },
      );
    }
    const status = typeof error.status === "number" ? error.status : 0;
    const retryable = status === 429 || status >= 500;
    return new AiExecutionError(
      retryable ? "AI_PROVIDER_ERROR" : "AI_REQUEST_REJECTED",
      retryable
        ? "The AI provider encountered a temporary error."
        : "The AI provider rejected this request.",
      retryable,
      { cause: error },
    );
  }

  return new AiExecutionError(
    "AI_EXECUTION_FAILED",
    "AI processing failed unexpectedly.",
    false,
    { cause: error },
  );
}

/**
 * Creates an OpenAI SDK client when an API key is configured.
 * Optionally accepts a custom `baseURL` for OpenAI-compatible providers
 * (e.g., Google AI Studio: `https://generativelanguage.googleapis.com/v1beta/openai/`).
 * Returns null in local/scaffold environments without OPENAI_API_KEY.
 */
export function createOpenAiClient(
  apiKey: string | undefined,
  baseURL?: string | undefined,
): OpenAI | null {
  if (!apiKey || apiKey.trim().length === 0) {
    return null;
  }

  const trimmedBaseUrl = baseURL?.trim();
  // Disable SDK internal retries so BullMQ owns retry/backoff/cancellation semantics.
  return new OpenAI({
    apiKey,
    ...(trimmedBaseUrl ? { baseURL: trimmedBaseUrl } : {}),
    maxRetries: 0,
  });
}

const GRAMMAR_BLOAT_KEYS = new Set([
  "minLength",
  "maxLength",
  "minItems",
  "maxItems",
  "pattern",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
]);

function stripGrammarConstraints(node: unknown): unknown {
  if (Array.isArray(node)) {
    return node.map(stripGrammarConstraints);
  }
  if (!node || typeof node !== "object") {
    return node;
  }
  const copy: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    if (GRAMMAR_BLOAT_KEYS.has(key)) {
      continue;
    }
    copy[key] = stripGrammarConstraints(value);
  }
  return copy;
}

/**
 * Generates a strict structural JSON Schema (types, enums, required keys,
 * `additionalProperties: false`) without combinatorial length/regex/bound
 * constraints that cause constrained-decoding state explosions on providers
 * like Google AI Studio / Gemini. Full strict Zod + semantic validation still
 * runs server-side on every response via `validateAndNormalizeAiResult`.
 */
export function buildProviderJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const raw = z.toJSONSchema(schema) as Record<string, unknown>;
  const cleaned = stripGrammarConstraints(raw) as Record<string, unknown>;
  delete cleaned["$schema"];
  return cleaned;
}

/**
 * OpenAI-compatible Structured Outputs provider using Chat Completions with
 * strict structural JSON Schema enforcement.
 */
export class OpenAiStructuredProvider implements AiCompletionProvider {
  private readonly client: OpenAI | null;
  private readonly model: string;
  private readonly timeoutMs: number;

  constructor(options: OpenAiStructuredProviderOptions) {
    this.client = createOpenAiClient(options.apiKey, options.baseURL);
    this.model = options.model?.trim() || DEFAULT_AI_MODEL;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_AI_REQUEST_TIMEOUT_MS;
  }

  async generateStructured<T>(
    request: StructuredGenerationRequest<T>,
  ): Promise<StructuredGenerationResponse<T>> {
    if (!this.client) {
      throw new AiExecutionError(
        "AI_PROVIDER_NOT_CONFIGURED",
        "AI features are not configured on this server (missing OPENAI_API_KEY).",
        false,
      );
    }

    if (request.signal?.aborted) {
      throw new AiExecutionError("AI_JOB_CANCELLED", "AI job was cancelled.", false);
    }

    try {
      const jsonSchema = buildProviderJsonSchema(request.schema);
      const completion = await this.client.chat.completions.create(
        {
          model: this.model,
          messages: [
            { role: "system", content: request.systemPrompt },
            { role: "user", content: request.userMessage },
          ],
          response_format: {
            type: "json_schema",
            json_schema: {
              name: request.schemaName,
              strict: true,
              schema: jsonSchema,
            },
          },
          max_completion_tokens: request.maxOutputTokens,
        },
        {
          timeout: this.timeoutMs,
          ...(request.signal ? { signal: request.signal } : {}),
        },
      );

      const message = completion.choices[0]?.message;
      if (!message) {
        throw new AiOutputValidationError("AI provider returned an empty response.");
      }
      if (message.refusal) {
        throw new AiExecutionError(
          "AI_REFUSAL",
          "The AI model declined to fulfill this request.",
          false,
        );
      }

      if (!message.content || message.content.trim().length === 0) {
        throw new AiOutputValidationError("AI provider returned no structured output.");
      }

      const rawParsed: unknown = JSON.parse(message.content);

      return {
        output: rawParsed as T,
        usage: {
          model: completion.model ?? this.model,
          promptTokens: completion.usage?.prompt_tokens ?? null,
          completionTokens: completion.usage?.completion_tokens ?? null,
          totalTokens: completion.usage?.total_tokens ?? null,
        },
      };
    } catch (error) {
      if (error instanceof SyntaxError) {
        throw new AiOutputValidationError("AI provider returned malformed JSON.", error.message);
      }
      throw classifyOpenAiError(error, request.signal);
    }
  }
}
