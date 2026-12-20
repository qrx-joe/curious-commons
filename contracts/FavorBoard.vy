# pragma version ==0.4.3
"""A board of campus favors that share one credit ledger."""

OPEN: constant(uint8) = 0
CLAIMED: constant(uint8) = 1
SUBMITTED: constant(uint8) = 2
SETTLED: constant(uint8) = 3
CANCELLED: constant(uint8) = 4

struct Task:
    requester: address
    helper: address
    reward: uint256
    status: uint8
    # Claim and delivery must happen before this time. Afterwards the requester can take the reward back.
    deadline: uint256
    # Set at delivery. The helper can settle alone once the confirmation window has passed.
    submitted_at: uint256
    title: String[64]
    note: String[96]
    # Who ended the task: the requester, or the helper after an unanswered delivery.
    closed_by: address


event TaskPublished:
    task_id: uint256
    requester: indexed(address)
    reward: uint256

event TaskClaimed:
    task_id: uint256
    helper: indexed(address)

event TaskSubmitted:
    task_id: uint256
    helper: indexed(address)
    note: String[96]

event TaskSettled:
    task_id: uint256
    helper: indexed(address)
    reward: uint256
    after_timeout: bool

event TaskCancelled:
    task_id: uint256
    requester: indexed(address)
    reward: uint256

event TaskAbandoned:
    task_id: uint256
    helper: indexed(address)


welcome_credits: public(immutable(uint256))
recruit_window: public(immutable(uint256))
confirm_window: public(immutable(uint256))

members: public(HashMap[address, bool])
balance_of: public(HashMap[address, uint256])
supply: public(uint256)
escrow_total: public(uint256)
task_count: public(uint256)
tasks: public(HashMap[uint256, Task])


@deploy
def __init__(
    members: DynArray[address, 50],
    welcome: uint256,
    recruit_window_: uint256,
    confirm_window_: uint256,
):
    for member: address in members:
        # A repeated address must not receive its welcome credits twice.
        assert not self.members[member], "duplicate member"
        self.members[member] = True
        self.balance_of[member] = welcome
    welcome_credits = welcome
    recruit_window = recruit_window_
    confirm_window = confirm_window_
    self.supply = len(members) * welcome


@external
def publish(title: String[64], reward: uint256, deadline: uint256 = 0) -> uint256:
    # The reward leaves the requester's balance now and waits in the task until the task ends.
    assert self.members[msg.sender], "not a member"
    assert len(title) > 0, "title required"
    assert reward > 0, "reward required"
    assert self.balance_of[msg.sender] >= reward, "insufficient credits"
    latest: uint256 = block.timestamp + recruit_window
    until: uint256 = latest if deadline == 0 else deadline
    assert block.timestamp < until and until <= latest, "invalid deadline"

    task_id: uint256 = self.task_count
    self.balance_of[msg.sender] -= reward
    self.escrow_total += reward
    self.tasks[task_id] = Task(
        requester=msg.sender,
        helper=empty(address),
        reward=reward,
        status=OPEN,
        deadline=until,
        submitted_at=0,
        title=title,
        note=empty(String[96]),
        closed_by=empty(address),
    )
    self.task_count = task_id + 1
    log TaskPublished(task_id=task_id, requester=msg.sender, reward=reward)
    return task_id


@external
def claim(task_id: uint256):
    # Existence, actor, stage and time are checked before any write.
    assert task_id < self.task_count, "no such task"
    assert self.members[msg.sender], "not a member"
    task: Task = self.tasks[task_id]
    assert task.status == OPEN, "not open"
    assert msg.sender != task.requester, "self claim"
    assert block.timestamp < task.deadline, "past deadline"

    self.tasks[task_id].helper = msg.sender
    self.tasks[task_id].status = CLAIMED
    log TaskClaimed(task_id=task_id, helper=msg.sender)


@external
def submit(task_id: uint256, note: String[96]):
    # A delivery records what was done. It cannot be cancelled and starts the confirmation window.
    assert task_id < self.task_count, "no such task"
    task: Task = self.tasks[task_id]
    assert msg.sender == task.helper, "only helper"
    assert task.status == CLAIMED, "not claimed"
    assert len(note) > 0, "note required"
    assert block.timestamp < task.deadline, "past deadline"

    self.tasks[task_id].note = note
    self.tasks[task_id].submitted_at = block.timestamp
    self.tasks[task_id].status = SUBMITTED
    log TaskSubmitted(task_id=task_id, helper=msg.sender, note=note)


@external
def confirm(task_id: uint256):
    assert task_id < self.task_count, "no such task"
    task: Task = self.tasks[task_id]
    assert msg.sender == task.requester, "only requester"
    assert task.status == SUBMITTED, "not submitted"

    self._settle(task_id, msg.sender)


@external
def settle_after_timeout(task_id: uint256):
    # An unanswered delivery is paid to the helper once the confirmation window has passed.
    assert task_id < self.task_count, "no such task"
    task: Task = self.tasks[task_id]
    assert msg.sender == task.helper, "only helper"
    assert task.status == SUBMITTED, "not submitted"
    assert block.timestamp >= task.submitted_at + confirm_window, "confirmation window open"

    self._settle(task_id, msg.sender)


@internal
def _settle(task_id: uint256, actor: address):
    task: Task = self.tasks[task_id]
    self.balance_of[task.helper] += task.reward
    self.escrow_total -= task.reward
    self.tasks[task_id].status = SETTLED
    self.tasks[task_id].closed_by = actor
    log TaskSettled(task_id=task_id, helper=task.helper, reward=task.reward, after_timeout=actor == task.helper)


@external
def cancel(task_id: uint256):
    # An open task can be cancelled at once. A claimed one only after its deadline,
    # so the helper keeps the chance to deliver first.
    assert task_id < self.task_count, "no such task"
    task: Task = self.tasks[task_id]
    assert msg.sender == task.requester, "only requester"
    assert task.status in [OPEN, CLAIMED], "cannot cancel"
    assert task.status == OPEN or block.timestamp >= task.deadline, "helper still working"

    self.balance_of[task.requester] += task.reward
    self.escrow_total -= task.reward
    self.tasks[task_id].status = CANCELLED
    self.tasks[task_id].closed_by = msg.sender
    log TaskCancelled(task_id=task_id, requester=msg.sender, reward=task.reward)


@external
def abandon(task_id: uint256):
    # The helper steps back. The task reopens with its reward still held until the same deadline.
    assert task_id < self.task_count, "no such task"
    task: Task = self.tasks[task_id]
    assert msg.sender == task.helper, "only helper"
    assert task.status == CLAIMED, "not claimed"

    self.tasks[task_id].helper = empty(address)
    self.tasks[task_id].status = OPEN
    log TaskAbandoned(task_id=task_id, helper=msg.sender)
