import * as db from '../db.js'
import type { Session } from '../types.js'
import { EXPORT_FORMAT_VERSION, type Manifest, type SessionIndexEntry } from './format.js'
import { INDEX_PATH, MANIFEST_PATH, attachmentPath, sessionPath } from './paths.js'
import { toIndexEntry, toSessionFile, includeOriginal, type OriginalScope } from './toArchive.js'
import { writeArchive } from './zipWriter.js'

const json = (value: unknown) => new Blob([JSON.stringify(value)], { type: 'application/json' })

/**
 * 按导出格式生成 ZIP：manifest → 全部会话 JSON → index → 附件原件。没有账号信息，不写 user.json。
 *
 * `scope` 决定原件的导出范围，默认保持**原版语义**（只有图片写 `_files/` 与非空 `export_path`，
 * 文档只留元数据），保证产物可被官方网页版直接导入；扩展 ZIP 与云端同步才用 `attachments`。
 */
export const exportArchive = async (
  sessions: Iterable<Session> | AsyncIterable<Session>,
  scope: OriginalScope = 'images'
): Promise<Blob> => {
  const manifest: Manifest = { export_format_version: EXPORT_FORMAT_VERSION }
  const entries = [{ name: MANIFEST_PATH, blob: json(manifest) }]
  const fileEntries: { name: string; blob: Blob }[] = []
  const index: SessionIndexEntry[] = []
  const originals = new Map<string, Blob | undefined>()
  for await (const session of sessions) {
    for (const message of session.messages) {
      if (message.role === 'user') {
        for (const file of message.files) {
          if (!originals.has(file.id) && includeOriginal(scope, file.isImage)) {
            originals.set(file.id, await db.loadFile(file.id))
          }
        }
      }
    }
    const files = new Map<string, Blob>()
    const data = toSessionFile(session, ({ id, name, isImage }) => {
      if (!includeOriginal(scope, isImage)) {
        return null
      }
      const blob = originals.get(id)
      if (!blob || blob.size === 0) {
        return null
      }
      const path = attachmentPath(session.id, id, name)
      files.set(path, blob)
      return path
    })
    entries.push({ name: sessionPath(session.id), blob: json(data) })
    for (const [name, blob] of files) {
      fileEntries.push({ name, blob })
    }
    index.push(toIndexEntry(data))
  }
  entries.push({ name: INDEX_PATH, blob: json(index) })
  return writeArchive(entries.concat(fileEntries))
}
