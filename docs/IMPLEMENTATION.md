# 实现台账（dsh-watchman）

这份文档记录实现过程中**每一个决定**：做了什么、为什么、用了什么手段，以及这个决定属于哪一类。

标签只有三种，含义固定：

| 标签 | 含义 |
|---|---|
| **受约束** | DSH 的 API、事件语义、安全边界或 waterfall 规则决定了只能这样，换个写法就是错的或会坏。有源码或文档依据。 |
| **一致性** | 不是强制，但为了和官方包、既有设计或本仓库其它插件保持一致而这样写。抄的是做法。 |
| **拍脑袋** | 文档没写死，我选了一个。可能合理，也可能不是你想要的；被负责人逐条批准过的单独标注。 |

`docs/PLAN.md` 是作业单与裁决记录；本文件是它的**执行回执**，冲突时以 PLAN 为准，并在第 7 节列出我实现时发现的与原文不一致之处。

---

## 1. 过程记录

| # | 做了什么 | 手段 | 结果 |
|---|---|---|---|
| 1 | 读设计 | 读 `meetings/防止子ai卡死/更夫v0.1-13+0.1-2.md` 与 `更夫/` 下五个依赖方案、`docs/PLAN.md` | 行为与默认值来源 |
| 2 | 核对 API（不凭记忆） | 读安装目录 `app.asar` 内源码：`dsh-subagent/src/types.ts`、`dsh-goal/src/types.ts`、`dsh-llm/src/message.ts`、`dsh-tools/src/{events,contracts}.ts`、`dsh-agent/.../runtime-types.d.ts`、`cordis/lib/types/*.d.ts` | 见第 3 节 |
| 3 | 核对插件约定 | 读 `skills/dsh-doc/references/{host-plugin,practices,tool-design,artwork}.md` | 导出形态、Config、图标规则 |
| 4 | 试 Inspect | `cordis_inspect_query`（Service/Event） | **带 `input` 一律被拒（"input" must be an object）**，只能退回读源码；本文件所有 API 结论都来自源码，不来自 Inspect |
| 5 | 定依赖 | 从 npm 装官方包**精确版本** `0.2.2-rc.2` 作 devDependencies（`npm view` 确认该版本存在），另装 `@deepseek-ai/cordis@4.1.0`、`@deepseek-ai/cordis-plugin-timer@1.2.0`、`@deepseek-ai/schemastery@3.19.0` | 只为 `tsc` 取类型与本地可跑测试 |
| 6 | 实测 schemastery | 写临时脚本跑真实校验：`string().min(1)` 拒空串、`natural().min(1)` 拒 0 与 1.5、`.default()` 生效 | 确认校验语义，不靠猜 |
| 7 | 实现 | `src/shared/{config,template,state,message}.ts` + `src/watchman.ts` + `src/spin-block.ts` | 纯逻辑与副作用分离，便于单测 |
| 8 | 类型检查 | `npx tsc -p tsconfig.json --noEmit` | 通过，无输出 |
| 9 | 构建 | `npm run build`（`tsc -p tsconfig.json`） | 产出 `lib/*.js` 与 `lib/**/*.d.ts` |
| 10 | 测试 | `npm test`（`tsc -p tsconfig.test.json` + `node --test`） | **37 tests / 37 pass / 0 fail** |
| 11 | 静态校验 | 临时脚本（`yaml` 包以 `--no-save` 装的，不进清单）：解析 `cordis.patch.yml`、比对默认值与 TS 常量、解析两个 locale、检查 `exports`/`files` 指向的文件是否都存在、检查 SVG 自包含 | 全部通过（详见第 6 节） |
| 12 | 清理 | 删除临时脚本；`lib/`、`lib-test/`、`node_modules/` 均不进版本库 | — |
| 13 | 负责人复核后修正两处 | ①`agent/error` 改为打 `errored` 标记，`idle` 结算对出错回合**不计数、不清零**；②`set_watchman_interval` 改为**按会话**覆盖（`Map<SessionId, number>`，工具写调用者会话，`arm`/`tick` 取 `override ?? config`，会话销毁时清） | 补测后 `tsc` 通过、**42 tests / 42 pass**；追加 commit `修正空转回合的出错处理与间隔覆盖作用域`，未 amend |
| 14 | 补入口级测试 | 新增 `test/context-stub.ts`（假 Context：事件、计时器、可选子上下文、logger、agents/goals）+ `test/watchman.test.ts`（16 条）+ `test/spin-block.test.ts`（13 条），用真实事件流驱动两个 `apply()`；时间用 `withClock()` 单点替换 `Date.now` | `tsc` 通过、**71 tests / 71 pass**；追加 commit `补充 watchman 与 spin-block 的入口级测试` |

