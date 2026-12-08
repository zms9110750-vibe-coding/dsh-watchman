# 更夫（watchman / spin-block）

一个 DSH Host 插件包，导出两个互不依赖的入口：

| 入口 | 什么时候起作用 | 依赖的服务 |
|---|---|---|
| `watchman` | 一批子 ai 跑太久时，按固定间隔往父会话注入一条提醒 | `agents`、`timer`、`subagents` |
| `spin-block` | 目标在叫它推进、它却一次工具都不发起时，把目标阻塞 | `goals`、`tools` |

配置来自 profile 的 `cordis.patch.yml`，本包的 `cordis.patch.yml` 带两个 `insert` 行和默认值。

## watchman

监听 `subagent/start` 与 `subagent/end`，按父会话分桶：

- 第一次看到某个父会话的子 ai：记下 `firstChildAt`，启动重复计时。
- 每 `intervalMinutes` 分钟：算一次"已运行分钟数 / 仍在执行数 / 已失败数"，按 `message` 模板渲染后注入父会话。
- 子 ai 全部结束：停表、清桶。若刚结束的那个是失败的，额外补一条。

失败判定：`error`、`max-tokens`、`refusal` 算失败；`completed`、`aborted` 不算；未知原因按失败处理（停止原因是可扩展并集，未知等于未完成）。

默认话术（`intervalMinutes: 5`）：

```text
【更夫】自启用子 ai 以来已经运行了 {{elapsed}} 分钟。
当前 {{running}} 个 ai 仍在执行。
已失败 {{failed}} 个。

例行提醒：执行越久而不回报，越有可能偏离。
不应该长时间独立工作的子 ai，请让他们汇报状态。
防止过度执行、偏离方向、僭越工作。
```

占位符是纯文本替换，认不出的一律原样保留。`{{failed}}` 有一条特殊规则：**含有 `{{failed}}` 的那一整行，在失败数为 0 时整行删除（含换行）**；不为 0 时正常替换。所以失败那行必须单独成行。

注入方式与子 ai 回报完全相同：`createUserMessage({ content, source: { kind: 'watchman', form: 'notice', summary } })`，然后 `agent.followup(message)`。`followup` 是"排一个普通后续回合并唤醒"——**当前回合不会被打断，提醒在当前回合结束后作为新回合到达**。这是期望行为，但和"跑着就插进下一步"不是一回事。

### `set_watchman_interval` 工具

模型可以调用 `set_watchman_interval(minutes)` 修改间隔：

- **按会话**：覆盖只写到调用者所在的会话；同一进程里别的会话仍用配置值或它们各自的覆盖值。
- **仅内存**：不写配置、不落盘，进程重启或该会话销毁后回到配置值。
- 只覆盖间隔，不覆盖正文。
- **不重排**：还在跑的计时器按原值走完，下一轮起用新值。
- 校验 ≥ 1 的整数，越界直接报错，不做夹取。校验发生在工具体内，所以越界对模型表现是**工具执行失败**，不是参数校验失败。

### 配置

| 字段 | 类型 | 默认 | 约束 |
|---|---|---|---|
| `intervalMinutes` | 整数 | `5` | ≥ 1 |
| `message` | 字符串 | 见上 | 非空；空串在校验阶段就被拒绝，那一行不会挂载 |

想关掉这个入口，把那行配置设 `disabled: true`，不要把 `message` 留空。

## spin-block

按会话维护"连续多少轮目标轮次没有发起任何工具调用"：

- `agent/pre-step`：读出本 step 认领到的消息里有没有 `source.kind === 'goal'` / `'watchman'`。`pre-step 每个 step 都会触发`，所以"这一轮是不是目标轮"按**整个回合累计**。
- `tools/execute`：只要有工具被分发过（哪怕随后被守卫拒绝或执行报错），本回合就算"发起过"。
- `agent/status → idle`：一个回合真正结束，结算连击：
  - 目标轮次 + 没发起过 → 连击 +1
  - 目标轮次 + 发起过 → 归零
  - 更夫提醒的回合 → 不动
  - 其它回合（用户、子 ai 回报）→ 归零
