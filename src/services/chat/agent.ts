import { translate } from '../../i18n/index.js'
import { ApiError, streamMessage } from '../api/client.js'
import { fetchWebPage, searchWeb, type SearchHit, type WebPage } from '../api/tools.js'
import type {
  MessageParam,
  MessageStreamEvent,
  StandardRequest,
  StopReason,
  ToolParam,
  ToolResultBlockParam,
  ToolUseBlock,
} from '../api/types.js'

/**
 * 第三方模型的标准 agent 流程：请求里自己声明工具，模型用 tool_use 块表达调用，
 * 客户端本地执行（DeepSeek 工具 API）后以 tool_result 回传，直到模型不再调用。
 * 不使用 DeepSeek 的服务端工具与 latest_reminder 等扩展角色。
 */

/** 工具结果注入上下文的长度上限，避免一次抓取塞满窗口 */
const MAX_RESULT_CHARS = 12000
/** 单条回复最多执行几轮工具；到上限后不再声明工具，强制模型用已有结果收尾 */
const MAX_TOOL_ROUNDS = 6

const SEARCH_TOOL: ToolParam = {
  name: 'web_search',
  description:
    'Search the web and return matching pages with title, URL, summary and publish date. Use it for news, up-to-date facts, or anything you are not sure about.',
  input_schema: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        description:
          'Search query, 1-128 characters. Supports operators such as site:, lang:, after:, before:, quoted phrases and -exclusion.',
      },
    },
    required: ['query'],
  },
}

const FETCH_TOOL: ToolParam = {
  name: 'fetch_url',
  description:
    'Fetch one page on the DeepSeek server side and return its Markdown content. ' +
    'It handles most public HTML pages, but it cannot return raw non-HTML files (CSS/JS/JSON) and answers HTTP 404 when a page has no extractable article text. ' +
    'Every call is billed, so never repeat the same URL with it.',
  input_schema: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'Absolute http(s) URL of the page to read.' },
    },
    required: ['url'],
  },
}

/**
 * 联网工具只在开启「智能搜索」时下发：关闭后第三方模型拿不到任何工具，
 * 也就不会自己搜索或抓取网页，只能用已有知识回答。
 */
export const agentTools = (search: boolean): ToolParam[] => (search ? [SEARCH_TOOL, FETCH_TOOL] : [])

/** 一轮响应的结果：本轮正文、需要本地执行的工具调用与结束原因 */
type Turn = { text: string; calls: ToolUseBlock[]; stopReason?: StopReason }

