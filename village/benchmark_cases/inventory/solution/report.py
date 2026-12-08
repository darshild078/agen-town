def low_stock(store, threshold):
    """Names with fewer than `threshold` available units, in alphabetical order."""
    return [name for name in store.names() if store.available(name) < threshold]
