import type {
  AssistantBlockParam,
  FileBlockParam,
  InlineImage,
  MessageParam,
  MessageStreamEvent,
  OutputBlockStart,
  TextBlockParam,
} from '../api/types.js'
import type {
  AssistantMessage,
  FileAttachment,
  Message,
  ReplyBlock,
  ReplyStatus,
  UserMessage,
} from './types.js'

/**
 * 文件按 Files API 的 file_id（附件的 serverId）引用：图片用 image 块，其余用 document 块。
 * 发送前 streamReply 会先补齐 serverId；仍为 null 的是本地没有原件的附件，不进入请求。
 */
const toFileBlocks = (files: FileAttachment[]): FileBlockParam[] =>
  files.flatMap(({ serverId, isImage }) =>
    serverId
      ? [
          {
            type: isImage ? 'image' : 'document',
            source: { type: 'file', file_id: serverId },
          },
        ]
      : []
  )

const toReplyBlock = (block: OutputBlockStart, now: number): ReplyBlock | null => {
  switch (block.type) {
    case 'text':
      return { type: 'text', text: block.text, citations: block.citations ?? [] }
    case 'thinking':
      return {
        type: 'thinking',
        thinking: block.thinking,
        signature: block.signature,
        startedAt: now,
      }
    case 'server_tool_use':
    case 'web_search_tool_result':
    case 'web_fetch_tool_result':
      return block
    default:
      return null
  }
}

const updateBlock = (
  reply: AssistantMessage,
  index: number,
  update: (block: ReplyBlock) => ReplyBlock
): AssistantMessage => {
  const block = reply.blocks[index]
  if (!block) {
    return reply
  }
  const blocks = [...reply.blocks]
  blocks[index] = update(block)
  return { ...reply, blocks }
}

/**
 * 把一个流式事件合并进回复：只追加可识别的内容块，用本次请求的临时索引映射处理增量。
 * 跳过的块不占位；续写直接追加到已有内容之后，message_delta 更新结束原因与累计用量。
 */
export const applyEvent = (
  reply: AssistantMessage,
  event: MessageStreamEvent,
  now: number,
  blockIndexes: Map<number, number>
): AssistantMessage => {
  const next: AssistantMessage =
    reply.status === 'streaming' ? reply : { ...reply, status: 'streaming' }
  switch (event.type) {
    case 'message_start':
      return { ...next, usage: event.message.usage ?? next.usage }
    case 'content_block_start': {
      blockIndexes.delete(event.index)
      const block = toReplyBlock(event.content_block, now)
      if (!block) {
        // 客户端工具内容不保存；未完成的工具往返也不能作为续写前缀。
        return event.content_block.type === 'tool_use' ? { ...next, prefix: false } : next
      }
      blockIndexes.set(event.index, next.blocks.length)
      return { ...next, blocks: [...next.blocks, block] }
    }
    case 'content_block_delta': {
      const index = blockIndexes.get(event.index)
      if (index === undefined) {
        return next
      }
      const { delta } = event
      return updateBlock(next, index, (block) => {
        if (block.type === 'text' && delta.type === 'text_delta') {
          return { ...block, text: block.text + delta.text }
        }
        if (block.type === 'thinking' && delta.type === 'thinking_delta') {
          return { ...block, thinking: block.thinking + delta.thinking }
        }
        if (block.type === 'thinking' && delta.type === 'signature_delta') {
          return { ...block, signature: (block.signature ?? '') + delta.signature }
        }
        if (block.type === 'text' && delta.type === 'citations_delta') {
          return { ...block, citations: [...(block.citations ?? []), delta.citation] }
        }
        return block
      })
    }
    case 'content_block_stop': {
      const index = blockIndexes.get(event.index)
      if (index === undefined) {
        return next
      }
      blockIndexes.delete(event.index)
      return updateBlock(next, index, (block) =>
        block.type === 'thinking' && block.startedAt !== undefined && block.endedAt === undefined
          ? { ...block, endedAt: now }
          : block
      )
    }
    case 'message_delta':
      return {
        ...next,
        stopReason: event.delta.stop_reason,
        stopDetails: event.delta.stop_details,
        usage: event.usage ?? next.usage,
      }
    default:
      return next
  }
}

