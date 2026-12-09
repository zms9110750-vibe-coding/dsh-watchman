/**
 * Watchman settings tab (browser half).
 *
 * The configuration section of this bundle's detail page in the Plugins
 * manager: it edits the four volatile fields of the `watchman` and
 * `spin-block` entries. Values and writes ride the shared configuration forms
 * service (`ctx.configForms`), whose Host mirror is the `settings` service: a
 * write is validated against the entry's Config schema, persisted through the
 * profile's Cordis patch, and committed into the running volatile references
 * without remounting either plugin entry.
 *
 * This file is the whole client bundle: the module loader hands the factory a
 * `require` that only resolves platform modules, so every helper lives here and
 * only `react` / `react/jsx-runtime` are imported at runtime.
 *
 * @module @local/dsh-watchman/client
 */

import { useEffect, useId, useState } from 'react'
import type { CSSProperties } from 'react'
import type { Context as ClientContext } from '@deepseek-ai/cordis'
// Type-only: pulls `ctx.locale` into this program.
import type {} from '@deepseek-ai/dsh-client-locale/client'
// Type-only: pulls `ctx.configForms` and the settings slot types.
import type { ConfigForm, ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
// Type-only: the Plugins page's SlotMap merge (the 'plugins.bundle.config' entry).
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type { InjectFace, PropsLocale, PropsRuntime, TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
// Type-only: pulls `ctx.slots` (the renderer-owned registry) into this program.
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'

/** Dictionary namespace owned by this plugin. */
const NS = 'watchman'
/** Bundle key of the `plugins.bundle.config` seat (the package name). */
const BUNDLE_KEY = '@local/dsh-watchman'
/** Profile entry id behind the reminder side. */
const WATCHMAN_ENTRY = 'watchman'
/** Profile entry id behind the blocking side. */
const SPIN_ENTRY = 'spin-block'

/** Editable fields of the watchman entry. */
interface WatchmanValues {
  intervalMinutes?: number
  message?: string
}

/** Editable fields of the spin-block entry. */
interface SpinValues {
  threshold?: number
  message?: string
}

/** Copy owned by this plugin: the dictionary key union of namespace `watchman`. */
type WatchmanKey =
  | 'tab'
  | 'title'
  | 'intro'
  | 'watchmanGroup'
  | 'spinGroup'
  | 'intervalMinutes'
  | 'threshold'
  | 'watchmanMessage'
  | 'spinMessage'
  | 'save'
  | 'saving'
  | 'saved'
  | 'failed'
  | 'invalid'
  | 'loading'
  | 'unavailable'
  | 'readonlyHint'

const en: Record<WatchmanKey, string> = {
  tab: 'Watchman',
  title: 'Watchman',
  intro: 'Reminds this session when subagents keep running, and blocks a goal that advances without any tool call.',
  watchmanGroup: 'Subagent reminders',
  spinGroup: 'No-progress blocking',
  intervalMinutes: 'Reminder interval (minutes, integer ≥ 1)',
  threshold: 'Rounds without a tool call before blocking (integer ≥ 0, 0 disables)',
  watchmanMessage: 'Reminder text',
  spinMessage: 'Blocking notice text',
  save: 'Save',
  saving: 'Saving…',
  saved: 'Saved — takes effect immediately',
  failed: 'Save failed; the Host refused or the connection dropped',
  invalid: 'Check the values: integers only, and texts must not be empty',
  loading: 'Loading configuration…',
  unavailable: 'This entry is not installed in the current profile.',
  readonlyHint: 'The profile does not accept writes.',
}

const zh: Record<WatchmanKey, string> = {
  tab: '更夫',
  title: '更夫',
  intro: '子 ai 长时间运行时提醒本会话；目标连续空转时把它阻塞。',
  watchmanGroup: '子 ai 提醒',
  spinGroup: '空转阻塞',
  intervalMinutes: '提醒间隔（分钟，整数 ≥ 1）',
  threshold: '连续多少轮没有工具调用就阻塞（整数 ≥ 0，0 表示关闭）',
  watchmanMessage: '提醒正文',
  spinMessage: '阻塞通知正文',
  save: '保存',
  saving: '保存中…',
  saved: '已保存，立即生效',
  failed: '保存失败：Host 拒绝或连接断开',
  invalid: '请检查取值：整数，且正文不能为空',
  loading: '正在读取配置…',
  unavailable: '当前 profile 里没有安装这个入口。',
  readonlyHint: '当前 profile 不接受写入。',
}

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    watchman: WatchmanKey
  }
}

