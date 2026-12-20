/**
 * Opt-in OpenAI-compatible provider for locally hosted Qwen models.
 * Register @jcs130/dsh-minecraft-agent/qwen-local after the DSH LLM plugin.
 * The host selects a main model separately. Only an explicit plugin apiKey
 * is sent to this endpoint.
 *
 * @module llm-qwen-local
 */
import type { Context } from '@deepseek-ai/cordis'
import { setTimeout as delay } from 'node:timers/promises'
import { reuseMinecraftGuidance, toolRegistryDelta } from './qwen-guidance.mjs'
import type {
  ImageAttachmentRef,
  StoredImageAttachment,
} from '@deepseek-ai/dsh-attachment'
import {
  ToolCallId,
  EMPTY_RESPONSE_CODE,
  LlmAdapter,
  LlmError,
  ReasoningEffortId,
  attributionHeaders,
  contentHasImage,
  isContextWindowExceededError,
  isQuotaExceededError,
} from '@deepseek-ai/dsh-llm'
import type {
  ContentBlock,
  GenerateOptions,
  LlmModelInfo,
  LlmProviderInfo,
  LlmResolvedModelInfo,
  Message,
  ReasoningEffortId as ReasoningEffortIdType,
  StreamChunk,
  TokenUsage,
} from '@deepseek-ai/dsh-llm'

export const name = 'llm-qwen-local'
export const inject = ['llm']

/** The single provider route this plugin owns. */
export const PROVIDER = 'qwen-local'

export const DEFAULT_BASE_URL = 'http://127.0.0.1:8080/v1'
export const DEFAULT_API_KEY = ''
export const DEFAULT_CONTEXT_WINDOW = 262144
export const DEFAULT_MAX_TOKENS = 8192

const NONE_REASONING_EFFORT = ReasoningEffortId('none')
const LOW_REASONING_EFFORT = ReasoningEffortId('low')
const MEDIUM_REASONING_EFFORT = ReasoningEffortId('medium')
const HIGH_REASONING_EFFORT = ReasoningEffortId('high')
const XHIGH_REASONING_EFFORT = ReasoningEffortId('xhigh')

const REASONING_EFFORTS = [
  { id: NONE_REASONING_EFFORT, name: 'None' },
  { id: LOW_REASONING_EFFORT, name: 'Low' },
  { id: MEDIUM_REASONING_EFFORT, name: 'Medium' },
  { id: HIGH_REASONING_EFFORT, name: 'High' },
  { id: XHIGH_REASONING_EFFORT, name: 'XHigh' },
]

/** Adapter-level catalog entry (provider-agnostic; `provider` is stamped later). */
export interface QwenLocalModel {
  id: string
  name?: string
  description?: string
  contextWindow?: number
  maxTokens?: number
}

/** Optional sampling overrides forwarded to OpenAI-compatible local servers (e.g. Strata Qwen4). */
export interface QwenLocalSampling {
  temperature?: number
  topP?: number
  topK?: number
  minP?: number
  presencePenalty?: number
  frequencyPenalty?: number
  repetitionPenalty?: number
  penaltyLastN?: number
}

export interface QwenLocalAdapterOptions {
  reuseMinecraftGuidance?: boolean
  baseURL: string
  apiKey: string
  models: QwenLocalModel[]
  defaultContextWindow: number
  defaultMaxTokens: number
  defaultReasoningEffort: ReasoningEffortIdType
  sampling?: QwenLocalSampling
  readImage: (
    ref: ImageAttachmentRef,
    signal?: AbortSignal,
  ) => Promise<StoredImageAttachment>
  debug?: boolean
}

export interface QwenLocalPluginConfig {
  reuseMinecraftGuidance?: boolean
  baseURL?: string
  apiKey?: string
  models?: QwenLocalModel[]
  defaultContextWindow?: number
  defaultMaxTokens?: number
  sampling?: QwenLocalSampling
  debug?: boolean
}

