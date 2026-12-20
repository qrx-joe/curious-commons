"""Replay committed pilot events through FavorBoard in the local demonstration."""

from contextlib import contextmanager

from boa.contracts.base_evm_contract import BoaError

from board import MAX_TASKS, Board

from .store import Problem, ensure
from .wallet import DEMO_ROLES, SETTLED


OPERATIONS = {"claimed": "claim", "helper_left": "abandon", "cancelled": "cancel"}


class Rewards:
    def __init__(self):
        self.board = Board()

    @contextmanager
    def replay(self, connection):
        events = connection.execute("""SELECT e.task_id, e.kind, e.occurred_at, u.username, e.actor_id,
                                              t.author_id, t.deadline, b.reward
                                       FROM events e JOIN demo_bounties b ON b.task_id = e.task_id
                                       JOIN tasks t ON t.id = e.task_id JOIN users u ON u.id = e.actor_id
                                       WHERE e.kind IN ('published','claimed','delivered','completed','helper_left','cancelled')
                                       ORDER BY e.id""")
        board = self.board
        contract = board.contract
        ids = {}
        # Each request reads its own SQLite snapshot. Even a rejected command or failed
        # database commit leaves the base EVM instance untouched.
        with board.lock, board.env.anchor():
            try:
                for event in events:
                    task_id = event["task_id"]
                    actor = board.accounts[DEMO_ROLES[event["username"]]]
                    board.env.evm.patch.timestamp = event["occurred_at"]
                    with board.env.prank(actor):
                        kind = event["kind"]
                        if kind == "published":
                            ensure(len(ids) < MAX_TASKS, 409, "board_full", "本地账本已满，本轮最多发布 50 件悬赏。")
                            ids[task_id] = contract.publish(f"V0.3 #{task_id}", event["reward"], event["deadline"])
                        elif kind == "delivered":
                            contract.submit(ids[task_id], "Delivered in V0.3")
                        elif kind == "completed":
                            settle = contract.confirm if event["actor_id"] == event["author_id"] else contract.settle_after_timeout
                            settle(ids[task_id])
                        else:
                            getattr(contract, OPERATIONS[kind])(ids[task_id])
            except BoaError as error:
                reason = error.stack_trace.last_frame.pretty_vm_reason
                if reason == "insufficient credits":
                    raise Problem(409, "insufficient_credits", "演示积分余额不足，请调低悬赏。") from error
                if reason == "invalid deadline":
                    raise Problem(409, "bounty_deadline", "悬赏截止时间须在发布后 24 小时内。") from error
                raise Problem(409, "board_rejected", f"FavorBoard 拒绝了操作（{reason}）。") from error
            yield contract, ids

    def validate(self, connection):
        with self.replay(connection):
            pass

    def read(self, connection, circle_id, user):
        role = DEMO_ROLES.get(user["username"])
        ensure(user["demo"] and role is not None, 404, "not_found", "没有找到这个入口。")
        address = self.board.accounts[role]
        paid = connection.execute("""SELECT t.id, t.title, t.state FROM events e JOIN tasks t ON t.id = e.task_id
                                     JOIN demo_bounties b ON b.task_id = t.id
                                     WHERE e.kind = 'completed' AND t.circle_id = ? ORDER BY e.id DESC""", (circle_id,))
        with self.replay(connection) as (contract, ids):
            receipts = []
            for task in paid:
                settled = contract.tasks(ids[task["id"]])
                if settled.status == SETTLED and settled.helper == address:
                    title = "已下架的请求" if task["state"] == "removed" else task["title"]
                    receipts.append({"task": task["id"], "title": title, "reward": settled.reward})
            return {"balance": contract.balance_of(address), "receipts": receipts}
