import { unzipSync, zipSync } from 'fflate'
import { formatDate } from '../../utils/format.js'
import { exportHistory, importHistory } from './backup.js'
import * as db from './db.js'
import type { ImportProgressCallback } from './history/importArchive.js'
import { INDEX_PATH, MANIFEST_PATH, attachmentPath, sessionPath } from './history/paths.js'
import {
  includeOriginal,
  orderedMessages,
  toIndexEntry,
  toSessionFile,
} from './history/toArchive.js'
import { writeArchive } from './history/zipWriter.js'
import type { Session } from './types.js'
import { getGenerationSettings } from '../settings.js'

const EXT_OVERRIDES = '_app/overrides.json'
const EXT_SETTINGS = '_app/settings.json'

/** 扩展 ZIP 中保存的单条消息请求配置快照。 */
type MessageOverride = {
  model?: string
  effort?: string
  systemPrompt?: string
  safetyLevel?: 'low' | 'high'
  temperature?: number
  topP?: number
  maxTokens?: string
  edited?: boolean
}

type OverridesFile = {
  version: 1
  sessions: Record<string, { messages: Record<string, MessageOverride> }>
}

const jsonBlob = (value: unknown) => new Blob([JSON.stringify(value)], { type: 'application/json' })

const collectOverrides = (sessions: Session[]): OverridesFile => {
  const output: OverridesFile = { version: 1, sessions: {} }
  for (const session of sessions) {
    const ordered = orderedMessages(session)
    const messages: Record<string, MessageOverride> = {}
    ordered.forEach((message, index) => {
      if (message.role !== 'assistant') {
        return
      }
      const id = String(index + 1)
      messages[id] = {
        ...(message.model ? { model: message.model } : {}),
        ...(message.effort ? { effort: message.effort } : {}),
        ...(message.systemPrompt ? { systemPrompt: message.systemPrompt } : {}),
        ...(message.safetyLevel ? { safetyLevel: message.safetyLevel } : {}),
        ...(message.sampling
          ? {
              temperature: message.sampling.temperature,
              topP: message.sampling.topP,
              maxTokens: message.sampling.maxTokens,
            }
          : {}),
        ...(message.edited ? { edited: true } : {}),
      }
    })
    if (Object.keys(messages).length > 0) {
      output.sessions[session.id] = { messages }
    }
  }
  return output
}

/**
 * 导出格式：
 * - `compat`：严格原版语义，只有图片带原件，文档只留元数据，可被官方网页版直接导入；
 * - `extended`：额外带 `_app/` 配置快照与**全部附件原件**（图片 + 文档）。
 */
export const exportSyncArchive = async (
  format: 'compat' | 'extended' = 'extended'
): Promise<{ name: string; blob: Blob }> => {
  const now = new Date()
  if (format === 'compat') {
    const result = await exportHistory('images')
    return { name: `deepseek_data-${formatDate(now)}-compat.zip`, blob: result.blob }
  }
  const summaries = await db.loadSessionSummaries()
  const sessions: Session[] = []
  for (const summary of summaries) {
    const session = await db.loadSession(summary.id)
    if (session) {
      sessions.push(session)
    }
  }
  const entries: { name: string; blob: Blob }[] = [
    { name: MANIFEST_PATH, blob: jsonBlob({ export_format_version: 3 }) },
  ]
  const originals = new Map<string, Blob | undefined>()
  for (const session of sessions) {
    for (const message of session.messages) {
      if (message.role !== 'user') {
        continue
      }
      for (const file of message.files) {
        if (!originals.has(file.id) && includeOriginal('attachments', file.isImage)) {
          originals.set(file.id, await db.loadFile(file.id))
        }
      }
    }
  }
  const index: ReturnType<typeof toIndexEntry>[] = []
  for (const session of sessions) {
    const files: { name: string; blob: Blob }[] = []
    const data = toSessionFile(session, ({ id, name, isImage }) => {
      if (!includeOriginal('attachments', isImage)) {
        return null
      }
      const blob = originals.get(id)
      if (!blob || blob.size === 0) {
        return null
      }
      const key = attachmentPath(session.id, id, name)
      files.push({ name: key, blob })
      return key
    })
    entries.push({ name: sessionPath(session.id), blob: jsonBlob(data) })
    entries.push(...files)
    index.push(toIndexEntry(data))
  }
  entries.push({ name: INDEX_PATH, blob: jsonBlob(index) })
  entries.push({ name: EXT_OVERRIDES, blob: jsonBlob(collectOverrides(sessions)) })
  entries.push({ name: EXT_SETTINGS, blob: jsonBlob(getGenerationSettings()) })
  entries.push({
    name: '_app/README.txt',
    blob: new Blob(['本 ZIP 由 chat-demo 导出。删除 _app/ 目录后即为原版兼容格式。\n']),
  })
  return {
    name: `deepseek_data-${formatDate(now)}-extended.zip`,
    blob: await writeArchive(entries),
  }
}

/**
 * 导入 ZIP：兼容原版与扩展包。先剥离 `_app/` 重建纯归档交给官方导入器，
 * 成功后把扩展字段按消息 ID 合并回本地数据。
 * `onProgress` 透传给导入器，进度以重建后的纯归档条目数为准。
 */
export const importSyncArchive = async (
  file: File,
  onProgress?: ImportProgressCallback
): Promise<number> => {
  const bytes = new Uint8Array(await file.arrayBuffer())
  const entries = unzipSync(bytes)
  const overrideBytes = entries[EXT_OVERRIDES]
  let overrides: OverridesFile | undefined
  if (overrideBytes) {
    try {
      overrides = JSON.parse(new TextDecoder().decode(overrideBytes)) as OverridesFile
    } catch {
      overrides = undefined
    }
  }
  const official: Record<string, Uint8Array> = {}
  for (const [name, data] of Object.entries(entries)) {
    if (name.startsWith('_app/')) {
      continue
    }
    official[name] = data
  }
  const rebuilt = zipSync(official, { level: 0 })
  const archive = new File([rebuilt as BlobPart], file.name, { type: 'application/zip' })
  const count = await importHistory(archive, onProgress)
  if (count > 0 && overrides?.sessions) {
    for (const [sessionId, value] of Object.entries(overrides.sessions)) {
      const session = await db.loadSession(sessionId)
      if (!session) {
        continue
      }
      let changed = false
      for (const message of session.messages) {
        const patch = value.messages[message.id]
        if (!patch || message.role !== 'assistant') {
          continue
        }
        Object.assign(message, {
          ...(patch.model ? { model: patch.model } : {}),
          ...(patch.effort ? { effort: patch.effort, thinking: patch.effort !== 'off' } : {}),
          ...(patch.systemPrompt ? { systemPrompt: patch.systemPrompt } : {}),
          ...(patch.safetyLevel ? { safetyLevel: patch.safetyLevel } : {}),
          ...(patch.temperature !== undefined ||
          patch.topP !== undefined ||
          patch.maxTokens !== undefined
            ? {
                sampling: {
                  temperature: patch.temperature ?? 1,
                  topP: patch.topP ?? 1,
                  maxTokens: patch.maxTokens ?? '',
                },
              }
            : {}),
          ...(patch.edited ? { edited: true, prefix: true } : {}),
        })
        changed = true
      }
      if (changed) {
        await db.saveSession(session)
      }
    }
  }
  return count
}
