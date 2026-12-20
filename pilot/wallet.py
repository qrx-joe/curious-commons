"""Read the active local FavorBoard ledger for the current pilot demo account."""

import json
from http.client import HTTPConnection, HTTPException

from .store import Problem, ensure


DEMO_ROLES = {"demo-a": "A", "demo-b": "B", "demo-c": "C"}
SETTLED = 3  # FavorBoard.vy's Task.status value in the board snapshot.
MAX_SNAPSHOT_BYTES = 128 * 1024


def read(port, user):
    role = DEMO_ROLES.get(user["username"])
    ensure(user["demo"] and role is not None, 404, "not_found", "没有找到这个入口。")
    client = HTTPConnection("127.0.0.1", port, timeout=2)
    try:
        client.request("GET", "/api/board")
        with client.getresponse() as response:
            if response.status != 200:
                raise ValueError("board snapshot unavailable")
            snapshot = json.loads(response.read(MAX_SNAPSHOT_BYTES))
        balance = snapshot["balances"][role]
        if type(balance) is not int or balance < 0:
            raise ValueError("invalid board balance")
        receipts = [
            {"task": task["id"], "title": task["title"], "reward": task["reward"]}
            for task in reversed(snapshot["tasks"])
            if task["status"] == SETTLED and task["helper"] == role
        ]
    except (OSError, HTTPException, ValueError, KeyError, TypeError) as error:
        raise Problem(503, "board_unavailable", "暂时读不到 FavorBoard 积分。请启动本地任务板服务后重试。") from error
    finally:
        client.close()
    return {"balance": balance, "receipts": receipts, "board_url": f"http://127.0.0.1:{port}/board.html"}
