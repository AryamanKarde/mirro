import OpenAI from "openai";
import { describe, expect, it, vi } from "vitest";
import {
  AI_LLM_SCHEMA_BY_TYPE,
  AiExecutionError,
  OpenAiStructuredProvider,
  coerceModelOutputForType,
  extractCompletionText,
  extractJsonPayload,
} from "./index.js";

function makeApiError(status: number, message: string, code?: string, param?: string) {
  return new OpenAI.APIError(status, { error: { message, code, param } }, message, new Headers());
}

function makeCompletion(
  content: unknown,
  options?: {
    finishReason?: string;
    refusal?: string | null;
    model?: string;
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
  },
) {
  return {
    id: "chatcmpl-test",
    model: options?.model ?? "test-model",
    choices: [
      {
        index: 0,
        finish_reason: options?.finishReason ?? "stop",
        message: {
          role: "assistant",
          content,
          refusal: options?.refusal ?? null,
        },
      },
    ],
    usage: {
      prompt_tokens: options?.promptTokens ?? 100,
      completion_tokens: options?.completionTokens ?? 50,
      total_tokens: options?.totalTokens ?? 150,
    },
  };
}

function getMockCreate(provider: OpenAiStructuredProvider) {
  const client = (provider as unknown as { client: { chat: { completions: { create: ReturnType<typeof vi.fn> } } } }).client;
  const spy = vi.fn();
  client.chat.completions.create = spy;
  return spy;
}

describe("@mirro/ai output extraction & coercion", () => {
  it("extracts JSON from markdown code fences, prose-wrapped text, and array content parts", () => {
    const fenced = "```json\n{\"title\":\"Hi\",\"overview\":\"Ok\",\"keyPoints\":[],\"openQuestions\":[],\"boardSections\":[]}\n```";
    expect(extractJsonPayload(fenced)).toEqual({
      ok: true,
      value: { title: "Hi", overview: "Ok", keyPoints: [], openQuestions: [], boardSections: [] },
    });

    const prose = "Here is your critique:\n{\"overallScore\":8,\"summary\":\"Solid\",\"strengths\":[],\"issues\":[]}\nHope this helps!";
    expect(extractJsonPayload(prose)).toEqual({
      ok: true,
      value: { overallScore: 8, summary: "Solid", strengths: [], issues: [] },
    });

    expect(extractCompletionText([{ type: "text", text: "{\"a\":1}" }])).toBe("{\"a\":1}");
  });

  it("coerces benign quirks across all 7 job types while preserving unknown keys", () => {
    const critique = coerceModelOutputForType("DESIGN_CRITIQUE", {
      overallScore: 8.6,
      summary: "Good architecture",
      issues: [
        {
          severity: "Critical",
          category: "Reliability",
          title: "Single DB",
          description: "No replica",
          recommendation: "Add read replica",
        },
      ],
      injectedToolCall: "deleteBoard",
    }) as Record<string, unknown>;

    expect(critique.overallScore).toBe(9);
    expect(critique.strengths).toEqual([]);
    expect(critique.injectedToolCall).toBe("deleteBoard");
    expect((critique.issues as Record<string, unknown>[])[0]?.severity).toBe("critical");
    expect((critique.issues as Record<string, unknown>[])[0]?.id).toBe("issue-1");
    expect((critique.issues as Record<string, unknown>[])[0]?.affectedObjectIds).toEqual([]);

    const cluster = coerceModelOutputForType("CLUSTER_NOTES", {
      clusters: [
        { label: "Empty", summary: "None", colorHex: "#fff", noteIds: [] },
        { label: "Auth", summary: "Login", colorHex: "6366f1", noteIds: ["n1"] },
      ],
    }) as Record<string, unknown>;
    expect((cluster.clusters as Record<string, unknown>[]).length).toBe(1);
    expect((cluster.clusters as Record<string, unknown>[])[0]?.colorHex).toBe("#6366f1");
    expect(cluster.unclusteredNoteIds).toEqual([]);

    const diagram = coerceModelOutputForType("GENERATE_DIAGRAM", {
      title: "Flow",
      direction: "td",
      nodes: [{ key: "n1", label: "Start", kind: "Start_End", column: -2, row: 25.4 }],
      edges: [{ fromKey: "n1", toKey: "n1" }],
    }) as Record<string, unknown>;
    expect(diagram.direction).toBe("TB");
    expect((diagram.nodes as Record<string, unknown>[])[0]?.column).toBe(0);
    expect((diagram.nodes as Record<string, unknown>[])[0]?.row).toBe(20);
    expect((diagram.nodes as Record<string, unknown>[])[0]?.description).toBeNull();
    expect((diagram.edges as Record<string, unknown>[])[0]?.lineStyle).toBe("solid");

    const brainstorm = coerceModelOutputForType("BRAINSTORM_SUGGESTIONS", {
      summary: "Ideas",
      suggestions: [{ category: "next prompt", title: "Try X", prompt: "What if?", rationale: "Fast" }],
    }) as Record<string, unknown>;
    expect((brainstorm.suggestions as Record<string, unknown>[])[0]?.category).toBe("next_prompt");
  });
});

