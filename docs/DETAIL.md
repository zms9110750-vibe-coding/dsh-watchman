子 ai 跑太久时提醒主会话；目标连续空转时把它阻塞。配置在「插件 → 更夫 → 详情页」里改。
- **watchman**：每 `intervalMinutes` 分钟向父会话注入一条更夫提醒。
- **spin-block**：目标连续 `threshold` 轮没有发起工具调用就阻塞它。

| 字段 | 默认 | 约束 |
|---|---|---|
| `watchman.intervalMinutes` | 5 | 整数 ≥ 1，单位分钟 |
| `watchman.message` | 内置更夫话术 | 非空 |
| `spin-block.threshold` | 6 | 整数 ≥ 0；0 = 关闭 |
| `spin-block.message` | 内置空转话术 | 非空 |

完整说明见 [README](https://github.com/zms9110750-vibe-coding/dsh-watchman/blob/master/README.md)
