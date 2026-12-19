"""Run T0–T7 directly against one deployed contract in Titanoboa."""

from datetime import datetime
from importlib.metadata import version
from pathlib import Path

import boa


CONTRACT = Path(__file__).resolve().parents[1] / "contracts" / "TinyFavors.vy"
ZERO = "0x" + "0" * 40


def main():
    a, b, c = (boa.env.generate_address() for _ in range(3))
    with boa.env.prank(a):
        favor = boa.load(str(CONTRACT))

    print(f"{datetime.now().astimezone().isoformat(timespec='seconds')} | "
          f"Vyper {version('vyper')} | Titanoboa {version('titanoboa')}")
    print(f"contract={favor.address} A={a} B={b} C={c}")

    def check(step, status, claimant, escrow, balance_b, outcome):
        # Read every field again after each action, including rejected calls.
        actual = (favor.status(), favor.claimant(), favor.escrow(),
                  favor.balance_of(a), favor.balance_of(b), favor.balance_of(c))
        expected = (status, claimant, escrow, 0, balance_b, 0)
        assert favor.requester() == a
        assert actual == expected, (step, actual, expected)
        assert actual[2] + actual[4] == 5
        print(f"{step} PASS {outcome} | status={actual[0]} claimant={actual[1]} "
              f"escrow={actual[2]} A={actual[3]} B={actual[4]} C={actual[5]}")

    def reject(sender, action, reason):
        with boa.env.prank(sender), boa.reverts(reason):
            action()

    check("T0", 0, ZERO, 5, 0, "deploy")
    reject(a, favor.complete, "not claimed")
    check("T1", 0, ZERO, 5, 0, "not claimed")
    reject(a, favor.claim, "self claim")
    check("T2", 0, ZERO, 5, 0, "self claim")

    with boa.env.prank(b):
        favor.claim()
    check("T3", 1, b, 5, 0, "claim")
    reject(b, favor.complete, "only requester")
    check("T4", 1, b, 5, 0, "only requester")

    with boa.env.prank(a):
        favor.complete()
    check("T5", 2, b, 0, 5, "complete")
    reject(a, favor.complete, "not claimed")
    check("T6", 2, b, 0, 5, "not claimed")
    reject(c, favor.claim, "not open")
    check("T7", 2, b, 0, 5, "not open")


if __name__ == "__main__":
    main()
