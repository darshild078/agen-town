# Bank rules

- `deposit`, `withdraw` and `transfer` take a whole number of cents above zero. Anything else
  (including `True`) raises `ValueError`. An opening balance may be zero but not negative.
- Opening an account that already exists raises `ValueError` and keeps the old balance.
- A transfer happens completely or not at all. An unknown account raises `KeyError`.
  A transfer to the same account raises `ValueError`.
- `deposit`, `withdraw` and `transfer` take an optional last argument `day`, a string such as
  `"2026-01-05"` (default `""`).
- Daily limit: at most 50000 cents may leave one account on one day, counting withdrawals and
  outgoing transfers together. Going over raises `ValueError`. Money coming in does not count, and
  neither does an operation that failed.
- `statement(bank, name)` in `statement.py` returns one line per successful operation on the
  account (opening is not one), oldest first:
  - `2026-01-05 +$12.05 deposit`
  - `2026-01-05 -$12.05 withdrawal`
  - `2026-01-05 -$12.05 to bob`
  - `2026-01-05 +$12.05 from alice`
