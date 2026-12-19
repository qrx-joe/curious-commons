"""Shared-credit favor board demo backed by its own Titanoboa contract instance."""

from collections import deque
from datetime import datetime
from pathlib import Path
from threading import Lock
from uuid import uuid4

import boa
from boa.contracts.base_evm_contract import BoaError


CONTRACT = Path(__file__).resolve().parent / "contracts" / "FavorBoard.vy"
ROLES = ("A", "B", "C", "D")
MEMBERS = ("A", "B", "C")
TASK_ACTIONS = ("claim", "submit", "confirm", "settle_after_timeout", "cancel", "abandon")
ACTIONS = ("publish", "fast_forward") + TASK_ACTIONS
REVERT_REASONS = (
    "no such task", "not a member", "title required", "reward required",
    "insufficient credits", "self claim", "not open", "past deadline", "only helper",
    "not claimed", "note required", "only requester", "not submitted",
    "confirmation window open", "cannot cancel", "helper still working",
)
# Request errors with a message the page can explain.
ERRORS = ("text too long",)
WELCOME_CREDITS = 10
RECRUIT_WINDOW = 86400
CONFIRM_WINDOW = 86400
# Match String[64] and String[96] in the contract. Longer text reverts there without a reason.
TITLE_MAX_BYTES = 64
NOTE_MAX_BYTES = 96
MAX_REWARD = 1000
MAX_TASKS = 50
FAST_FORWARD = 86400


def parse(path, payload):
    """Check one board request so that only well-formed input reaches the contract."""
    if path == "/api/board/restart":
        if payload.keys() != {"session"}:
            raise ValueError("expected session")
        return
    role, action = payload.get("role"), payload.get("action")
    if role not in ROLES or action not in ACTIONS:
        raise ValueError("unknown role or action")
    expected = {"role", "action", "session"}
    if action in TASK_ACTIONS:
        expected.add("task")
        task = payload.get("task")
        if type(task) is not int or not 0 <= task < MAX_TASKS:
            raise ValueError("invalid task")
    if action == "publish":
        expected |= {"title", "reward"}
        # Empty text still reaches the contract, so its own rule can be shown.
        _text_size(payload.get("title"), TITLE_MAX_BYTES)
        reward = payload.get("reward")
        if type(reward) is not int or not 0 <= reward <= MAX_REWARD:
            raise ValueError("invalid reward")
    if action == "submit":
        expected.add("note")
        _text_size(payload.get("note"), NOTE_MAX_BYTES)
    if payload.keys() != expected:
        raise ValueError("invalid fields")


def _text_size(value, limit):
    if not isinstance(value, str):
        raise ValueError("invalid text")
    try:
        size = len(value.encode("utf-8"))
    except UnicodeEncodeError:
        raise ValueError("invalid text") from None
    if size > limit:
        raise ValueError("text too long")
    return size


class Board:
    def __init__(self):
        # A separate environment keeps the board's clock and callers away from the single-task demo.
        self.env = boa.Env()
        self.accounts = {role: self.env.generate_address() for role in ROLES}
        self.roles = {str(address).lower(): role for role, address in self.accounts.items()}
        self.lock = Lock()
        self.history = deque(maxlen=60)
        self._start_session()

    def _start_session(self):
        session = uuid4().hex
        with self.env.prank(self.accounts["A"]):
            contract = boa.load(
                str(CONTRACT),
                [self.accounts[role] for role in MEMBERS],
                WELCOME_CREDITS, RECRUIT_WINDOW, CONFIRM_WINDOW,
                env=self.env,
            )
        # Switch the active instance only after deployment succeeds.
        self.contract = contract
        self.session = session
        self.history.clear()
        self.skips = 0

    def _role(self, address):
        return self.roles.get(str(address).lower())

    def _snapshot(self):
        tasks = []
        for task_id in range(self.contract.task_count()):
            task = self.contract.tasks(task_id)
            tasks.append({
                "id": task_id, "title": task.title, "reward": task.reward,
                "status": task.status, "requester": self._role(task.requester),
                "helper": self._role(task.helper), "deadline": task.deadline,
                "submitted_at": task.submitted_at, "note": task.note,
                "closed_by": self._role(task.closed_by),
            })
        return {
            "session": self.session,
            "contract": str(self.contract.address),
            "now": self.env.timestamp,
            "skips": self.skips,
            "recruit_window": self.contract.recruit_window(),
            "confirm_window": self.contract.confirm_window(),
            "accounts": {role: str(address) for role, address in self.accounts.items()},
            "balances": {role: self.contract.balance_of(address)
                         for role, address in self.accounts.items()},
            "escrow": self.contract.escrow_total(),
            "supply": self.contract.supply(),
            "tasks": tasks,
            "history": list(self.history),
        }

    def read(self):
        with self.lock:
            return self._snapshot()

    def handle(self, path, payload):
        """Run one validated board request and return its response."""
        with self.lock:
            if payload["session"] != self.session:
                return {"error": "session changed", "state": self._snapshot()}
            if path == "/api/board/restart":
                self._start_session()
                return {"state": self._snapshot()}

            role, action = payload["role"], payload["action"]
            task = payload.get("task")
            reason = None
            try:
                with self.env.prank(self.accounts[role]):
                    if action == "fast_forward":
                        self.env.time_travel(seconds=FAST_FORWARD)
                        self.skips += 1
                    elif action == "publish":
                        if self.contract.task_count() >= MAX_TASKS:
                            return {"error": "board full", "state": self._snapshot()}
                        task = self.contract.publish(payload["title"], payload["reward"])
                    elif action == "submit":
                        self.contract.submit(task, payload["note"])
                    else:
                        getattr(self.contract, action)(task)
            except BoaError as error:
                # Read the EVM revert reason. Infrastructure errors still surface as 500s.
                reason = getattr(error.stack_trace.last_frame, "pretty_vm_reason", None)
                if reason not in REVERT_REASONS:
                    raise

            entry = {"role": role, "action": action, "task": task, "reason": reason,
                     "time": datetime.now().astimezone().isoformat(timespec="seconds")}
            self.history.appendleft(entry)
            return {"result": entry, "state": self._snapshot()}
