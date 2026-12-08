# 实现计划（更夫 dsh-watchman）

本文件是派发给实现者的作业单，也是每个决定的理由台账。设计以 `meetings/防止子ai卡死/更夫v0.1-13+0.1-2.md` 与 `meetings/防止子ai卡死/更夫/` 下的五个依赖方案为准；本文件只解释**为什么这么做**。

## 零、协作协议（先于一切）

1. **实现者没有决策权**，必须僵化实现本文件与会议文档写死的行为。
2. **先回报理解，再动手**。回报内容必须包含：要实现的行为、你打算自行决定的每一个点、无法从文档确定的事实、你认为文档矛盾的地方。
3. **确认之后才允许写代码**；每轮对齐由负责人逐条回复。
4. **任何问题先回报，不得自行决策**。包括但不限于：默认值、命名、错误处理策略、边界行为、依赖版本。
5. 发现文档未覆盖的情形，**停下来问**，不要用"合理推断"填补。


## 一、目标

一个 DSH Host 插件包，导出两个独立入口：

| 入口 | 作用 | 依赖 |
|---|---|---|
| `watchman` | 子 ai 跑太久时，每 X 分钟往主会话注入一条提醒 | subagents、llm、timer |
| `spin-block` | 目标连续 N 轮没有任何工具调用时，把它阻塞 | goals、tools、llm |

## 二、为什么是一个包、两个入口

- **一个包**：两者体量都小（各几百行），共享 TS 构建、locale、图标、发布流程。拆两个包要多维护一套版本与安装步骤，收益为零。
- **两个入口**：两者依赖完全不重叠（一个只碰子 agent，一个只碰目标），配置也各自独立。做成一行配置会让"没装 goal 的 profile"也必须满足 goals 依赖，与 DSH 的 `inject` 机制冲突。
- 先例：官方 `@deepseek-ai/dsh-tool-subagent` 就是一个包、多行配置、每行独立 config。

## 三、手段与依据

| # | 手段 | 目的 | 依据 | 类型 |
|---|---|---|---|---|
| 1 | `export function apply(ctx, config)` + `export const inject` + `export const Config` | DSH Host 插件的标准导出形式 | `references/host-plugin.md` 的 "Host plugin export forms" | **必要约束** |
| 2 | 两个子路径入口 `./watchman`、`./spin-block` | 一行配置一个入口，依赖各自独立 | 包导出与 `dsh.bundle.patch` 的 insert 行 | **必要约束** |
| 3 | TS 源码放在 `src/`，`tsc` 编译到 `lib/` | 用户要求 TS；DSH 包惯例是 `main: lib/index.js` | 官方包结构（`src/*.ts` + `lib/*.js`） | **一致性** |
| 4 | 监听 `subagent/start` / `subagent/end` | 唯一能知道子 ai 派发与结算的公开事件 | `dsh-subagent` 的类型与 README | **必要约束** |
| 5 | 用 `agent.followup(message)` 投递提醒 | 与子 ai 回报完全同一套机制：跑着就进下一步，闲着就开回合 | `continuation-messages.ts`：`createUserMessage` + `followup` | **一致性** |
| 6 | 自定义 `source.kind = 'watchman'` / `'spin-block'` | 消息既进会话又不是人类输入，避免伪造人工授权 | `MessageSourceMap` 是可合并扩展的 | **必要约束** |
| 7 | `ctx.timeout` 做重复计时 | 纯内存计时，不建官方任务、不写盘 | `cordis-plugin-timer` | **必要约束**（设计明确不落盘） |
| 8 | 在 `agent/pre-step` 判断目标轮次、在 `tools/execute` 记发起 | 只有这两个事件能给出"这一轮是不是目标唤起的""有没有发起工具调用" | Event 目录与 `practices.md` | **必要约束** |
| 9 | `agent/pre-step` / `tools/execute` 必须 `return next()` | 都是 waterfall，不拥有决定就必须放行 | `practices.md` 的 Stability | **必要约束** |
| 10 | 每个 agent 的注册挂在 `agent.ctx`，并在插件 effect 里保留 disposer | 避免 agent 销毁后残留 | `practices.md` | **必要约束** |
| 11 | 配置项 `intervalMinutes` / `message` / `threshold` | 值可变，放 `Config` 里由 `cordis.patch.yml` 覆盖 | `practices.md` 最后一条 | **一致性** |
| 12 | 不追加任何 session 事件 | Session 格式不允许插件自定义 type | `practices.md` | **必要约束** |
| 13 | 不做持久化、不引用 SQLite | 现设计明确"不落盘、重启不补挂" | 更夫方案"不做的" | **拍脑袋之后的决定**（曾考虑 sqlite，最终不需要） |
| 14 | `message` 非空校验 | 空正文没有意义；关闭入口用 `disabled` | 时长与话术配置方案 | **一致性** |

## 四、文件结构

```
package.json          # dsh.bundle.patch、exports、files
tsconfig.json
cordis.patch.yml      # 两个 insert 行
icon.svg
locale/en.json zh.json
docs/DETAIL.md        # 插件详情页
src/watchman.ts
src/spin-block.ts
src/shared/message.ts # MessageSourceMap 扩展、话术渲染、占位符替换
src/shared/state.ts   # 子 ai 记录、连击计数（都是内存）
test/*.test.ts
lib/                  # tsc 产物，git 忽略
```

