import { searchLocalSessions, type LocalSearchHit } from './db.js'
import { selectSession } from './store.js'

export type SearchResult = LocalSearchHit

/**
 * 全局搜索已同步到本地的会话：标题命中 + 用户提问与助手正文命中。
 * 返回按更新时间排序的命中，附正文片段（标题命中但正文未命中时片段为空）。
 */
export const searchConversations = (query: string): Promise<SearchResult[]> =>
  searchLocalSessions(query)

/** 打开搜索结果：本地会话直接选中。 */
export const openSearchResult = (result: SearchResult): void => {
  selectSession(result.id)
}