const DEFAULT_MODELS: QwenLocalModel[] = [
  {
    id: 'qwen4-35b-a3b-balanced',
    name: 'Qwen4 35B A3B Balanced',
    contextWindow: DEFAULT_CONTEXT_WINDOW,
    maxTokens: DEFAULT_MAX_TOKENS,
  },
]

function modelInfo(provider: string, model: QwenLocalModel): LlmModelInfo {
  return {
    provider,
    id: model.id,
    name: model.name ?? model.id,
    ...(model.description === undefined ? {} : { description: model.description }),
    inputModalities: ['text', 'image'],
  }
}

/** Validate and materialize the adapter-owned reasoning-effort wire value. */
function wireEffort(effort: ReasoningEffortIdType | undefined): string {
  const value = effort === undefined ? 'none' : String(effort)
  if (
    value === 'none' ||
    value === 'low' ||
    value === 'medium' ||
    value === 'high' ||
    value === 'xhigh'
  ) {
    return value
  }
  throw new LlmError(
    'Unsupported local Qwen reasoning effort',
    'UNSUPPORTED_REASONING_EFFORT',
  )
}

/** Join the text blocks of a message (used for text-only paths). */
function flattenText(blocks: readonly ContentBlock[]): string {
  return blocks
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('')
}

/**
 * 修复被中断的流截断掉的工具参数（线上 2026-08-25 的修复，本次回填进 src）。
 *
 * 流被打断时 tool-call 的 arguments 可能只有半截 JSON，直接写进历史会让**下一次重放**
 * 整体解析失败（会话历史从此不可用）。这里在序列化时兜底：解析不了就换成合法 JSON 占位，
 * 保留原始前缀供排查；结果做缓存，避免同一串反复解析。
 */
const sanitizeCache = new Map<string, string>()
function sanitizeToolArgs(args: unknown): unknown {
  if (typeof args !== 'string' || args === '') return args
  const cached = sanitizeCache.get(args)
  if (cached !== undefined) return cached
  let result: string = args
  try {
    JSON.parse(args)
  } catch {
    result = JSON.stringify({
      __sanitized: true,
      note: 'tool-call arguments were truncated by an interrupted stream; repaired for replay',
      rawHead: args.slice(0, 200),
    })
  }
  if (sanitizeCache.size > 4096) sanitizeCache.clear()
  sanitizeCache.set(args, result)
  return result
}

/** Serialize one assistant message (text + reasoning + tool calls). */
function serializeAssistant(message: Message): Record<string, unknown> {
  const text = flattenText(message.content)
  const reasoning = message.content
    .filter((block) => block.type === 'reasoning')
    .map((block) => block.text)
    .join('')
  const toolCalls = message.content
    .filter((block) => block.type === 'tool-call')
    .map((block) => ({
      id: block.id,
      type: 'function',
      function: { name: block.name, arguments: sanitizeToolArgs(block.arguments) },
    }))
  return {
    role: 'assistant',
    content: text,
    ...(toolCalls.length > 0 && reasoning.length > 0
      ? { reasoning_content: reasoning }
      : {}),
    ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
  }
}

/** Resolve an image block to a base64 data URL. */
async function imageDataUrl(
  block: { attachment: ImageAttachmentRef },
  readImage: QwenLocalAdapterOptions['readImage'],
  signal?: AbortSignal,
): Promise<string> {
  const stored = await readImage(block.attachment, signal)
  const base64 = Buffer.from(stored.data).toString('base64')
  return `data:${stored.ref.mediaType};base64,${base64}`
}

/**
 * Serialize a content-block list into wire content: a plain string when
 * text-only, or a multimodal part array when images are present. The harness
 * guarantees images carry text alongside them in practice, so image-only
 * content is still handled defensively (a lone `image_url` part is legal).
 */
async function serializeContent(
  blocks: readonly ContentBlock[],
  readImage: QwenLocalAdapterOptions['readImage'],
  signal?: AbortSignal,
): Promise<string | Array<Record<string, unknown>>> {
  if (!contentHasImage(blocks)) return flattenText(blocks)
  const parts: Array<Record<string, unknown>> = []
  for (const block of blocks) {
    if (block.type === 'image') {
      parts.push({
        type: 'image_url',
        image_url: { url: await imageDataUrl(block, readImage, signal) },
      })
    } else if (block.type === 'text' && block.text.length > 0) {
      parts.push({ type: 'text', text: block.text })
    }
  }
  return parts
}