---

## 2. 包结构

```
package.json          清单、exports、dsh.bundle.patch、files、scripts
tsconfig.json         编译到 lib/
tsconfig.test.json    编译 src+test 到 lib-test/，只给测试用
cordis.patch.yml      两个 insert 行（带默认值）
icon.svg              36×36 梆子线条图标
locale/en.json        插件元数据（英文）
locale/zh.json        插件元数据（中文）
docs/DETAIL.md        功能 / 用法 / 已知限制
docs/IMPLEMENTATION.md 本文件
docs/PLAN.md          作业单（负责人维护）
src/watchman.ts       入口一
src/spin-block.ts     入口二
src/shared/config.ts  两个 Config 的 schema + 默认话术
src/shared/template.ts 占位符渲染（纯函数）
src/shared/state.ts   子 ai 桶、失败判定、连击结算（纯函数）
src/shared/message.ts MessageSourceMap 扩展、消息构造、投递
test/*.test.ts        node:test
```

四个 `src/shared/*` 的拆分理由是**把可测逻辑从 cordis 副作用里剥出来**：模板渲染、失败判定、连击结算都是纯函数，测试不需要启动 Host、不需要 mock 服务。（**拍脑袋**：也可以全塞进两个入口文件，但那样这三类规则就只能靠集成测试覆盖。）

---

## 3. 受约束的决定（API / 语义 / 安全边界逼出来的）

| # | 决定 | 依据 |
|---|---|---|
| 1 | 用 `export function apply(ctx, config)` + `export const inject` + `export const Config`，不混用其它导出形态 | `references/host-plugin.md:60-65` 的 "Host plugin export forms" |
| 2 | 两个子路径 `./watchman`、`./spin-block` 各自一行配置 | PLAN §二：依赖不重叠，合成一行会让没装 goal 的 profile 也要求 goals |
| 3 | 监听 `subagent/start` / `subagent/end` 的 `emit` 事件；载荷字段是 `runId / provider / parentSessionId / id / local`，end 追加 `stopReason` 与 **`lastAssistantMessage`** | `dsh-subagent/src/types.ts:95-124`。作业说明里的 `output` 是 `SubagentResult` 的字段，事件上不存在 |
| 4 | 投递用 `createUserMessage({ content, source })` + `agent.followup(message)` | `dsh-llm/src/message.ts:246-253`；`dsh-agent` 的 `Agent.followup(message: UserMessage): void` |
| 5 | 消息 `source` 用自定义 `kind`（`watchman` / `spin-block`）+ `form: 'notice'` + `summary` | `MessageSourceMap` 是可合并扩展的联合（`dsh-llm/src/message.ts:110-115`），官方 `dsh-tools` 也是 `declare module '@deepseek-ai/dsh-llm'` 直接加 kind |
| 6 | `agent/pre-step`、`tools/execute` 都是 waterfall，**无论如何都 `return next()`** | `practices.md` Stability；`dsh-tools/src/events.ts:19-29` 的签名 |
| 7 | 一轮的判定必须**按回合累计**：`pre-step` 每个 step 都触发，`messages` 只是本 step 认领的消息 | PLAN §八.3（`dsh-agent-loop` 的 `inbox.claim`） |
| 8 | 结算点是 `agent/status === 'idle'` | `agent/status` 是边沿触发（PLAN §八.2），idle 才是一个回合真正结束 |
| 9 | 取目标用 `ctx.goals.get(agent): GoalView \| undefined`；写入用 `ctx.goals.block(agent, { id, revision }, { code, message })` | `dsh-goal/src/types.ts:20-57,90-99` 与 Service 目录 |
| 10 | 计时用 `ctx.interval(cb, delay)`（mixin 到 Context，返回 disposer，且注册为当前 fiber 的 effect） | `cordis-plugin-timer` 的 `Context` 增强；PLAN §八.1 |
| 11 | `ctx.logger.warn(...)` 直接可用 | `cordis/lib/types/logger.d.ts:78-86`：`LoggerService extends Record<LoggerType, LoggerMethod>`，同时可 `ctx.logger(name)` |
| 12 | 不追加任何 session 事件、不写存储、不建官方 schedule | `practices.md`；设计明确不落盘 |
| 13 | 所有监听器**永不向外抛**：内部 try/catch + `warn`，waterfall 仍然 `return next()` | waterfall 抛错会打断整条链（dispatcher 语义），而更夫/空转都是旁路观察者 |
| 14 | `message` 非空由 schema 拒绝（`Schema.string().min(1)`），空串不挂载 | 时长与话术配置方案；实测 schemastery 抛 `ValidationError` |
| 15 | 图标只导出 `./icon`，`exports` 里同时导出 `./locale/*.json` 与 `./cordis.patch.yml` | `host-plugin.md:46-52`；patch 不显式导出则不可解析 |
| 16 | 不在 `dependencies` 里声明随 Host 发行的官方包 | `plugin-development.md:13`：这些包从 dsh 安装解析 |

