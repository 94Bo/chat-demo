import { DEFAULT_API_ORIGIN, useSettings } from '../settings.js'
import { ApiError, request } from './client.js'

/**
 * OCR API（POST /v1/tools/ocr）：把 PDF / Word / PPT / 图片识别成按页的文本。
 * 第三方接入点没有 Files API，附件在发送前由客户端本地调用官方 OCR 转成文本，
 * 因此固定使用官方地址与官方 API Key。
 */
const OCR_URL = `${DEFAULT_API_ORIGIN}/v1/tools/ocr`
/** 单个附件进入上下文的最大字符数，超出截断，避免一份长文档挤满窗口 */
const MAX_TEXT_CHARS = 20000

/** 响应体前可能有换行保活，属于 JSON 的前导空白，可以整体解析 */
const readError = (body: unknown): string | null => {
  const error = (body as { error?: { message?: unknown } } | null)?.error
  return typeof error?.message === 'string' ? error.message : null
}

const readPages = (body: unknown): string[] => {
  const pages = (body as { pages?: unknown } | null)?.pages
  if (!Array.isArray(pages)) {
    throw new ApiError('protocol', { key: 'agentToolBadResponse' })
  }
  return pages.flatMap((page) => {
    const text = (page as { text?: unknown } | null)?.text
    return typeof text === 'string' && text.trim() ? [text] : []
  })
}

/** 识别一个附件，返回按页拼接的文本；失败时抛出 ApiError（服务端错误信息原样带上） */
export const recognizeFile = async (
  file: Blob,
  name: string,
  signal?: AbortSignal
): Promise<string> => {
  const apiKey = useSettings.getState().apiKey ?? ''
  if (!apiKey) {
    throw new ApiError('http', { key: 'toolsNeedsKey' })
  }
  const form = new FormData()
  // 逐页识别覆盖扫描件与图片；不含图片的 Word / PPT 会直接提取文字
  form.append('purpose', 'text_recognition')
  form.append('file', new File([file], name, { type: file.type }))
  const response = await request(OCR_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
    signal,
  })
  const raw = await response.text()
  let body: unknown
  try {
    body = JSON.parse(raw)
  } catch {
    throw new ApiError('protocol', raw)
  }
  // 识别失败或超时时状态码已经是 200，错误在响应体里
  const message = readError(body)
  if (message) {
    throw new ApiError('http', message)
  }
  const text = readPages(body).join('\n\n').trim()
  return text.length > MAX_TEXT_CHARS
    ? `${text.slice(0, MAX_TEXT_CHARS)}\n\n[truncated]`
    : text
}
