# 更夫（dsh-watchman）

一个 DSH Host 插件包，导出两个互不依赖的入口。状态全在内存，不落盘。

| 入口 | 作用 | 依赖的服务 |
|---|---|---|
| `watchman` | 一批子 ai 跑太久时，按固定间隔往父会话注入提醒 | `agents`、`timer`、`subagents` |
| `spin-block` | 目标连续多轮被叫去推进却没有工具调用时阻塞它 | `goals`、`tools` |

配置来自 profile 的 `cordis.patch.yml`，本包的 `cordis.patch.yml` 带两个 `insert` 行和默认值。

## watchman

监听 `subagent/start` 与 `subagent/end`，按父会话分桶：

- 第一次看到某个父会话的子 ai：记下 `firstChildAt`，启动重复计时。
- 每 `intervalMinutes` 分钟：算"已运行分钟数 / 仍在执行数 / 已失败数"，按 `message` 模板渲染后注入父会话。
- 子 ai 全部结束：停表、清桶；刚结束的那个若失败，额外补一条。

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

占位符是纯文本替换，认不出的原样保留。`{{failed}}` 有一条特殊规则：**含 `{{failed}}` 的整行，在失败数为 0 时整行删除（含换行）**，所以失败那行必须单独成行。

注入方式与子 ai 回报完全相同：`createUserMessage({ content, source: { kind: 'watchman', form: 'notice', summary } })`，然后 `agent.followup(message)`。`followup` 是"排一个普通后续回合并唤醒"——当前回合不会被打断，提醒在当前回合结束后作为新回合到达。

### `set_watchman_interval` 工具

模型可以调 `set_watchman_interval(minutes)` 临时改间隔：

- **按会话**：只写调用者所在会话，别的会话仍用配置值或各自的覆盖值。
- **仅内存**：不写配置、不落盘，会话销毁或进程重启即失效。
- **不重排**：正在跑的计时器按原值走完，下一轮起用新值。
- 校验 ≥ 1 的整数，越界直接报错（对模型表现为工具执行失败），不夹取。

## spin-block

按会话维护"连续多少轮目标轮次没有发起任何工具调用"：

- `agent/pre-step`：读出本 step 认领到的消息里有没有 `source.kind === 'goal'` / `'watchman'`。`pre-step` 每个 step 都触发，所以"这一轮是不是目标轮"按**整个回合累计**。
- `tools/execute`：只要有工具被分发过（哪怕随后被守卫拒绝或执行报错），本回合就算"发起过"。
- `agent/status → idle`：一个回合真正结束，结算连击：目标轮 + 没发起过 → +1；目标轮 + 发起过 → 归零；更夫提醒的回合 → 不动；其它回合 → 归零；出错回合 → **不计数也不清零**。
- 连击达到 `threshold`：先归零，再尝试阻塞一次。`goals.get` 拿不到目标或 `phase !== 'active'` 时什么都不做；否则 `goals.block(agent, { id, revision }, { code: 'no-progress', message: '连续 N 轮目标轮次没有发起任何工具调用' })`，成功后注入空转话术。`block` 抛错只记一条 warning，不重试。
- `threshold: 0`：关闭，不计数也不阻塞。

默认话术（轮数随配置渲染）：

```text
【更夫】这个目标已经停止自动推进。

连续 {{threshold}} 轮目标轮次里，你没有发起任何一次工具调用。

可能的原因：
- 授权被拒：你没有权限做这件事；
- 工具被拦截：调用被某个插件挡下，几次之后就放弃了；
- 上下文过长：你已经无法正确判断该调用什么。

它不会自己恢复。等用户处理：放开权限、压缩上下文，或者调整目标后手动恢复。
```

## 配置