async function serializeToolContent(
  blocks: readonly ContentBlock[],
  readImage: QwenLocalAdapterOptions['readImage'],
  signal?: AbortSignal,
): Promise<string | Array<Record<string, unknown>>> {
  const content = await serializeContent(blocks, readImage, signal)
  if (typeof content === 'string' && content.length === 0) return '(no output)'
  return content
}

type LegacyToolResult = {
  type: 'tool-result'
  toolCallId: string
  content: readonly ContentBlock[]
}

/** Keep the call id for both current DSH tool messages and older nested results. */
async function serializeMessages(
  messages: GenerateOptions['messages'],
  readImage: QwenLocalAdapterOptions['readImage'],
  signal?: AbortSignal,
): Promise<Array<Record<string, unknown>>> {
  const wire: Array<Record<string, unknown>> = []
  for (const message of messages) {
    if (message.role === 'system') {
      wire.push({ role: 'system', content: flattenText(message.content) })
      continue
    }
    if (message.role === 'assistant') {
      wire.push(serializeAssistant(message))
      continue
    }
    if (message.role === 'tool') {
      wire.push({
        role: 'tool',
        tool_call_id: message.toolCallId,
        content: await serializeToolContent(message.content, readImage, signal),
      })
      continue
    }
    const blocks: readonly (ContentBlock | LegacyToolResult)[] = message.content
    const toolResults = blocks.filter((block) => block.type === 'tool-result')
    const text = flattenText(message.content)
    if (text.length > 0 || toolResults.length === 0) {
      wire.push({
        role: 'user',
        content: await serializeContent(message.content, readImage, signal),
      })
    }
    for (const result of toolResults) {
      wire.push({
        role: 'tool',
        tool_call_id: result.toolCallId,
        content: await serializeToolContent(result.content, readImage, signal),
      })
    }
  }
  return wire
}

function samplingOverrides(sampling: QwenLocalSampling | undefined): Record<string, unknown> {
  if (!sampling) return {}
  const out: Record<string, unknown> = {}
  const finite = (value: unknown, min: number, max: number, name: string): number | undefined => {
    if (value === undefined) return undefined
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
      throw new LlmError(`Invalid local Qwen sampling field ${name}`, 'INVALID_REQUEST')
    }
    return value
  }
  const intRange = (value: unknown, min: number, max: number, name: string): number | undefined => {
    if (value === undefined) return undefined
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
      throw new LlmError(`Invalid local Qwen sampling field ${name}`, 'INVALID_REQUEST')
    }
    return value
  }
  const temperature = finite(sampling.temperature, 0, 2, 'temperature')
  if (temperature !== undefined) out.temperature = temperature
  const topP = finite(sampling.topP, 0, 1, 'topP')
  if (topP !== undefined) out.top_p = topP
  const topK = intRange(sampling.topK, 0, 64, 'topK')
  if (topK !== undefined) out.top_k = topK
  const minP = finite(sampling.minP, 0, 1, 'minP')
  if (minP !== undefined) out.min_p = minP
  const presence = finite(sampling.presencePenalty, -2, 2, 'presencePenalty')
  if (presence !== undefined) out.presence_penalty = presence
  const frequency = finite(sampling.frequencyPenalty, -2, 2, 'frequencyPenalty')
  if (frequency !== undefined) out.frequency_penalty = frequency
  const repetition = finite(sampling.repetitionPenalty, 0.5, 2, 'repetitionPenalty')
  if (repetition !== undefined) out.repetition_penalty = repetition
  const penaltyLastN = intRange(sampling.penaltyLastN, 1, 4096, 'penaltyLastN')
  if (penaltyLastN !== undefined) out.penalty_last_n = penaltyLastN
  return out
}