## 五、逐条实现要点

### watchman

1. `subagent/start`：按 `parentSessionId` 建桶；首次开监听、记 `firstChildAt`、启动重复计时；后续只记录。
2. 计时到点：`elapsed = now - firstChildAt`；统计 running/failed；用 `message` 模板替换 `{{elapsed}}` `{{running}}` `{{failed}}`；`agent.followup` 注入。
3. `subagent/end`：标 ended/failed；仍有 running 就继续；全部停下就停表、关监听；若刚结束的是失败，补注入一次；清空桶。
4. 失败判定：`error` / `max-tokens` / `refusal` 算失败；`completed` / `aborted` 不算；未知按失败。
5. 重启不补挂——不实现任何启动期扫描。

### spin-block

1. `agent/pre-step`：从 `messages` 里找 `source.kind === 'goal'`，置 `isGoalRound`；重置 `usedTool`。**必须 `return next()`**。
2. `tools/execute`：置 `usedTool = true`。**必须 `return next()`**。
3. `agent/status → idle`：按方案结算连击；到阈值时 `ctx.goals.get(agent)` 取 `{id, revision}`，`block({code:'no-progress'})` 只试一次；成功后注入空转话术。
4. 更夫注入的轮次（`source.kind === 'watchman'`）不参与也不清零。

## 六、验收

- `pnpm install`（或 npm）后 `tsc --noEmit` 通过。
- 至少三个单测：失败判定表、占位符替换、连击归零规则。
- 包能被 `plugin_manager install_bundle` 识别（manifest 合法、cordis.patch.yml 可解析）。
- 不触碰 master 分支；所有改动提交在 `feat/impl`。

## 八、已核实的事实（已读安装目录源码）

1. **`ctx.interval(cb, delay)` 存在**：`cordis-plugin-timer` 把它 mixin 到 `Context`，返回 disposer，且注册为当前 fiber 的 effect——插件卸载自动清理。计时用 `ctx.interval`，不是 `ctx.timeout`（后者一次性）。
2. **`agent/status` 是边沿触发**：`setPhase` 里只在 `idle ⇄ running` 变化时 emit。所以 `idle` = 一个回合真正结束，不是每个 step。
3. **`agent/pre-step` 的 `messages` 是本 step 认领的消息**（`this.inbox.claim(target, turn)`），不是全量历史。因此"这一轮是不是目标轮"必须**按回合累计**，不能按 step 单次判断。
4. **`agent.followup(message)` = 投到 `next-turn` 并唤醒**。`steer` 才是 `next-step` + 唤醒，`inject` 是 `next-step` 不唤醒。所以"会话正在跑时进入当前回合的下一步"是**错的**：`followup` 会等当前回合结束、作为新回合处理。这是期望行为。
5. **`tools/execute` 的 `exec.agent` 是可选字段**（`ToolExecutionInput.agent?`，由 agent loop 设置）。
6. **Config 用 schemastery**：官方写法是 `z.object({ ... z.number().default(n) })`。

## 九、裁决（照此实现，不再询问）

| 决策 | 结论 |
|---|---|
| 计时器 | `ctx.interval` |
| 目标轮次判定 | 按回合累计：`turnFlags.sawGoal \|= 本 step claimed 中有 source.kind==='goal'`，在 idle 结算时使用并重置 |
| `exec.agent` 缺失 | 用 `ctx.agents.currentInitiator()` 兜底；两者都没有 → 忽略这次调用 |
| 连击归零时机 | **先归零再尝试阻塞**；包括 `phase !== 'active'` 提前返回的情况也归零 |
| `{{failed}}` 为 0 的省略 | 模板中**含有 `{{failed}}` 的那一行**，在 failed===0 时整行删除（含换行）；非 0 时只替换占位符 |
| 嵌套父会话 | 按字面实现：任何 `parentSessionId` 都建桶（含子 agent 派生的孙 agent）；在 DETAIL 写明后果 |
| `set_watchman_interval` 工具 | **实现**（`时长与话术配置` 方案明确要求）；仅内存、只覆盖间隔、不重排 |
| inject | watchman: `['agents','timer','subagents']`；spin-block: `['goals','tools']` |
| commit | 一个 commit |
| install_bundle | 不做，由负责人另行验证 |
| 测试 | `node:test` + `tsconfig.test.json` |
| `refusal` 文档口径 | 按设计写成"任务在送到模型前被系统拦下"；在 DETAIL 注明与 `SubagentStopReasonMap` 注释（"declined the task"）的差异 |
| `usedTool` 的粒度 | **按回合累计**，在 `idle` 结算后清空；不要按 step 重置（PLAN §五.1 的"重置"指回合开始） |
| 计时器重排 | `ctx.interval` 每响一次后用**当前**间隔重新 arm；正在跑的这一轮用旧值，下一轮用新值 |
| `agent/error` 的回合 | 打 `errored` 标记；`idle` 结算时**忽略该回合**（不计数、不清零），只清回合标记 |
| `set_watchman_interval` 的作用域 | **按会话**：`Map<parentSessionId, minutes>`，工具写入调用者会话的覆盖值；桶取 `override ?? config.intervalMinutes` |

## 十、不做

- 不做 UI 面板、不做设置页、不做 svg 预览图。
- 不引入 SQLite、不写存储、不做持久化。
- 不创建官方 schedule 任务。
- 不修改官方包、不改 `meetings/`。
