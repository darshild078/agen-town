DAILY_LIMIT = 50_000


def _check(cents):
    if type(cents) is not int or cents <= 0:
        raise ValueError("amount must be a whole number of cents above zero")


class Bank:
    def __init__(self):
        self._balances = {}
        self._out = {}
        self.history = {}

    def open(self, name, cents=0):
        if name in self._balances or cents < 0:
            raise ValueError("cannot open this account")
        self._balances[name] = cents
        self.history[name] = []

    def balance(self, name):
        return self._balances[name]

    def deposit(self, name, cents, day=""):
        _check(cents)
        self._balances[name] += cents
        self.history[name].append((day, "+", cents, "deposit"))

    def _take(self, name, cents, day):
        _check(cents)
        if cents > self.balance(name):
            raise ValueError("not enough money")
        spent = self._out.get((name, day), 0) + cents
        if spent > DAILY_LIMIT:
            raise ValueError("over the daily limit")
        self._out[name, day] = spent
        self._balances[name] -= cents

    def withdraw(self, name, cents, day=""):
        self._take(name, cents, day)
        self.history[name].append((day, "-", cents, "withdrawal"))

    def transfer(self, sender, receiver, cents, day=""):
        self.balance(receiver)
        if sender == receiver:
            raise ValueError("cannot transfer to the same account")
        self._take(sender, cents, day)
        self._balances[receiver] += cents
        self.history[sender].append((day, "-", cents, f"to {receiver}"))
        self.history[receiver].append((day, "+", cents, f"from {sender}"))
