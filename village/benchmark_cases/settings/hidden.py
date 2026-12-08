import pytest
from app import banner
from config import ConfigError, load


def test_comments_and_quotes():
    text = '# top\n  # indented\na = x # trailing\nb = abc#1\nc = "one # two" # three\nd = "42"\ne = "true"\nf ='
    assert load(text) == {"a": "x", "b": "abc#1", "c": "one # two", "d": "42", "e": "true", "f": ""}


def test_types_sections_and_repeats():
    text = "n = 42\nm = -7\nr = 1.5\nt = true\n[server] # main\nport = 1\nport = 2\n[db]\nt = false\nu = a=b"
    assert load(text) == {
        "n": 42, "m": -7, "r": "1.5", "t": True, "server.port": 2, "db.t": False, "db.u": "a=b",
    }  # fmt: skip


@pytest.mark.parametrize("bad", ["nonsense", "= 5", "[open"])
def test_errors_name_the_line(bad):
    with pytest.raises(ConfigError, match="line 3"):
        load(f"a = 1\n\n{bad}")
    assert issubclass(ConfigError, ValueError)


def test_banner_still_works():
    assert banner("name = shop\nport = 9000") == "Starting shop on port 9000"
    assert banner("name = 7") == "Starting 7 on port 8000"
