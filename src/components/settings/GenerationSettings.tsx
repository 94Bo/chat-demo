import { useEffect, useState } from 'react'
import { Select } from '../base/Select.js'
import { Button } from '../base/Button.js'
import { fetchModels, getCachedModels, type ModelInfo } from '../../services/api/models.js'
import {
  defaultEffortFor,
  effortOptionsFor,
  isKnownEffort,
  isThinkingOff,
} from '../../services/thinking.js'
import { ModelSelect } from '../chatInput/ModelSelect.js'
import { EffortSelect } from '../chatInput/EffortSelect.js'
import {
  DEFAULT_API_ORIGIN,
  DEFAULT_SYSTEM_PROMPT,
  setActiveEndpoint,
  setEffort,
  setMaxTokens,
  setModel,
  setSafetyLevel,
  setSystemPrompt,
  setTemperature,
  setTopP,
  useActiveApiKey,
  useActiveEndpoint,
  useSettings,
  type CustomEndpoint,
} from '../../services/settings.js'
import { useTranslate } from '../../i18n/index.js'
import { EndpointDialog } from './EndpointDialog.js'
import styles from './Settings.module.css'

/** 接入点在下拉框里的名字：去掉协议前缀的 host 与路径 */
const endpointLabel = (endpoint: CustomEndpoint) => endpoint.baseUrl.replace(/^https?:\/\//, '')

const Row = ({
  label,
  description,
  children,
}: {
  label: string
  description?: string
  children: React.ReactNode
}) => (
  <div className={`${styles.cell} ${styles.row}`}>
    <div className={styles.text}>
      <div className={styles.label}>{label}</div>
      {description ? <div className={styles.description}>{description}</div> : null}
    </div>
    {children}
  </div>
)

/**
 * 模型、思考挡位、采样参数、系统提示词与风控，仅保存在本机。
 * 顶部是接入点：官方 DeepSeek，或导入的自定义 BASE URL（自带 API Key 与勾选的模型）。
 */
export const GenerationSettings = () => {
  const t = useTranslate()
  const endpoint = useActiveEndpoint()
  const apiKey = useActiveApiKey()
  const endpoints = useSettings((state) => state.customEndpoints)
  const [remoteModels, setRemoteModels] = useState<ModelInfo[]>(() => getCachedModels())
  const [failed, setFailed] = useState(false)
  const [dialog, setDialog] = useState<{ endpoint: CustomEndpoint | null } | null>(null)
  const [prompt, setPrompt] = useState(() => useSettings.getState().systemPrompt)
  const [temperature, setTemperatureDraft] = useState(() =>
    String(useSettings.getState().temperature)
  )
  const [topP, setTopPDraft] = useState(() => String(useSettings.getState().topP))
  const [maxTokens, setMaxTokensDraft] = useState(() => useSettings.getState().maxTokens)

  const effort = useSettings((state) => state.effort)
  const safetyLevel = useSettings((state) => state.safetyLevel)
  const thinking = !isThinkingOff(effort)

  /** 自定义接入点用导入时勾选的模型；官方接入点拉取 /models（命中缓存或失败时用兜底） */
  const refresh = () => {
    if (endpoint || !apiKey) {
      return
    }
    void fetchModels(apiKey, { force: true }).then((result) => {
      setRemoteModels(result.models)
      setFailed(result.failed)
    })
  }

  useEffect(() => {
    if (endpoint || !apiKey) {
      return
    }
    let active = true
    void fetchModels(apiKey).then((result) => {
      if (active) {
        setRemoteModels(result.models)
        setFailed(result.failed)
      }
    })
    return () => {
      active = false
    }
  }, [apiKey, endpoint])

  /** 切换接入点后把当前模型与挡位收敛到它能用的范围：模型不在列表里就换成第一个 */
  const applyModels = (list: ModelInfo[]) => {
    const state = useSettings.getState()
    const next = list.find((item) => item.id === state.model) ?? list[0]
    if (!next) {
      return
    }
    if (next.id !== state.model) {
      setModel(next.id)
    }
    // 预置挡位对新模型不适用时回到它的默认值（没声明能力时为 default）；自定义值保留
    if (isKnownEffort(state.effort) && !effortOptionsFor(next.id, list).includes(state.effort)) {
      setEffort(defaultEffortFor(next.id, list))
    }
  }

  const switchEndpoint = (id: string) => {
    setActiveEndpoint(id || null)
    applyModels(endpoints.find((item) => item.id === id)?.models ?? remoteModels)
  }

  return (
    <>
      <Row
        label={t('settingsEndpoint')}
        description={
          endpoint
            ? `${endpoint.baseUrl} · ${t('settingsEndpointModelsCount', { count: endpoint.models.length })}`
            : DEFAULT_API_ORIGIN
        }
      >
        <div className={styles.endpointActions}>
          <Select
            ariaLabel={t('settingsEndpoint')}
            className={styles.endpointSelect}
            value={endpoint?.id ?? ''}
            options={[
              { value: '', label: t('settingsEndpointOfficial') },
              ...endpoints.map((item) => ({ value: item.id, label: endpointLabel(item) })),
            ]}
            onChange={switchEndpoint}
          />
          <Button
            size="s"
            variant="outlined"
            onClick={() => setDialog({ endpoint })}
            title={t('settingsEndpointHint')}
          >
            {t(endpoint ? 'settingsEndpointManage' : 'settingsEndpointImport')}
          </Button>
        </div>
      </Row>
      <Row label={t('settingsModel')} description={failed ? t('settingsModelsFailed') : undefined}>
        <div className={styles.locationSelectors}>
          <ModelSelect />
          {endpoint ? null : (
            <Button size="s" variant="outlined" onClick={refresh}>
              {t('settingsModelsRefresh')}
            </Button>
          )}
        </div>
      </Row>
      <Row label={t('settingsEffort')}>
        <EffortSelect />
      </Row>
      <Row label={t('settingsSafetyLevel')}>
        <Select
          ariaLabel={t('settingsSafetyLevel')}
          value={safetyLevel}
          options={[
            { value: 'low', label: t('settingsSafetyLow') },
            { value: 'high', label: t('settingsSafetyHigh') },
          ]}
          onChange={setSafetyLevel}
        />
      </Row>
      <Row
        label={t('settingsTemperature')}
        description={thinking ? t('settingsThinkingParamHint') : t('settingsSamplingParamHint')}
      >
        <input
          className={styles.numberInput}
          aria-label={t('settingsTemperature')}
          type="number"
          min={0}
          max={2}
          step={0.1}
          value={temperature}
          onChange={(event) => setTemperatureDraft(event.target.value)}
          onBlur={() => {
            const value = Number(temperature)
            setTemperature(Number.isFinite(value) ? value : 1)
            setTemperatureDraft(String(useSettings.getState().temperature))
          }}
        />
      </Row>
      <Row
        label={t('settingsTopP')}
        description={thinking ? t('settingsThinkingParamHint') : t('settingsSamplingParamHint')}
      >
        <input
          className={styles.numberInput}
          aria-label={t('settingsTopP')}
          type="number"
          min={0.01}
          max={1}
          step={0.05}
          value={topP}
          onChange={(event) => setTopPDraft(event.target.value)}
          onBlur={() => {
            const value = Number(topP)
            setTopP(Number.isFinite(value) ? value : 1)
            setTopPDraft(String(useSettings.getState().topP))
          }}
        />
      </Row>
      <Row label={t('settingsMaxTokens')} description={t('settingsMaxTokensHint')}>
        <input
          className={styles.numberInput}
          aria-label={t('settingsMaxTokens')}
          type="number"
          min={1}
          step={1}
          placeholder="—"
          value={maxTokens}
          onChange={(event) => setMaxTokensDraft(event.target.value)}
          onBlur={() => {
            setMaxTokens(maxTokens)
            setMaxTokensDraft(useSettings.getState().maxTokens)
          }}
        />
      </Row>
      <div className={`${styles.cell} ${styles.promptCell}`}>
        <div className={styles.text}>
          <div className={styles.label}>{t('settingsSystemPrompt')}</div>
          <div className={styles.description}>{t('settingsSystemPromptHint')}</div>
        </div>
        <textarea
          className={styles.promptTextarea}
          aria-label={t('settingsSystemPrompt')}
          placeholder={t('settingsSystemPromptPlaceholder')}
          rows={4}
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          onBlur={() => setSystemPrompt(prompt)}
        />
        <div className={styles.promptActions}>
          <Button
            size="s"
            variant="outlined"
            onClick={() => {
              setPrompt(DEFAULT_SYSTEM_PROMPT)
              setSystemPrompt(DEFAULT_SYSTEM_PROMPT)
            }}
          >
            {t('settingsSystemPromptReset')}
          </Button>
        </div>
      </div>
      {dialog ? (
        <EndpointDialog
          endpoint={dialog.endpoint}
          onSaved={(saved) => {
            applyModels(saved.models)
            setDialog(null)
          }}
          onRemoved={() => {
            applyModels(remoteModels)
            setDialog(null)
          }}
          onClose={() => setDialog(null)}
        />
      ) : null}
    </>
  )
}
