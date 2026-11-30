import { formatDate } from '../../utils/format.js'
import * as db from './db.js'
import type { ImportProgressCallback } from './history/importArchive.js'
import type { OriginalScope } from './history/toArchive.js'
import { replaceHistory, useChatStore } from './store.js'
import type { Session } from './types.js'

export { BackupError } from './history/errors.js'

// 导入、导出与全部删除串行处理，避免读取归档时数据被清空或两个替换事务交错。
let backupQueue: Promise<unknown> = Promise.resolve()

const enqueueBackup = <T>(run: () => Promise<T>): Promise<T> => {
  const task = backupQueue.then(run)
  backupQueue = task.catch(() => {})
  return task
}

const backupFileName = (date: Date) => `deepseek_data-${formatDate(date)}.zip`

/**
 * 导出为历史会话导出格式的 ZIP，可再次导入。
 * 默认 `images`：与原版一致，只有图片带原件，文档只留元数据（可被官方网页版直接导入）。
 */
export const exportHistory = (
  scope: OriginalScope = 'images'
): Promise<{ name: string; blob: Blob }> =>
  enqueueBackup(async () => {
    // 以本地库为准读取摘要，避免界面列表尚未刷新导致只导出少数会话。
    // 已缓存的详情优先（含未保存的编辑），未打开的会话逐条读取，不填满详情缓存。
    const { sessionCache } = useChatStore.getState()
    const summaries = await db.loadSessionSummaries()
    async function* readSessions(): AsyncGenerator<Session> {
      for (const summary of summaries) {
        const session = Object.hasOwn(sessionCache, summary.id)
          ? sessionCache[summary.id]
          : await db.loadSession(summary.id)
        if (!session) {
          throw new Error(`History session disappeared during export: ${summary.id}`)
        }
        // 详情读取期间可能重命名，归档标题与开始时的列表保持一致。
        yield { ...session, ...summary }
      }
    }
    const { exportArchive } = await import('./history/exportArchive.js')
    const now = new Date()
    const blob = await exportArchive(readSessions(), scope)
    return { name: backupFileName(now), blob }
  })

/**
 * 确认覆盖后调用：先检查 ZIP 格式与版本，校验失败时保留正在生成的回答；
 * 通过后从 ZIP 流式写入暂存，成功才按 id 合并进现有会话与图片原件（多次导入累积）。
 * 返回本次导入的会话数。
 */
export const importHistory = (file: File, onProgress?: ImportProgressCallback): Promise<number> =>
  enqueueBackup(async () => {
    const { checkArchiveFormat, importArchive } = await import('./history/importArchive.js')
    await checkArchiveFormat(file)
    return replaceHistory(() => importArchive(file, onProgress), 'merge')
  })

/**
 * 确认删除后调用：以空历史原子替换全部本地会话与附件，保留 API Key 和其他设置。
 */
export const clearHistory = (): Promise<void> =>
  enqueueBackup(async () => {
    await replaceHistory(async () => {})
  })
