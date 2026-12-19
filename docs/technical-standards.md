# 技术规范 · 好奇公社比赛版

## 选型与参考

| 层 | 选型 | 原因与代价 |
| --- | --- | --- |
| 合约 | Vyper 0.4.3，无外部合约依赖 | 保持接口与赛事工具匹配，部署、认领和结算都可从终端独立验证。 |
| 本地执行 | Python 3.12 + Titanoboa 0.2.8，使用 `uv` | 执行真实编译后的本地 EVM 字节码，可以脚本化验证回退。首次获取依赖需要网络，实例与记录随本地进程结束。 |
| 浏览器适配 | Python 标准库 HTTP 服务 | 把模拟账户映射和本地读数隔离在适配层，浏览器无需钱包。适配层用于单机演示，账户选择可由同一操作者切换。 |
| 界面 | 原生 HTML、CSS、JavaScript，系统字体，本地 WebP | 无前端构建步骤与远程字体依赖。任务状态仍以合约为准，CSS 自定义属性集中维护视觉参数。 |

- **Open Design（Apache-2.0）**的公开仓库及发布页均可查。参考 Apple 条目的展示区与操作区分层、平静的页面和节制的强调色。项目自有实现，使用本地 CSS。 [Open Design 许可](https://github.com/nexu-io/open-design/blob/main/LICENSE) · [发布记录](https://github.com/nexu-io/open-design/releases) · [Apple 条目](https://github.com/nexu-io/open-design/blob/main/design-systems/apple/DESIGN.md)
- **TimeOverflow（AGPL-3.0）**是相近的时间银行产品，包含成员服务与账目、角色，以及运营侧功能。参考成员操作与账本可分别查看的结构。本轮采用一次性积分托管，不按耗时计价。 [TimeOverflow 项目](https://github.com/coopdevs/timeoverflow) · [许可证](https://github.com/coopdevs/timeoverflow/blob/master/LICENSE)
- StandardBounties（MIT）、LexLockerV2（GPL-3.0）、`agent-bounty-escrow`、`CampusBridge` 和 `utopia`（后三个未声明许可证）用于对照交付、验收、到期取回、取消退款、中途退出和争议锁定的流程。只参照流程，没有复用代码，出处与核对时间见 [GitHub 对标](github-product-benchmark.md#按规则对照)。
- **Karrot**展示了小组如何组织线下志愿活动。其活动与参与条件为后续真实试点的产品参考。 [Karrot 官方项目说明](https://dev.karrot.world/)
- **Remix 与 Titanoboa**都能复现合约。Remix 网页的 Vyper 编译默认依赖远程服务，本轮以 Titanoboa 支持可脚本化验收和浏览器演示。直接依赖版本固定，传递依赖由 `uv` 解析。 [Remix Vyper 编译文档](https://remix-ide.readthedocs.io/en/latest/vyper.html) · [Titanoboa 执行说明](https://github.com/vyperlang/titanoboa) · [Vyper 0.4.3](https://docs.vyperlang.org/en/v0.4.3/control-structures.html)

## 职责与扩展点

1. [`TinyFavors.vy`](../contracts/TinyFavors.vy) 维护任务状态、认领者、托管积分与余额。权限和状态检查都发生在合约内，接口与 T0–T7 对应。
2. [`serve.py`](../serve.py) 负责模拟地址、请求校验、部署合约及输出状态。锁覆盖单次执行、重开、日志入队和读数快照。合约部署成功后切换到新一轮，当前轮最近 12 条操作保留在内存中。进程仅绑定 `127.0.0.1`。
3. [`web/app.js`](../web/app.js) 处理加载、刷新和反馈。合约拒绝以 HTTP `409` 传回理由与回退后快照。请求超时后手动读取实际状态，写操作不自动重试。
4. [`web/styles.css`](../web/styles.css) 维护颜色、几何和复用组件。独立的[设计规范 HTML](../web/design.html)展示相同视觉值和控件状态。
5. [`FavorBoard.vy`](../contracts/FavorBoard.vy) 是比赛版之后新增的多任务合约，只由任务板页面使用。部署参数为成员名单、迎新积分、招募时长和确认时长。任务按 ID 存储，报酬从发布者余额扣入托管，结算时记给帮忙者，取消时退回。[`check_favor_board.py`](../tests/check_favor_board.py) 在同一实例执行 S0–S17，每步重读全部余额并核对「余额合计 + 托管 = 成员数 × 迎新积分」。
6. [`board.py`](../board.py) 为任务板提供独立的模拟环境、四个身份、请求校验和读数快照，带自己的锁，最近 60 条操作保留在内存中。标题和交付说明先按合约的字节上限校验，过期会话和并发重开沿用比赛版的做法。`serve.py` 只增加三条静态文件映射和 `/api/board` 路由，原单任务逻辑不变。

`GET /api/state` 返回 `session`、`contract`、`accounts`、`status`、`claimant`、`escrow`、`balances` 和 `history`。`POST /api/action` 接受 `role`（`A` 或 `B`）与 `action`（`claim` 或 `complete`），返回最新一次操作的 `result` 和 `state`。`result.reason` 来自回退信息，成功时为 `null`。浏览器写操作携带当前 `session`，旧调用脚本仍可省略此字段以操作当前会话。

`POST /api/restart` 接受 `session`，成功后返回含新会话与合约地址的 `state`。两个写入口都拒绝过期会话，返回 HTTP 409、`error: session changed` 和当前状态。HTTP 400/403/415 分别覆盖输入、来源和内容类型错误。

`GET /api/board` 返回任务板的 `session`、`contract`、`now`、`skips`、`accounts`、`balances`、`escrow`、`supply`、`tasks` 和 `history`。`POST /api/board/action` 接受 `role`（`A` 到 `D`）、`action`（`publish`、`fast_forward`、`claim`、`submit`、`confirm`、`settle_after_timeout`、`cancel`、`abandon`），任务动作带 `task`，发布带 `title` 与 `reward`，交付带 `note`。两个任务板写入口都要求 `session`，缺失时返回 HTTP 400。发布成功后，`result.task` 与执行记录使用合约返回的编号。字段、任务编号、报酬和文字长度先在服务端校验，超长文字返回 HTTP 400 和 `text too long`，合约拒绝以 HTTP 409 返回 `result.reason`。

修改视觉时优先改共享 CSS。修改演示动作时检查前端提示、适配响应和浏览器关键路径。多任务的状态模型与验收已在 `FavorBoard.vy` 和 S0–S17 确定，任务板沿用比赛版的会话编号做法：重开部署新合约并更换编号，旧标签页的写请求返回 `session changed`。当前单机共享会话为演示环境。

## Web 与可访问性

- 身份选择采用带 `fieldset` 和 `legend` 的原生 radio；关键操作提供可见焦点、至少 44 px 的点击高度和减少动态效果设置。 [Apple HIG 按钮](https://developer.apple.com/design/human-interface-guidelines/buttons) · [分段控件](https://developer.apple.com/design/human-interface-guidelines/segmented-controls)
- 状态有文字标签，操作结果进 `role=status`，读数图像不承担信息。文字对比、状态信息、焦点可见和触控目标参照 WCAG 2.2。实际浏览器覆盖见 [README](../README.md)。 [WCAG 2.2](https://www.w3.org/TR/WCAG22/)

## 主视觉来源

内置 ImageGen 生成，保存为 [`web/assets/mutual-aid.webp`](../web/assets/mutual-aid.webp)。项目使用缩放和 WebP 编码后的素材。

```text
Create an original sophisticated editorial still-life photograph for the right-side hero artwork of a Chinese campus mutual-help web app, Curious Commons, Apple-inspired product-photography craft without any Apple visual identity. Wide landscape around 3:2. Inside a dark, almost black evergreen studio space, show two curving sculpture-like blocks carved from stacked warm cream paper layers, one reaching diagonally from lower left, the other from upper right, both gently cupped toward the center as a visual metaphor for two people helping. At their center stands a single small burnished tangerine-orange round token, no inscriptions, with a dramatic narrow high-light edge. Objects are tactile, clever and minimalist. A single soft warm spotlight from upper left, subdued shadows. Entire backdrop including all outer edges is dark evergreen (#102923), no horizon or bright patch at edges, so artwork can blend into that same website header color. Objects favor the center-right and stay within safe margins. No human figures, no legible text, no letters, no marks, no labels, no logos, no UI. Polished high-end analog film still with subtle grain, medium contrast, flat enough background for a gradient blend, no collage.
```
