// src/llm-qwen-local.ts
import { setTimeout as delay } from "node:timers/promises";

// src/qwen-guidance.mjs
import { channel } from "node:diagnostics_channel";
var header = "Current runtime context. This snapshot supersedes earlier runtime-context snapshots.\n\n";
var rules = /* @__PURE__ */ new Map([
  ["minecraft:autonomy", ["guidance"]],
  ["minecraft:retry-evidence", [
    "guidance",
    "validationGuidance",
    "readProgressGuidance",
    "eventWaitGuidance",
    "observationGuidance",
    "readbackGuidance"
  ]],
  ["minecraft:plan-review", ["guidance", "motionReview.guidance"]],
  ["minecraft:method-progress", ["guidance"]],
  ["minecraft:decision-review", ["guidance"]]
]);
var reference = "\u672C\u5B57\u6BB5\u6CBF\u7528\u4E0A\u6587\u6700\u8FD1\u4E00\u6B21\u5B8C\u6574\u89C4\u5219\u3002\u53EA\u6CBF\u7528\u89C4\u5219\uFF0C\u72B6\u6001\u4EE5\u672C\u5E27\u4E3A\u51C6\u3002";
var metrics = channel("dsh.minecraft.qwen.guidance");
function snapshot(message) {
  const { source, content } = message;
  if (source?.form !== "snapshot" || !Array.isArray(source.sections) || content?.length !== 1 || content[0]?.type !== "text") return;
  const parts = /* @__PURE__ */ new Map();
  for (const section of source.sections) {
    if (typeof section?.name !== "string" || typeof section.text !== "string" || parts.has(section.name)) return;
    parts.set(section.name, section.text);
  }
  if (header + [...parts.values()].join("\n\n") !== content[0].text) return;
  const autonomy = JSON.parse(parts.get("minecraft:autonomy"));
  const events = JSON.parse(parts.get("minecraft:events"));
  const facts = JSON.parse(parts.get("minecraft:fact-updates"));
  if (!autonomy?.goalId || typeof autonomy.goalId !== "string" || typeof events?.run !== "string" || !events.run || facts?.schema !== "agent-mc/fact-update/v1" || !["snapshot", "patch"].includes(facts.kind)) return;
  return { parts, scope: JSON.stringify([autonomy.goalId, autonomy.mode, events.run]), reset: facts.kind === "snapshot" };
}
function toolRegistryDelta(message) {
  return message?.role === "developer" && message.source?.kind === "tool-registry" && Array.isArray(message.content) && message.content.length > 0 && message.content.every((block) => ["tool-addition", "tool-removal"].includes(block?.type) && typeof block.toolName === "string" && block.toolName.length > 0 && Object.keys(block).every((k) => k === "type" || k === "toolName"));
}
function reuseMinecraftGuidance(messages) {
  let scope, previous = /* @__PURE__ */ new Map();
  let frames = 0, shortened = 0, savedChars = 0;
  const result = messages.map((message) => {
    if (message.role === "assistant" || message.role === "tool" || toolRegistryDelta(message)) return message;
    if (message.role !== "user" || message.source?.kind !== "runtime-context") {
      previous.clear();
      return message;
    }
    try {
      const frame = snapshot(message);
      if (!frame) {
        previous.clear();
        return message;
      }
      frames++;
      if (scope !== frame.scope || frame.reset) previous.clear();
      scope = frame.scope;
      const next = /* @__PURE__ */ new Map();
      let changed = false;
      for (const [name2, fields] of rules) {
        const raw = frame.parts.get(name2);
        if (!raw) continue;
        const record = JSON.parse(raw);
        if (!record || JSON.stringify(record) !== raw) continue;
        if (name2 === "minecraft:plan-review" && record.protocol !== "agent-mc-plan-review/v1") continue;
        if (name2 === "minecraft:decision-review" && record.protocol !== "agent-mc-decision-review/v1") continue;
        if (name2 === "minecraft:method-progress" && record.protocol !== "dsh-mc-method-progress/v1") continue;
        for (const path of fields) {
          const [first, second] = path.split(".");
          const target = second ? record[first] : record;
          const field = second ?? first;
          const value = target?.[field];
          if (typeof value !== "string" || value.length < 120) continue;
          const key = name2 + "/" + path;
          const prior = previous.get(key);
          if (prior?.value === value && prior.age < 3) {
            target[field] = reference;
            changed = true;
            next.set(key, { value, age: prior.age + 1 });
          } else next.set(key, { value, age: 0 });
        }
        frame.parts.set(name2, JSON.stringify(record));
      }
      previous = next;
      if (!changed) return message;
      const text = header + [...frame.parts.values()].join("\n\n");
      shortened++;
      savedChars += message.content[0].text.length - text.length;
      return { ...message, content: [{ ...message.content[0], text }] };
    } catch {
      previous.clear();
      return message;
    }
  });
  if (metrics.hasSubscribers) metrics.publish({ frames, shortened, savedChars });
  return result;
}

