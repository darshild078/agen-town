# Inventory rules

- Upper and lower case and surrounding spaces in a product name never matter. `names()` and reports
  give names in lower case without surrounding spaces.
- `add`, `remove` and `reserve` take a whole number above zero. Anything else (`0`, `-1`, `2.5`,
  `True`, `"3"`) raises `ValueError` and changes nothing.
- `Store.reserve(name, qty)` returns a reservation id that is never used again. It raises
  `ValueError` when fewer than `qty` units are available.
- `Store.available(name)` is the quantity minus the reserved units.
- `Store.release(id)` frees a reservation. `Store.ship(id)` ends it and takes its units out of stock.
  An unknown or already ended id raises `KeyError`.
- `remove` never takes reserved units: it raises `ValueError` instead.
- The low stock report counts available units.
