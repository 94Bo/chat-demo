import type { TranslationKey } from '../i18n/index.js'
import type { ModelInfo } from './api/types.js'

/**
 * 思考强度：接口没返回模型能力时不做假设，把各家的兼容挡位都列出来，
 * 另加 default（不设置，由上游决定）、none（关闭思考）与自定义输入。
 * minimal / medium / xhigh 是常见兼容别名；上游不认的其他值（如 ultra）用自定义输入。
 */
export const EFFORT_LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max']

/** 不设置思考参数，交给上游决定 */
export const EFFORT_DEFAULT = 'default'
/** 显式关闭思考 */
export const EFFORT_NONE = 'none'

/** 固定挡位（含两个特殊取值），用于判断是否为预置值 */
const KNOWN_EFFORTS = new Set<string>([EFFORT_DEFAULT, EFFORT_NONE, ...EFFORT_LEVELS])

/** 模型可选的思考强度；模型声明了能力就按声明，否则用通用挡位。自定义值不在这里 */
export const effortOptionsFor = (model: string, models: ModelInfo[]): string[] => {
  const found = models.find((item) => item.id === model)
  const levels = found?.effortLevels.length ? found.effortLevels : EFFORT_LEVELS
  return [
    EFFORT_DEFAULT,
    EFFORT_NONE,
    ...levels.filter((level) => level !== EFFORT_DEFAULT && level !== EFFORT_NONE),
  ]
}

/** 模型的默认思考强度：没声明能力时是 default（不设置），声明了就用它自己的默认值 */
export const defaultEffortFor = (model: string, models: ModelInfo[]): string => {
  const found = models.find((item) => item.id === model)
  return found?.effortLevels.length ? found.defaultEffort : EFFORT_DEFAULT
}

/** 关闭思考；旧数据里用的是 off */
export const isThinkingOff = (effort: string) => effort === EFFORT_NONE || effort === 'off'

/** 不设置思考参数 */
export const isEffortDefault = (effort: string) => effort === EFFORT_DEFAULT

/** 按挡位显式开启思考 */
export const isEffortLevel = (effort: string) => !isThinkingOff(effort) && !isEffortDefault(effort)

/** 是否为预置挡位；自定义输入的值返回 false，切换模型时保留 */
export const isKnownEffort = (effort: string) => KNOWN_EFFORTS.has(effort)

/** 预置挡位的文案 key；自定义值返回 null，由调用方直接显示原值 */
const LABEL_KEYS: Record<string, TranslationKey> = {
  default: 'settingsEffortDefault',
  none: 'settingsEffortNone',
  off: 'settingsEffortNone',
  minimal: 'settingsEffortMinimal',
  low: 'settingsEffortLow',
  medium: 'settingsEffortMedium',
  high: 'settingsEffortHigh',
  xhigh: 'settingsEffortXhigh',
  max: 'settingsEffortMax',
}

export const effortLabelKey = (effort: string): TranslationKey | null => LABEL_KEYS[effort] ?? null