---

## 4. 为了一致性的决定（抄做法，不是硬性）

| # | 决定 | 抄自 |
|---|---|---|
| 1 | TS 源码在 `src/`、`tsc` 出 `lib/`、`main` 指 `lib/*.js`、`declaration: true` | 官方包结构与 `dsh-tool-admission` 参考项目 |
| 2 | `target: ES2022`、`module/moduleResolution: NodeNext`、`strict` | 参考项目的 `tsconfig.json`（与本作业要求一致） |
| 3 | 测试编译到 `lib-test/`，用 `node --test` 跑编译后的 JS | 参考项目同款；不引入 vitest |
| 4 | 投递时 `summary` 用一句话说清"发生了什么"（`notice` 形式要求 summary） | `dsh-llm` 的 `ContextFormed` 定义 |
| 5 | 默认话术逐字照抄两个话术方案，只把 `<监听时间>`→`{{elapsed}}`、`<正在执行数>`→`{{running}}`、`连续 6 轮`→`连续 {{threshold}} 轮` | `更夫话术v0.1-1`、`空转话术v0.1-0`；轮数动态化是空转话术"待定 1"的倾向 |
| 6 | 两个入口各自 `export const name` | 官方包的纤维诊断名惯例 |
| 7 | `cordis.patch.yml` 用 `- insert:` + 两条 `- id/name/config` | `host-plugin.md` 示例与 `dsh-web-app` 方言 |
| 8 | 行内以 `|-` 写话术（去掉末尾换行） | 与 TS 常量逐字一致；`|` 会多一个换行，导致渲染结果与默认值差一个尾空行 |

---

## 5. 负责人批准的实现者提议（“我提议、你批准”）

第二轮对齐时逐条裁定，**除下表以外全部按我第一轮回报的倾向执行**。这里只列真正有行为影响的：

