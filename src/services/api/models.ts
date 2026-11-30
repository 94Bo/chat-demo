import { activeBaseUrl, activeEndpoint, type EndpointFlavor } from '../settings.js'
import { request } from './client.js'
import type { ModelInfo } from './types.js'

export type { ModelInfo } from './types.js'

type RawModel = {
  id?: unknown
  name?: unknown
  context_window?: unknown
  max_output_tokens?: unknown
  input_modalities?: unknown
  effort?: { supported_levels?: unknown; default_level?: unknown }
  api_capabilities?: { anthropic_messages?: { system_prompt_update?: unknown } }
}

const CACHE_KEY = 'chat-demo:models-cache'
const CACHE_TTL = 24 * 60 * 60 * 1000

/** 网络不可用时的兜底列表；数值取自 2026-11-18 实拉结果。 */
export const FALLBACK_MODELS: ModelInfo[] = [
  {
    id: 'deepseek-flash',
    name: 'DeepSeek-V4.1-Flash',
    contextWindow: 1048576,
    maxOutputTokens: 393216,
    inputModalities: ['text', 'image'],
    effortLevels: ['low', 'high', 'max'],
    defaultEffort: 'high',
    systemPromptUpdate: 'in-history',
  },
  {
    id: 'deepseek-v4-pro',
    name: 'DeepSeek-V4-Pro',
    contextWindow: 1048576,
    maxOutputTokens: 393216,
    inputModalities: ['text'],
    effortLevels: ['low', 'high', 'max'],
    defaultEffort: 'high',
    systemPromptUpdate: 'leading-only',
  },
]

type Cache = { at: number; models: ModelInfo[] }

const readCache = (): Cache | null => {
  try {
    const raw = localStorage.getItem(CACHE_KEY)
    if (!raw) {
      return null
    }
    const cache = JSON.parse(raw) as Cache
    if (!Array.isArray(cache.models) || !Number.isFinite(cache.at)) {
      return null
    }
    return cache
  } catch {
    return null
  }
}

const writeCache = (models: ModelInfo[]) => {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), models }))
  } catch {
    // 存储不可用时只在内存中生效
  }
}

/** 接入点可以不带 API Key（本地 one-api 之类的网关），留空时不发送鉴权头 */
const authHeaders = (apiKey: string): Record<string, string> =>
  apiKey ? { Authorization: `Bearer ${apiKey}` } : {}

/**
 * 模型列表的候选地址：按接入点协议优先，另一个兜底。
 * DeepSeek 官方两种都支持，OpenAI 类网关一般只有 /v1/models。
 */
const modelsUrls = (baseUrl = activeBaseUrl(), flavor = activeEndpoint()?.flavor): string[] =>
  flavor === 'openai'
    ? [`${baseUrl}/v1/models`, `${baseUrl}/models`]
    : [`${baseUrl}/models`, `${baseUrl}/v1/models`]

const parseModels = (value: unknown): ModelInfo[] => {
  const body = value as { data?: unknown }
  if (!Array.isArray(body?.data)) {
    throw new Error('Invalid models response')
  }
  return body.data.flatMap((raw): ModelInfo[] => {
    const item = raw as RawModel
    // OpenAI 兼容网关只返回 id，没有 name，展示时回落到 id。
    if (typeof item?.id !== 'string' || !item.id) {
      return []
    }
    const levels = Array.isArray(item.effort?.supported_levels)
      ? item.effort.supported_levels.filter((level): level is string => typeof level === 'string')
      : []
    return [
      {
        id: item.id,
        name: typeof item.name === 'string' && item.name.trim() ? item.name : item.id,
        contextWindow: Number(item.context_window) || 0,
        maxOutputTokens: Number(item.max_output_tokens) || 0,
        inputModalities: Array.isArray(item.input_modalities)
          ? item.input_modalities.filter((modality): modality is string => typeof modality === 'string')
          : [],
        effortLevels: levels,
        defaultEffort:
          typeof item.effort?.default_level === 'string' ? item.effort.default_level : 'high',
        systemPromptUpdate:
          typeof item.api_capabilities?.anthropic_messages?.system_prompt_update === 'string'
            ? item.api_capabilities.anthropic_messages.system_prompt_update
            : '',
      },
    ]
  })
}

