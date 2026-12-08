from money import format_cents


def statement(bank, name):
    return [f"{day} {sign}{format_cents(cents)} {what}" for day, sign, cents, what in bank.history[name]]
