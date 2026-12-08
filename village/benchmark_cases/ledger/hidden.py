import pytest
from bank import Bank
from statement import statement


def bank():
    b = Bank()
    b.open("alice", 200_000)
    b.open("bob")
    return b


@pytest.mark.parametrize("bad", [0, -5, 1.5, True])
def test_bad_amounts(bad):
    b = bank()
    for call in (lambda: b.deposit("alice", bad), lambda: b.withdraw("alice", bad),
                 lambda: b.transfer("alice", "bob", bad)):  # fmt: skip
        with pytest.raises(ValueError):
            call()
    assert (b.balance("alice"), b.balance("bob"), statement(b, "alice")) == (200_000, 0, [])


def test_accounts_and_all_or_nothing():
    b = bank()
    with pytest.raises(ValueError):
        b.open("alice", 1)
    with pytest.raises(ValueError):
        b.open("carol", -1)
    with pytest.raises(KeyError):
        b.transfer("alice", "nobody", 100)
    with pytest.raises(ValueError):
        b.transfer("alice", "alice", 100)
    assert b.balance("alice") == 200_000 and statement(b, "alice") == []


def test_daily_limit():
    b = bank()
    b.withdraw("alice", 30_000, "2026-01-05")
    with pytest.raises(ValueError):
        b.transfer("alice", "bob", 20_001, "2026-01-05")
    b.deposit("alice", 90_000, "2026-01-05")
    b.transfer("alice", "bob", 20_000, "2026-01-05")  # exactly the limit
    with pytest.raises(ValueError):
        b.withdraw("alice", 1, "2026-01-05")
    b.withdraw("alice", 50_000, "2026-01-06")
    b.withdraw("bob", 20_000, "2026-01-05")  # the limit is per account


def test_statement():
    b = bank()
    b.deposit("alice", 1205, "2026-01-05")
    b.withdraw("alice", 5, "2026-01-05")
    b.transfer("alice", "bob", 100_00 // 2, "2026-01-06")
    assert statement(b, "alice") == [
        "2026-01-05 +$12.05 deposit",
        "2026-01-05 -$0.05 withdrawal",
        "2026-01-06 -$50.00 to bob",
    ]
    assert statement(b, "bob") == ["2026-01-06 +$50.00 from alice"]
