import type { AiJobType } from "@mirro/shared";
import OpenAI from "openai";
import { ZodError, z } from "zod";
import {
  DEFAULT_AI_MAX_OUTPUT_TOKENS_CAP,
  DEFAULT_AI_MODEL,
  DEFAULT_AI_REQUEST_TIMEOUT_MS,
  type AiReasoningEffort,
} from "./constants.js";
import {
  coerceModelOutputForType,
  extractCompletionText,
  extractJsonPayload,
  formatZodIssueSummary,
} from "./output-normalizer.js";
import { appendJsonSchemaToPrompt } from "./prompts.js";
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

export type AiCompatMode = "json_schema" | "json_object" | "none";
export type AiTokenParam = "max_completion_tokens" | "max_tokens";

export interface AiProviderDiagnosticEvent {
  readonly phase: "fallback" | "truncated" | "repair" | "failed" | "completed";
  readonly jobType: AiJobType;
  readonly model: string;
  readonly baseUrlOrigin: string;
  readonly compatMode: AiCompatMode;
  readonly tokenParam: AiTokenParam;
  readonly finishReason?: string | null;
  readonly contentLength?: number;
  readonly promptTokens?: number | null;
  readonly completionTokens?: number | null;
  readonly totalTokens?: number | null;
  readonly reason?: string;
  readonly issueSummary?: string;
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
  readonly maxOutputTokensCap?: number;
  readonly reasoningEffort?: AiReasoningEffort;
  readonly onDiagnostic?: (event: AiProviderDiagnosticEvent) => void;
}

