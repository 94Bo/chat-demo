import { DEFAULT_API_ORIGIN, useSettings } from '../settings.js'
import { ApiError, request } from './client.js'

/**
 * DeepSeek 工具 API（https://api-docs.deepseek.com/zh-cn/guides/search/）：
 * Search 按 query 搜索网页并返回结构化结果，Fetch 把单个网页抓成 Markdown 正文。
 * 第三方接入点下由客户端本地调用（见 chat/agent.ts），不使用云端自动调用的服务端工具，
 * 因此固定使用官方地址与官方 API Key：接入点自己的 Key 不适用于官方工具服务。
 */
const TOOLS_URL = `${DEFAULT_API_ORIGIN}/v1/tools`
/** 单次搜索返回的条数 */
const SEARCH_COUNT = 5

/** 工具 API 用 Bearer 鉴权；没有官方 Key 时给出可直接理解的提示 */
const toolHeaders = (): Record<string, string> => {
  const apiKey = useSettings.getState().apiKey ?? ''
  if (!apiKey) {
    throw new ApiError('http', { key: 'agentSearchNeedsKey' })
  }
  return { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' }
}

const text = (value: unknown) => (typeof value === 'string' ? value : '')
const nullableText = (value: unknown) => (typeof value === 'string' && value ? value : null)

export type SearchHit = {
  title: string
  url: string
  /** 长摘要（约 600~800 字符），用于给模型阅读 */
  summary: string
  /** 发布时间，RFC 3339 UTC；未知为 null */
  date: string | null
  siteName: string | null
}

/** 只保留有链接的结果；字段缺失时回落为可用的空值 */
const readHits = (body: unknown): SearchHit[] => {
  const results = (body as { results?: unknown } | null)?.results
  if (!Array.isArray(results)) {
    throw new ApiError('protocol', { key: 'agentToolBadResponse' })
  }
  return results.flatMap((item): SearchHit[] => {
    const hit = (item ?? {}) as Record<string, unknown>
    const url = text(hit.url)
    return url
      ? [
          {
            title: text(hit.title) || url,
            url,
            summary: text(hit.summary) || text(hit.snippet),
            date: nullableText(hit.date),
            siteName: nullableText(hit.site_name),
          },
        ]
      : []
  })
}

/** POST /v1/tools/search；query 支持 site:、after: 等搜索语法 */
export const searchWeb = async (query: string, signal: AbortSignal): Promise<SearchHit[]> => {
  const response = await request(`${TOOLS_URL}/search`, {
    method: 'POST',
    headers: toolHeaders(),
    body: JSON.stringify({ query, count: SEARCH_COUNT }),
    signal,
  })
  return readHits(await response.json())
}

export type WebPage = {
  title: string
  /** Markdown 正文 */
  content: string
}

/** POST /v1/tools/fetch；目标站点不可用或被拦截时返回非 2xx，由 request 抛出 ApiError */
export const fetchWebPage = async (url: string, signal: AbortSignal): Promise<WebPage> => {
  let response: Response
  try {
    response = await request(`${TOOLS_URL}/fetch`, {
      method: 'POST',
      headers: toolHeaders(),
      body: JSON.stringify({ url }),
      signal,
    })
  } catch (error) {
    // 文档规定 404 表示「没有取到可提取的网页正文」：非 HTML 文件、被站点策略拦截、
    // 目标站点报错或页面没有正文。原样抛出只有一句 failed to fetch URL，模型无法据此换策略。
    if (error instanceof ApiError && error.status === 404) {
      throw new ApiError('http', { key: 'agentFetchNoContent' }, 404)
    }
    throw error
  }
  let body: { title?: unknown; content?: unknown } | null
  try {
    body = (await response.json()) as { title?: unknown; content?: unknown } | null
  } catch {
    throw new ApiError('protocol', { key: 'agentToolBadResponse' })
  }
  if (typeof body?.content !== 'string' || !body.content) {
    throw new ApiError('protocol', { key: 'agentToolBadResponse' })
  }
  return { title: text(body.title), content: body.content }
}