/** Business face contributed to the tab component. */
export interface WatchmanTabInjected {
  hooks: {
    watchman: ConfigForm<WatchmanValues>
    spin: ConfigForm<SpinValues>
  }
  saveWatchman(patch: Record<string, number | string>): Promise<boolean>
  saveSpin(patch: Record<string, number | string>): Promise<boolean>
}

/** Props the renderer composes for this section. */
export type WatchmanTabProps =
  PropsRuntime<'plugins.bundle.config'>
  & PropsLocale<'watchman'>
  & InjectFace<WatchmanTabInjected>

/** One editable control description. */
interface FieldSpec {
  readonly key: 'intervalMinutes' | 'threshold' | 'message'
  readonly kind: 'number' | 'text'
  readonly label: WatchmanKey
  readonly min?: number
}

const WATCHMAN_FIELDS: readonly FieldSpec[] = [
  { key: 'intervalMinutes', kind: 'number', label: 'intervalMinutes', min: 1 },
  { key: 'message', kind: 'text', label: 'watchmanMessage' },
]

const SPIN_FIELDS: readonly FieldSpec[] = [
  { key: 'threshold', kind: 'number', label: 'threshold', min: 0 },
  { key: 'message', kind: 'text', label: 'spinMessage' },
]

type SaveState = 'idle' | 'saving' | 'saved' | 'failed' | 'invalid'

/** Seed a draft from the current accepted value. */
function seedDraft(spec: readonly FieldSpec[], value: unknown): Record<string, string> {
  const record = (value ?? {}) as Record<string, unknown>
  const draft: Record<string, string> = {}
  for (const field of spec) {
    const cell = record[field.key]
    draft[field.key] = cell === undefined || cell === null ? '' : String(cell)
  }
  return draft
}

/** Write every supplied field through the form's ordered write queue. */
async function writeFields<T extends object>(form: ConfigForm<T>, patch: Record<string, number | string>): Promise<boolean> {
  for (const [field, value] of Object.entries(patch)) {
    if (value === undefined) continue
    const accepted = await form.set(field, value)
    if (!accepted) return false
  }
  return true
}

/** One entry's editable group: draft, validation, explicit save, feedback. */
function EntryGroup<T extends object>(props: {
  title: string
  spec: readonly FieldSpec[]
  snapshot: ConfigFormSnapshot<T>
  onSave: (patch: Record<string, number | string>) => Promise<boolean>
  t: TranslateNS<'watchman'>
}) {
  const { title, spec, snapshot, onSave, t } = props
  const ids = useId()
  const [draft, setDraft] = useState<Record<string, string>>(() => seedDraft(spec, snapshot.value))
  const [dirty, setDirty] = useState(false)
  const [state, setState] = useState<SaveState>('idle')

  // Follow Host updates while the user has not started editing.
  useEffect(() => {
    if (dirty) return
    setDraft(seedDraft(spec, snapshot.value))
  }, [snapshot.value, dirty, spec])

  const edit = (key: string, next: string): void => {
    setDraft(previous => ({ ...previous, [key]: next }))
    setDirty(true)
    setState('idle')
  }

  const submit = async (): Promise<void> => {
    if (snapshot.status !== 'ready' || !snapshot.writable) return
    const patch: Record<string, number | string> = {}
    for (const field of spec) {
      const raw = draft[field.key] ?? ''
      if (field.kind === 'number') {
        const parsed = Number(raw.trim())
        if (!Number.isInteger(parsed) || parsed < (field.min ?? 0)) {
          setState('invalid')
          return
        }
        patch[field.key] = parsed
      } else {
        if (raw.trim() === '') {
          setState('invalid')
          return
        }
        patch[field.key] = raw
      }
    }
    setState('saving')
    try {
      const accepted = await onSave(patch)
      setState(accepted ? 'saved' : 'failed')
      if (accepted) setDirty(false)
    } catch {
      setState('failed')
    }
  }

  const disabled = snapshot.status !== 'ready' || !snapshot.writable || state === 'saving'
  const feedback = state === 'saved' ? t('saved')
    : state === 'failed' ? t('failed')
      : state === 'invalid' ? t('invalid')
        : state === 'saving' ? t('saving')
          : snapshot.status === 'loading' ? t('loading')
            : snapshot.status === 'unavailable' ? t('unavailable')
              : snapshot.writable ? '' : t('readonlyHint')

  return (
    <fieldset style={{ border: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
      <legend style={{ padding: 0, fontSize: 15, fontWeight: 600 }}>{title}</legend>
      {spec.map((field) => {
        const id = `${ids}-${field.key}`
        return (
          <label key={field.key} htmlFor={id} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ fontSize: 13, color: 'var(--dsw-alias-label-tertiary)' }}>{t(field.label)}</span>
            {field.kind === 'number' ? (
              <input
                id={id}
                type="number"
                min={field.min}
                step={1}
                value={draft[field.key] ?? ''}
                disabled={disabled}
                onChange={(event) => { edit(field.key, event.target.value) }}
                style={inputStyle}
              />
            ) : (
              <textarea
                id={id}
                rows={5}
                value={draft[field.key] ?? ''}
                disabled={disabled}
                onChange={(event) => { edit(field.key, event.target.value) }}
                style={{ ...inputStyle, fontFamily: 'inherit', resize: 'vertical' }}
              />
            )}
          </label>
        )
      })}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <button
          type="button"
          onClick={() => { void submit() }}
          disabled={disabled}
          style={buttonStyle}
        >
          {state === 'saving' ? t('saving') : t('save')}
        </button>
        {feedback === '' ? null : (
          <span style={{ fontSize: 12, color: 'var(--dsw-alias-label-tertiary)' }} role="status">{feedback}</span>
        )}
      </div>
    </fieldset>
  )
}

