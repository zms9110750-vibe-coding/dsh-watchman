/**
 * Configuration schemas and default message templates for both entries.
 *
 * Values are validated by the Loader at activation through the exported
 * `Config` of each entry (`cordis.patch.yml` supplies the defaults, and the
 * same defaults are repeated here so an omitted key still resolves).
 *
 * @module @local/dsh-watchman/shared/config
 */

import type { Volatile } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'

/** Default watchman notice text (更夫话术 v0.1-1+0.1-1, placeholders added). */
export const DEFAULT_WATCHMAN_MESSAGE = `【更夫】自启用子 ai 以来已经运行了 {{elapsed}} 分钟。
当前 {{running}} 个 ai 仍在执行。
已失败 {{failed}} 个。

例行提醒：执行越久而不回报，越有可能偏离。
不应该长时间独立工作的子 ai，请让他们汇报状态。
防止过度执行、偏离方向、僭越工作。`

/** Default spin-block notice text (空转话术 v0.1-0+0.1-0, round count made dynamic). */
export const DEFAULT_SPIN_BLOCK_MESSAGE = `【更夫】这个目标已经停止自动推进。

连续 {{threshold}} 轮目标轮次里，你没有发起任何一次工具调用。

可能的原因：
- 授权被拒：你没有权限做这件事；
- 工具被拦截：调用被某个插件挡下，几次之后就放弃了；
- 上下文过长：你已经无法正确判断该调用什么。

它不会自己恢复。等用户处理：放开权限、压缩上下文，或者调整目标后手动恢复。`

/** Resolved configuration of the `watchman` entry. */
export interface WatchmanConfig {
  /** Repeating interval in minutes; an integer of at least 1. */
  intervalMinutes: Volatile<number>
  /** Non-empty notice body; supports `{{elapsed}}`, `{{running}}` and `{{failed}}`. */
  message: Volatile<string>
}

/** Resolved configuration of the `spin-block` entry. */
export interface SpinBlockConfig {
  /** Consecutive no-tool goal rounds that block the goal; `0` disables the entry. */
  threshold: Volatile<number>
  /** Non-empty notice body; supports `{{threshold}}`. */
  message: Volatile<string>
}

/**
 * Loader-validated schema of the `watchman` entry.
 *
 * Every configuration field is volatile, so a settings edit commits the new
 * value into the running references instead of remounting the plugin; `apply`
 * must read them with `.get()` at use time to observe a change.
 */
export const watchmanConfigSchema = Schema.object({
  intervalMinutes: Schema.natural()
    .min(1)
    .default(5)
    .description('重复提醒的间隔分钟数，最小 1。')
    .volatile(),
  message: Schema.string()
    .min(1)
    .default(DEFAULT_WATCHMAN_MESSAGE)
    .description('提醒正文，必须非空。支持 {{elapsed}}、{{running}}、{{failed}} 占位符。')
    .volatile(),
})

/** Loader-validated schema of the `spin-block` entry; see the watchman note on volatile fields. */
export const spinBlockConfigSchema = Schema.object({
  threshold: Schema.natural()
    .min(0)
    .default(6)
    .description('连续多少轮目标轮次没有发起工具调用就阻塞目标；0 表示关闭。')
    .volatile(),
  message: Schema.string()
    .min(1)
    .default(DEFAULT_SPIN_BLOCK_MESSAGE)
    .description('阻塞通知正文，必须非空。支持 {{threshold}} 占位符。')
    .volatile(),
})
