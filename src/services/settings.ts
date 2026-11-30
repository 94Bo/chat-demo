import { create } from 'zustand'
import type { TtsVoice } from './api/speech.js'
import type { ModelInfo } from './api/types.js'
import { normalizeLocation, type UserLocation } from './location.js'
import { isThinkingOff, EFFORT_NONE } from './thinking.js'
import { normalizeBaseUrl } from '../utils/url.js'

export type Locale = 'zh-CN' | 'en-US'

/** 主题偏好；默认跟随系统 */
export type ThemePreference = 'light' | 'dark' | 'system'

export const DEFAULT_SYSTEM_PROMPT = '该助手为DeepSeek，由深度求索公司创造。'
export const DEFAULT_MODEL = 'deepseek-flash'
export const DEFAULT_EFFORT = 'high'
/** 构建期默认 API 地址；导入自定义接入点后由接入点覆盖 */
export const DEFAULT_API_ORIGIN = __API_ORIGIN__

/** 接入点的兼容协议：deepseek 走 /anthropic/v1，OpenAI 类网关（one-api、LiteLLM 等）走 /v1 */
export type EndpointFlavor = 'openai' | 'deepseek'

/**
 * 自定义接入点：BASE URL + API Key（可留空）+ 导入时勾选的模型，全部只保存在本机。
 * 选中某个接入点后，请求改发到它的 BASE URL，并使用它自己的 API Key。
 */
export type CustomEndpoint = {
  id: string
  baseUrl: string
  apiKey: string
  /** 导入时探测到的兼容协议，决定 Messages / Files 走 /v1 还是 /anthropic/v1 */
  flavor: EndpointFlavor
  models: ModelInfo[]
}

/** 生成相关设置，控制每次请求的构造；API Key 不在其中。 */
export type GenerationSettings = {
  systemPrompt: string
  safetyLevel: 'low' | 'high'
  model: string
  /** 'off' 表示关闭思考；其余值来自 /models 的 effort.supported_levels */
  effort: string
  temperature: number
  topP: number
  /** 空串表示不发送 max_tokens */
  maxTokens: string
  search: boolean
}

/** 本机设置，存 localStorage。 */
type Settings = GenerationSettings & {
  apiKey: string | null
  locale: Locale
  themePreference: ThemePreference
  location: UserLocation | null
  ttsVoice: TtsVoice
  /** 兼容旧数据：由 effort 派生，不再直接发送 */
  thinking: boolean
  siderCollapsed: boolean
  /** 导入的自定义接入点 */
  customEndpoints: CustomEndpoint[]
  /** 当前使用的接入点 id；null 表示内置的 DeepSeek 官方 */
  activeEndpointId: string | null
  /** 按模型记录「使用图片理解」：第三方模型没有能力信息时由用户决定，图片按 base64 直传而不做识别 */
  visionModels: Record<string, boolean>
}

const KEYS = {
  apiKey: 'chat-demo:api-key',
  locale: 'chat-demo:locale',
  location: 'chat-demo:location',
  themePreference: 'chat-demo:theme-preference',
  ttsVoice: 'chat-demo:tts-voice',
  thinking: 'chat-demo:thinking',
  search: 'chat-demo:search',
  siderCollapsed: 'chat-demo:sider-collapsed',
  systemPrompt: 'chat-demo:system-prompt',
  safetyLevel: 'chat-demo:safety-level',
  model: 'chat-demo:model',
  effort: 'chat-demo:effort',
  temperature: 'chat-demo:temperature',
  topP: 'chat-demo:top-p',
  maxTokens: 'chat-demo:max-tokens',
  customEndpoints: 'chat-demo:custom-endpoints',
  activeEndpointId: 'chat-demo:active-endpoint',
  visionModels: 'chat-demo:vision-models',
} as const

