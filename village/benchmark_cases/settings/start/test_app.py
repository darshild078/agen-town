from app import banner
from config import load


def test_load():
    assert load("name = shop\n\ncolour = red") == {"name": "shop", "colour": "red"}


def test_banner():
    assert banner("name = shop") == "Starting shop on port 8000"
