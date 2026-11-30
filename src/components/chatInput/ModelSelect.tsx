import clsx from 'clsx'
import { useState } from 'react'
import { createPortal } from 'react-dom'
import { useAnchoredPosition, useDismiss } from '../base/anchored.js'
import { IconCheckOutline16, IconChevronDownOutline14 } from '../base/icons.js'
import { defaultEffortFor, effortOptionsFor, isKnownEffort } from '../../services/thinking.js'
import type { ModelInfo } from '../../services/api/models.js'
import {
  setEffort,
  setModel,
  setVisionEnabled,
  useActiveEndpoint,
  useSettings,
} from '../../services/settings.js'
import { useTranslate } from '../../i18n/index.js'
import { useAvailableModels } from './useAvailableModels.js'
import styles from './ChatInput.module.css'

/**
 * 模型选择：模型多的场景单独成按钮。自定义接入点下多一个「使用图片理解」开关，
 * 决定图片是 base64 直传（不再 OCR）还是交给 OCR 转成文本。
 */
export const ModelSelect = ({ disabled = false }: { disabled?: boolean }) => {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const model = useSettings((state) => state.model)
  const effort = useSettings((state) => state.effort)
  const visionModels = useSettings((state) => state.visionModels)
  const endpoint = useActiveEndpoint()
  const models = useAvailableModels()
  const { anchorRef, floatingRef, position } = useAnchoredPosition<
    HTMLButtonElement,
    HTMLDivElement
  >(open, { align: 'start', maxHeight: 320, minSpace: 160 })
  useDismiss(open, [anchorRef, floatingRef], () => setOpen(false), { captureEscape: true })

  const current = models.find((item) => item.id === model)
  // 模型声明了图像输入就默认开启；其余由用户决定
  const vision = visionModels[model] === true || Boolean(current?.inputModalities.includes('image'))

  const choose = (next: ModelInfo) => {
    setModel(next.id)
    // 换模型后预置挡位可能不适用，回退到它自己的默认值；自定义输入的值保留
    if (isKnownEffort(effort) && !effortOptionsFor(next.id, models).includes(effort)) {
      setEffort(defaultEffortFor(next.id, models))
    }
    setOpen(false)
  }

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        className={clsx(styles.toggle, styles.modelToggle, open && styles.selected)}
        aria-label={t('settingsModel')}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((value) => !value)}
      >
        <span className={styles.combinedLabel}>{current?.name ?? model}</span>
        <span className={styles.arrow}>
          <IconChevronDownOutline14 />
        </span>
      </button>
      {open && !disabled
        ? createPortal(
            <div
              ref={floatingRef}
              className={styles.combinedMenu}
              style={position ?? undefined}
              role="listbox"
            >
              {/* 图片理解放在最上面：模型多时也不用滚到列表底部 */}
              {endpoint ? (
                <div className={styles.menuVision}>
                  <label className={styles.menuCheck}>
                    <input
                      type="checkbox"
                      checked={vision}
                      onChange={(event) => setVisionEnabled(model, event.target.checked)}
                    />
                    <span className={styles.menuCheckText}>
                      <span>{t('settingsVisionUse')}</span>
                      <span className={styles.menuCheckHint}>{t('settingsVisionHint')}</span>
                    </span>
                  </label>
                </div>
              ) : null}
              {endpoint ? <div className={styles.menuHint}>{endpoint.baseUrl}</div> : null}
              {models.map((item) => (
                <div
                  key={item.id}
                  role="option"
                  aria-selected={item.id === model}
                  className={styles.combinedOption}
                  onClick={() => choose(item)}
                >
                  <span>{item.name}</span>
                  {item.id === model ? <IconCheckOutline16 /> : null}
                </div>
              ))}
            </div>,
            document.body
          )
        : null}
    </>
  )
}
