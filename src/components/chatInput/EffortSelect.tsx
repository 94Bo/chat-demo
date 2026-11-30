import clsx from 'clsx'
import { useState } from 'react'
import { createPortal } from 'react-dom'
import { useAnchoredPosition, useDismiss } from '../base/anchored.js'
import { IconCheckOutline16, IconChevronDownOutline14 } from '../base/icons.js'
import { effortLabelKey, effortOptionsFor, isKnownEffort } from '../../services/thinking.js'
import { setEffort, useSettings } from '../../services/settings.js'
import { useTranslate } from '../../i18n/index.js'
import { useAvailableModels } from './useAvailableModels.js'
import styles from './ChatInput.module.css'

/**
 * 思考强度选择：不假设模型能力，固定给出 default（不设置）与 none（不开启），
 * 再加各家兼容挡位（minimal / low / medium / high / xhigh / max）与自定义输入，
 * 自定义值（含 DeepSeek 的数字挡位）原样下发。
 */
export const EffortSelect = ({ disabled = false }: { disabled?: boolean }) => {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  /** 非 null 时菜单里显示自定义输入框 */
  const [custom, setCustom] = useState<string | null>(null)
  const model = useSettings((state) => state.model)
  const effort = useSettings((state) => state.effort)
  const models = useAvailableModels()
  const { anchorRef, floatingRef, position } = useAnchoredPosition<
    HTMLButtonElement,
    HTMLDivElement
  >(open, { align: 'start', maxHeight: 320, minSpace: 160 })
  useDismiss(
    open,
    [anchorRef, floatingRef],
    () => {
      setOpen(false)
      setCustom(null)
    },
    { captureEscape: true }
  )

  const options = effortOptionsFor(model, models)
  const labelKey = effortLabelKey(effort)
  const label = labelKey ? t(labelKey) : effort

  const commitCustom = () => {
    const value = (custom ?? '').trim()
    if (value) {
      setEffort(value)
    }
    setCustom(null)
    setOpen(false)
  }

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        className={clsx(styles.toggle, styles.effortToggle, open && styles.selected)}
        aria-label={t('settingsEffort')}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => {
          setCustom(null)
          setOpen((value) => !value)
        }}
      >
        <span className={clsx(styles.combinedLabel, styles.toggleLabel)}>{label}</span>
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
              {custom === null ? (
                <>
                  {options.map((level) => {
                    const levelKey = effortLabelKey(level)
                    return (
                      <div
                        key={level}
                        role="option"
                        aria-selected={effort === level}
                        className={styles.combinedOption}
                        onClick={() => {
                          setEffort(level)
                          setOpen(false)
                        }}
                      >
                        <span>{levelKey ? t(levelKey) : level}</span>
                        {effort === level ? <IconCheckOutline16 /> : null}
                      </div>
                    )
                  })}
                  <div
                    className={styles.combinedOption}
                    onClick={() => setCustom(isKnownEffort(effort) ? '' : effort)}
                  >
                    <span>{t('settingsEffortCustom')}</span>
                  </div>
                </>
              ) : (
                <div className={styles.effortInputRow}>
                  <input
                    className={styles.effortInput}
                    value={custom}
                    autoFocus
                    placeholder={t('settingsEffortCustomPlaceholder')}
                    onChange={(event) => setCustom(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault()
                        commitCustom()
                      }
                    }}
                  />
                  <button type="button" className={styles.effortSave} onClick={commitCustom}>
                    {t('settingsEffortCustomSave')}
                  </button>
                </div>
              )}
            </div>,
            document.body
          )
        : null}
    </>
  )
}
