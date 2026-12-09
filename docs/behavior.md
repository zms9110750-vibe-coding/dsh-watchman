# 行为说明

本文只描述代码实际做的事；实现位置在括号里给出。已知限制见 [limits.md](limits.md)。

## 总览

| 入口 | 监听 | 维护的状态 | 产出 |
|---|---|---|---|
| `watchman` | `subagent/start`、`subagent/end`（`src/watchman.ts`） | 按父会话分桶的子 ai 记录 + 一个重复计时器 | `agent.followup` 注入更夫提醒 |
| `spin-block` | `agent/pre-step`、`tools/execute`、`agent/status`、`agent/error`、`agent/disposed`（`src/spin-block.ts`） | 按会话的连击计数与回合标记 | `goals.block` + 注入空转话术 |

两个入口不共享状态，可单独启用或禁用。

## watchman：批次与计时

“批次”从某个父会话第一次出现子 ai 开始，到该父会话的所有子 ai 都结束为止。

| 事件 | 状态变化 | 计时器 |
|---|---|---|
| `subagent/start`，该父会话第一次 | 建桶，`firstChildAt = now`，记录子 ai 为 running | arm 一条 `ctx.interval`，间隔为 `intervalMinutes` |
| `subagent/start`，同批已存在 | 记录/覆盖该子 ai（同一子会话的新驻留周期覆盖旧记录） | 不动，`firstChildAt` 不变 |
| 计时到点 | 统计 running / failed，渲染话术并注入父会话 | 先 dispose 自己，注入后按**当前**间隔重新 arm |
| `subagent/end`，仍有 running | 标记该子 ai ended，记 `stopReason` 与 `failed` | 继续 |
| `subagent/end`，已无 running | 标记 ended；停表、清桶 | dispose，不再 arm |
| `subagent/end`，最后一个是失败的 | 同上，并额外注入一条提醒 | dispose |

要点：

- 计时按**批次**而不是按单个子 ai；`elapsed` 是“首个被监视子 ai 到现在”的分钟数（向下取整）。
- 重新 arm 而不是固定 interval：改了配置或用了工具覆盖，**下一轮**才用新值，当前这一轮不重排。
- 只收到 `subagent/end` 而没有对应 `start` 的记录会被忽略（例如插件中途启用）。
- 父 agent 取不到时注入被丢弃并记一条 warning，计时器继续。

## watchman：话术渲染

`src/shared/template.ts`，纯文本替换，不解释模板语法。

| 占位符 | 替换为 |
|---|---|
| `{{elapsed}}` | 距 `firstChildAt` 的分钟数 |
| `{{running}}` | 当前 running 的子 ai 数 |
| `{{failed}}` | 本批失败数 |
| `{{threshold}}` | `spin-block` 的当前阈值 |

规则：

| 情形 | 行为 |
|---|---|
| 认不出的占位符 | 原样保留（`{{unknown}}` 不变） |
| 某行含 `{{failed}}` 且失败数为 0 | **整行删除**（含换行），因此默认话术里失败行必须单独成行 |
| 失败数 > 0 | 正常替换 |

## spin-block：回合与连击

“回合”是一个完整的 `idle ⇄ running` 区间。`agent/status` 是边沿触发，所以 `idle` 只在一个回合真正结束时出现一次；`agent/pre-step` 每个 step 都会触发，因此目标标记按**整个回合累计**。

| 时点 | 记录什么 |
|---|---|
| `agent/pre-step` | 本 step 认领到的消息里是否有 `source.kind === 'goal'`（目标唤起）或 `'watchman'`（更夫提醒）；不清 `usedTool` |
| `tools/execute` | 本回合“发起过”工具调用；用 `exec.agent`，缺失时用 `agents.currentInitiator()`，两者都没有则忽略 |
| `agent/status → running` | 新回合开始，清空上一回合的标记 |
| `agent/status → idle` | 结算连击，然后清空标记 |
| `agent/error` | 给本回合打 `errored` 标记 |

结算规则（`src/shared/state.ts` 的 `settleTurn`）：

