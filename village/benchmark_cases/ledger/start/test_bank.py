from bank import Bank


def test_transfer():
    bank = Bank()
    bank.open("alice", 500)
    bank.open("bob")
    bank.transfer("alice", "bob", 200)
    assert (bank.balance("alice"), bank.balance("bob")) == (300, 200)
