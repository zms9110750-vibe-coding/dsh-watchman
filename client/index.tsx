/**
 * Watchman row configuration pages (browser half).
 *
 * Each profile entry gets its own configuration page on the Plugins manager's
 * bundle page: `plugins.row.config` is keyed by `<package name>#<row id>`, so
 * the `watchman` row edits the reminder fields and the `spin-block` row edits
 * the blocking fields. `view: 'page'` renders the form; `view: 'summary'` is
 * the row's one-line fallback description.
 *
 * Values and writes ride the shared configuration forms service
 * (`ctx.configForms`), whose Host mirror is the `settings` service: a write is
 * validated against the entry's Config schema, persisted through the profile's
 * Cordis patch, and committed into the running volatile references without
 * remounting the entry.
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
// Type-only: the Plugins page's SlotMap merge (the 'plugins.row.config' entry).
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type { InjectFace, PropsLocale, PropsRuntime, TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
// Type-only: pulls `ctx.slots` (the renderer-owned registry) into this program.
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'

/** Dictionary namespace owned by this plugin. */
const NS = 'watchman'
/** Package name; rows are keyed `<package name>#<row id>`. */
const BUNDLE_KEY = '@local/dsh-watchman'
/** Row id of the reminder entry. */
const WATCHMAN_ENTRY = 'watchman'
/** Row id of the blocking entry. */
const SPIN_ENTRY = 'spin-block'

/** Copy owned by this plugin: the dictionary key union of namespace `watchman`. */
type WatchmanKey =
  | 'watchmanSummary'
  | 'spinSummary'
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
  watchmanSummary: 'Reminds this session while subagents keep running.',
  spinSummary: 'Blocks a goal that advances without any tool call.',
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
  watchmanSummary: '子 ai 长时间运行时提醒本会话。',
  spinSummary: '目标连续空转时把它阻塞。',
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

/** Business face contributed to one row's page. */
export interface RowSectionInjected {
  fields: readonly FieldSpec[]
  summaryKey: WatchmanKey
  hooks: {
    form: ConfigForm<Record<string, unknown>>
  }
  save(patch: Record<string, number | string>): Promise<boolean>
}

/** Props the renderer composes for this row page. */
export type RowSectionProps =
  PropsRuntime<'plugins.row.config'>
  & PropsLocale<'watchman'>
  & InjectFace<RowSectionInjected>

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
async function writeFields(form: ConfigForm<Record<string, unknown>>, patch: Record<string, number | string>): Promise<boolean> {
  for (const [field, value] of Object.entries(patch)) {
    if (value === undefined) continue
    const accepted = await form.set(field, value)
    if (!accepted) return false
  }
  return true
}

/** One row's form: draft, validation, explicit save, feedback. */
function RowForm(props: {
  spec: readonly FieldSpec[]
  snapshot: ConfigFormSnapshot<Record<string, unknown>>
  onSave: (patch: Record<string, number | string>) => Promise<boolean>
  t: TranslateNS<'watchman'>
}) {
  const { spec, snapshot, onSave, t } = props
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
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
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
    </div>
  )
}

/** One row's page: the form, or the row's one-line description. */
export function RowSection(props: RowSectionProps) {
  const { view, t, useForm, fields, summaryKey, save } = props
  const snapshot = useForm(value => value)

  if (view !== 'page') {
    return (
      <p style={{ margin: 0, fontSize: 13, color: 'var(--dsw-alias-label-tertiary)' }}>{t(summaryKey)}</p>
    )
  }

  return <RowForm spec={fields} snapshot={snapshot} onSave={save} t={t} />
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

/** One row's registration facts. */
interface RowSpec {
  /** Profile entry id (also the settings namespace). */
  readonly entry: string
  /** `plugins.row.config` key: `<package name>#<row id>`. */
  readonly key: string
  readonly fields: readonly FieldSpec[]
  readonly summaryKey: WatchmanKey
}

/** Required services (cordis fiber inject). */
export const inject = ['slots', 'locale', 'configForms']

/**
 * Register one configuration page per row while the Host serves its namespace.
 * @param ctx - the browser plugin context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'watchman: dictionaries')

  const rows: readonly RowSpec[] = [
    {
      entry: WATCHMAN_ENTRY,
      key: `${BUNDLE_KEY}#${WATCHMAN_ENTRY}`,
      fields: WATCHMAN_FIELDS,
      summaryKey: 'watchmanSummary',
    },
    {
      entry: SPIN_ENTRY,
      key: `${BUNDLE_KEY}#${SPIN_ENTRY}`,
      fields: SPIN_FIELDS,
      summaryKey: 'spinSummary',
    },
  ]

  for (const row of rows) {
    const form = ctx.configForms.get<Record<string, unknown>>(row.entry)
    ctx.effect(() => ctx.configForms.whileServed([row.entry], () => ctx.slots.inject('plugins.row.config', () => {
      // Both profile entries share this bundle: whoever loads first registers a
      // row page, the other load sees its key and leaves it alone.
      const taken = ctx.slots.entries('plugins.row.config').some(entry => entry.options.key === row.key)
      if (taken) return () => {}

      return ctx.slots.register({
        name: 'plugins.row.config',
        key: row.key,
        locale: NS,
        inject: () => ({
          fields: row.fields,
          summaryKey: row.summaryKey,
          hooks: { form },
          save: (patch: Record<string, number | string>) => writeFields(form, patch),
        }),
      }, RowSection)
    })), `watchman: ${row.entry} row configuration`)
  }
}