/** The section rendered on the bundle's detail page. */
export function WatchmanSettingsTab(props: WatchmanTabProps) {
  const { t, useWatchman, useSpin, saveWatchman, saveSpin } = props
  const watchman = useWatchman(value => value)
  const spin = useSpin(value => value)

  return (
    <section
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 16,
        maxWidth: 640,
        color: 'var(--dsw-alias-label-primary)',
      }}
    >
      <h2 style={{ margin: 0, fontSize: 18, fontWeight: 600 }}>{t('title')}</h2>
      <p style={{ margin: 0, fontSize: 13, color: 'var(--dsw-alias-label-tertiary)' }}>{t('intro')}</p>
      <EntryGroup
        title={t('watchmanGroup')}
        spec={WATCHMAN_FIELDS}
        snapshot={watchman}
        onSave={saveWatchman}
        t={t}
      />
      <EntryGroup
        title={t('spinGroup')}
        spec={SPIN_FIELDS}
        snapshot={spin}
        onSave={saveSpin}
        t={t}
      />
    </section>
  )
}

const inputStyle: CSSProperties = {
  boxSizing: 'border-box',
  width: '100%',
  padding: '6px 8px',
  border: '0.5px solid var(--dsw-alias-border-l2)',
  borderRadius: 6,
  background: 'transparent',
  color: 'inherit',
  font: 'inherit',
  fontSize: 13,
}

const buttonStyle: CSSProperties = {
  padding: '6px 14px',
  border: '0.5px solid var(--dsw-alias-border-l2)',
  borderRadius: 6,
  background: 'transparent',
  color: 'inherit',
  font: 'inherit',
  fontSize: 13,
  cursor: 'pointer',
}

/** Required services (cordis fiber inject). */
export const inject = ['slots', 'locale', 'configForms']

/**
 * Register the configuration section on this bundle's detail page.
 * @param ctx - the browser plugin context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'watchman: dictionaries')

  const watchmanForm = ctx.configForms.get<WatchmanValues>(WATCHMAN_ENTRY)
  const spinForm = ctx.configForms.get<SpinValues>(SPIN_ENTRY)

  // Only show the section while the Host actually serves one of our entries.
  ctx.effect(() => ctx.configForms.whileServed([WATCHMAN_ENTRY, SPIN_ENTRY], () => ctx.slots.inject('plugins.bundle.config', () => {
    // Both profile entries share this one bundle: whoever loads first registers
    // the section, the second load sees the key and leaves it alone.
    const taken = ctx.slots.entries('plugins.bundle.config').some(entry => entry.options.key === BUNDLE_KEY)
    if (taken) return () => {}

    return ctx.slots.register({
      name: 'plugins.bundle.config',
      key: BUNDLE_KEY,
      locale: NS,
      inject: () => ({
        hooks: { watchman: watchmanForm, spin: spinForm },
        saveWatchman: (patch: Record<string, number | string>) => writeFields(watchmanForm, patch),
        saveSpin: (patch: Record<string, number | string>) => writeFields(spinForm, patch),
      }),
    }, WatchmanSettingsTab)
  })), 'watchman: bundle configuration section')
}


