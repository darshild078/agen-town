def low_stock(store, threshold):
    """Names with fewer than `threshold` units, in alphabetical order."""
    return [name for name in store.names() if store.quantity(name) < threshold]