interface ProviderCapabilities {
  tokenParam: AiTokenParam;
  responseFormat: AiCompatMode;
  supportsReasoningEffort: boolean;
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

function getApiErrorDetails(error: InstanceType<typeof OpenAI.APIError>): {
  status: number;
  code: string;
  param: string;
  message: string;
} {
  const status = typeof error.status === "number" ? error.status : 0;
  const code = typeof error.code === "string" ? error.code.toLowerCase() : "";
  const param = typeof error.param === "string" ? error.param.toLowerCase() : "";
  const message = (error.message ?? "").toLowerCase();
  return { status, code, param, message };
}

function isBadRequestCompatibilityError(status: number): boolean {
  return status === 400 || status === 422;
}

function isUnsupportedTokenParamError(error: InstanceType<typeof OpenAI.APIError>): boolean {
  const { status, param, message } = getApiErrorDetails(error);
  if (!isBadRequestCompatibilityError(status)) {
    return false;
  }
  return (
    param === "max_completion_tokens" ||
    param === "max_tokens" ||
    message.includes("max_completion_tokens") ||
    message.includes("max_tokens")
  );
}

function isUnsupportedReasoningEffortError(error: InstanceType<typeof OpenAI.APIError>): boolean {
  const { status, param, message } = getApiErrorDetails(error);
  if (!isBadRequestCompatibilityError(status)) {
    return false;
  }
  return param === "reasoning_effort" || message.includes("reasoning_effort");
}

function isUnsupportedJsonSchemaError(error: InstanceType<typeof OpenAI.APIError>): boolean {
  const { status, param, message } = getApiErrorDetails(error);
  if (!isBadRequestCompatibilityError(status)) {
    return false;
  }
  return (
    message.includes("json_schema") ||
    (message.includes("response_format") && message.includes("schema")) ||
    message.includes("additionalproperties") ||
    (param === "response_format" && !message.includes("json_object"))
  );
}

function isUnsupportedResponseFormatError(error: InstanceType<typeof OpenAI.APIError>): boolean {
  const { status, param, message } = getApiErrorDetails(error);
  if (!isBadRequestCompatibilityError(status)) {
    return false;
  }
  return (
    param === "response_format" ||
    message.includes("response_format") ||
    message.includes("json_object")
  );
}

function isModelNotFoundError(error: InstanceType<typeof OpenAI.APIError>): boolean {
  const { status, code, message } = getApiErrorDetails(error);
  return (
    status === 404 ||
    code === "model_not_found" ||
    (message.includes("model") && message.includes("not found"))
  );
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
        "The AI provider quota or credit balance is exhausted. Check credits or billing on the configured provider account.",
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
        "The AI provider quota or credit balance is exhausted. Check credits or billing on the configured provider account.",
        false,
        { cause: error },
      );
    }
    if (isModelNotFoundError(error)) {
      return new AiExecutionError(
        "AI_MODEL_NOT_FOUND",
        "The configured AI model was not found on the provider. Check OPENAI_MODEL and OPENAI_BASE_URL.",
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

function getBaseUrlOrigin(baseURL?: string): string {
  if (!baseURL || !baseURL.trim()) {
    return "https://api.openai.com";
  }
  try {
    return new URL(baseURL.trim()).origin;
  } catch {
    return "custom-base-url";
  }
}

function sumNullableTokens(a: number | null, b: number | null): number | null {
  if (a === null && b === null) {
    return null;
  }
  return (a ?? 0) + (b ?? 0);
}

/**
 * OpenAI-compatible Structured Outputs provider using Chat Completions with
 * automatic capability negotiation (json_schema -> json_object -> plain JSON,
 * max_completion_tokens <-> max_tokens), truncation budget retry, safe JSON
 * extraction/coercion, and single-shot repair on invalid output.
 */
export class OpenAiStructuredProvider implements AiCompletionProvider {
  private readonly client: OpenAI | null;
  private readonly model: string;
  private readonly timeoutMs: number;
  private readonly maxOutputTokensCap: number;
  private readonly reasoningEffort: AiReasoningEffort | undefined;
  private readonly baseUrlOrigin: string;
  private readonly onDiagnostic: ((event: AiProviderDiagnosticEvent) => void) | undefined;
  private readonly capabilityCache = new Map<string, ProviderCapabilities>();

  constructor(options: OpenAiStructuredProviderOptions) {
    this.client = createOpenAiClient(options.apiKey, options.baseURL);
    this.model = options.model?.trim() || DEFAULT_AI_MODEL;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_AI_REQUEST_TIMEOUT_MS;
    this.maxOutputTokensCap = options.maxOutputTokensCap ?? DEFAULT_AI_MAX_OUTPUT_TOKENS_CAP;
    this.reasoningEffort = options.reasoningEffort;
    this.baseUrlOrigin = getBaseUrlOrigin(options.baseURL);
    this.onDiagnostic = options.onDiagnostic;
  }

  private getCapabilities(): ProviderCapabilities {
    const cacheKey = `${this.baseUrlOrigin}::${this.model}`;
    const cached = this.capabilityCache.get(cacheKey);
    if (cached) {
      return cached;
    }
    const initial: ProviderCapabilities = {
      tokenParam: "max_completion_tokens",
      responseFormat: "json_schema",
      supportsReasoningEffort: Boolean(this.reasoningEffort),
    };
    this.capabilityCache.set(cacheKey, initial);
    return initial;
  }

  private emitDiagnostic(event: Omit<AiProviderDiagnosticEvent, "model" | "baseUrlOrigin">): void {
    this.onDiagnostic?.({
      ...event,
      model: this.model,
      baseUrlOrigin: this.baseUrlOrigin,
    });
  }

  private async callCompletionWithCompat(input: {
    jobType: AiJobType;
    systemPrompt: string;
    userMessage: string;
    schemaName: string;
    jsonSchema: Record<string, unknown>;
    tokenBudget: number;
    signal?: AbortSignal;
  }) {
    const caps = this.getCapabilities();
    let compatRetries = 0;
    const maxCompatRetries = 4;

    while (true) {
      if (input.signal?.aborted) {
        throw new AiExecutionError("AI_JOB_CANCELLED", "AI job was cancelled.", false);
      }

      const systemContent =
        caps.responseFormat === "json_schema"
          ? input.systemPrompt
          : appendJsonSchemaToPrompt(input.systemPrompt, input.jsonSchema);

      const body: Record<string, unknown> = {
        model: this.model,
        messages: [
          { role: "system", content: systemContent },
          { role: "user", content: input.userMessage },
        ],
        [caps.tokenParam]: input.tokenBudget,
      };

      if (caps.responseFormat === "json_schema") {
        body.response_format = {
          type: "json_schema",
          json_schema: {
            name: input.schemaName,
            strict: true,
            schema: input.jsonSchema,
          },
        };
      } else if (caps.responseFormat === "json_object") {
        body.response_format = { type: "json_object" };
      }

      if (this.reasoningEffort && caps.supportsReasoningEffort) {
        body.reasoning_effort = this.reasoningEffort;
      }

      try {
        return await this.client!.chat.completions.create(
          body as unknown as OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming,
          {
            timeout: this.timeoutMs,
            ...(input.signal ? { signal: input.signal } : {}),
          },
        );
      } catch (error) {
        if (error instanceof OpenAI.APIError && compatRetries < maxCompatRetries) {
          if (isUnsupportedTokenParamError(error)) {
            caps.tokenParam =
              caps.tokenParam === "max_completion_tokens" ? "max_tokens" : "max_completion_tokens";
            compatRetries += 1;
            this.emitDiagnostic({
              phase: "fallback",
              jobType: input.jobType,
              compatMode: caps.responseFormat,
              tokenParam: caps.tokenParam,
              reason: `Switched token parameter to ${caps.tokenParam}`,
            });
            continue;
          }
          if (this.reasoningEffort && caps.supportsReasoningEffort && isUnsupportedReasoningEffortError(error)) {
            caps.supportsReasoningEffort = false;
            compatRetries += 1;
            this.emitDiagnostic({
              phase: "fallback",
              jobType: input.jobType,
              compatMode: caps.responseFormat,
              tokenParam: caps.tokenParam,
              reason: "Disabled unsupported reasoning_effort parameter",
            });
            continue;
          }
          if (caps.responseFormat === "json_schema" && isUnsupportedJsonSchemaError(error)) {
            caps.responseFormat = "json_object";
            compatRetries += 1;
            this.emitDiagnostic({
              phase: "fallback",
              jobType: input.jobType,
              compatMode: caps.responseFormat,
              tokenParam: caps.tokenParam,
              reason: "Downgraded response_format from json_schema to json_object",
            });
            continue;
          }
          if (caps.responseFormat !== "none" && isUnsupportedResponseFormatError(error)) {
            caps.responseFormat = "none";
            compatRetries += 1;
            this.emitDiagnostic({
              phase: "fallback",
              jobType: input.jobType,
              compatMode: caps.responseFormat,
              tokenParam: caps.tokenParam,
              reason: "Downgraded response_format to prompt-guided JSON",
            });
            continue;
          }
        }
        throw error;
      }
    }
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

    const jsonSchema = buildProviderJsonSchema(request.schema);
    let tokenBudget = Math.min(request.maxOutputTokens, this.maxOutputTokensCap);
    let truncationRetried = false;
    let repairAttempted = false;
    let currentUserMessage = request.userMessage;
    let currentSystemPrompt = request.systemPrompt;

    let totalPromptTokens: number | null = null;
    let totalCompletionTokens: number | null = null;
    let totalAllTokens: number | null = null;

    try {
      while (true) {
        const completion = await this.callCompletionWithCompat({
          jobType: request.type,
          systemPrompt: currentSystemPrompt,
          userMessage: currentUserMessage,
          schemaName: request.schemaName,
          jsonSchema,
          tokenBudget,
          ...(request.signal ? { signal: request.signal } : {}),
        });

        totalPromptTokens = sumNullableTokens(totalPromptTokens, completion.usage?.prompt_tokens ?? null);
        totalCompletionTokens = sumNullableTokens(
          totalCompletionTokens,
          completion.usage?.completion_tokens ?? null,
        );
        totalAllTokens = sumNullableTokens(totalAllTokens, completion.usage?.total_tokens ?? null);

        const choice = completion.choices[0];
        const message = choice?.message;
        const finishReason = choice?.finish_reason ?? null;
        const caps = this.getCapabilities();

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
        if (finishReason === "content_filter") {
          throw new AiExecutionError(
            "AI_CONTENT_FILTERED",
            "The AI provider blocked the response due to content filtering.",
            false,
          );
        }

        const rawText = extractCompletionText(message.content);

        if (finishReason === "length") {
          this.emitDiagnostic({
            phase: "truncated",
            jobType: request.type,
            compatMode: caps.responseFormat,
            tokenParam: caps.tokenParam,
            finishReason,
            contentLength: rawText.length,
            promptTokens: completion.usage?.prompt_tokens ?? null,
            completionTokens: completion.usage?.completion_tokens ?? null,
            totalTokens: completion.usage?.total_tokens ?? null,
            reason: `Output truncated at tokenBudget=${tokenBudget}`,
          });

          if (!truncationRetried && tokenBudget < this.maxOutputTokensCap) {
            truncationRetried = true;
            tokenBudget = Math.min(this.maxOutputTokensCap, tokenBudget * 2);
            continue;
          }

          // If the truncated text somehow still parses & validates cleanly, allow it;
          // otherwise surface a clear truncation error instead of "malformed JSON".
          const maybeParsed = extractJsonPayload(rawText);
          if (!maybeParsed.ok) {
            throw new AiExecutionError(
              "AI_OUTPUT_TRUNCATED",
              "The AI model hit its output token limit before finishing the response. Try selecting fewer board objects or increasing AI_MAX_OUTPUT_TOKENS_CAP.",
              false,
            );
          }
        }

        const extracted = extractJsonPayload(rawText);
        if (!extracted.ok) {
          if (!repairAttempted && !request.signal?.aborted) {
            repairAttempted = true;
            this.emitDiagnostic({
              phase: "repair",
              jobType: request.type,
              compatMode: caps.responseFormat,
              tokenParam: caps.tokenParam,
              finishReason,
              contentLength: rawText.length,
              reason: extracted.reason,
            });
            currentSystemPrompt = appendJsonSchemaToPrompt(request.systemPrompt, jsonSchema);
            currentUserMessage = [
              "Your previous response could not be parsed as valid JSON.",
              `Error: ${extracted.reason}`,
              "Return ONLY a single valid JSON object matching the required schema, with no markdown fences or commentary.",
              `Original request:\n${request.userMessage}`,
            ].join("\n\n");
            continue;
          }
          throw new AiOutputValidationError(extracted.reason);
        }

        const coerced = coerceModelOutputForType(request.type, extracted.value);
        const validated = request.schema.safeParse(coerced);
        if (!validated.success) {
          const issueSummary = formatZodIssueSummary(validated.error);
          if (!repairAttempted && !request.signal?.aborted) {
            repairAttempted = true;
            this.emitDiagnostic({
              phase: "repair",
              jobType: request.type,
              compatMode: caps.responseFormat,
              tokenParam: caps.tokenParam,
              finishReason,
              contentLength: rawText.length,
              issueSummary,
              reason: "Schema validation failed; requesting single repair pass",
            });
            currentSystemPrompt = appendJsonSchemaToPrompt(request.systemPrompt, jsonSchema);
            currentUserMessage = [
              "Your previous JSON response failed schema validation.",
              `Validation issues: ${issueSummary}`,
              "Fix those fields and return ONLY a single valid JSON object matching the schema.",
              `Original request:\n${request.userMessage}`,
            ].join("\n\n");
            continue;
          }
          throw validated.error;
        }

        this.emitDiagnostic({
          phase: "completed",
          jobType: request.type,
          compatMode: caps.responseFormat,
          tokenParam: caps.tokenParam,
          finishReason,
          contentLength: rawText.length,
          promptTokens: totalPromptTokens,
          completionTokens: totalCompletionTokens,
          totalTokens: totalAllTokens,
        });

        return {
          output: validated.data,
          usage: {
            model: completion.model ?? this.model,
            promptTokens: totalPromptTokens,
            completionTokens: totalCompletionTokens,
            totalTokens: totalAllTokens,
          },
        };
      }
    } catch (error) {
      const classified = classifyOpenAiError(error, request.signal);
      const caps = this.getCapabilities();
      this.emitDiagnostic({
        phase: "failed",
        jobType: request.type,
        compatMode: caps.responseFormat,
        tokenParam: caps.tokenParam,
        reason: `${classified.code}: ${classified.safeMessage}`,
      });
      throw classified;
    }
  }
}
