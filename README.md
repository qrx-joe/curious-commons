# 好奇公社 Curious Commons

好奇公社让同一个社区的人互相搭把手。川大 Vyper Mini 黑客松演示一个例子：A 请人用手机试玩网页 10 分钟，B 认领，A 确认后 B 收到 5 个演示积分。

## 复现核心规则

在项目根目录运行。首次运行需要联网获取 Python 3.12 和依赖。

```bash
uv run --no-project --python 3.12 --with vyper==0.4.3 --with titanoboa==0.2.8 python tests/check_tiny_favors.py
```

[`TinyFavors.vy`](contracts/TinyFavors.vy) 的部署者为 A。`claim()` 接受其他模拟地址的首次认领。`complete()` 只接受 A 对已认领任务的确认，在同一次执行中清零托管、给认领者记账并推进状态。所有入口都无需附带原生币。

### 本地实跑

2026-12-19 15:35（北京时间），Vyper `0.4.3`，Titanoboa `0.2.8`。同一模拟合约实例 `0xC6Acb7D16D51f72eAA659668F30A40d87E2E0551` 实际读取如下。

| 步骤 | 执行结果 | 状态 | 认领者 | 托管 | B 余额 |
| --- | --- | --- | --- | ---: | ---: |
| T0 · A 部署 | 成功 | OPEN | 零地址 | 5 | 0 |
| T1 · A 提前确认 | 拒绝 `not claimed` | OPEN | 零地址 | 5 | 0 |
| T2 · A 自己认领 | 拒绝 `self claim` | OPEN | 零地址 | 5 | 0 |
| T3 · B 认领 | 成功 | CLAIMED | B | 5 | 0 |
| T4 · B 确认 | 拒绝 `only requester` | CLAIMED | B | 5 | 0 |
| T5 · A 确认 | 成功 | SETTLED | B | 0 | 5 |
| T6 · A 重复确认 | 拒绝 `not claimed` | SETTLED | B | 0 | 5 |
| T7 · C 再认领 | 拒绝 `not open` | SETTLED | B | 0 | 5 |

该次模拟的 A 为 `0xd13f0Bd22AFF8176761AEFBfC052a7490bDe268E`，B 为 `0xA73d7cddCf77c00827459f986bf828999B58C6Fe`，C 为 `0x1fb0aF040B7bbA2A6f69e77DA9C0dCb7785b3A3B`。A、C 全程 0 分，每步 `托管 + B 余额 = 5`。自动脚本会输出本次实际地址，并对每次回退重新读取所有关键字段。

### Remix VM 复现路径

Remix VM 路径待实跑。

1. 打开 [Remix Vyper 插件](https://remix.ethereum.org/#activate=vyper)，新建 `TinyFavors.vy`，用 Vyper `0.4.3` 编译。
2. 在 Deploy & Run 选择 Remix VM。以模拟账户 A 在 Value 为 0 时部署，记下 B 的地址。后续保持同一个合约实例。
3. 展开实例，读 `status()`、`claimant()`、`escrow()` 和 `balance_of(B)`。换 B 调用 `claim()`，换回 A 调用 `complete()`。
4. 保持 A 再调用 `complete()`，记录拒绝并重读 B 余额和托管。若插件在预检阶段提示回退，按预检记录。

## 演示边界

积分为模拟记账，试玩是否真实发生由请求者判断。如果 A 一直不确认，积分留在托管中。跨成员回报是假设，需要另行验证。这个版本用于单任务、本地演示。

产品与验收来源为《好奇公社产品需求文档》《好奇公社技术规范与智能体执行单》和《Vyper 校园 Mini 黑客松｜四川大学站》参赛指南。合约与测试由 Codex 根据项目接口和验收表实现，版本语法参照 [Vyper 0.4.3 文档](https://docs.vyperlang.org/en/v0.4.3/control-structures.html)。
