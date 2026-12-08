from report import low_stock
from store import Store


def test_stock():
    store = Store()
    store.add("tea", 5)
    store.add("cup", 1)
    store.remove("tea", 2)
    assert store.quantity("tea") == 3
    assert low_stock(store, 2) == ["cup"]