const parseJson = (raw: string): unknown => {
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

/**
 * 消费一轮流：事件先交给 onEvent 更新界面，同时收集本轮正文与工具调用。
 * 工具参数由 input_json_delta 增量拼成；块开始就带完整 input 的服务端直接用它。
 * 有的网关在 message_delta 之后直接断开、不发 message_stop：本轮已收到结束原因时按正常结束处理，
 * 否则会被当成断流，让整条回复在工具往返中途无声终止。
 */
export const readTurn = async (
  events: AsyncIterable<MessageStreamEvent>,
  onEvent: (event: MessageStreamEvent) => void
): Promise<Turn> => {
  const pending = new Map<number, { id: string; name: string; json: string; input: unknown }>()
  let text = ''
  let stopReason: StopReason | undefined
  let sawDelta = false
  try {
    for await (const event of events) {
      if (event.type === 'content_block_start' && event.content_block.type === 'tool_use') {
        const block = event.content_block
        pending.set(event.index, { id: block.id, name: block.name, json: '', input: block.input })
      } else if (event.type === 'content_block_delta') {
        if (event.delta.type === 'text_delta') {
          text += event.delta.text
        } else if (event.delta.type === 'input_json_delta') {
          const call = pending.get(event.index)
          if (call) {
            call.json += event.delta.partial_json
          }
        }
      } else if (event.type === 'message_delta') {
        stopReason = event.delta.stop_reason
        sawDelta = true
      }
      onEvent(event)
    }
  } catch (error) {
    if (!(error instanceof ApiError && error.kind === 'interrupted' && sawDelta)) {
      throw error
    }
  }
  return {
    text,
    stopReason,
    calls: [...pending.values()].map(({ id, name, json, input }) => ({
      type: 'tool_use',
      id,
      name,
      input: json ? (parseJson(json) ?? input) : input,
    })),
  }
}

/** 搜索结果转成给模型阅读的文本 */
const formatHits = (hits: SearchHit[]): string =>
  hits.length === 0
    ? translate('agentSearchEmpty')
    : hits
        .map((hit, index) =>
          [
            `${index + 1}. ${hit.title}`,
            `URL: ${hit.url}`,
            hit.siteName ? `Site: ${hit.siteName}` : '',
            hit.date ? `Published: ${hit.date}` : '',
            hit.summary ? `Summary: ${hit.summary}` : '',
          ]
            .filter(Boolean)
            .join('\n')
        )
        .join('\n\n')
        .slice(0, MAX_RESULT_CHARS)

/** 抓取结果转成给模型阅读的文本：标题 + 正文 */
const formatPage = ({ title, content }: WebPage): string =>
  [title ? `Title: ${title}` : '', content].filter(Boolean).join('\n\n')

/** 工具参数里的地址：缺失或只有空白时给出可读提示，不发无谓请求 */
const readUrl = (value: unknown): string => {
  const url = typeof value === 'string' ? value.trim() : ''
  if (!url) {
    throw new ApiError('protocol', { key: 'agentFetchBadUrl' })
  }
  return url
}

/**
 * 执行一个工具调用。失败也作为 tool_result 回传（is_error），让模型自己决定改查别的还是如实说明，
 * 只有中止请求时继续抛出。
 */
const runTool = async (call: ToolUseBlock, signal: AbortSignal): Promise<ToolResultBlockParam> => {
  const input = (call.input ?? {}) as { query?: unknown; url?: unknown }
  const ok = (content: string): ToolResultBlockParam => ({
    type: 'tool_result',
    tool_use_id: call.id,
    content: content.slice(0, MAX_RESULT_CHARS),
  })
  const fail = (content: string): ToolResultBlockParam => ({
    type: 'tool_result',
    tool_use_id: call.id,
    content,
    is_error: true,
  })
  try {
    if (call.name === SEARCH_TOOL.name) {
      const query = typeof input.query === 'string' ? input.query.trim() : ''
      return ok(formatHits(await searchWeb(query, signal)))
    }
    if (call.name === FETCH_TOOL.name) {
      return ok(formatPage(await fetchWebPage(readUrl(input.url), signal)))
    }
    return fail(translate('agentToolUnknown', { name: call.name }))
  } catch (error) {
    if (signal.aborted || !(error instanceof Error)) {
      throw error
    }
    return fail(translate('agentToolError', { message: error.message }))
  }
}

export type AgentRun = {
  apiKey: string
  /** 除 messages、tools 之外的请求字段 */
  body: Omit<StandardRequest, 'messages' | 'tools'>
  messages: MessageParam[]
  tools: ToolParam[]
  signal: AbortSignal
  onEvent: (event: MessageStreamEvent) => void
}

/**
 * 标准 agent 循环：发请求 → 有工具调用就本地执行 → 把调用块与结果追加进对话后再发一次，
 * 直到模型不再调用工具。轮数用尽时不再声明工具再请求一次，让模型用已有结果给出结论，
 * 避免任务在半途无声结束。正文照常流式交给 onEvent。
 * 不支持工具调用的对话模型会拒绝 tools 字段（400），此时去掉工具按普通对话重发一次。
 */
export const runAgent = async ({ apiKey, body, messages, tools, signal, onEvent }: AgentRun) => {
  let declared: ToolParam[] | undefined = tools.length > 0 ? tools : undefined
  const send = () =>
    readTurn(
      streamMessage(
        apiKey,
        { ...body, messages: [...messages], ...(declared ? { tools: declared } : {}) },
        signal
      ),
      onEvent
    )
  let turn: Turn
  try {
    turn = await send()
  } catch (error) {
    if (!declared || !(error instanceof ApiError) || error.status !== 400) {
      throw error
    }
    // eslint-disable-next-line no-console
    console.warn('[agent] 该模型拒绝工具声明，改为普通对话重试', error.message)
    declared = undefined
    turn = await send()
  }
  /** 网关声称使用了工具却没有给出调用块时，只补一次不带工具的收尾请求 */
  let recovered = false
  for (let round = 0; ; round += 1) {
    if (!declared) {
      return
    }
    if (turn.calls.length === 0) {
      if (turn.stopReason !== 'tool_use' || recovered) {
        return
      }
      recovered = true
      declared = undefined
      turn = await send()
      continue
    }
    const results = await Promise.all(turn.calls.map((call) => runTool(call, signal)))
    messages.push(
      {
        role: 'assistant',
        content: [
          ...(turn.text ? [{ type: 'text' as const, text: turn.text }] : []),
          ...turn.calls,
        ],
      },
      { role: 'user', content: results }
    )
    // 工具轮数用尽：最后一次不声明工具，模型只能用已有结果作答
    if (round + 1 >= MAX_TOOL_ROUNDS) {
      declared = undefined
    }
    turn = await send()
  }
}
