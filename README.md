# 更夫（dsh-watchman）

一个 DSH Host 插件包：子 ai 长时间运行时提醒主会话；目标连续空转时把它阻塞。两个入口互不依赖，可单独启用。

## 两个入口

| 入口 | 作用 | profile 行 |
|---|---|---|
| `watchman` | 一批子 ai 跑太久时，按固定间隔往父会话注入提醒 | `@local/dsh-watchman` |
| `spin-block` | 目标连续多轮被叫去推进却没有工具调用时，阻塞该目标 | `@local/dsh-watchman/spin-block` |

## 安装

```bash
npm install && npm run build
dsh plugin --profile <profile> add <本目录绝对路径>
# 重启 DSH 后，插件页出现两行
```

`lib/` 不随仓库提交；`prepare` 会在 `npm install` / `pnpm install` 时自动编译一次。三种安装方式与 `link:` / `file:` 的差别见 [docs/install.md](docs/install.md)。

## 配置

界面入口：**插件 → 更夫 → 每一行的「配置」**。每行一页，各自一个保存按钮。

| 行 | 字段 | 默认 | 约束 |
|---|---|---|---|
| `watchman` | `intervalMinutes` | `5` | 整数 ≥ 1，单位分钟 |
| `watchman` | `message` | 内置更夫话术 | 非空；支持 `{{elapsed}}` `{{running}}` `{{failed}}` |
| `spin-block` | `threshold` | `6` | 整数 ≥ 0；`0` 表示关闭 |
| `spin-block` | `message` | 内置空转话术 | 非空；支持 `{{threshold}}` |

字段都是 `.volatile()`：保存后写入 profile 的 `cordis.patch.yml`，直接提交到运行中的配置引用，**不重载插件**。也可以手改 patch 文件，但手改普通字段会触发重载。

## 开发

| 命令 | 作用 |
|---|---|
| `npm run build` | host 构建 + client 构建 + `check:client` |
| `npm run build:host` | 只编译 `src/` 到 `lib/` |
| `npm run build:client` | 只编译 `client/` 并包装成 `lib/client.js` |
| `npm run check:client` | 校验 `lib/client.js` 的模块加载包装与 purity |
| `npm test` | `node:test`，81 条 |

## 文档

| 文档 | 内容 |
|---|---|
| [docs/install.md](docs/install.md) | 安装、升级、卸载、版本 |
| [docs/behavior.md](docs/behavior.md) | watchman 状态机、spin-block 判定、失败判定、投递语义 |
| [docs/limits.md](docs/limits.md) | 已知限制与设计取舍 |
| [docs/DETAIL.md](docs/DETAIL.md) | 插件详情页用的三行说明 |
| [meetings/防止子ai卡死/](meetings/防止子ai卡死/) | 设计过程与依赖方案 |

## 代码结构

| 路径 | 职责 |
|---|---|
| `src/watchman.ts` | 入口一：监听子 agent 生命周期、计时、注入；含 `set_watchman_interval` 工具 |
| `src/spin-block.ts` | 入口二：回合计数、阈值阻塞、注入空转话术 |
| `src/shared/state.ts` | 子 ai 桶、失败判定、连击结算、按会话取间隔（纯函数） |
| `src/shared/template.ts` | 占位符渲染与失败行省略（纯函数） |
| `src/shared/message.ts` | `MessageSourceMap` 扩展、消息构造、投递容错 |
| `src/shared/config.ts` | 两个 Config schema、默认话术 |
| `client/index.tsx` | Client 半边：每行一个 `plugins.row.config` 配置页 |
| `test/*.test.ts` | 纯函数测试 + 假 Context 的入口级测试 + 打包契约测试 |