| 决定 | 内容 |
|---|---|
| 包名 | `@local/dsh-watchman`（拆分后子路径 `/watchman`、`/spin-block`）；不能发 npm，只能本地/link 安装 |
| 目录 | 根级 `src/ lib/ docs/ locale/ test/`，不放 `packages/<名>/` |
| 计时器语义 | 用 `ctx.interval`，但**每次到点后按当前间隔重新 arm**：设计文档要求"不重排、下一轮用新值"，固定 delay 的 interval 满足不了；见第 7 节冲突 2 |
| `exec.agent` 缺失 | 用 `ctx.agents.currentInitiator()` 兜底；两者都没有就忽略这次调用 |
| 连击归零时机 | 先归零，再尝试阻塞；`phase !== 'active'` 提前返回也归零 |
| `{{failed}}` 省略 | 含 `{{failed}}` 的整行在计数为 0 时删除（含换行） |
| 嵌套父会话 | 任何 `parentSessionId` 都建桶；后果写进 DETAIL 第 4 条 |
| `set_watchman_interval` | 实现；仅内存、只覆盖间隔、不重排 |
| `thisTurn` 残留 | 结算后立即重置，`agent/error` 时也重置 |
| 失败判定表 | `completed`/`aborted` 否，`error`/`max-tokens`/`refusal` 是，未知按是 |
| 默认值 | `intervalMinutes: 5`、`threshold: 6`、默认话术见 `shared/config.ts` |
| 图标 | 梆子 + 两道更次弧线，36×36 单色线条 |
| 提交 | 一个 commit |

另外批准的：inject 列表（watchman `['agents','timer','subagents']`、spin-block `['goals','tools']`）、`node:test`、不做 `install_bundle` 验证。

**负责人复核后追加的两条裁决**（第二轮实现里已落地）：

| 决定 | 内容 |
|---|---|
| 出错回合 | `agent/error` 给该回合打 `errored: true`；`idle` 结算时该回合**不计数、不清零**，只清回合标记。新增回合开始时（`agent/status → running`）也清一次标记，避免"出错后没等到 idle"把标记带进下一回合 |
| 间隔覆盖作用域 | **按会话**：`Map<SessionId, number>`；工具用 `ctx.agents.currentInitiator()` 取调用者会话写入；`arm`/`tick` 取 `overrides.get(parentId) ?? config.intervalMinutes`；`agent/disposed` 时清掉该会话的覆盖值 |

---

## 6. 我拍脑袋定的（没有文档依据，或依据很弱）

