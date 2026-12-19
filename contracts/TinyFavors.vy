#pragma version ==0.4.3
"""One campus favor, with a single settlement of five demo credits."""

OPEN: constant(uint256) = 0
CLAIMED: constant(uint256) = 1
SETTLED: constant(uint256) = 2
DEMO_CREDITS: constant(uint256) = 5

requester: public(address)
claimant: public(address)
status: public(uint256)
escrow: public(uint256)
balance_of: public(HashMap[address, uint256])


@deploy
def __init__():
    # Deployment creates the only task. The default claimant is the zero address.
    self.requester = msg.sender
    self.escrow = DEMO_CREDITS


@external
def claim():
    # Keep the status check first so every attempt after the first claim agrees.
    assert self.status == OPEN, "not open"
    assert msg.sender != self.requester, "self claim"
    self.claimant = msg.sender
    self.status = CLAIMED


@external
def complete():
    # Role and stage are both checked before any write. No external call is made.
    assert msg.sender == self.requester, "only requester"
    assert self.status == CLAIMED, "not claimed"
    self.balance_of[self.claimant] += self.escrow
    self.escrow = 0
    self.status = SETTLED