/**
 * 回复结束：未结束的思考块以当前时间收尾。
 * 安全拒绝时已下发的思考与正文保留在本地，供用户查看、编辑后继续生成；
 * 是否进入后续请求上下文由 isUsableReply 单独决定。
 */
export const settleReply = (
  reply: AssistantMessage,
  status: Extract<ReplyStatus, 'done' | 'stopped' | 'error'>,
  now: number,
  error?: AssistantMessage['error']
): AssistantMessage => ({
  ...reply,
  status,
  error,
  blocks: reply.blocks.map((block) =>
    block.type === 'thinking' && block.startedAt !== undefined && block.endedAt === undefined
      ? { ...block, endedAt: now }
      : block
  ),
})

/** 回复里所有文本块拼起来，用于复制与判断是否有回答 */
export const getReplyText = (reply: AssistantMessage) =>
  reply.blocks.map((block) => (block.type === 'text' ? block.text : '')).join('')

/**
 * 只有正常达到输出上限、被停止或用户编辑过的回复可续写，报错回复不能续写。
 * 末条限制由调用方判断；未编辑的拒绝和客户端工具调用不能续写。
 * 本轮含服务端工具调用或结果（含 READ_LINK 和孤立结果块）的回复不能续写。
 * 服务端模板提示不能作为续写前缀。
 */
export const canContinueReply = (reply: AssistantMessage): boolean => {
  if (
    !reply.prefix ||
    (reply.stopReason === 'refusal' && !reply.edited) ||
    reply.stopReason === 'tool_use' ||
    reply.blocks.some(
      (block) =>
        block.type === 'server_tool_use' ||
        block.type === 'web_search_tool_result' ||
        block.type === 'web_fetch_tool_result' ||
        (block.type === 'text' && block.isTemplate)
    )
  ) {
    return false
  }
  return (
    reply.status === 'stopped' ||
    (reply.status === 'done' && (reply.edited || reply.stopReason === 'max_tokens'))
  )
}

/**
 * 已结束或停止且有回答文本的回复才放进上下文。
 * 被安全拒绝且未经编辑的轮次不回传；用户编辑后清除 refusal 标记的轮次按普通回复参与上下文。
 * 服务端模板提示不进入上下文。
 */
const isUsableReply = (message: Message): message is AssistantMessage =>
  message.role === 'assistant' &&
  (message.status === 'done' || message.status === 'stopped') &&
  !(message.stopReason === 'refusal' && !message.edited) &&
  !message.blocks.some((block) => block.type === 'text' && block.isTemplate) &&
  getReplyText(message) !== ''

/** 附件在第三方接入点下的形态：图片理解开启的图片用 base64 内联，其余用 OCR 文本 */
type FileOptions = {
  fileTexts?: ReadonlyMap<string, string>
  inlineImages?: ReadonlyMap<string, InlineImage>
}

const toStandardBlocks = (
  files: FileAttachment[],
  { fileTexts, inlineImages }: FileOptions
): (FileBlockParam | TextBlockParam)[] =>
  files.flatMap((file): (FileBlockParam | TextBlockParam)[] => {
    const image = inlineImages?.get(file.id)
    if (image) {
      return [
        {
          type: 'image' as const,
          source: { type: 'base64' as const, media_type: image.mediaType, data: image.data },
        },
      ]
    }
    const text = fileTexts?.get(file.id)
    return text
      ? [{ type: 'text' as const, text: `<file name="${file.name}">\n${text}\n</file>` }]
      : []
  })