| # | 决定 | 为什么这么选 | 风险 |
|---|---|---|---|
| 1 | `elapsed` 用 `Math.floor(ms / 60000)` | "分钟数"取整最不意外；向上取整会显示还没到的时间 | 低 |
| 2 | 第一次提醒等满一个间隔才发（不在 start 时立即发） | "每 X 分钟"的自然读法 | 低 |
| 3 | 计时器不做 `unref` | `ctx.interval` 只给 disposer 不给 handle；Host 常驻，退出不靠它 | 低 |
| 4 | 重复 `subagent/start` 同一 childId 覆盖记录、**不动** `firstChildAt`、不重启计时器 | 设计说"它又活了"；批次的时间尺度不该因为冷唤醒重置 | 中：若期望"新一波重新计时"，这里不对 |
| 5 | 只收到 `end` 没有 `start` 直接忽略 | 设计明写"忽略，不补记" | 低 |
| 6 | 子 ai 全部结束时先结算清桶，再补发失败提醒（此时 `running: 0`，`failed` 是整桶数量） | 避免补发被下一次计时或新桶干扰 | 低 |
| 7 | 失败补发的 `summary` 用"子 ai 失败，首个子 ai 已运行 N 分钟" | 周期性提醒的 summary 是"首个子 ai 已运行 N 分钟"，补发要说清触发原因 | 低（只影响展示） |
| 8 | 父 Agent 取不到时 warn 并丢弃这条提醒，计时器继续 | 不能因为一次投递失败停掉整个批次 | 低 |
| 9 | `followup` 抛错只 warn | 同上 | 低 |
| 10 | 空转的 `summary` 用"目标因连续空转被阻塞" | 设计里的示例文案 | 低 |
| 11 | 阻塞原因的 `message` 用"连续 N 轮目标轮次没有发起任何工具调用"，与注入话术的轮数一致 | 空转话术要求两者口径一致 | 低 |
| 12 | ~~`agent/error` 只清回合标记、随后 `idle` 归零连击~~ → **已按负责人裁决改掉**：出错回合打 `errored` 标记，结算时不计数、不清零 | 出错既不是进展也不是没进展，是无效证据 | 低（第一版实现确实会"一轮出错清空连击"，已修正） |
| 13 | `agent/disposed` 删除该会话的连击记录 | 防止 Map 泄漏；重连后的会话应从 0 开始 | 低 |
| 14 | ~~`set_watchman_interval` 的覆盖是插件级~~ → **已按负责人裁决改掉**：按会话 `Map<SessionId, number>`，工具写调用者会话，取 `override ?? config.intervalMinutes` | 设计写的是"只影响本会话、本进程" | 低（第一版是全局覆盖，已修正） |
| 15 | 覆盖值不改动已经 arm 的计时器，只影响下一次 arm | 设计明确"不重排" | 低 |
| 16 | 工具用裸 `ToolDefinition`（手写 JSON Schema）而不是 `defineTool` | `defineTool` 是**运行时值导入**，会让插件在运行时多依赖一份 `@deepseek-ai/dsh-tools`；手写定义只需要类型 | 中：schema 的 `minimum` 不在受支持子集里，所以 `minutes >= 1` 只能在 `execute` 里校验并 `throw`（模型看到的是工具失败，不是参数校验失败） |
| 17 | 工具注册走 `ctx.inject(['tools'], ...)` 可选子上下文 | PLAN §九 的 inject 列表里没有 `tools`；用可选子上下文可以让"没装工具注册表的 profile"仍然挂载 watchman | 低 |
| 18 | spin-block 用 `ctx.get('agents')` 取 agent 注册表做兜底，而不是加进 inject | 同样为了不改 PLAN 规定的 inject 列表；`get` 拿不到就跳过 | 低 |
| 19 | `pre-step` 里**不**重置 `usedTool`，改为整个回合累积、结算后清空 | 若每个 step 都重置，一个"step1 调了工具、step2 只说话"的回合会被误判为空转，与"发起过就归零"冲突 | **中：与 PLAN §五.1 的字面"重置 usedTool"不同**，见第 7 节 |
| 20 | `message` 的默认值同时写在 schema `.default()` 和 `cordis.patch.yml` | 两处都要：patch 覆盖时 config 整体替换，schema 默认保证"省略键"也成立；两边必须逐字一致（已用脚本比对） | 低（但改文案要改两处） |
| 21 | 失败判定表把空字符串也判为失败 | "未知按失败"，空串就是未知 | 低 |
| 22 | 续期顺序：先 `stop()` 当前 interval，再 tick，再重新 arm | 保证"一轮只响一次"且新间隔下一轮生效 | 低 |
| 23 | 不监听 `subagent/provider-*`，不查会话目录、不轮询 | 设计的"只信事件" | 低 |
| 24 | 测试分成两层：纯函数层（渲染、判定、结算、schema、消息构造与投递容错）+ 入口层（假 Context 驱动真实事件流） | 不引入重依赖；入口层用假 ctx 而不是启动 Host，能跑得快、不污染环境 | 入口层证明的是"接线与状态机"，不是"真实 Host 里的挂载/部署行为"（见第 8 节） |
| 25 | locale 文案（title/description）是我写的，不是文档给的 | 文档只要求字段 | 低（措辞可改） |

---

## 7. 与作业单/设计原文不一致的地方（请先看这一节）

