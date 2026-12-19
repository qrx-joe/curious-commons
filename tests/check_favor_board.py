"""Run one shared-credit favor board end to end in Titanoboa."""

from datetime import datetime
from importlib.metadata import version
from pathlib import Path

import boa


CONTRACT = Path(__file__).resolve().parents[1] / "contracts" / "FavorBoard.vy"
ZERO = "0x" + "0" * 40
OPEN, CLAIMED, SUBMITTED, SETTLED, CANCELLED = range(5)
WELCOME, RECRUIT, CONFIRM = 10, 86400, 86400


def main():
    a, b, c, d = (boa.env.generate_address() for _ in range(4))
    with boa.env.prank(a):
        board = boa.load(str(CONTRACT), [a, b, c], WELCOME, RECRUIT, CONFIRM)

    print(f"{datetime.now().astimezone().isoformat(timespec='seconds')} | "
          f"Vyper {version('vyper')} | Titanoboa {version('titanoboa')}")
    print(f"contract={board.address} A={a} B={b} C={c} D={d}")

    def check(step, expected, outcome):
        # Read every balance again after each action, including rejected calls.
        actual = tuple(board.balance_of(member) for member in (a, b, c, d))
        escrow = board.escrow_total()
        held = sum(board.tasks(i).reward for i in range(board.task_count())
                   if board.tasks(i).status in (OPEN, CLAIMED, SUBMITTED))
        assert actual == expected, (step, actual, expected)
        assert held == escrow, (step, held, escrow)
        assert sum(actual) + escrow == board.supply() == 3 * WELCOME
        print(f"{step} PASS {outcome} | A={actual[0]} B={actual[1]} C={actual[2]} D={actual[3]} "
              f"escrow={escrow}")

    def reject(sender, action, reason):
        with boa.env.prank(sender), boa.reverts(reason):
            action()

    def last_event():
        # get_logs() describes the most recent call, so read it right after the transition.
        logs = board.get_logs()
        assert len(logs) == 1, logs
        return logs[0]

    start = (10, 10, 10, 0)
    check("S0", start, "deploy: A, B, C are members with 10 credits each, D is not a member")

    reject(d, lambda: board.publish("外部任务", 5), "not a member")
    reject(a, lambda: board.publish("帮忙搬家", 0), "reward required")
    reject(a, lambda: board.publish("帮忙搬家", 99), "insufficient credits")
    reject(a, lambda: board.publish("", 5), "title required")
    check("S1", start, "publish rejected for a non-member, zero reward, low balance or empty title")

    with boa.env.prank(a):
        first = board.publish("帮我用手机试玩网页", 5)
    event = last_event()
    assert first == 0 and type(event).__name__ == "TaskPublished" and event.reward == 5
    assert board.tasks(first).deadline == boa.env.timestamp + RECRUIT
    check("S2", (5, 10, 10, 0), "A publishes task 0 for 5 credits, which leave A and wait in the task")

    reject(a, lambda: board.claim(first), "self claim")
    reject(d, lambda: board.claim(first), "not a member")
    reject(c, lambda: board.claim(99), "no such task")
    check("S3", (5, 10, 10, 0), "claim rejected for the requester, a non-member or an unknown task")

    with boa.env.prank(b):
        board.claim(first)
    assert type(last_event()).__name__ == "TaskClaimed"
    assert (board.tasks(first).status, board.tasks(first).helper) == (CLAIMED, b)
    reject(c, lambda: board.claim(first), "not open")
    reject(a, lambda: board.confirm(first), "not submitted")
    check("S4", (5, 10, 10, 0), "B claims; a second claim and an early confirmation are rejected")

    reject(a, lambda: board.submit(first, "A 冒充交付"), "only helper")
    reject(b, lambda: board.submit(first, ""), "note required")
    check("S5", (5, 10, 10, 0), "delivery rejected from A or with an empty note")

    with boa.env.prank(b):
        board.submit(first, "试玩 10 分钟，卡在登录页")
    assert type(last_event()).__name__ == "TaskSubmitted"
    delivered = board.tasks(first)
    assert (delivered.status, delivered.note, delivered.submitted_at) == (
        SUBMITTED, "试玩 10 分钟，卡在登录页", boa.env.timestamp)
    reject(a, lambda: board.cancel(first), "cannot cancel")
    check("S6", (5, 10, 10, 0), "B delivers a note; A can no longer cancel the task")

    reject(b, lambda: board.settle_after_timeout(first), "confirmation window open")
    boa.env.time_travel(seconds=CONFIRM - 1)
    reject(b, lambda: board.settle_after_timeout(first), "confirmation window open")
    check("S7", (5, 10, 10, 0), "self-settlement rejected while the confirmation window is open")

    boa.env.time_travel(seconds=1)
    reject(a, lambda: board.settle_after_timeout(first), "only helper")
    with boa.env.prank(b):
        board.settle_after_timeout(first)
    event = last_event()
    settled = board.tasks(first)
    assert (settled.status, settled.closed_by) == (SETTLED, b)
    assert type(event).__name__ == "TaskSettled" and event.after_timeout
    check("S8", (5, 15, 10, 0), "A never answers: B settles alone after the window and receives 5")

    reject(a, lambda: board.confirm(first), "not submitted")
    reject(b, lambda: board.settle_after_timeout(first), "not submitted")
    check("S9", (5, 15, 10, 0), "a settled task cannot be confirmed or settled again")

    with boa.env.prank(b):
        second = board.publish("帮我校对英文简介", 5)
    assert second == 1
    check("S10", (5, 10, 10, 0), "B spends the earned 5 credits on task 1")

    with boa.env.prank(c):
        board.claim(second)
        board.submit(second, "简介第 2 句的时态已改")
    with boa.env.prank(b):
        board.confirm(second)
    event = last_event()
    assert (board.tasks(second).status, board.tasks(second).closed_by) == (SETTLED, b)
    assert type(event).__name__ == "TaskSettled" and not event.after_timeout
    check("S11", (5, 10, 15, 0), "C delivers and B confirms: the same 5 credits reach a third member")

    with boa.env.prank(c):
        third = board.publish("帮我搬一箱书", 5)
    boa.env.time_travel(seconds=RECRUIT)
    reject(b, lambda: board.claim(third), "past deadline")
    with boa.env.prank(c):
        board.cancel(third)
    assert (board.tasks(third).status, board.tasks(third).closed_by) == (CANCELLED, c)
    check("S12", (5, 10, 15, 0), "nobody claims before the deadline: C takes the 5 credits back")

    with boa.env.prank(a):
        fourth = board.publish("陪我练十分钟答辩", 5)
    with boa.env.prank(b):
        board.claim(fourth)
    reject(c, lambda: board.abandon(fourth), "only helper")
    with boa.env.prank(b):
        board.abandon(fourth)
    assert type(last_event()).__name__ == "TaskAbandoned"
    assert (board.tasks(fourth).status, board.tasks(fourth).helper) == (OPEN, ZERO)
    check("S13", (0, 10, 15, 0), "B steps back: task 3 reopens and keeps its 5 credits")

    with boa.env.prank(c):
        board.claim(fourth)
    reject(a, lambda: board.cancel(fourth), "helper still working")
    boa.env.time_travel(seconds=RECRUIT - 1)
    reject(a, lambda: board.cancel(fourth), "helper still working")
    check("S14", (0, 10, 15, 0), "C claims but does not deliver: A cannot cancel before the deadline")

    boa.env.time_travel(seconds=1)
    reject(c, lambda: board.submit(fourth, "太晚了"), "past deadline")
    with boa.env.prank(a):
        board.cancel(fourth)
    assert board.tasks(fourth).status == CANCELLED
    check("S15", (5, 10, 15, 0), "the deadline passes: C cannot deliver and A takes the 5 credits back")

    reject(c, lambda: board.abandon(fourth), "not claimed")
    check("S16", (5, 10, 15, 0), "a cancelled task cannot be reopened")

    assert board.task_count() == 4
    with boa.reverts("duplicate member"):
        boa.load(str(CONTRACT), [a, a, b], WELCOME, RECRUIT, CONFIRM)
    check("S17", (5, 10, 15, 0), "deploy rejects a member list that repeats an address")


if __name__ == "__main__":
    main()