/** 附件块：官方接入点用 Files API 的 file_id，第三方接入点用内联图片与识别文本 */
const fileBlocks = (
  files: FileAttachment[],
  options: FileOptions
): (FileBlockParam | TextBlockParam)[] =>
  options.fileTexts || options.inlineImages
    ? toStandardBlocks(files, options)
    : toFileBlocks(files)

/** 有文件时用内容块数组：先文件后文本 */
const toUserParam = (
  { content, files }: UserMessage,
  options: FileOptions = {}
): MessageParam => {
  const blocks = fileBlocks(files, options)
  return blocks.length === 0
    ? { role: 'user', content }
    : {
        role: 'user',
        content: [...blocks, ...(content ? [{ type: 'text' as const, text: content }] : [])],
      }
}

/**
 * 把当前信息接到本轮提问末尾；有附件时另起一个文本块，避免与正文混在一起。
 * 元信息不进系统提示，历史消息序列才能保持严格不变的前缀。
 */
const withNote = (param: MessageParam, note: string | undefined): MessageParam => {
  if (!note || param.role !== 'user') {
    return param
  }
  return typeof param.content === 'string'
    ? { role: 'user', content: param.content ? `${param.content}\n\n${note}` : note }
    : { role: 'user', content: [...param.content, { type: 'text', text: note }] }
}

/**
 * assistant 的内容块按历史与续写场景转换：
 * - 历史思考及其签名不回传；开启思考时续写只保留本轮非空白思考及其签名；
 * - 文本块去掉 citations（服务端忽略）。相邻文本直接拼接，被思考或工具隔开的文本用空行连接；
 *   省略历史思考后仍保留其前后正文的空行；
 * - 工具调用和结果只保留 kind 为 read_link 的块，其他历史工具块不回传；
 * - 阅读链接结果原样回传，保留 signature：服务端解密后将页面拼回该轮提问末尾；
 */
const toAssistantParam = (
  { blocks }: AssistantMessage,
  prefix = false,
  thinking = false
): Extract<MessageParam, { role: 'assistant' }> => {
  const content: AssistantBlockParam[] = []
  // 成功阅读的网页靠签名恢复正文；缺少有效签名时，调用与结果都不回传。
  const unsignedReadLinks = new Set(
    blocks.flatMap((block) =>
      block.type === 'web_fetch_tool_result' &&
      block.kind === 'read_link' &&
      block.content.type === 'web_fetch_result' &&
      !block.signature?.trim()
        ? [block.tool_use_id]
        : []
    )
  )
  /** 正在拼接的文本块；遇到任何非文本块（含不回传的思考块）就结束 */
  let text: TextBlockParam | null = null
  for (const block of blocks) {
    // 空思考不改变续写位置，也不应把两段正文隔开，导致后端额外插入空行。
    if (prefix && block.type === 'thinking' && !block.thinking.trim()) {
      continue
    }
    if (block.type === 'text') {
      if (text) {
        text.text += block.text
      } else {
        const previous = content.at(-1)
        text = {
          type: 'text',
          text: `${previous?.type === 'text' ? '\n\n' : ''}${block.text}`,
        }
        content.push(text)
      }
      continue
    }
    text = null
    if (prefix && thinking && block.type === 'thinking') {
      // 续写保留本轮思考，历史轮次的思考省略。
      const { type, thinking, signature } = block
      content.push({ type, thinking, signature: signature ?? '' })
    } else if (
      block.type === 'server_tool_use' &&
      block.kind === 'read_link' &&
      !unsignedReadLinks.has(block.id)
    ) {
      const { type, id, name, input, kind } = block
      content.push({ type, id, name, input, kind })
    } else if (
      block.type === 'web_fetch_tool_result' &&
      block.kind === 'read_link' &&
      !unsignedReadLinks.has(block.tool_use_id)
    ) {
      content.push(block)
    }
  }
  return {
    role: 'assistant',
    content: content.filter((block) => block.type !== 'text' || block.text !== ''),
  }
}