1. **`subagent/end` 的载荷字段**：作业说明写"加 `stopReason` 与 `output`"，实际类型是 `lastAssistantMessage`（`SubagentRunEndInfo`）。按源码实现，不读 `output`。已由负责人确认。
2. **`ctx.timeout` 不能做重复计时**：PLAN §三 #7 写的是 `ctx.timeout`，但它一次性。PLAN §八.1 已改判为 `ctx.interval`。**但这里还有一个二次冲突**：`时长与话术配置` 方案要求"不重排：当前正在跑的计时器按原值走完，下一轮计时使用新值"，而 `ctx.interval(cb, delay)` 的 delay 在注册时就固定。我的处理是**仍用 `ctx.interval`，但每响一次就用当前间隔重新 arm**——语义上等价于"不重排 + 下一轮用新值"，同时没有引入 `setTimeout` 链。**这是我为了让两条要求同时成立做的折中，请你确认。**
3. **`usedTool` 的重置时机**：PLAN §五.1 字面写"（`agent/pre-step`）重置 `usedTool`"，但 §八.3 已确认 `pre-step` 是**每个 step** 触发。若真按 step 重置，一个回合里"前面 step 调了工具、最后一个 step 只说话"就会被判成空转——这与空转判定"目标轮次 + 发起过 → 归零"直接矛盾。因此我让 `usedTool` **整个回合累积**，只在结算后清空。**这是对 §五.1 字面的偏离，理由是对 §八.3 的必然推论，请你确认口径。**
4. **失败行的"整行省略"标记法**：话术方案说"有失败时补一行"，占位符表说"`{{failed}}` 为 0 时整行省略"，但没定义怎么标记这一行。我用"含 `{{failed}}` 的行"作为标记（负责人已裁定），并把默认话术的失败行单独成行。
5. **INJECT 与工具注册的冲突**：PLAN §九 的 inject 列表没有 `tools`，却又要求实现 `set_watchman_interval` 工具（注册需要 `ctx.tools`）。我用 `ctx.inject(['tools'], ...)` 解决，没有改 inject 列表。
6. **`refusal` 的解释**：设计写"任务在送到模型前被系统拦下"，`SubagentStopReasonMap` 注释写 "The child declined the task."。判定一致（算失败），解释按设计写，差异记进 DETAIL 第 8 条。
7. **"重启不补挂"是假设**：文档给的理由是"重启时所有消息循环都关闭、子 ai 不可能继续"。会话是落盘可冷唤醒的，这个前提在机制上不必然成立；我按设计实现，但 DETAIL 第 2 条把它写成假设而不是事实。
8. **`agent/error` 的语义**：第一版让出错回合清掉连击，负责人裁定这不对（出错是无效回合）。现在出错回合在结算时被跳过：连击原样保留。为了让"出错后没有 `idle`"的情况也不把标记带进下一回合，`agent/status → running` 时会清一次回合标记——这条是修正时**我加的**（负责人只要求 `errored` + 结算跳过）；如果你认为新回合开始不应重置标记，这里需要再改。

---

## 8. 未验证 / 有疑问