/** 同步读取本地缓存；没有缓存时用内置兜底。 */
export const getCachedModels = (): ModelInfo[] => {
  const cached = readCache()
  return cached && cached.models.length > 0 ? cached.models : FALLBACK_MODELS
}

/**
 * 拉取模型列表。优先用缓存立即返回，同时后台刷新；强制刷新时等待网络结果。
 * 失败时回退到缓存 / 内置列表，不阻断聊天。`failed` 仅表示「网络拉取失败已回退缓存」，
 * 新鲜缓存命中不算失败。
 */
export const fetchModels = async (
  apiKey: string,
  options: { force?: boolean; signal?: AbortSignal } = {}
): Promise<{ models: ModelInfo[]; fromCache: boolean; failed: boolean }> => {
  const cached = readCache()
  const fresh =
    cached && cached.models.length > 0 && Date.now() - cached.at < CACHE_TTL ? cached.models : null
  if (fresh && !options.force) {
    return { models: fresh, fromCache: true, failed: false }
  }
  for (const url of modelsUrls()) {
    try {
      const response = await fetch(url, { headers: authHeaders(apiKey), signal: options.signal })
      if (!response.ok) {
        // 该地址没有这个路径，换下一个候选
        continue
      }
      const models = parseModels(await response.json())
      if (models.length > 0) {
        writeCache(models)
        return { models, fromCache: false, failed: false }
      }
    } catch {
      // 断网或跨域被拦截，换路径也不会成功，直接回退
      break
    }
  }
  const fallback = cached && cached.models.length > 0 ? cached.models : FALLBACK_MODELS
  return { models: fallback, fromCache: true, failed: true }
}

/** 用 GET models 校验 API Key（不产生费用），按接入点协议尝试候选路径。 */
export const verifyApiKey = async (apiKey: string, signal?: AbortSignal): Promise<void> => {
  let failure: unknown = null
  for (const url of modelsUrls()) {
    try {
      await request(url, { method: 'GET', headers: authHeaders(apiKey), signal })
      return
    } catch (error) {
      failure = error
      if (signal?.aborted) {
        throw error
      }
    }
  }
  throw failure ?? new Error('Models endpoint not found')
}

/** 探测结果：兼容协议，以及该地址是否提供 Messages 接口（没有的话对话无法使用） */
export type EndpointProbe = { flavor: EndpointFlavor; messages: boolean; models: ModelInfo[] }

/**
 * 判断地址是否提供某个 Messages 路径：404 表示没有，其余状态（400 / 401 / 422 / 503 等）
 * 说明接口存在。网络或跨域失败一律算「未知」，交给后续拉模型给出具体报错。
 */
const hasMessagesPath = async (url: string, apiKey: string, signal?: AbortSignal) => {
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders(apiKey) },
      body: '{}',
      signal,
    })
    return response.status !== 404
  } catch {
    return false
  }
}

/**
 * 导入自定义接入点时的探测：先看 DeepSeek 兼容的 /anthropic/v1/messages，
 * 再看 OpenAI 类网关的 /v1/messages，然后用探测到的协议拉模型列表（允许空 Key）。
 * 模型列表全部失败时抛出最后一次的错误。
 */
export const probeEndpoint = async (
  baseUrl: string,
  apiKey: string,
  signal?: AbortSignal
): Promise<EndpointProbe> => {
  const anthropic = await hasMessagesPath(`${baseUrl}/anthropic/v1/messages`, apiKey, signal)
  const openai = anthropic ? false : await hasMessagesPath(`${baseUrl}/v1/messages`, apiKey, signal)
  const flavor: EndpointFlavor = anthropic ? 'deepseek' : 'openai'
  const messages = anthropic || openai
  let failure: unknown = null
  for (const url of modelsUrls(baseUrl, flavor)) {
    try {
      const response = await request(url, { method: 'GET', headers: authHeaders(apiKey), signal })
      return { flavor, messages, models: parseModels(await response.json()) }
    } catch (error) {
      failure = error
      if (signal?.aborted) {
        throw error
      }
    }
  }
  throw failure ?? new Error('Models endpoint not found')
}

/** 当前模型支持哪些思考挡位与默认值见 services/thinking.ts（与能力声明解耦） */
