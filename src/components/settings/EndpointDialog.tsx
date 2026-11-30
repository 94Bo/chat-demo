import { useState } from 'react'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { ApiError } from '../../services/api/client.js'
import { classifyApiError } from '../../services/api/errors.js'
import { probeEndpoint, type ModelInfo } from '../../services/api/models.js'
import {
  removeEndpoint,
  saveEndpoint,
  type CustomEndpoint,
  type EndpointFlavor,
} from '../../services/settings.js'
import { createId } from '../../utils/id.js'
import { normalizeBaseUrl } from '../../utils/url.js'
import { useTranslate } from '../../i18n/index.js'
import styles from './Settings.module.css'

/**
 * 导入 / 编辑自定义接入点：填 BASE URL 与 API Key（可留空），拉取该地址的模型列表后勾选要导入的部分。
 * 保存后立即成为当前接入点，之后的请求都发往这个 BASE URL 并使用这里保存的 API Key。
 */
export const EndpointDialog = ({
  endpoint,
  onSaved,
  onRemoved,
  onClose,
}: {
  /** 编辑已有接入点；null 表示新建 */
  endpoint: CustomEndpoint | null
  onSaved: (endpoint: CustomEndpoint) => void
  /** 删除当前编辑的接入点后回调，由调用方把模型列表收敛回官方 */
  onRemoved: () => void
  onClose: () => void
}) => {
  const t = useTranslate()
  const [baseUrl, setBaseUrl] = useState(endpoint?.baseUrl ?? '')
  const [apiKey, setApiKeyDraft] = useState(endpoint?.apiKey ?? '')
  /** 拉取到的全部模型；编辑时先用已导入的列表占位 */
  const [models, setModels] = useState<ModelInfo[]>(endpoint?.models ?? [])
  const [selected, setSelected] = useState<string[]>(
    () => endpoint?.models.map((item) => item.id) ?? []
  )
  const [fetching, setFetching] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** 探测到的兼容协议与 Messages 接口可用性；编辑时沿用已保存的协议 */
  const [probe, setProbe] = useState<{ flavor: EndpointFlavor; messages: boolean } | null>(null)
  /** 删除接入点的两步确认：第一次点击只把按钮切成「确认删除？」 */
  const [removing, setRemoving] = useState(false)

  const url = normalizeBaseUrl(baseUrl)
  // 接入点允许不带 API Key（如本地 one-api 网关），有地址就能拉模型
  const canFetch = Boolean(url) && !fetching
  const chosen = models.filter((item) => selected.includes(item.id))
  const missingMessages = probe !== null && !probe.messages

  const describeError = (cause: unknown) => {
    switch (classifyApiError(cause)) {
      case 'unauthorized':
        return t('apiKeyInvalid')
      case 'network':
        return t('settingsEndpointNetworkHint')
      default:
        return t('settingsEndpointFetchFailed', {
          message:
            cause instanceof ApiError && cause.localMessage
              ? t(cause.localMessage.key, cause.localMessage.params)
              : cause instanceof Error
                ? cause.message
                : String(cause),
        })
    }
  }

  /** 用当前填写的内容探测协议并拉取模型列表；首次拉取默认全选，之后保留仍然存在的勾选 */
  const load = async () => {
    if (!canFetch) {
      return
    }
    setFetching(true)
    setError(null)
    try {
      const result = await probeEndpoint(url, apiKey.trim())
      const { models: list } = result
      setModels(list)
      setProbe({ flavor: result.flavor, messages: result.messages })
      setSelected((prev) =>
        prev.length > 0
          ? list.filter((item) => prev.includes(item.id)).map((item) => item.id)
          : list.map((item) => item.id)
      )
      if (list.length === 0) {
        setError(t('settingsEndpointNoModels'))
      }
    } catch (cause) {
      setProbe(null)
      setError(describeError(cause))
    } finally {
      setFetching(false)
    }
  }

  const save = () => {
    if (!baseUrl.trim()) {
      setError(t('settingsEndpointRequired'))
      return
    }
    if (!url) {
      setError(t('settingsEndpointInvalidUrl'))
      return
    }
    if (chosen.length === 0) {
      setError(t('settingsEndpointSelectModel'))
      return
    }
    const saved: CustomEndpoint = {
      id: endpoint?.id ?? createId(),
      baseUrl: url,
      apiKey: apiKey.trim(),
      // 没重新探测时沿用已保存的协议，新接入点默认按 OpenAI 类网关处理
      flavor: probe?.flavor ?? endpoint?.flavor ?? 'openai',
      models: chosen,
    }
    saveEndpoint(saved)
    onSaved(saved)
  }

  const toggle = (id: string) =>
    setSelected((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]))

  return (
    <Modal
      title={t(endpoint ? 'settingsEndpointManage' : 'settingsEndpointImport')}
      className={styles.endpointDialog}
      onClose={onClose}
      footer={
        <div className={styles.endpointFooter}>
          {endpoint ? (
            <Button
              variant="dangerOutlined"
              size="m"
              onClick={() => {
                if (!removing) {
                  setRemoving(true)
                  return
                }
                removeEndpoint(endpoint.id)
                onRemoved()
              }}
            >
              {t(removing ? 'settingsEndpointRemoveConfirm' : 'settingsEndpointRemove')}
            </Button>
          ) : null}
          <div className={styles.endpointFooterActions}>
            <Button variant="outlined" size="m" onClick={onClose}>
              {t('cancel')}
            </Button>
            <Button variant="primary" size="m" disabled={fetching} onClick={save}>
              {t('settingsEndpointSave')}
            </Button>
          </div>
        </div>
      }
    >
      <div className={styles.endpointForm}>
        <div className={styles.description}>{t('settingsEndpointHint')}</div>
        <label className={styles.field}>
          <span className={styles.fieldLabel}>{t('settingsEndpointBaseUrl')}</span>
          <input
            className={styles.endpointInput}
            autoComplete="off"
            spellCheck={false}
            placeholder={t('settingsEndpointBaseUrlPlaceholder')}
            value={baseUrl}
            onChange={(event) => setBaseUrl(event.target.value)}
            onBlur={() => {
              // 保存格式正确的规范化地址，避免 http://host:8080/ 之类的差异
              if (url) {
                setBaseUrl(url)
              }
              setError(null)
            }}
          />
        </label>
        <label className={styles.field}>
          <span className={styles.fieldLabel}>{t('settingsEndpointApiKey')}</span>
          <input
            className={styles.endpointInput}
            type="password"
            autoComplete="off"
            spellCheck={false}
            placeholder={t('settingsEndpointApiKeyPlaceholder')}
            value={apiKey}
            onChange={(event) => setApiKeyDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                void load()
              }
            }}
          />
        </label>
        <div className={styles.endpointFetchRow}>
          <Button variant="outlined" size="s" disabled={!canFetch} onClick={() => void load()}>
            {t(fetching ? 'settingsEndpointFetching' : 'settingsEndpointFetch')}
          </Button>
          {models.length > 0 ? (
            <span className={styles.description}>
              {t('settingsEndpointFetched', { count: models.length, selected: chosen.length })}
            </span>
          ) : null}
        </div>
        {error ? <div className={styles.error}>{error}</div> : null}
        {missingMessages ? (
          <div className={styles.warning}>{t('settingsEndpointNoMessages')}</div>
        ) : null}
        {models.length > 0 ? (
          <>
            <div className={styles.endpointListActions}>
              <button
                type="button"
                className={styles.linkButton}
                onClick={() => setSelected(models.map((item) => item.id))}
              >
                {t('settingsEndpointSelectAll')}
              </button>
              <button type="button" className={styles.linkButton} onClick={() => setSelected([])}>
                {t('settingsEndpointClearAll')}
              </button>
            </div>
            <div className={styles.endpointModels}>
              {models.map((item) => (
                <label key={item.id} className={styles.endpointModel}>
                  <input
                    type="checkbox"
                    checked={selected.includes(item.id)}
                    onChange={() => toggle(item.id)}
                  />
                  <span className={styles.endpointModelName}>{item.name}</span>
                  {item.name === item.id ? null : (
                    <span className={styles.endpointModelId}>{item.id}</span>
                  )}
                </label>
              ))}
            </div>
          </>
        ) : null}
      </div>
    </Modal>
  )
}