const read = (key: string) => {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

const write = (key: string, value: string | null) => {
  try {
    if (value === null) {
      localStorage.removeItem(key)
    } else {
      localStorage.setItem(key, value)
    }
  } catch {
    // 存储不可用时只在内存中生效
  }
}

/** 位置选择模式跟随浏览器语言，与应用内选择的界面语言无关。 */
export const isChineseBrowser = (): boolean =>
  (typeof navigator === 'undefined' ? 'zh' : navigator.language).toLowerCase().startsWith('zh')

const initialLocale = (): Locale => {
  const saved = read(KEYS.locale)
  if (saved === 'zh-CN' || saved === 'en-US') {
    return saved
  }
  return isChineseBrowser() ? 'zh-CN' : 'en-US'
}

const initialLocation = (): UserLocation | null => {
  try {
    const location = normalizeLocation(JSON.parse(read(KEYS.location) ?? 'null'))
    if (!location) {
      return null
    }
    return isChineseBrowser()
      ? location.region === 'CN' && location.province
        ? location
        : null
      : { region: location.region }
  } catch {
    return null
  }
}

/** 未保存过时跟随系统 */
const initialThemePreference = (): ThemePreference => {
  const saved = read(KEYS.themePreference)
  return saved === 'light' || saved === 'dark' ? saved : 'system'
}

/** 未保存过时使用服务端默认音色 stella（海星） */
const initialTtsVoice = (): TtsVoice => (read(KEYS.ttsVoice) === 'tide' ? 'tide' : 'stella')

const initialNumber = (key: string, fallback: number, min: number, max: number): number => {
  const raw = read(key)
  // 空值（首次使用 / 隐私模式下 localStorage 不可用）必须回退到默认值。
  // 不能用 Number(null) 判定：它等于 0，会绕过 temperature 的 [0,2] 下限而误取 0。
  if (raw === null || raw.trim() === '') {
    return fallback
  }
  const value = Number(raw)
  return Number.isFinite(value) && value >= min && value <= max ? value : fallback
}

/** 旧版只有 thinking 布尔；迁移到 effort 时按 true → high、false → none。 */
const initialEffort = (): string => {
  const saved = read(KEYS.effort)
  if (saved) {
    // 旧版把「不开启」写成 off，统一成 none
    return saved === 'off' ? EFFORT_NONE : saved
  }
  const legacy = read(KEYS.thinking)
  if (legacy === 'true') {
    return 'high'
  }
  if (legacy === 'false') {
    return EFFORT_NONE
  }
  return DEFAULT_EFFORT
}

/** 「使用图片理解」按模型记录；数据损坏时按关闭处理 */
const initialVisionModels = (): Record<string, boolean> => {
  try {
    const saved: unknown = JSON.parse(read(KEYS.visionModels) ?? '{}')
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) {
      return {}
    }
    return Object.fromEntries(
      Object.entries(saved).filter((entry): entry is [string, boolean] => entry[1] === true)
    )
  } catch {
    return {}
  }
}

const isModelInfo = (value: unknown): value is ModelInfo => {
  const model = value as ModelInfo
  return typeof model?.id === 'string' && typeof model?.name === 'string'
}

/** 读取接入点；数据损坏的条目直接丢弃，不影响其他设置。 */
const initialEndpoints = (): CustomEndpoint[] => {
  try {
    const saved: unknown = JSON.parse(read(KEYS.customEndpoints) ?? '[]')
    if (!Array.isArray(saved)) {
      return []
    }
    return saved.flatMap((value): CustomEndpoint[] => {
      const endpoint = value as CustomEndpoint
      const baseUrl = normalizeBaseUrl(
        typeof endpoint?.baseUrl === 'string' ? endpoint.baseUrl : ''
      )
      if (typeof endpoint?.id !== 'string' || !baseUrl) {
        return []
      }
      return [
        {
          id: endpoint.id,
          baseUrl,
          apiKey: typeof endpoint.apiKey === 'string' ? endpoint.apiKey : '',
          flavor: endpoint.flavor === 'deepseek' ? 'deepseek' : 'openai',
          models: Array.isArray(endpoint.models) ? endpoint.models.filter(isModelInfo) : [],
        },
      ]
    })
  } catch {
    return []
  }
}

/** 当前接入点在列表里才生效，否则回落到官方 */
const resolveActiveId = (endpoints: CustomEndpoint[]): string | null => {
  const saved = read(KEYS.activeEndpointId)
  return saved && endpoints.some((endpoint) => endpoint.id === saved) ? saved : null
}

