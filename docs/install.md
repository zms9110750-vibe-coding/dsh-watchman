# 安装与升级

## 前置条件

| 项 | 要求 | 依据 |
|---|---|---|
| DSH | 0.2.2-rc.2（本包只在该版本上验证） | `package.json` 的 devDependencies 版本 |
| Node | 能运行 `tsc` 与 `node --test`（本机 Node 24） | `npm test` 脚本 |
| pnpm | 用 CLI 安装时需要，DSH 的 `dsh plugin` 会把参数转给 pnpm | `@deepseek-ai/dsh/src/plugin.ts` |
| 版本 | `0.1.0-dev.0`，开发版，尚未发布正式版 | `package.json` |

## 从源码目录构建

```bash
npm install && npm run build
```

- `lib/` 不随仓库提交，必须构建后才能安装；`prepare` 脚本会在 `npm install` / `pnpm install` / `npm pack` 时自动跑一次 `build`。
- `npm run build` 依次做三件事：host 编译（`tsc -p tsconfig.json`）、client 编译并包装成 `lib/client.js`、`npm run check:client` 校验产物。
- `lib/client.js` 是浏览器半边的产物，缺失时插件页不会出现配置入口。

## 三种安装方式

| 方式 | 命令 | 语义 | 改代码后 |
|---|---|---|---|
| Plugin Manager（GUI / agent 工具） | `plugin_manager` 的 `install_bundle`，target 传本目录绝对路径 | 管理当前 profile 的依赖，写入 profile 的 `package.json` 与 patch | 需重新安装 |
| CLI（本地目录） | `dsh plugin --profile <profile> add <绝对路径>` | 等价于在 profile 里执行 pnpm `add`，DSH 会把相对路径按调用者的 cwd 锚定 | 取决于 `link:` / `file:` |
| tarball | `npm pack` 后用产物安装 | 安装的是打包快照 | 需重新打包并重装 |

### `link:` 与 `file:` 的差别

这是本地开发最容易踩的坑：

| 前缀 | 行为 | 修改源码后 |
|---|---|---|
| `link:` | 在 profile 里建立指向本目录的符号链接 | **立即生效**（仍需重启 Host 让新模块代际加载） |
| `file:` | 把目录内容**拷贝**进 profile | 不生效，必须重新安装 |

`dsh plugin` 接受 `link:` 与 `file:` 前缀，也接受直接给的绝对目录（`@deepseek-ai/dsh-plugin-manager/src/operations.ts` 的 `anchorPathSpec` 识别这两个前缀）。Plugin Manager 安装本地目录走的是 link 语义，因此它安装后改源码即可生效；反过来，`files` 白名单对链接目录不生效，目录里有什么就会被读到什么。

### tarball

仓库已接入组织共享发布工作流（`ci` / `dev` / `pre` / `rc`），但当前尚未发布正式版；下面仍以本地 `npm pack` 演示产物：

```bash
npm pack            # 生成 @local-dsh-watchman-0.1.0-dev.0.tgz
```

该 tarball 与发布流水线产出的 Release 附件是同一份内容（`lib/`、`cordis.patch.yml`、`locale/`、`docs/`、`icon.svg`、`README.md`）。之后用 Plugin Manager 或 `dsh plugin add <tarball 路径>` 安装。

## 装好之后

| 检查点 | 期望 |
|---|---|
| 插件列表 | 出现两行：`watchman` 与 `spin-block` |
| 每行的「配置」 | 能打开各自页面：间隔 + 提醒正文 / 阈值 + 阻塞正文 |
| 运行状态 | 两行都显示运行中 |
| 文件 | `lib/watchman.js`、`lib/spin-block.js`、`lib/client.js` 都存在 |

## 升级

```bash
npm install && npm run build
dsh plugin --profile <profile> add <本目录绝对路径>   # 或重新走 Plugin Manager
# 重启 DSH
```

必须重启的原因：`dsh.client` 与包清单只在 entry 启动时读取，"单独改 `package.json` 不会被观察到"；client bundle 的 revision 也在启动时计算。

## 卸载

```bash
dsh plugin --profile <profile> remove @local/dsh-watchman
# 或用 Plugin Manager 的 remove_bundle
```

两行配置与 client 半边随包一起消失；插件写在会话里的历史消息不受影响。

## 未在本机核实的部分

- `dsh plugin` 的具体子命令形态由 pnpm 决定（`add` / `remove` 直接传给 pnpm）；本文只依据 `@deepseek-ai/dsh` 0.2.2-rc.2 的 `src/plugin.ts` 与 `@deepseek-ai/dsh-plugin-manager/src/operations.ts` 的源码，没有在本机跑过完整安装链路。
- 共享发布工作流尚未在本仓库实际演练；正式版需要从 rc 生成的草稿 Release 手动发布。
