---
依赖:
外部依赖:
  - 子 agent 服务 @deepseek-ai/dsh-subagent：<DSH 安装位置>\resources\app.asar\dsh\node_modules\@deepseek-ai\dsh-subagent\lib\index.js（`subagent/start`、`subagent/end` 的载荷 `SubagentRunInfo` / `SubagentRunEndInfo`）
---

# 子ai状态记录 v0.1-0+0.1-2

## 这个方案解决什么

维护"这一批子 ai 各自是什么状态"，供 watchman 每 X 分钟注入时统计失败数与在跑数。

## 数据

按父会话分桶：

```ts
Map<父会话 id, {
  firstChildAt: number
  children: Map<子会话 id, {
    runId: SubagentRunId
    state: 'running' | 'ended'
    stopReason?: string
    failed: boolean
  }>
}>
```

**不存名字**：`SubagentRunInfo` 里没有名字，而主 ai 自己有列出全部子 ai 的工具，提醒里不需要点名。

## 事件

### `subagent/start`

```
bucket = 按 parentSessionId 取（没有就建，firstChildAt = 现在）
bucket.children.set(id, { runId, state: 'running', failed: false })
若 bucket 之前不存在 → 通知 watchman：可以开始计时了
```

### `subagent/end`

```
child = bucket.children.get(id)
若不存在（只收到 end）→ 忽略
child.state = 'ended'
child.stopReason = info.stopReason
child.failed = 判定(info.stopReason)
若 bucket 里已无 running → 通知 watchman：可以停止计时了
```

## 失败判定

| stopReason | 算失败 |
|---|---|
| `completed` | 否 |
| `aborted` | 否（无人值守下打断只可能是用户干的） |
| `error` | 是 |
| `max-tokens` | 是 |
| `refusal` | 是（任务在送到模型前被拦下） |
| 其它/未知 | 是（未知结局按未完成处理，不默认成功） |

## 生命周期

- 一次监听 = 一个 bucket 从建立到清空。
- watchman 停止计时时，bucket 由 watchman 清空（或记录模块提供 `clear(parentSessionId)`）。
- 进程结束即丢，不落盘。

## 约束

- **不推断**：没有 `end` 就是 running，不因为"太久没动静"判失败。
- **只信事件**：不查会话目录、不轮询。
- **只读子 agent 服务**：不持有 Agent 引用，避免生命周期纠缠。

## 粗糙处

1. **冷唤醒产生新 `runId`**：同一个子会话可能出现新的 start（新驻留周期）。按子会话 id 作键，新 start 覆盖旧记录——语义上正确（它又活了）。
2. **只收到 end 没有 start**（插件中途启用）：忽略，不补记。
3. **不记名字**：注入时只能报数量。

## 待定

1. 是否需要 `runId` 参与配对（当前用子会话 id 作键、`runId` 仅作记录）。
2. 父会话 id 缺失时（外部后端？）如何归属——`SubagentRunInfo.parentSessionId` 是必填，按现有契约不会缺。
