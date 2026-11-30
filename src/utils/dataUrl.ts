/** Blob 转成 dataURL（带 MIME），用于把图片内联进请求 */
export const blobToDataUrl = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(reader.error ?? new Error('Cannot read blob'))
    reader.readAsDataURL(blob)
  })

/** 拆出 dataURL 的 MIME 与 base64 数据；格式不对时返回 null */
export const splitDataUrl = (dataUrl: string): { mediaType: string; data: string } | null => {
  const comma = dataUrl.indexOf(',')
  if (!dataUrl.startsWith('data:') || comma < 0) {
    return null
  }
  const mediaType = dataUrl.slice('data:'.length, comma).split(';')[0] || 'image/png'
  const data = dataUrl.slice(comma + 1)
  return data ? { mediaType, data } : null
}