/** Build the full wire request (async: image resolution may be I/O). */
async function serializeRequest(
  options: GenerateOptions,
  adapter: QwenLocalAdapterOptions,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const messages: Array<Record<string, unknown>> = []
  if (options.system !== undefined) {
    messages.push({ role: 'system', content: options.system })
  }
  const history = adapter.reuseMinecraftGuidance
    ? reuseMinecraftGuidance(options.messages).filter((m: Message) => !toolRegistryDelta(m))
    : options.messages
  messages.push(...(await serializeMessages(history, adapter.readImage, signal)))

  const tools = options.tools?.map((tool) => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    },
  }))

  const reasoningEffort =
    options.purpose === 'session-title'
      ? 'none'
      : wireEffort(options.reasoningEffort ?? adapter.defaultReasoningEffort)

  return {
    model: options.model,
    messages,
    stream: true,
    stream_options: { include_usage: true },
    reasoning_effort: reasoningEffort,
    ...samplingOverrides(adapter.sampling),
    ...(tools !== undefined && tools.length > 0 ? { tools } : {}),
    ...(options.temperature !== undefined
      ? { temperature: options.temperature }
      : {}),
    ...(options.maxTokens === undefined ? {} : { max_tokens: options.maxTokens }),
    ...(options.stop !== undefined ? { stop: options.stop } : {}),
  }
}

/** Extract the `data:` payload lines of one SSE event (joined with `\n`). */
function extractData(rawEvent: string): string | null {
  const dataLines: string[] = []
  for (const line of rawEvent.split('\n')) {
    if (line.startsWith('data:')) dataLines.push(line.slice(5).replace(/^ ?/, ''))
  }
  if (dataLines.length === 0) return null
  return dataLines.join('\n')
}

/**
 * Parse a vLLM SSE byte stream into `data` payloads. Yields `[DONE]` as the
 * final value and returns; throws `LlmError('STREAM_CLOSED')` when the stream
 * ends without it. Hand-rolled to avoid an `eventsource-parser` dependency.
 */
async function* parseSse(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let sawDone = false
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      buffer = buffer.replace(/\r\n/g, '\n')
      let separator: number
      while ((separator = buffer.indexOf('\n\n')) !== -1) {
        const raw = buffer.slice(0, separator)
        buffer = buffer.slice(separator + 2)
        const data = extractData(raw)
        if (data === null) continue
        if (data === '[DONE]') {
          sawDone = true
          // 必须 yield 出去：`translate` 靠收到 `[DONE]` 来做收尾
          //（block-end / usage / finish），直接 return 会让它误判为
          // 流中断并抛 STREAM_CLOSED。
          yield data
          return
        }
        yield data
      }
    }
    // 流已结束：flush decoder 并处理 buffer 残留。健壮兜底——
    // 某些上游在 `[DONE]` 后可能不补 `\n\n`，此时它仍留在 buffer 里。
    buffer += decoder.decode()
    buffer = buffer.replace(/\r\n/g, '\n')
    if (buffer.trim().length > 0) {
      const data = extractData(buffer)
      if (data === '[DONE]') {
        sawDone = true
        yield data
      } else if (data !== null) {
        yield data
      }
    }
  } finally {
    try {
      reader.releaseLock()
    } catch {
      /* already released */
    }
  }
  if (!sawDone) throw new LlmError('SSE stream ended without [DONE]', 'STREAM_CLOSED')
}

/** Map the wire `finish_reason` vocabulary to the harness `FinishReason`. */
function mapFinishReason(
  reason: string,
): Extract<StreamChunk, { type: 'finish' }>['reason'] {
  switch (reason) {
    case 'stop':
      return { kind: 'stop' }
    case 'tool_calls':
      return { kind: 'tool-calls' }
    case 'length':
      return { kind: 'max-tokens' }
    default:
      return {
        kind: 'error',
        failure: {
          message: 'Qwen local returned an unknown finish reason',
          code: 'UNKNOWN_FINISH_REASON',
        },
      }
  }
}