/** 历史中会进入请求上下文的轮次：提问后紧跟可用回答的才保留 */
export const getContextRounds = (history: Message[]): [UserMessage, AssistantMessage][] => {
  const rounds: [UserMessage, AssistantMessage][] = []
  for (let i = 0; i + 1 < history.length; i++) {
    const [user, reply] = [history[i], history[i + 1]]
    if (user.role === 'user' && isUsableReply(reply)) {
      rounds.push([user, reply])
      i++
    }
  }
  return rounds
}

/** 续写、元信息与协议形态的选项 */
export type RequestOptions = {
  /** 续写时末尾附带的回答 */
  prefix?: AssistantMessage
  /** 续写是否保留本轮的思考及其签名 */
  thinking?: boolean
  /** 本轮的用户元信息快照；第三方模型不支持扩展角色，改由提问末尾的 standardNote 携带 */
  latestReminder?: string
  /** 第三方模型：只用标准 user / assistant 角色，元信息改由提问末尾的 standardNote 携带 */
  standard?: boolean
  /**
   * 第三方模型的当前信息（日期、星期、地区等）。放在本轮提问末尾而不是系统提示里：
   * 系统提示保持恒定，历史消息序列才是严格稳定的前缀，跨天也不会整段失效。
   */
  standardNote?: string
  /** 第三方接入点的附件文本（本地 OCR 结果） */
  fileTexts?: ReadonlyMap<string, string>
  /** 第三方接入点的内联图片（图片理解开启时按 base64 直传）；两者任一存在时不再发送 file_id */
  inlineImages?: ReadonlyMap<string, InlineImage>
}

/**
 * 把会话转成请求的 messages：只保留「提问 + 有回答的回复」成对的轮次，最后接上本轮提问。
 * 失败或没有回答的轮次不进上下文。续写时末尾再带上本轮 assistant。
 */
export const toRequestMessages = (
  history: Message[],
  question: UserMessage,
  {
    prefix,
    thinking = prefix?.thinking ?? false,
    latestReminder,
    standard = false,
    standardNote,
    fileTexts,
    inlineImages,
  }: RequestOptions = {}
): MessageParam[] => {
  const files: FileOptions = { fileTexts, inlineImages }
  const messages: MessageParam[] = []
  let previousReminder: string | undefined
  const appendReminder = (reminder: string | undefined) => {
    // 仅在当前分支首次出现或内容变化时插入快照；缺少快照的消息保持原有内容。
    // latest_reminder 是 DeepSeek 扩展角色，第三方模型不支持，改用 standardNote。
    if (standard || !reminder || reminder === previousReminder) {
      return
    }
    messages.push({ role: 'latest_reminder', content: reminder })
    previousReminder = reminder
  }
  /** 提问有文字、或至少一个可用附件（file_id 块、识别文本或内联图片）时才算有效轮次 */
  const hasContent = (user: UserMessage) =>
    Boolean(user.content) || fileBlocks(user.files, files).length > 0
  for (const [user, reply] of getContextRounds(history)) {
    if (!hasContent(user)) {
      continue
    }
    appendReminder(reply.latestReminder)
    messages.push(toUserParam(user, files), toAssistantParam(reply))
  }
  appendReminder(latestReminder)
  messages.push(withNote(toUserParam(question, files), standard ? standardNote : undefined))
  if (prefix?.prefix) {
    const assistant = toAssistantParam(prefix, true, thinking)
    // 没有非空白正文或有效思考时直接重发原问题，避免服务端拒绝空 Prefill。
    if (
      assistant.content.some(
        (block) =>
          (block.type === 'text' && block.text.trim()) ||
          (block.type === 'thinking' && block.thinking.trim())
      )
    ) {
      messages.push(assistant)
    }
  }
  return messages
}

/** 思考用时（秒），至少 1 秒 */
export const getThinkingSeconds = (startedAt: number, endedAt: number) =>
  Math.max(1, Math.round((endedAt - startedAt) / 1000))
