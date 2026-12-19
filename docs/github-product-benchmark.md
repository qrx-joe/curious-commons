# 好奇公社 · GitHub 对标与两笔互助原型

现有比赛版已经能证明一件事。正确的人可以结算一次，提前、越权和重复结算都会被拒。产品还差一步。B 帮完 A 获得 5 分以后，能不能用这些积分得到另一位成员的帮助？这对应原 PRD 里的跨人回报假设。

第一轮按产品形态找参照，做出两笔互助原型。第二轮按状态机对照链上悬赏与托管项目的合约，结论落在多任务合约 [`FavorBoard.vy`](../contracts/FavorBoard.vy)。

[打开两笔互助原型](credit-loop.html) · [当前比赛版与实跑证据](../README.md)

## 对标结论

| 项目 | 可借鉴的做法 | 适用范围与维护观察 |
| --- | --- | --- |
| TimeOverflow | 同一时间银行内同时支持供需信息、为服务记账和个人账单。借鉴「提供帮助获得余额，再用余额发起求助」。 | 最接近好奇公社的积分用途。现有项目为 Rails 时间银行系统，AGPL-3.0。`develop` 提交源在本次查阅时的最新记录为 2026-12-15。 [源码与 README](https://github.com/coopdevs/timeoverflow) · [提交记录](https://github.com/coopdevs/timeoverflow/commit/35bb21363d20207023a5e66b1b5e40a7bac814d4) |
| Algora | 用 GitHub Issue 承载悬赏需求，跟踪对应 PR，评价交付后再发放奖励。借鉴「任务写明交付标准，确认时能核对交付」。 | 适合作为验收流程参照，现有实现依赖 GitHub App 与支付流程，AGPL-3.0。`main` 提交源最新记录为 2026-07-18。 [源码与 README](https://github.com/algora-io/algora) · [悬赏流程](https://github.com/algora-io/algora/blob/main/priv/content/docs/bounties/in-your-own-repos.md) · [提交记录](https://github.com/algora-io/algora/commit/74a49d7728400152f5d640ac8d461e6664b7c2eb) |
| Open Collective | 将费用提交、批准和付款分开，资金不足会等待，拒绝可以说明原因。借鉴「状态、余额和拒绝原因可复查」。 | 适合作为账本与状态反馈参照。API 使用 GraphQL 和 PostgreSQL，MIT。`main` 提交源最新记录为 2026-12-18。 [API 源码与许可](https://github.com/opencollective/opencollective-api) · [费用处理流程](https://github.com/opencollective/documentation/blob/main/collectives/spending-money/README.md) · [提交记录](https://github.com/opencollective/opencollective-api/commit/9dda93ff0a42aec417c3e9668589c906d4c5ab90) |

许可证与提交时间于 2026-12-19 查阅。原型采用这些项目的流程思路，代码独立编写。星标与提交时间只能反映仓库活动的一部分。

## 按规则对照

第二轮读的是合约源码。对照之后，比赛版缺的不是代码量，而是几条同类项目都有的规则。

| 同类项目的做法 | 比赛版现状 | `FavorBoard.vy` 的对应规则 |
| --- | --- | --- |
| 多条任务共用一本账，报酬从余额扣入托管。`agent-bounty-escrow` 的 `createTask` 随发布锁定价金，`acceptTask` 不允许发布者自己接单。`utopia` 把锁定、释放和退款记成三种流水。 | 合约部署即唯一任务，5 分在部署时预置。 | `publish()` 从成员余额扣除报酬，`escrow_total` 汇总所有任务的托管。成员名单和迎新积分在部署时给出。 |
| 先交付，再验收。`StandardBounties` 由 `fulfillBounty` 记录一次带说明的提交，`acceptFulfillment` 通过后才付款。 | 没有交付环节，A 直接确认。 | `submit()` 必须附一条说明，`confirm()` 只接受已交付的任务。交付后发布者不能再取消。 |
| 到期有出口。`LexLockerV2` 的 `withdraw` 在约定时间之后把未付部分退回存款人，`agent-bounty-escrow` 的 `refundExpired` 退回过期任务。 | A 不确认，积分一直留在托管。 | 截止时间过后发布者可以 `cancel()` 取回。交付后超过确认时长，帮忙者可以 `settle_after_timeout()`。 |
| 取消会退款，每次变化都留事件。`agent-bounty-escrow` 的 `cancelTask` 退款给发布方，`StandardBounties` 的 `drainBounty` 让发布方取回资金。 | 没有取消，也没有事件。 | `cancel()`，六种状态事件。 |
| 帮忙的人中途可以退出。`CampusBridge` 规定招募期内退出时任务恢复招募，托管不动。 | 认领后帮忙者无法退出，A 不确认时积分一直留在托管。 | `abandon()` 让已认领的任务回到待认领，报酬留在托管，截止时间不变。 |

2026-12-19 按默认分支的最新提交阅读合约源码、账本类型定义和规则文档。[StandardBounties](https://github.com/Bounties-Network/StandardBounties)（MIT，`master` 最新提交 2019-12-19）· [提交记录](https://github.com/Bounties-Network/StandardBounties/commit/c9dcf0aea241dd0e16a081fe4455210fd14622a0) · [LexLockerV2](https://github.com/lexDAO/LexLockerV2)（GPL-3.0，`main` 最新提交 2022-03-11）· [提交记录](https://github.com/lexDAO/LexLockerV2/commit/5c7ea7a3a7860c9f14cb1ab6956f73e6a3005479) · [agent-bounty-escrow](https://github.com/CrimsonCap0/agent-bounty-escrow)（未声明许可证，`main` 最新提交 2026-08-05）· [提交记录](https://github.com/CrimsonCap0/agent-bounty-escrow/commit/50a85269c4f5651e0f5f338b666d54db0d19da57) · [CampusBridge](https://github.com/X-Immortal/CampusBridge)（未声明许可证，`main` 最新提交 2026-12-11）· [提交记录](https://github.com/X-Immortal/CampusBridge/commit/37d535902b97acf2923a74fefdece15c8a825053) · [utopia](https://github.com/xuxuezhou/utopia)（未声明许可证，`main` 最新提交 2026-07-16）· [提交记录](https://github.com/xuxuezhou/utopia/commit/27a157d397a232eed044b1f509b9412fc56bab7f)。五个项目只用于对照流程，`FavorBoard.vy` 独立编写，没有复用它们的代码。

## 原型如何走完

两件小事都来自校园场景。A 请 B 试玩网页，要求反馈一处卡点。之后 B 请 C 校对英文简介，要求反馈一处修改建议。原型用 A、B、C 三个模拟成员和同一笔 5 分来演示。

| 到了哪一步 | A 可用 | B 可用 | C 可用 | 托管 | 合计 |
| --- | ---: | ---: | ---: | ---: | ---: |
| A 的试玩任务已预置 | 0 | 0 | 0 | 5 | 5 |
| B 认领，A 确认试玩 | 0 | 5 | 0 | 0 | 5 |
| B 用这 5 分发布校对任务 | 0 | 0 | 0 | 5 | 5 |
| C 认领，B 确认校对 | 0 | 0 | 5 | 0 | 5 |

「模拟流水与规则检查」可直接尝试 B 在余额不足时发布，以及 A 重复结算试玩。观察拒绝后两笔任务的状态、可用余额和托管量。角色切换只选择操作者。原型的账本和状态在浏览器内存中执行，供体验和讨论。

## 落地顺序与验收

1. **先验证这条跨人链。** 在已有小群按 PRD 跑一轮人工互助，观察有没有人帮完一次后主动发起下一次求助。数字能在原型里转动，真实参与意愿还需观察。
2. **共享账本已在本地合约跑通。** `FavorBoard.vy` 按任务 ID 存储状态和托管，发布时从余额扣入，结算时记给帮忙者。[`check_favor_board.py`](../tests/check_favor_board.py) 在同一实例上验证两次成功结算、余额不足、冒名交付、重复结算和窗口未到时的自助结算，每一步都核对「余额合计 + 托管 = 成员数 × 迎新积分」，结果见 [README](../README.md#多任务合约)。
3. **交付、超时和取消已随合约写入，争议处理仍待试点。** 原计划等试点暴露验收问题后，再加轻量的结果说明和待验收状态。对照同类项目后，这三条规则提前写进了合约：帮忙者交付时附一条说明，任务进入确认阶段。它们是否合用要看真实案例。LexLockerV2 那种由第三方裁决争议的做法没有做，等出现实际争议再定规则。

跨人回报、任务履约和成员愿不愿参与是三个不同的问题。这个原型验证可演示的积分和角色流程。业务价值仍由真实互助结果判断。