// src/llm-qwen-local.ts
import {
  ToolCallId,
  EMPTY_RESPONSE_CODE,
  LlmAdapter,
  LlmError,
  ReasoningEffortId,
  attributionHeaders,
  contentHasImage,
  isContextWindowExceededError,
  isQuotaExceededError
} from "@deepseek-ai/dsh-llm";
var name = "llm-qwen-local";
var inject = ["llm"];
var PROVIDER = "qwen-local";
var DEFAULT_BASE_URL = "http://127.0.0.1:8080/v1";
var DEFAULT_API_KEY = "";
var DEFAULT_CONTEXT_WINDOW = 262144;
var DEFAULT_MAX_TOKENS = 8192;
var NONE_REASONING_EFFORT = ReasoningEffortId("none");
var LOW_REASONING_EFFORT = ReasoningEffortId("low");
var MEDIUM_REASONING_EFFORT = ReasoningEffortId("medium");
var HIGH_REASONING_EFFORT = ReasoningEffortId("high");
var XHIGH_REASONING_EFFORT = ReasoningEffortId("xhigh");
var REASONING_EFFORTS = [
  { id: NONE_REASONING_EFFORT, name: "None" },
  { id: LOW_REASONING_EFFORT, name: "Low" },
  { id: MEDIUM_REASONING_EFFORT, name: "Medium" },
  { id: HIGH_REASONING_EFFORT, name: "High" },
  { id: XHIGH_REASONING_EFFORT, name: "XHigh" }
];
var DEFAULT_MODELS = [
  {
    id: "qwen4-35b-a3b-balanced",
    name: "Qwen4 35B A3B Balanced",
    contextWindow: DEFAULT_CONTEXT_WINDOW,
    maxTokens: DEFAULT_MAX_TOKENS
  }
];
function modelInfo(provider, model) {
  return {
    provider,
    id: model.id,
    name: model.name ?? model.id,
    ...model.description === void 0 ? {} : { description: model.description },
    inputModalities: ["text", "image"]
  };
}
function wireEffort(effort) {
  const value = effort === void 0 ? "none" : String(effort);
  if (value === "none" || value === "low" || value === "medium" || value === "high" || value === "xhigh") {
    return value;
  }
  throw new LlmError(
    "Unsupported local Qwen reasoning effort",
    "UNSUPPORTED_REASONING_EFFORT"
  );
}
function flattenText(blocks) {
  return blocks.filter((block) => block.type === "text").map((block) => block.text).join("");
}
var sanitizeCache = /* @__PURE__ */ new Map();
function sanitizeToolArgs(args) {
  if (typeof args !== "string" || args === "") return args;
  const cached = sanitizeCache.get(args);
  if (cached !== void 0) return cached;
  let result = args;
  try {
    JSON.parse(args);
  } catch {
    result = JSON.stringify({
      __sanitized: true,
      note: "tool-call arguments were truncated by an interrupted stream; repaired for replay",
      rawHead: args.slice(0, 200)
    });
  }
  if (sanitizeCache.size > 4096) sanitizeCache.clear();
  sanitizeCache.set(args, result);
  return result;
}
function serializeAssistant(message) {
  const text = flattenText(message.content);
  const reasoning = message.content.filter((block) => block.type === "reasoning").map((block) => block.text).join("");
  const toolCalls = message.content.filter((block) => block.type === "tool-call").map((block) => ({
    id: block.id,
    type: "function",
    function: { name: block.name, arguments: sanitizeToolArgs(block.arguments) }
  }));
  return {
    role: "assistant",
    content: text,
    ...toolCalls.length > 0 && reasoning.length > 0 ? { reasoning_content: reasoning } : {},
    ...toolCalls.length > 0 ? { tool_calls: toolCalls } : {}
  };
}
async function imageDataUrl(block, readImage, signal) {
  const stored = await readImage(block.attachment, signal);
  const base64 = Buffer.from(stored.data).toString("base64");
  return `data:${stored.ref.mediaType};base64,${base64}`;
}
async function serializeContent(blocks, readImage, signal) {
  if (!contentHasImage(blocks)) return flattenText(blocks);
  const parts = [];
  for (const block of blocks) {
    if (block.type === "image") {
      parts.push({
        type: "image_url",
        image_url: { url: await imageDataUrl(block, readImage, signal) }
      });
    } else if (block.type === "text" && block.text.length > 0) {
      parts.push({ type: "text", text: block.text });
    }
  }
  return parts;
}
async function serializeToolContent(blocks, readImage, signal) {
  const content = await serializeContent(blocks, readImage, signal);
  if (typeof content === "string" && content.length === 0) return "(no output)";
  return content;
}
async function serializeMessages(messages, readImage, signal) {
  const wire = [];
  for (const message of messages) {
    if (message.role === "system") {
      wire.push({ role: "system", content: flattenText(message.content) });
      continue;
    }
    if (message.role === "assistant") {
      wire.push(serializeAssistant(message));
      continue;
    }
    if (message.role === "tool") {
      wire.push({
        role: "tool",
        tool_call_id: message.toolCallId,
        content: await serializeToolContent(message.content, readImage, signal)
      });
      continue;
    }
    const blocks = message.content;
    const toolResults = blocks.filter((block) => block.type === "tool-result");
    const text = flattenText(message.content);
    if (text.length > 0 || toolResults.length === 0) {
      wire.push({
        role: "user",
        content: await serializeContent(message.content, readImage, signal)
      });
    }
    for (const result of toolResults) {
      wire.push({
        role: "tool",
        tool_call_id: result.toolCallId,
        content: await serializeToolContent(result.content, readImage, signal)
      });
    }
  }
  return wire;
}
function samplingOverrides(sampling) {
  if (!sampling) return {};
  const out = {};
  const finite = (value, min, max, name2) => {
    if (value === void 0) return void 0;
    if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
      throw new LlmError(`Invalid local Qwen sampling field ${name2}`, "INVALID_REQUEST");
    }
    return value;
  };
  const intRange = (value, min, max, name2) => {
    if (value === void 0) return void 0;
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
      throw new LlmError(`Invalid local Qwen sampling field ${name2}`, "INVALID_REQUEST");
    }
    return value;
  };
  const temperature = finite(sampling.temperature, 0, 2, "temperature");
  if (temperature !== void 0) out.temperature = temperature;
  const topP = finite(sampling.topP, 0, 1, "topP");
  if (topP !== void 0) out.top_p = topP;
  const topK = intRange(sampling.topK, 0, 64, "topK");
  if (topK !== void 0) out.top_k = topK;
  const minP = finite(sampling.minP, 0, 1, "minP");
  if (minP !== void 0) out.min_p = minP;
  const presence = finite(sampling.presencePenalty, -2, 2, "presencePenalty");
  if (presence !== void 0) out.presence_penalty = presence;
  const frequency = finite(sampling.frequencyPenalty, -2, 2, "frequencyPenalty");
  if (frequency !== void 0) out.frequency_penalty = frequency;
  const repetition = finite(sampling.repetitionPenalty, 0.5, 2, "repetitionPenalty");
  if (repetition !== void 0) out.repetition_penalty = repetition;
  const penaltyLastN = intRange(sampling.penaltyLastN, 1, 4096, "penaltyLastN");
  if (penaltyLastN !== void 0) out.penalty_last_n = penaltyLastN;
  return out;
}
async function serializeRequest(options, adapter, signal) {
  const messages = [];
  if (options.system !== void 0) {
    messages.push({ role: "system", content: options.system });
  }
  const history = adapter.reuseMinecraftGuidance ? reuseMinecraftGuidance(options.messages).filter((m) => !toolRegistryDelta(m)) : options.messages;
  messages.push(...await serializeMessages(history, adapter.readImage, signal));
  const tools = options.tools?.map((tool) => ({
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters
    }
  }));
  const reasoningEffort = options.purpose === "session-title" ? "none" : wireEffort(options.reasoningEffort ?? adapter.defaultReasoningEffort);
  return {
    model: options.model,
    messages,
    stream: true,
    stream_options: { include_usage: true },
    reasoning_effort: reasoningEffort,
    ...samplingOverrides(adapter.sampling),
    ...tools !== void 0 && tools.length > 0 ? { tools } : {},
    ...options.temperature !== void 0 ? { temperature: options.temperature } : {},
    ...options.maxTokens === void 0 ? {} : { max_tokens: options.maxTokens },
    ...options.stop !== void 0 ? { stop: options.stop } : {}
  };
}
function extractData(rawEvent) {
  const dataLines = [];
  for (const line of rawEvent.split("\n")) {
    if (line.startsWith("data:")) dataLines.push(line.slice(5).replace(/^ ?/, ""));
  }
  if (dataLines.length === 0) return null;
  return dataLines.join("\n");
}
async function* parseSse(body) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let sawDone = false;
  try {
    for (; ; ) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      buffer = buffer.replace(/\r\n/g, "\n");
      let separator;
      while ((separator = buffer.indexOf("\n\n")) !== -1) {
        const raw = buffer.slice(0, separator);
        buffer = buffer.slice(separator + 2);
        const data = extractData(raw);
        if (data === null) continue;
        if (data === "[DONE]") {
          sawDone = true;
          yield data;
          return;
        }
        yield data;
      }
    }
    buffer += decoder.decode();
    buffer = buffer.replace(/\r\n/g, "\n");
    if (buffer.trim().length > 0) {
      const data = extractData(buffer);
      if (data === "[DONE]") {
        sawDone = true;
        yield data;
      } else if (data !== null) {
        yield data;
      }
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
    }
  }
  if (!sawDone) throw new LlmError("SSE stream ended without [DONE]", "STREAM_CLOSED");
}
function mapFinishReason(reason) {
  switch (reason) {
    case "stop":
      return { kind: "stop" };
    case "tool_calls":
      return { kind: "tool-calls" };
    case "length":
      return { kind: "max-tokens" };
    default:
      return {
        kind: "error",
        failure: {
          message: "Qwen local returned an unknown finish reason",
          code: "UNKNOWN_FINISH_REASON"
        }
      };
  }
}
function mapUsage(usage) {
  const promptTokens = typeof usage.prompt_tokens === "number" ? usage.prompt_tokens : 0;
  const completionTokens = typeof usage.completion_tokens === "number" ? usage.completion_tokens : 0;
  const details = usage.prompt_tokens_details;
  const cacheRead = typeof details?.cached_tokens === "number" ? details.cached_tokens : void 0;
  const completionDetails = usage.completion_tokens_details;
  const reasoning = typeof completionDetails?.reasoning_tokens === "number" ? completionDetails.reasoning_tokens : void 0;
  return {
    inputTokens: promptTokens - (cacheRead ?? 0),
    outputTokens: completionTokens,
    ...cacheRead !== void 0 ? { cacheReadTokens: cacheRead } : {},
    ...reasoning !== void 0 ? { reasoningTokens: reasoning } : {}
  };
}
function closeBlock(block) {
  switch (block.kind) {
    case "text":
      return { type: "text", text: block.text };
    case "reasoning":
      return { type: "reasoning", text: block.text };
    case "tool-call":
      return {
        type: "tool-call",
        id: ToolCallId(block.callId ?? ""),
        name: block.name ?? "",
        arguments: block.text
      };
  }
}
async function* translate(payloads) {
  let nextIndex = 0;
  let textBlock;
  let reasoningBlock;
  const toolBlocks = /* @__PURE__ */ new Map();
  const order = [];
  let pendingFinish;
  let pendingUsage;
  const open = (kind) => {
    const block = { index: nextIndex++, kind, text: "" };
    order.push(block);
    return block;
  };
  for await (const payload of payloads) {
    if (payload === "[DONE]") {
      for (const block of order) {
        yield { type: "block-end", index: block.index, block: closeBlock(block) };
      }
      if (pendingUsage) yield { type: "usage", usage: pendingUsage };
      const reason = pendingFinish ?? { kind: "stop" };
      yield {
        type: "finish",
        reason: reason.kind === "stop" && order.length === 0 ? {
          kind: "error",
          failure: {
            message: "model returned a completed response with no content",
            code: EMPTY_RESPONSE_CODE
          }
        } : reason
      };
      return;
    }
    let chunk;
    try {
      chunk = JSON.parse(payload);
    } catch {
      throw new LlmError(
        "Qwen local returned a malformed SSE payload",
        "MALFORMED_RESPONSE"
      );
    }
    for (const choice of chunk.choices ?? []) {
      const delta = choice.delta;
      const reasoning = delta?.reasoning_content;
      if (typeof reasoning === "string" && reasoning.length > 0) {
        if (!reasoningBlock) {
          reasoningBlock = open("reasoning");
          yield {
            type: "block-start",
            index: reasoningBlock.index,
            blockType: "reasoning"
          };
        }
        reasoningBlock.text += reasoning;
        yield {
          type: "reasoning-delta",
          index: reasoningBlock.index,
          text: reasoning
        };
      }
      const content = delta?.content;
      if (typeof content === "string" && content.length > 0) {
        if (!textBlock) {
          textBlock = open("text");
          yield { type: "block-start", index: textBlock.index, blockType: "text" };
        }
        textBlock.text += content;
        yield { type: "text-delta", index: textBlock.index, text: content };
      }
      for (const call of delta?.tool_calls ?? []) {
        const callIndex = typeof call.index === "number" ? call.index : 0;
        let block = toolBlocks.get(callIndex);
        if (!block) {
          block = open("tool-call");
          toolBlocks.set(callIndex, block);
          yield { type: "block-start", index: block.index, blockType: "tool-call" };
        }
        if (typeof call.id === "string") block.callId = call.id;
        const fn = call.function;
        if (typeof fn?.name === "string") block.name = fn.name;
        const fragment = typeof fn?.arguments === "string" ? fn.arguments : "";
        block.text += fragment;
        yield {
          type: "tool-call-delta",
          index: block.index,
          id: ToolCallId(block.callId ?? ""),
          ...block.name !== void 0 ? { name: block.name } : {},
          argumentsDelta: fragment
        };
      }
      if (typeof choice.finish_reason === "string") {
        pendingFinish = mapFinishReason(choice.finish_reason);
      }
    }
    if (chunk.usage) pendingUsage = mapUsage(chunk.usage);
  }
  throw new LlmError("SSE payload stream ended without [DONE]", "STREAM_CLOSED");
}
function httpErrorCode(status, error) {
  if (status === 401 || status === 403) return "AUTH";
  const detail = [error?.code, error?.type, error?.message].filter((value) => typeof value === "string").join(" ");
  if (isQuotaExceededError(detail)) return "QUOTA";
  if (status === 429) return "RATE_LIMIT";
  if (status === 400) {
    if (isContextWindowExceededError(detail)) return "CONTEXT_WINDOW_EXCEEDED";
    return "INVALID_REQUEST";
  }
  if (status >= 500) return "SERVER";
  return `HTTP_${status}`;
}
function endpoint(value) {
  const url = URL.parse(value);
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password || url.href.includes("?") || url.href.includes("#")) {
    throw new LlmError("Expected an HTTP(S) base URL without credentials, query or fragment", "INVALID_REQUEST");
  }
  return url.href.replace(/\/+$/, "");
}
var QwenLocalAdapter = class extends LlmAdapter {
  config;
  constructor(config) {
    super();
    this.config = { ...config, baseURL: endpoint(config.baseURL) };
  }
  providerInfo(provider) {
    return { id: provider, name: "Qwen Local" };
  }
  listModels(provider) {
    return Promise.resolve(this.config.models.map((model) => modelInfo(provider, model)));
  }
  resolveModel(provider, model, _signal) {
    const configured = this.config.models.find((entry) => entry.id === model);
    const contextWindow = configured?.contextWindow ?? this.config.defaultContextWindow;
    return Promise.resolve({
      ...configured === void 0 ? {
        provider,
        id: model,
        name: model,
        inputModalities: ["text", "image"]
      } : modelInfo(provider, configured),
      context: { contextWindow },
      defaultMaxTokens: configured?.maxTokens ?? this.config.defaultMaxTokens,
      reasoning: {
        efforts: REASONING_EFFORTS,
        defaultEffort: this.config.defaultReasoningEffort
      }
    });
  }
  async *stream(options) {
    if (this.config.debug) {
      console.log(
        `[llm-qwen-local] STREAM msgs=${options.messages.length} tools=${options.tools?.length ?? 0}`
      );
    }
    const body = await serializeRequest(options, this.config, options.signal);
    const payload = JSON.stringify(body);
    const headers = {
      ...this.config.apiKey ? { authorization: `Bearer ${this.config.apiKey}` } : {},
      "content-type": "application/json",
      accept: "text/event-stream",
      ...attributionHeaders()
    };
    let response;
    const local = ["127.0.0.1", "[::1]"].includes(new URL(this.config.baseURL).hostname);
    for (let attempt = 0; ; attempt++) {
      try {
        response = await fetch(`${this.config.baseURL}/chat/completions`, {
          method: "POST",
          redirect: "error",
          headers,
          body: payload,
          signal: options.signal
        });
        break;
      } catch (error) {
        if (options.signal?.aborted) throw new LlmError("request aborted by caller", "ABORTED");
        const cause = error instanceof Error ? error.cause : void 0;
        if (attempt || !local || !cause || typeof cause !== "object" || !("code" in cause) || cause.code !== "ECONNREFUSED") {
          throw new LlmError("Qwen local API request failed", "TRANSPORT");
        }
        try {
          await delay(700, void 0, { signal: options.signal });
        } catch {
          throw new LlmError("request aborted by caller", "ABORTED");
        }
      }
    }
    if (!response.ok) {
      const message = `Qwen local API error (HTTP ${response.status})`;
      let providerError;
      try {
        const parsed = await response.json();
        providerError = parsed.error;
      } catch {
      }
      throw new LlmError(message, httpErrorCode(response.status, providerError), {
        status: response.status
      });
    }
    if (!response.body) {
      throw new LlmError("Qwen local API returned no response body", "EMPTY_RESPONSE");
    }
    try {
      yield* translate(parseSse(response.body));
    } catch (error) {
      if (options.signal?.aborted) throw new LlmError("request aborted by caller", "ABORTED");
      if (error instanceof LlmError) throw error;
      throw new LlmError("Qwen local response stream interrupted", "STREAM_CLOSED");
    }
  }
};
function apply(ctx, config = {}) {
  const baseURL = config.baseURL ?? DEFAULT_BASE_URL;
  const apiKey = config.apiKey ?? DEFAULT_API_KEY;
  const models = config.models ?? DEFAULT_MODELS;
  const defaultContextWindow = config.defaultContextWindow ?? DEFAULT_CONTEXT_WINDOW;
  const defaultMaxTokens = config.defaultMaxTokens ?? DEFAULT_MAX_TOKENS;
  const debug = config.debug ?? false;
  const readImage = (ref, signal) => {
    const attachments = ctx.get("attachments");
    if (!attachments) {
      throw new LlmError(
        "Qwen local image conversion requires the durable attachment service.",
        "UNSUPPORTED_CONTENT"
      );
    }
    return attachments.readImage(ref, signal);
  };
  const adapter = new QwenLocalAdapter({
    reuseMinecraftGuidance: config.reuseMinecraftGuidance === true,
    baseURL,
    apiKey,
    models,
    defaultContextWindow,
    defaultMaxTokens,
    defaultReasoningEffort: NONE_REASONING_EFFORT,
    ...config.sampling ? { sampling: config.sampling } : {},
    readImage,
    debug
  });
  ctx.llm.registerAdapter([PROVIDER], adapter);
  ctx.logger.info(
    `llm-qwen-local: registered provider route "${PROVIDER}" (${models.length} models)`
  );
}
export {
  DEFAULT_API_KEY,
  DEFAULT_BASE_URL,
  DEFAULT_CONTEXT_WINDOW,
  DEFAULT_MAX_TOKENS,
  PROVIDER,
  QwenLocalAdapter,
  apply,
  inject,
  name
};
