class Bank:
    def __init__(self):
        self._balances = {}

    def open(self, name, cents=0):
        self._balances[name] = cents

    def balance(self, name):
        return self._balances[name]

    def deposit(self, name, cents):
        self._balances[name] += cents

    def withdraw(self, name, cents):
        if cents > self.balance(name):
            raise ValueError("not enough money")
        self._balances[name] -= cents

    def transfer(self, sender, receiver, cents):
        self.withdraw(sender, cents)
        self.deposit(receiver, cents)