/** Map wire usage fields to disjoint harness counts. */
function mapUsage(usage: Record<string, unknown>): TokenUsage {
  const promptTokens = typeof usage.prompt_tokens === 'number' ? usage.prompt_tokens : 0
  const completionTokens =
    typeof usage.completion_tokens === 'number' ? usage.completion_tokens : 0
  const details = usage.prompt_tokens_details as Record<string, unknown> | undefined
  const cacheRead = typeof details?.cached_tokens === 'number' ? details.cached_tokens : undefined
  const completionDetails = usage.completion_tokens_details as
    | Record<string, unknown>
    | undefined
  const reasoning =
    typeof completionDetails?.reasoning_tokens === 'number'
      ? completionDetails.reasoning_tokens
      : undefined
  return {
    inputTokens: promptTokens - (cacheRead ?? 0),
    outputTokens: completionTokens,
    ...(cacheRead !== undefined ? { cacheReadTokens: cacheRead } : {}),
    ...(reasoning !== undefined ? { reasoningTokens: reasoning } : {}),
  }
}

interface OpenBlock {
  index: number
  kind: 'text' | 'reasoning' | 'tool-call'
  text: string
  callId?: string
  name?: string
}

function closeBlock(block: OpenBlock): ContentBlock {
  switch (block.kind) {
    case 'text':
      return { type: 'text', text: block.text }
    case 'reasoning':
      return { type: 'reasoning', text: block.text }
    case 'tool-call':
      return {
        type: 'tool-call',
        id: ToolCallId(block.callId ?? ''),
        name: block.name ?? '',
        arguments: block.text,
      }
  }
}

/** Consume SSE data payloads and yield StreamChunks (mirrors DeepSeek). */
async function* translate(payloads: AsyncIterable<string>): AsyncGenerator<StreamChunk> {
  let nextIndex = 0
  let textBlock: OpenBlock | undefined
  let reasoningBlock: OpenBlock | undefined
  const toolBlocks = new Map<number, OpenBlock>()
  const order: OpenBlock[] = []
  let pendingFinish: Extract<StreamChunk, { type: 'finish' }>['reason'] | undefined
  let pendingUsage: TokenUsage | undefined

  const open = (kind: OpenBlock['kind']): OpenBlock => {
    const block: OpenBlock = { index: nextIndex++, kind, text: '' }
    order.push(block)
    return block
  }

  for await (const payload of payloads) {
    if (payload === '[DONE]') {
      for (const block of order) {
        yield { type: 'block-end', index: block.index, block: closeBlock(block) }
      }
      if (pendingUsage) yield { type: 'usage', usage: pendingUsage }
      const reason = pendingFinish ?? { kind: 'stop' }
      yield {
        type: 'finish',
        reason:
          reason.kind === 'stop' && order.length === 0
            ? {
                kind: 'error',
                failure: {
                  message: 'model returned a completed response with no content',
                  code: EMPTY_RESPONSE_CODE,
                },
              }
            : reason,
      }
      return
    }

    let chunk: Record<string, unknown>
    try {
      chunk = JSON.parse(payload)
    } catch {
      throw new LlmError(
        'Qwen local returned a malformed SSE payload',
        'MALFORMED_RESPONSE',
      )
    }

    for (const choice of (chunk.choices ?? []) as Array<Record<string, unknown>>) {
      const delta = choice.delta as Record<string, unknown> | undefined
      const reasoning = delta?.reasoning_content
      if (typeof reasoning === 'string' && reasoning.length > 0) {
        if (!reasoningBlock) {
          reasoningBlock = open('reasoning')
          yield {
            type: 'block-start',
            index: reasoningBlock.index,
            blockType: 'reasoning',
          }
        }
        reasoningBlock.text += reasoning
        yield {
          type: 'reasoning-delta',
          index: reasoningBlock.index,
          text: reasoning,
        }
      }

      const content = delta?.content
      if (typeof content === 'string' && content.length > 0) {
        if (!textBlock) {
          textBlock = open('text')
          yield { type: 'block-start', index: textBlock.index, blockType: 'text' }
        }
        textBlock.text += content
        yield { type: 'text-delta', index: textBlock.index, text: content }
      }

      for (const call of (delta?.tool_calls ?? []) as Array<Record<string, unknown>>) {
        const callIndex = typeof call.index === 'number' ? call.index : 0
        let block = toolBlocks.get(callIndex)
        if (!block) {
          block = open('tool-call')
          toolBlocks.set(callIndex, block)
          yield { type: 'block-start', index: block.index, blockType: 'tool-call' }
        }
        if (typeof call.id === 'string') block.callId = call.id
        const fn = call.function as Record<string, unknown> | undefined
        if (typeof fn?.name === 'string') block.name = fn.name
        const fragment = typeof fn?.arguments === 'string' ? fn.arguments : ''
        block.text += fragment
        yield {
          type: 'tool-call-delta',
          index: block.index,
          id: ToolCallId(block.callId ?? ''),
          ...(block.name !== undefined ? { name: block.name } : {}),
          argumentsDelta: fragment,
        }
      }

      if (typeof choice.finish_reason === 'string') {
        pendingFinish = mapFinishReason(choice.finish_reason)
      }
    }

    if (chunk.usage) pendingUsage = mapUsage(chunk.usage as Record<string, unknown>)
  }
  throw new LlmError('SSE payload stream ended without [DONE]', 'STREAM_CLOSED')
}

