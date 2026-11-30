/** 来自服务端或归档的链接会渲染成 href 或交给 window.open，只接受 HTTP / HTTPS。 */
export const isWebUrl = (value: string) => {
  try {
    return ['http:', 'https:'].includes(new URL(value).protocol)
  } catch {
    return false
  }
}

/**
 * 规范化自定义接入点的 BASE URL：补齐缺失的 http://、去掉末尾斜杠，保留路径前缀。
 * 只接受 HTTP / HTTPS；无法解析时返回空串，调用方据此提示格式错误。
 */
export const normalizeBaseUrl = (value: string) => {
  const trimmed = value.trim().replace(/\/+$/, '')
  // 空值，或只剩协议头（如 http:// 去掉斜杠后的 http:）都不是有效地址
  if (!trimmed || trimmed.endsWith(':')) {
    return ''
  }
  try {
    const url = new URL(/^[a-z][\w+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`)
    if (!['http:', 'https:'].includes(url.protocol) || !url.hostname) {
      return ''
    }
    return `${url.origin}${url.pathname.replace(/\/+$/, '')}`
  } catch {
    return ''
  }
}

