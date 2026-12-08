# Settings file rules

- Blank lines are ignored.
- A comment starts with `#` at the start of a line or after a space, and runs to the end of the line.
  A `#` inside a quoted value, or directly after other text (`abc#1`), belongs to the value.
- A value in double quotes is the text between them and always stays a string.
- Without quotes, `true` and `false` become booleans and whole numbers (such as `42` or `-7`) become
  integers. Everything else stays a string. A value may be empty.
- After a `[section]` line, keys are named `section.key`. Keys before any section have no prefix.
- When a key appears twice, the later one wins.
- Any other line, or an empty key, raises `ConfigError` (a `ValueError` defined in `config.py`) whose
  message contains `line N`, counting from 1.
- Everything that uses `load()` keeps working.
