/**
 * Pure text rendering for the notice templates.
 *
 * The design fixes two rules here: a missing placeholder keeps its literal
 * `{{name}}` spelling, and every template line that carries `{{failed}}` is
 * dropped entirely when the failure count is zero.
 *
 * @module @local/dsh-watchman/shared/template
 */

/** Values offered to a template; `undefined` keeps the placeholder literal. */
export interface TemplateValues {
  elapsed?: number
  running?: number
  failed?: number
  threshold?: number
}

const PLACEHOLDER = /\{\{([a-z][a-z0-9]*)\}\}/g

/**
 * Render one notice body.
 * @param template - template text from the configuration.
 * @param values - numeric values keyed by placeholder name.
 * @returns the rendered text, without the optional failure line when it is zero.
 */
export function renderTemplate(template: string, values: TemplateValues): string {
  const failed = values.failed
  const table: Record<string, number | undefined> = {
    elapsed: values.elapsed,
    running: values.running,
    failed,
    threshold: values.threshold,
  }

  const kept: string[] = []
  for (const line of template.split('\n')) {
    if (failed === 0 && line.includes('{{failed}}')) continue
    kept.push(line.replace(PLACEHOLDER, (whole, name: string) => {
      const value = table[name]
      return value === undefined ? whole : String(value)
    }))
  }
  return kept.join('\n')
}