describe("@mirro/ai OpenAiStructuredProvider resilience", () => {
  it("retries with doubled token budget when finish_reason is length", async () => {
    const diagnostics: string[] = [];
    const provider = new OpenAiStructuredProvider({
      apiKey: "test-key",
      model: "gemini-3-flash-preview",
      maxOutputTokensCap: 16_384,
      onDiagnostic: (e) => diagnostics.push(e.phase),
    });
    const createMock = getMockCreate(provider);
    createMock
      .mockResolvedValueOnce(
        makeCompletion('{"overallScore": 7, "summary": "Truncated...', {
          finishReason: "length",
          promptTokens: 200,
          completionTokens: 100,
          totalTokens: 1900,
        }),
      )
      .mockResolvedValueOnce(
        makeCompletion(
          JSON.stringify({
            overallScore: 8,
            summary: "Solid design",
            strengths: ["Clear separation"],
            issues: [],
          }),
          { finishReason: "stop", promptTokens: 200, completionTokens: 120, totalTokens: 600 },
        ),
      );

    const res = await provider.generateStructured({
      type: "DESIGN_CRITIQUE",
      systemPrompt: "Critique",
      userMessage: "Board",
      schema: AI_LLM_SCHEMA_BY_TYPE.DESIGN_CRITIQUE,
      schemaName: "design_critique",
      maxOutputTokens: 2000,
    });

    expect(res.output).toEqual({
      overallScore: 8,
      summary: "Solid design",
      strengths: ["Clear separation"],
      issues: [],
    });
    expect(createMock).toHaveBeenCalledTimes(2);
    expect(createMock.mock.calls[1]?.[0]?.max_completion_tokens).toBe(4000);
    expect(res.usage.totalTokens).toBe(2500);
    expect(diagnostics).toContain("truncated");
  });

  it("throws AI_OUTPUT_TRUNCATED when still truncated at cap", async () => {
    const provider = new OpenAiStructuredProvider({
      apiKey: "test-key",
      maxOutputTokensCap: 4000,
    });
    const createMock = getMockCreate(provider);
    createMock.mockResolvedValue(makeCompletion('{"overallScore": 7', { finishReason: "length" }));

    await expect(
      provider.generateStructured({
        type: "DESIGN_CRITIQUE",
        systemPrompt: "Critique",
        userMessage: "Board",
        schema: AI_LLM_SCHEMA_BY_TYPE.DESIGN_CRITIQUE,
        schemaName: "design_critique",
        maxOutputTokens: 4000,
      }),
    ).rejects.toMatchObject({ code: "AI_OUTPUT_TRUNCATED", retryable: false });
  });

  it("downgrades max_completion_tokens -> max_tokens and json_schema -> json_object -> plain JSON and caches", async () => {
    const provider = new OpenAiStructuredProvider({
      apiKey: "test-key",
      baseURL: "https://api.example.com/v1",
      model: "custom-oss-model",
      reasoningEffort: "low",
    });
    const createMock = getMockCreate(provider);
    createMock
      .mockRejectedValueOnce(makeApiError(400, "Unknown parameter: max_completion_tokens", undefined, "max_completion_tokens"))
      .mockRejectedValueOnce(makeApiError(400, "Unsupported parameter: reasoning_effort", undefined, "reasoning_effort"))
      .mockRejectedValueOnce(makeApiError(400, "response_format json_schema is not supported", undefined, "response_format"))
      .mockRejectedValueOnce(makeApiError(400, "response_format json_object is not supported", undefined, "response_format"))
      .mockResolvedValueOnce(
        makeCompletion(
          "```json\n" +
            JSON.stringify({
              title: "Summary",
              overview: "Works",
              keyPoints: ["Fast"],
              openQuestions: [],
              boardSections: [],
            }) +
            "\n```",
        ),
      )
      .mockResolvedValueOnce(
        makeCompletion(
          JSON.stringify({
            title: "Cached",
            overview: "Uses cached compat",
            keyPoints: [],
            openQuestions: [],
            boardSections: [],
          }),
        ),
      );

    const first = await provider.generateStructured({
      type: "SUMMARIZE_BOARD",
      systemPrompt: "Summarize",
      userMessage: "Board",
      schema: AI_LLM_SCHEMA_BY_TYPE.SUMMARIZE_BOARD,
      schemaName: "summarize_board",
      maxOutputTokens: 4096,
    });
    expect(first.output).toMatchObject({ title: "Summary" });
    expect(createMock).toHaveBeenCalledTimes(5);

    const second = await provider.generateStructured({
      type: "SUMMARIZE_BOARD",
      systemPrompt: "Summarize",
      userMessage: "Board",
      schema: AI_LLM_SCHEMA_BY_TYPE.SUMMARIZE_BOARD,
      schemaName: "summarize_board",
      maxOutputTokens: 4096,
    });
    expect(second.output).toMatchObject({ title: "Cached" });
    expect(createMock).toHaveBeenCalledTimes(6);
    const cachedCallBody = createMock.mock.calls[5]?.[0];
    expect(cachedCallBody.max_tokens).toBe(4096);
    expect(cachedCallBody.max_completion_tokens).toBeUndefined();
    expect(cachedCallBody.response_format).toBeUndefined();
    expect(cachedCallBody.reasoning_effort).toBeUndefined();
  });

  it("performs a single targeted repair pass on malformed JSON or schema failure", async () => {
    const provider = new OpenAiStructuredProvider({ apiKey: "test-key" });
    const createMock = getMockCreate(provider);
    createMock
      .mockResolvedValueOnce(makeCompletion("not valid json at all"))
      .mockResolvedValueOnce(
        makeCompletion(
          JSON.stringify({
            overallScore: 7,
            summary: "Repaired critique",
            strengths: [],
            issues: [],
          }),
        ),
      );

    const res = await provider.generateStructured({
      type: "DESIGN_CRITIQUE",
      systemPrompt: "Critique",
      userMessage: "Board",
      schema: AI_LLM_SCHEMA_BY_TYPE.DESIGN_CRITIQUE,
      schemaName: "design_critique",
      maxOutputTokens: 4096,
    });

    expect(res.output).toMatchObject({ overallScore: 7, summary: "Repaired critique" });
    expect(createMock).toHaveBeenCalledTimes(2);
  });

  it("classifies 404 model_not_found as AI_MODEL_NOT_FOUND", async () => {
    const provider = new OpenAiStructuredProvider({ apiKey: "test-key", model: "bad-model" });
    const createMock = getMockCreate(provider);
    createMock.mockRejectedValueOnce(makeApiError(404, "The model bad-model does not exist", "model_not_found"));

    await expect(
      provider.generateStructured({
        type: "SUMMARIZE_BOARD",
        systemPrompt: "Summarize",
        userMessage: "Board",
        schema: AI_LLM_SCHEMA_BY_TYPE.SUMMARIZE_BOARD,
        schemaName: "summarize_board",
        maxOutputTokens: 4096,
      }),
    ).rejects.toBeInstanceOf(AiExecutionError);
  });
});
