import pytest
from report import low_stock
from store import Store


def test_names_ignore_case_and_spaces():
    store = Store()
    store.add(" Tea ", 2)
    store.add("TEA", 3)
    assert store.quantity("tea") == 5 and store.names() == ["tea"]
    store.remove("Tea", 1)
    reservation = store.reserve(" tEa", 1)
    assert store.available("TEA ") == 3
    store.ship(reservation)
    assert store.quantity("tea") == 3


@pytest.mark.parametrize("bad", [0, -1, 2.5, True, "3"])
def test_bad_amounts_change_nothing(bad):
    store = Store()
    store.add("tea", 5)
    for method in (store.add, store.remove, store.reserve):
        with pytest.raises(ValueError):
            method("tea", bad)
    assert (store.quantity("tea"), store.available("tea")) == (5, 5)


def test_reservations():
    store = Store()
    store.add("tea", 5)
    first = store.reserve("tea", 3)
    with pytest.raises(ValueError):
        store.reserve("tea", 3)
    with pytest.raises(ValueError):
        store.remove("tea", 3)
    assert (store.quantity("tea"), store.available("tea")) == (5, 2)
    assert low_stock(store, 3) == ["tea"]
    store.release(first)
    second = store.reserve("tea", 5)
    assert second != first
    store.ship(second)
    assert store.quantity("tea") == 0
    for ended in (first, second, "nothing"):
        for method in (store.release, store.ship):
            with pytest.raises(KeyError):
                method(ended)