const initialCustomEndpoints = initialEndpoints()

export const useSettings = create<Settings>(() => ({
  apiKey: read(KEYS.apiKey),
  locale: initialLocale(),
  location: initialLocation(),
  themePreference: initialThemePreference(),
  ttsVoice: initialTtsVoice(),
  thinking: !isThinkingOff(initialEffort()),
  search: read(KEYS.search) === 'true',
  siderCollapsed: read(KEYS.siderCollapsed) === 'true',
  systemPrompt: read(KEYS.systemPrompt) ?? DEFAULT_SYSTEM_PROMPT,
  safetyLevel: read(KEYS.safetyLevel) === 'high' ? 'high' : 'low',
  model: read(KEYS.model) || DEFAULT_MODEL,
  effort: initialEffort(),
  temperature: initialNumber(KEYS.temperature, 1, 0, 2),
  topP: initialNumber(KEYS.topP, 1, 0.01, 1),
  maxTokens: read(KEYS.maxTokens) ?? '',
  customEndpoints: initialCustomEndpoints,
  activeEndpointId: resolveActiveId(initialCustomEndpoints),
  visionModels: initialVisionModels(),
}))

/** 当前生效的自定义接入点；null 表示使用内置的 DeepSeek 官方 */
export const activeEndpoint = (): CustomEndpoint | null => {
  const { customEndpoints, activeEndpointId } = useSettings.getState()
  return customEndpoints.find((endpoint) => endpoint.id === activeEndpointId) ?? null
}

/** 订阅当前接入点，接入点增删改或切换时组件会重新渲染 */
export const useActiveEndpoint = () =>
  useSettings(
    (state) =>
      state.customEndpoints.find((endpoint) => endpoint.id === state.activeEndpointId) ?? null
  )

/** 当前请求使用的 BASE URL：自定义接入点优先，否则构建期默认地址 */
export const activeBaseUrl = (): string => activeEndpoint()?.baseUrl ?? DEFAULT_API_ORIGIN

/** 当前生效的 API Key：自定义接入点用自己的 Key，官方接入点用数据管理里保存的 Key */
export const getActiveApiKey = (): string =>
  activeEndpoint()?.apiKey ?? useSettings.getState().apiKey ?? ''

/** 订阅当前生效的 API Key */
export const useActiveApiKey = () =>
  useSettings((state) => {
    const endpoint = state.customEndpoints.find((item) => item.id === state.activeEndpointId)
    return endpoint ? endpoint.apiKey : (state.apiKey ?? '')
  })

/**
 * 「使用图片理解」：第三方模型没有能力信息时由用户决定，开启后图片按 base64 直传，
 * 不再走 OCR。默认关闭，避免把图片发给纯文本模型。
 */
export const isVisionEnabled = (model: string): boolean =>
  useSettings.getState().visionModels[model] === true

export const useVisionEnabled = (model: string) =>
  useSettings((state) => state.visionModels[model] === true)

export const setVisionEnabled = (model: string, enabled: boolean) => {
  const current = useSettings.getState().visionModels
  // 只保留开启的模型，关闭时把它从记录里去掉
  const visionModels = enabled
    ? { ...current, [model]: true }
    : Object.fromEntries(Object.entries(current).filter(([id]) => id !== model))
  write(KEYS.visionModels, JSON.stringify(visionModels))
  useSettings.setState({ visionModels })
}

export const setLocale = (locale: Locale) => {
  write(KEYS.locale, locale)
  useSettings.setState({ locale })
}

export const setLocation = (value: UserLocation | null) => {
  const location = normalizeLocation(value)
  write(KEYS.location, location ? JSON.stringify(location) : null)
  useSettings.setState({ location })
}

export const setThemePreference = (themePreference: ThemePreference) => {
  write(KEYS.themePreference, themePreference)
  useSettings.setState({ themePreference })
}

export const setTtsVoice = (ttsVoice: TtsVoice) => {
  write(KEYS.ttsVoice, ttsVoice)
  useSettings.setState({ ttsVoice })
}