1. **入口接线现在有测试，但不是真 Host**：`test/watchman.test.ts` 与 `test/spin-block.test.ts` 用假 Context 驱动真实监听器，覆盖事件注册、计时器 arm/re-arm/dispose、`followup` 的消息形状、`goals.block` 的参数、连击归零与出错跳过。**覆盖不到**的仍然有三块：①`ctx.inject(['tools'], …)` 在真实 Cordis 里是"服务可用后回调"，假桩是同步调用，所以"没装 tools 时插件仍挂载"这种行为没有被证明；②真实 `agent/status` 是否每个回合只发一次 `idle`；③`ctx.interval` 在真实 Host 里的 disposer 时序。这三块要等隔离 profile 的实装验证。
2. **运行时模块解析**：`lib/*.js` 里有 3 个**值导入**——`@deepseek-ai/dsh-llm`（`createUserMessage`）、`@deepseek-ai/schemastery`（Config）、以及注册工具时用到的类型（已擦除，不算）。本包的 devDependencies 里装着同样的包，所以**link 安装**时能解析；但如果是打包安装、或 Host 的解析顺序与本仓库的 `node_modules` 不同，可能会加载到**第二份** dsh-llm。这些函数是纯函数，理论上无害，但**没有实测**。
3. **`ctx.interval` 在被 dispose 后是否可能还触发一次**：我在 tick 里先 `stop()` 再执行，若 disposer 语义是"清除已排队的回调"，这是安全的；若已经进入回调则本来就在执行。未在真实 Host 里观察过。
4. **工具 schema 的 `minimum`**：受支持子集里没有 `minimum`，所以参数约束只写在描述里、由 `execute` 抛错兜底。模型看到的是"工具执行失败"而不是参数错误，与文档"越界报错"一致，但体验不如 schema 校验。
5. **图标与详情页未在 GUI 渲染验证**：只做了静态检查（36×36、viewBox、无 script/style/image/foreignObject、614 字节）。`meta.detail` 指向 `docs/DETAIL.md`，路径存在，但页面渲染未看过。
6. **`cordis.patch.yml` 只做了 YAML 解析校验**，没有走 Loader 真正挂载（`install_bundle` 未执行，按负责人要求）。
7. **`agent/status` 在一个回合里是否严格只发一次 `idle`**：PLAN §八.2 说边沿触发；若某版本在 step 间也发 `idle`，连击会被按 step 结算。未实测。
8. **`MessageSourceMap` 增强写在根模块 `@deepseek-ai/dsh-llm` 上**（照抄官方 `dsh-tools` 的写法），`tsc` 通过、测试里消息的 `source` 也正确，但"增强是否对所有读取方可见"只在本包内验证过。
9. **`followup` 的实际到达时机**：按 `Agent.followup` 的注释（"queue an ordinary follow-up turn and wake the driver"）它开新回合；我**没有**在真实会话里观察过一条更夫提醒排到哪一轮。注释与 PLAN §八.4 已被负责人确认为正确。

---

## 9. 验收命令与结果

```text
$ npx tsc -p tsconfig.json --noEmit
(无输出，通过)

$ npm run build
> tsc -p tsconfig.json
lib/watchman.js  lib/watchman.d.ts
lib/spin-block.js  lib/spin-block.d.ts
lib/shared/{config,message,state,template}.{js,d.ts}

$ npm test
tsc -p tsconfig.test.json && node --test "lib-test/test/*.test.js"
ℹ tests 71   ℹ pass 71   ℹ fail 0
```

测试分布：

| 文件 | 条数 | 覆盖 |
|---|---|---|
| `test/state.test.ts` | 21 | 失败判定表、桶统计、连击结算（含出错回合）、按会话取间隔 |
| `test/template.test.ts` | 9 | 占位符替换、失败行整行省略、两份默认话术 |
| `test/config.test.ts` | 7 | 两个 schema 的默认值与边界拒绝 |
| `test/message.test.ts` | 5 | 消息 source/正文形状、投递容错 |
| `test/watchman.test.ts` | 16 | 入口接线：单个/重复 start、按父会话分桶、提醒渲染、部分结束、全部结束、失败补发、followup 抛错、无 start 的 end、工具覆盖（下次 arm 生效/跨会话隔离/越界拒绝/无调用者拒绝）、父 agent 不在、会话销毁清覆盖 |
| `test/spin-block.test.ts` | 13 | 入口接线：waterfall 放行、三次空转阻塞一次、不重复阻塞、有工具归零、更夫回合不动、出错回合跳过、阈值 0、无目标、目标非 active、`currentInitiator` 兜底、不可归因调用被忽略、block 失败只警告、会话销毁清状态 |
| `test/context-stub.ts` | — | 假 Context（不是测试，不被 `*.test.js` 收集） |

静态校验（临时脚本，未进仓库）：

```text
ok  : cordis.patch.yml parses; two rows; defaults match the TS constants byte for byte
ok  : locale/en.json and locale/zh.json have non-empty meta fields and resolve their detail document
ok  : package.json exports all resolve on disk; main and dsh.bundle.patch are set
ok  : icon.svg present, 614 bytes, self-contained geometry
```

## 10. 不做的

- 不做 UI 面板、设置页、预览图。
- 不引入 SQLite/存储/持久化。
- 不创建官方 schedule 任务。
- 不追加自定义 session 事件。
- 不修改官方包，不修改 `meetings/`。