| 本回合 | 连击 |
|---|---|
| 目标轮 + 没发起工具 | +1 |
| 目标轮 + 发起过工具 | 归零 |
| 更夫提醒回合 | 不变 |
| 其它回合（用户、子 ai 回报） | 归零 |
| 出错回合 | 不变（既不加也不清） |

## spin-block：阻塞

连击达到 `threshold` 时：**先把连击归零，再尝试阻塞一次**（`src/spin-block.ts`）。

| 情形 | 行为 |
|---|---|
| `ctx.goals.get(agent)` 返回 `undefined` | 不阻塞，不报错 |
| `phase !== 'active'`（已暂停/已阻塞/已完成） | 不阻塞 |
| 正常 | `goals.block(agent, { id, revision }, { code: 'no-progress', message: '连续 N 轮目标轮次没有发起任何工具调用' })`，成功后注入空转话术 |
| `block` 抛错 | 记一条 warning，不重试；连击已经归零，要重新攒满 |
| `threshold: 0` | 完全不计数、不阻塞 |

## 失败判定

`src/shared/state.ts` 的 `isFailedStopReason`，输入是 `subagent/end` 的 `stopReason`：

| `stopReason` | 算失败 | 说明 |
|---|---|---|
| `completed` | 否 | 正常完成 |
| `aborted` | 否 | 无人值守场景下打断只可能由用户发起 |
| `error` | 是 | 模型或传输失败 |
| `max-tokens` | 是 | 没做完就结束 |
| `refusal` | 是 | 任务在送到模型前被系统拦下（与官方注释的措辞差异见 [limits.md](limits.md)） |
| 未知/其它 | 是 | 停止原因是可扩展并集，未知按未完成处理 |

## 投递语义

`src/shared/message.ts`：

| 项 | 行为 |
|---|---|
| 构造 | `createUserMessage({ content, source })`，`source.kind` 为 `watchman` 或 `spin-block`，`form: 'notice'` |
| 投递 | `agent.followup(message)` |
| `followup` 的语义 | 排到 **next-turn** 并唤醒 driver；**不会插进当前回合**，当前回合结束后作为新的普通回合到达 |
| 不是 `steer` | `steer` 才是 next-step + 唤醒 |
| 不是 `inject` | `inject` 是 next-step 且不唤醒 |

因此“提醒在当前回合下一步出现”是错的；代码与文档都按 next-turn 描述。

## 配置生效路径

| 步骤 | 位置 |
|---|---|
| 界面写入 | `client/index.tsx` 调 `ctx.configForms.get(行 id).set(field, value)` |
| 提交到 Host | `settings` 服务的 `update`，按行的 revision 做冲突检查 |
| 持久化 | 写入 profile 的 `cordis.patch.yml` |
| 提交到运行中的引用 | Loader 发现只有 volatile 字段变化，调用 `updateVolatile` 并发 `loader/volatile-update`，**不 remount** |
| 插件读到新值 | `config.*.get()` 在 `arm()`、结算、渲染时按需读取 |

## 代码与测试索引

| 路径 | 覆盖 |
|---|---|
| `src/watchman.ts` | 入口一接线、计时、注入、`set_watchman_interval` |
| `src/spin-block.ts` | 入口二接线、结算、阻塞 |
| `src/shared/state.ts` | 失败判定、连击结算、按会话取间隔 |
| `src/shared/template.ts` | 占位符与失败行 |
| `src/shared/message.ts` | 消息构造与投递容错 |
| `src/shared/config.ts` | 两个 schema 与默认话术 |
| `client/index.tsx` | 每行的配置页 |
| `test/state.test.ts` | 失败判定表、连击规则、间隔覆盖 |
| `test/template.test.ts` | 渲染规则 |
| `test/config.test.ts` | schema 默认值与边界 |
| `test/message.test.ts` | 消息形状与投递容错 |
| `test/watchman.test.ts` | 入口级：arm/re-arm/dispose、注入、工具覆盖 |
| `test/spin-block.test.ts` | 入口级：结算、阻塞、归因回退 |
| `test/packaging.test.ts` | 清单、patch 行、导出与客户端槽位 |
