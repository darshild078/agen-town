from config import load


def banner(text):
    settings = load(text)
    return "Starting " + settings.get("name", "app") + " on port " + settings.get("port", "8000")
