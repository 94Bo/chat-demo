import { useEffect, useState } from 'react'
import { fetchModels, getCachedModels, type ModelInfo } from '../../services/api/models.js'
import { useActiveApiKey, useActiveEndpoint } from '../../services/settings.js'

/**
 * 当前接入点可用的模型：自定义接入点用导入时勾选的模型；
 * 官方接入点拉取 /models（命中缓存或失败时用兜底）。
 */
export const useAvailableModels = (): ModelInfo[] => {
  const endpoint = useActiveEndpoint()
  const apiKey = useActiveApiKey()
  const [remoteModels, setRemoteModels] = useState<ModelInfo[]>(() => getCachedModels())

  useEffect(() => {
    if (endpoint || !apiKey) {
      return
    }
    let active = true
    void fetchModels(apiKey).then((result) => {
      if (active) {
        setRemoteModels(result.models)
      }
    })
    return () => {
      active = false
    }
  }, [apiKey, endpoint])

  return endpoint ? endpoint.models : remoteModels
}