/** 落盘接入点列表；activeEndpointId 已不在列表中时回落到官方 */
const writeEndpoints = (
  customEndpoints: CustomEndpoint[],
  active = useSettings.getState().activeEndpointId
) => {
  const activeEndpointId = customEndpoints.some((endpoint) => endpoint.id === active)
    ? active
    : null
  write(KEYS.customEndpoints, JSON.stringify(customEndpoints))
  write(KEYS.activeEndpointId, activeEndpointId)
  useSettings.setState({ customEndpoints, activeEndpointId })
}

/** 保存 API Key：自定义接入点有自己的 Key，官方接入点写全局 Key */
export const setApiKey = (apiKey: string | null) => {
  const endpoint = activeEndpoint()
  if (endpoint) {
    writeEndpoints(
      useSettings
        .getState()
        .customEndpoints.map((item) =>
          item.id === endpoint.id ? { ...item, apiKey: apiKey ?? '' } : item
        )
    )
    return
  }
  write(KEYS.apiKey, apiKey)
  useSettings.setState({ apiKey })
}

/** 新增或覆盖一个接入点，并切换为当前接入点 */
export const saveEndpoint = (endpoint: CustomEndpoint) => {
  const { customEndpoints } = useSettings.getState()
  const exists = customEndpoints.some((item) => item.id === endpoint.id)
  writeEndpoints(
    exists
      ? customEndpoints.map((item) => (item.id === endpoint.id ? endpoint : item))
      : [...customEndpoints, endpoint],
    endpoint.id
  )
}

/** 删除接入点；删的是当前接入点时回落到官方 */
export const removeEndpoint = (id: string) =>
  writeEndpoints(useSettings.getState().customEndpoints.filter((item) => item.id !== id))

/** 切换当前接入点；null 表示回到官方 */
export const setActiveEndpoint = (id: string | null) =>
  writeEndpoints(useSettings.getState().customEndpoints, id)

/** 兼容旧调用点：深度思考开关映射到 effort 的两个端点。 */
export const setThinking = (thinking: boolean) =>
  setEffort(thinking ? 'high' : EFFORT_NONE)

export const setSearch = (search: boolean) => {
  write(KEYS.search, String(search))
  useSettings.setState({ search })
}

export const setSiderCollapsed = (siderCollapsed: boolean) => {
  write(KEYS.siderCollapsed, String(siderCollapsed))
  useSettings.setState({ siderCollapsed })
}

export const setSystemPrompt = (systemPrompt: string) => {
  const value = systemPrompt || DEFAULT_SYSTEM_PROMPT
  write(KEYS.systemPrompt, value)
  useSettings.setState({ systemPrompt: value })
}

export const setSafetyLevel = (safetyLevel: 'low' | 'high') => {
  write(KEYS.safetyLevel, safetyLevel)
  useSettings.setState({ safetyLevel })
}

export const setModel = (model: string) => {
  write(KEYS.model, model || DEFAULT_MODEL)
  useSettings.setState({ model: model || DEFAULT_MODEL })
}

export const setEffort = (effort: string) => {
  const value = effort || EFFORT_NONE
  write(KEYS.effort, value)
  write(KEYS.thinking, String(!isThinkingOff(value)))
  useSettings.setState({ effort: value, thinking: !isThinkingOff(value) })
}

export const setTemperature = (temperature: number) => {
  const value = Math.min(2, Math.max(0, temperature))
  write(KEYS.temperature, String(value))
  useSettings.setState({ temperature: value })
}

export const setTopP = (topP: number) => {
  const value = Math.min(1, Math.max(0.01, topP))
  write(KEYS.topP, String(value))
  useSettings.setState({ topP: value })
}

export const setMaxTokens = (maxTokens: string) => {
  const value = maxTokens.trim()
  write(KEYS.maxTokens, value)
  useSettings.setState({ maxTokens: value })
}

export const getGenerationSettings = (): GenerationSettings => {
  const {
    systemPrompt,
    safetyLevel,
    model,
    effort,
    temperature,
    topP,
    maxTokens,
    search,
  } = useSettings.getState()
  return { systemPrompt, safetyLevel, model, effort, temperature, topP, maxTokens, search }
}
