def load(text):
    """Turn 'key = value' lines into a dict."""
    settings = {}
    for line in text.splitlines():
        if line.strip():
            key, value = line.split("=", 1)
            settings[key.strip()] = value.strip()
    return settings