| 字段 | 类型 | 默认 | 约束 |
|---|---|---|---|
| `watchman.intervalMinutes` | 整数 | `5` | ≥ 1，单位分钟 |
| `watchman.message` | 字符串 | 内置更夫话术 | 非空；支持 `{{elapsed}}` `{{running}}` `{{failed}}` |
| `spin-block.threshold` | 整数 | `6` | ≥ 0；`0` 表示关闭 |
| `spin-block.message` | 字符串 | 内置空转话术 | 非空；支持 `{{threshold}}` |

配置字段都声明为 `.volatile()`：改配置**不会重载插件**，`intervalMinutes` 从下一轮计时起生效，`threshold` 从下一次结算起生效。空正文没有意义——想关掉入口就把那行配置设 `disabled: true`。

在界面里改：**插件 → 更夫 → 每一行的「配置」**。`watchman` 行改间隔与提醒正文，`spin-block` 行改阈值与阻塞正文，各自一个保存按钮，保存后立即生效（不重载插件）；也可以直接编辑 profile 的 `cordis.patch.yml`。

## 安装

```bash
npm install && npm run build      # lib/ 不随仓库提交；prepare 会在 pnpm install 时自动编译
```

然后把包目录交给 `plugin_manager` 安装，或用包内的 `cordis.patch.yml`：

```yaml
- insert:
    - id: watchman
      name: '@local/dsh-watchman/watchman'
      config:
        intervalMinutes: 5
    - id: spin-block
      name: '@local/dsh-watchman/spin-block'
      config:
        threshold: 6
```

行内 `config` 是整体替换：覆盖时必须把该行要用的字段都写全，没写的回落到插件内部默认值。

## 已知限制

1. **全内存**：重启后不恢复计时，也不补挂正在跑的子 ai。
2. **"重启不补挂"是设计假设**：会话可冷唤醒，该假设不成立时不会纠正。
3. **按数量汇报**：多个子 ai 只发一条汇总，不点名。
4. **孙 agent 也会被提醒**：任何 `parentSessionId` 都建桶，所以子孙 agent 的更夫提醒会注入到**子 agent 的会话**，而不是最初的根会话。
5. **只统计"发起过"**：每轮都发起一次、每次都被拒或报错的回合会归零，不算空转。
6. **出错回合是无效回合**：不计数也不清零，连击原样保留。
7. **`block` 失败不重试**：失败后连击已归零，要再攒满一轮才会重新尝试。
8. **`refusal` 的口径**：按"任务在送到模型前被系统拦下"处理（`@deepseek-ai/dsh-subagent` 的 `SubagentStopReasonMap.refusal` 注释写作 "The child declined the task."），判定为失败不变。
9. **话术只有中文**：正文是给模型读的，硬写中文；要别的语言请在 `message` 里改。
10. **没有界面**：不做面板、不做设置页，改配置只能编辑 `cordis.patch.yml` 后重载。
11. **注入消息不是人类输入**：`source.kind` 是 `watchman` / `spin-block`，不会伪造人工授权。
12. **`set_watchman_interval` 是会话级易失状态**：会话销毁、插件卸载或重启即失效。
13. **图标与详情页未在真实 GUI 中验证**：只做了静态检查。

## 设计文档

设计以 `meetings/防止子ai卡死/` 为准：`更夫v0.1-13+0.1-2.md` 与 `更夫/` 下的五个依赖方案（更夫话术、空转话术、时长与话术配置、子ai状态记录、空转判定）。

## 仓库结构

```
src/watchman.ts         入口一（含 set_watchman_interval 工具）
src/spin-block.ts       入口二
src/shared/config.ts    配置 schema 与默认话术
src/shared/template.ts  占位符渲染（纯函数）
src/shared/state.ts     子 ai 桶、失败判定、连击结算（纯函数）
src/shared/message.ts   消息来源扩展、构造与投递
test/                   node:test（纯函数 + 假 Context 的入口级测试）
cordis.patch.yml        两个 insert 行
locale/ en.json zh.json 插件元数据
docs/DETAIL.md          插件页短说明（指向本 README）
```