- 连击达到 `threshold`：**先归零，再尝试阻塞一次**（所以失败不会在同一批里重试）。
  - `ctx.goals.get(agent)` 拿不到目标、或 `phase` 不是 `active`（已暂停 / 已阻塞 / 已完成）→ 什么都不做。
  - 否则 `ctx.goals.block(agent, { id, revision }, { code: 'no-progress', message: '连续 N 轮目标轮次没有发起任何工具调用' })`，成功后注入空转话术。
  - `block` 抛错只记一条 warning，不重试。
- `threshold: 0` 关闭：不计数、不阻塞。

默认话术（`threshold: 6`，轮数随配置渲染）：

```text
【更夫】这个目标已经停止自动推进。

连续 {{threshold}} 轮目标轮次里，你没有发起任何一次工具调用。

可能的原因：
- 授权被拒：你没有权限做这件事；
- 工具被拦截：调用被某个插件挡下，几次之后就放弃了；
- 上下文过长：你已经无法正确判断该调用什么。

它不会自己恢复。等用户处理：放开权限、压缩上下文，或者调整目标后手动恢复。
```

### 配置

| 字段 | 类型 | 默认 | 约束 |
|---|---|---|---|
| `threshold` | 整数 | `6` | ≥ 0；0 = 关闭 |
| `message` | 字符串 | 见上 | 非空；空串同样拒绝挂载 |

## 安装与配置

本包的 `lib/` 不随仓库提交。从源码目录安装前，先在该目录执行 `npm install && npm run build`；`prepare` 脚本会在 `pnpm install` 时自动触发一次编译。

```yaml
- insert:
    - id: watchman
      name: '@local/dsh-watchman/watchman'
      config:
        intervalMinutes: 5
        message: |-
          …

    - id: spin-block
      name: '@local/dsh-watchman/spin-block'
      config:
        threshold: 6
        message: |-
          …
```

两行彼此独立：可以只启用其中一个。注意行内 `config` 是**整体替换**，覆盖时必须把该行要用的字段都写全（不写的字段回落到插件内部的默认值）。

## 已知限制

1. **不落盘**：所有状态只在内存。重启后既不恢复计时，也不重新挂上"正在跑"的子 ai——设计明确不做补挂。
2. **重启不补挂是设计假设**：它假定重启后正在跑的子 ai 已经不可能继续。会话是落盘的，冷唤醒在机制上存在，这个假设不成立时会更夫不会纠正它。
3. **按数量汇报，不按子 ai 分别提醒**：多个子 ai 只发一条汇总，不点名。
4. **孙 agent 也会被提醒**：任何 `parentSessionId` 都会建桶，包括"子 agent 派生的孙 agent"。因此孙 agent 的更夫提醒会注入到**子 agent 的会话**，而不是最初的根会话。
5. **只统计"发起过"**：每轮都发起一次、每次都被拒或报错的回合会归零，不算空转。设计只惩罚"一次都不发起"。
6. **出错回合是"无效回合"**：回合里发生过 `agent/error` 时，这一次 `idle` 结算不计数、也不清零，连击原样保留。理由是出错既可能藏起一次工具调用，也可能藏起一次空转，两边都不能当证据。
7. **`block` 失败不重试**：失败后连击已经归零，要再攒满一轮才会重新尝试。
8. **`refusal` 的口径与官方注释不一致**：本插件按设计要求把 `refusal` 当作"任务在送到模型前被系统拦下"，而 `@deepseek-ai/dsh-subagent` 的 `SubagentStopReasonMap.refusal` 注释写的是 "The child declined the task."。判定（算失败）不受影响，只是解释不同。
9. **话术只有中文**：正文是给模型读的，硬写中文。界面语言不同时请在 `message` 里自己改。
10. **没有界面**：不做面板、不做设置页，改配置只能编辑 `cordis.patch.yml` 后重载。
11. **提醒/阻塞消息不是人类输入**：`source.kind` 是 `watchman` / `spin-block`，不会伪造人工授权。
12. **`set_watchman_interval` 的覆盖是会话级的易失状态**：会话销毁、插件卸载或进程重启都会丢掉它。
13. **渲染出的图标与详情页未在真实 GUI 中验证**：本包只做了静态检查（SVG 自包含、locale 字段齐全），没有在浏览器里打开过。
