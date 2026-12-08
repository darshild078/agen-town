import re


class ConfigError(ValueError):
    pass


def _value(raw):
    if len(raw) >= 2 and raw[0] == raw[-1] == '"':
        return raw[1:-1]
    if raw in ("true", "false"):
        return raw == "true"
    return int(raw) if re.fullmatch(r"-?\d+", raw) else raw


def load(text):
    """Turn a settings file into a dict. See RULES.md."""
    settings, prefix = {}, ""
    for number, line in enumerate(text.splitlines(), 1):
        # A quoted part is matched first, so a # inside it is not a comment.
        line = re.sub(r'("[^"]*")|(^|\s)#.*', lambda m: m[1] or "", line).strip()
        if not line:
            continue
        if line.startswith("[") and line.endswith("]"):
            prefix = line[1:-1].strip() + "."
            continue
        key, equals, value = line.partition("=")
        if not equals or not key.strip():
            raise ConfigError(f"line {number}: cannot read {line!r}")
        settings[prefix + key.strip()] = _value(value.strip())
    return settings
