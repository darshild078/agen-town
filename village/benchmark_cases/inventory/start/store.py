class Store:
    def __init__(self):
        self._stock = {}

    def add(self, name, qty):
        self._stock[name] = self._stock.get(name, 0) + qty

    def remove(self, name, qty):
        if qty > self.quantity(name):
            raise ValueError("not enough stock")
        self._stock[name] -= qty

    def quantity(self, name):
        return self._stock.get(name, 0)

    def names(self):
        return sorted(self._stock)
