# 好奇公社 Curious Commons

好奇公社让同一个社区的人互相搭把手。川大 Vyper Mini 黑客松演示一个例子：A 请人用手机试玩网页 10 分钟，B 认领，A 确认后 B 收到 5 个演示积分。

[好奇公社大白话说明](docs/project-explained.md)介绍完整业务流程，以及网页、Python 和 Vyper 各自负责什么。

## 打开网页演示

在项目根目录启动本地服务，然后访问 [http://127.0.0.1:8000/](http://127.0.0.1:8000/)。

```bash
uv run --no-project --python 3.12 --with vyper==0.4.3 --with titanoboa==0.2.8 python serve.py
```

点工作台标题旁的「重新开始演示」，进入新的待认领任务，托管 5 分、B 到账 0 分。以默认的 B 点击「认领任务」，在身份栏选择 A，再点「确认完成并结算」。完成后点「查看执行记录」，在下方用测试账号 A 点击「尝试结算」。拒绝后账本应显示托管 0、B 到账 5，记录中有实际拒绝原因。

每次重开都会部署新的本地合约，执行记录从本轮开始。其他打开的工作台标签页可刷新读数来同步新一轮。端口被占用时可传 `--port 8001`，按终端给出的地址访问。

[`web/design.html`](web/design.html) 双击即可打开设计规范。双击 [`web/index.html`](web/index.html) 也可离线预览界面，执行合约操作需要上面的本地服务。浏览器使用原生 HTML、CSS 和 JavaScript，静态资源随项目提供。

复查网页服务的输入校验、并发结算与重开行为：

```bash
uv run --no-project --python 3.12 --with vyper==0.4.3 --with titanoboa==0.2.8 python -m unittest discover -s tests -p test_web.py
```

如果要复用本次在项目内准备的缓存，PowerShell 下先设置 `UV_CACHE_DIR` 为 `.uv-cache`、`UV_PYTHON_INSTALL_DIR` 为 `.uv-python` 的绝对路径，然后在 `uv run` 后加入 `--offline`。

### 浏览器实跑

2026-12-19 在桌面 Chrome 实际点击完成验收，最后一步使用 B 再认领。观察到 A 重复结算被拒绝，账本保持托管 0、B 到账 5，同一实例在重新加载页面后可继续读取。验证键盘操作、断连后刷新、离线打开设计文档、320–1440 px 布局。两个并发的 A 结算请求只成功一次，另一请求返回 `409` 和 `not claimed`。窄屏首屏调整渐变后，抽样覆盖的文字对比度达到对应阈值。

工作台改版后，在独立本地实例复跑主按钮路径，检查切换身份时没有产生合约调用，结算和重复结算拒绝均有实际读数。复查展开后的验证动作、键盘选择、断连恢复，以及 320–1440 px 下的账本标题对比与横向溢出。

交互复审再次使用 Chrome 通过 T0–T7。角色不匹配时主动作被拦截；更换任务身份不会发出写请求，测试账号与任务身份各自独立。结算后键盘焦点进入结果，打开执行记录时焦点进入记录标题。完成态和等待确认态均在窄屏复核。

重开功能在 Chrome 实跑两次完整结算。重开后模拟合约地址变化、默认选择 B、账本回到 5 分托管与 0 分到账。旧标签页的重开和认领请求均未改变新任务，重开响应中断后手动刷新也能恢复正确读数。

两笔互助原型是独立页面，不经过本地服务。2026-12-19 在 Chrome 实跑：B 零余额发布和 A 重复结算均被拒，账本保持不变；A→B→C 走完后 C 到账 5 分，每步操作后「可用余额 + 托管」仍为 5；重开回到起点。320、390、768 px 下无横向溢出，按钮与身份选项的点击区域不小于 44 px，全程无脚本错误。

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

积分为模拟记账，试玩是否真实发生由请求者判断。如果 A 一直不确认，积分留在托管中。跨成员回报是假设，需要另行验证。这个版本用于单任务、本地演示。[GitHub 对标与两笔互助原型](docs/github-product-benchmark.md)列出参照项目，并用 A、B、C 三个模拟成员演示同一笔 5 分的两次流转；原型只在浏览器内存中运行，不连接合约。

产品与验收来源为《好奇公社产品需求文档》《好奇公社技术规范与智能体执行单》和《Vyper 校园 Mini 黑客松｜四川大学站》参赛指南。合约与测试由 Codex 根据项目接口和验收表实现，版本语法参照 [Vyper 0.4.3 文档](https://docs.vyperlang.org/en/v0.4.3/control-structures.html)。

## 协作与交接

- [To do · 本轮检查表](docs/to-do.md)
- [Next to do · 路演与表单文案](docs/next-to-do.md)
- [Communicating · AI 协作记录](docs/communicating.md)
- [Advice · 建议与未确认事项](docs/advice.md)
- [技术规范 · 选型、职责、接口和素材来源](docs/technical-standards.md)