/** Map an HTTP status + provider error body to a stable LlmError code. */
function httpErrorCode(status: number, error: Record<string, unknown> | undefined): string {
  if (status === 401 || status === 403) return 'AUTH'
  const detail = [error?.code, error?.type, error?.message].filter(value => typeof value === 'string').join(' ')
  if (isQuotaExceededError(detail)) return 'QUOTA'
  if (status === 429) return 'RATE_LIMIT'
  if (status === 400) {
    if (isContextWindowExceededError(detail)) return 'CONTEXT_WINDOW_EXCEEDED'
    return 'INVALID_REQUEST'
  }
  if (status >= 500) return 'SERVER'
  return `HTTP_${status}`
}

function endpoint(value: string): string {
  const url = URL.parse(value)
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      url.href.includes('?') || url.href.includes('#')) {
    throw new LlmError('Expected an HTTP(S) base URL without credentials, query or fragment', 'INVALID_REQUEST')
  }
  return url.href.replace(/\/+$/, '')
}

/** The thin transport adapter: fetch + SSE against a local vLLM endpoint. */
export class QwenLocalAdapter extends LlmAdapter {
  private readonly config: QwenLocalAdapterOptions

  constructor(config: QwenLocalAdapterOptions) {
    super()
    this.config = { ...config, baseURL: endpoint(config.baseURL) }
  }

  providerInfo(provider: string): LlmProviderInfo {
    return { id: provider, name: 'Qwen Local' }
  }

  listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return Promise.resolve(this.config.models.map((model) => modelInfo(provider, model)))
  }

  resolveModel(
    provider: string,
    model: string,
    _signal?: AbortSignal,
  ): Promise<LlmResolvedModelInfo> {
    const configured = this.config.models.find((entry) => entry.id === model)
    const contextWindow = configured?.contextWindow ?? this.config.defaultContextWindow
    return Promise.resolve({
      ...(configured === undefined
        ? {
            provider,
            id: model,
            name: model,
            inputModalities: ['text', 'image'] as const,
          }
        : modelInfo(provider, configured)),
      context: { contextWindow },
      defaultMaxTokens: configured?.maxTokens ?? this.config.defaultMaxTokens,
      reasoning: {
        efforts: REASONING_EFFORTS,
        defaultEffort: this.config.defaultReasoningEffort,
      },
    })
  }

  async *stream(options: GenerateOptions): AsyncGenerator<StreamChunk> {
    if (this.config.debug) {
      console.log(
        `[llm-qwen-local] STREAM msgs=${options.messages.length} tools=${options.tools?.length ?? 0}`,
      )
    }
    const body = await serializeRequest(options, this.config, options.signal)
    const payload = JSON.stringify(body)
    const headers: Record<string, string> = {
      ...(this.config.apiKey ? { authorization: `Bearer ${this.config.apiKey}` } : {}),
      'content-type': 'application/json',
      accept: 'text/event-stream',
      ...attributionHeaders(),
    }

    let response: Response
    // A refused local connection cannot have issued a prompt or tool call.
    // Do not retry HTTP errors, uncertain writes or an interrupted stream.
    const local = ['127.0.0.1', '[::1]'].includes(new URL(this.config.baseURL).hostname)
    for (let attempt = 0; ; attempt++) {
      try {
        response = await fetch(`${this.config.baseURL}/chat/completions`, {
          method: 'POST',
          redirect: 'error',
          headers,
          body: payload,
          signal: options.signal,
        })
        break
      } catch (error) {
        if (options.signal?.aborted) throw new LlmError('request aborted by caller', 'ABORTED')
        const cause = error instanceof Error ? error.cause : undefined
        if (attempt || !local || !cause || typeof cause !== 'object' ||
            !('code' in cause) || cause.code !== 'ECONNREFUSED') {
          throw new LlmError('Qwen local API request failed', 'TRANSPORT')
        }
        try {
          await delay(700, undefined, { signal: options.signal })
        } catch {
          throw new LlmError('request aborted by caller', 'ABORTED')
        }
      }
    }

    if (!response.ok) {
      const message = `Qwen local API error (HTTP ${response.status})`
      let providerError: Record<string, unknown> | undefined
      try {
        const parsed = (await response.json()) as { error?: Record<string, unknown> }
        providerError = parsed.error
      } catch {
        /* non-JSON error body */
      }
      throw new LlmError(message, httpErrorCode(response.status, providerError), {
        status: response.status,
      })
    }

    if (!response.body) {
      throw new LlmError('Qwen local API returned no response body', 'EMPTY_RESPONSE')
    }
    try {
      yield* translate(parseSse(response.body))
    } catch (error) {
      if (options.signal?.aborted) throw new LlmError('request aborted by caller', 'ABORTED')
      if (error instanceof LlmError) throw error
      throw new LlmError('Qwen local response stream interrupted', 'STREAM_CLOSED')
    }
  }
}

/** Register the adapter for the `qwen-local` provider route on `ctx.llm`. */
export function apply(ctx: Context, config: QwenLocalPluginConfig = {}): void {
  const baseURL = config.baseURL ?? DEFAULT_BASE_URL
  const apiKey = config.apiKey ?? DEFAULT_API_KEY
  const models = config.models ?? DEFAULT_MODELS
  const defaultContextWindow = config.defaultContextWindow ?? DEFAULT_CONTEXT_WINDOW
  const defaultMaxTokens = config.defaultMaxTokens ?? DEFAULT_MAX_TOKENS
  const debug = config.debug ?? false

  // Bind lazily via ctx.get(): the `ctx.attachments` property accessor requires
  // 'attachments' in the inject array (cordis throws "cannot get property ...
  // without inject" even for lazy access). dsh-llm-deepseek resolves it through
  // the explicit-lookup seam `ctx.get("attachments")` instead — mirror that.
  const readImage = (ref: ImageAttachmentRef, signal?: AbortSignal) => {
    const attachments = ctx.get('attachments') as
      | { readImage: (r: ImageAttachmentRef, s?: AbortSignal) => Promise<StoredImageAttachment> }
      | undefined
    if (!attachments) {
      throw new LlmError(
        'Qwen local image conversion requires the durable attachment service.',
        'UNSUPPORTED_CONTENT',
      )
    }
    return attachments.readImage(ref, signal)
  }

  const adapter = new QwenLocalAdapter({
    reuseMinecraftGuidance: config.reuseMinecraftGuidance === true,
    baseURL,
    apiKey,
    models,
    defaultContextWindow,
    defaultMaxTokens,
    defaultReasoningEffort: NONE_REASONING_EFFORT,
    ...(config.sampling ? { sampling: config.sampling } : {}),
    readImage,
    debug,
  })

  ctx.llm.registerAdapter([PROVIDER], adapter)
  ctx.logger.info(
    `llm-qwen-local: registered provider route "${PROVIDER}" (${models.length} models)`,
  )
}
