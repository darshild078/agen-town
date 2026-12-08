from itertools import count


def _key(name):
    return name.strip().lower()


def _check(qty):
    if type(qty) is not int or qty <= 0:
        raise ValueError("amount must be a whole number above zero")


class Store:
    def __init__(self):
        self._stock = {}
        self._reserved = {}
        self._ids = count(1)

    def add(self, name, qty):
        _check(qty)
        self._stock[_key(name)] = self.quantity(name) + qty

    def remove(self, name, qty):
        _check(qty)
        if qty > self.available(name):
            raise ValueError("not enough stock")
        self._stock[_key(name)] -= qty

    def quantity(self, name):
        return self._stock.get(_key(name), 0)

    def available(self, name):
        return self.quantity(name) - sum(q for n, q in self._reserved.values() if n == _key(name))

    def reserve(self, name, qty):
        _check(qty)
        if qty > self.available(name):
            raise ValueError("not enough stock")
        reservation = next(self._ids)
        self._reserved[reservation] = (_key(name), qty)
        return reservation

    def release(self, reservation):
        del self._reserved[reservation]

    def ship(self, reservation):
        name, qty = self._reserved.pop(reservation)
        self._stock[name] -= qty

    def names(self):
        return sorted(self._stock)
