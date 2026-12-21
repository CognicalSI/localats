import unicodedata

_TRANSLATIONS = str.maketrans({
    **dict(zip("ﬀﬁﬂﬃﬄﬅﬆ", ("ff", "fi", "fl", "ffi", "ffl", "st", "st"))),
    **dict.fromkeys("\u00ad\u200b\u200c\u200d\u2060\ufeff"),
    "\u00a0": " ",
})


_LIGATURES = dict(zip("ﬀﬁﬂﬃﬄﬅﬆ", ("ff", "fi", "fl", "ffi", "ffl", "st", "st")))
_ZERO_WIDTH = set("\u00ad\u200b\u200c\u200d\u2060\ufeff")


def normalize_text(text):
    return unicodedata.normalize("NFC", text.replace("\r\n", "\n").replace("\r", "\n").translate(_TRANSLATIONS))


def normalize_with_offsets(text):
    """Return NFC-normalized text and, per normalized code point, its raw [start, end) span."""
    entries = []
    index = 0
    while index < len(text):
        char = text[index]
        if char == "\r":
            if index + 1 < len(text) and text[index + 1] == "\n":
                entries.append(("\n", index, index + 2))
                index += 2
            else:
                entries.append(("\n", index, index + 1))
                index += 1
        elif char in _ZERO_WIDTH:
            index += 1
        elif char in _LIGATURES:
            for output in _LIGATURES[char]:
                entries.append((output, index, index + 1))
            index += 1
        elif char == "\u00a0":
            entries.append((" ", index, index + 1))
            index += 1
        else:
            entries.append((char, index, index + 1))
            index += 1
    raw = "".join(entry[0] for entry in entries)
    if unicodedata.normalize("NFC", raw) == raw:
        return raw, [(entry[1], entry[2]) for entry in entries]
    chars, offsets = [], []
    start = 0
    while start < len(raw):
        end = start + 1
        while end < len(raw):
            right = raw[end]
            left = raw[start:end]
            if not unicodedata.category(right).startswith("M") and (
                unicodedata.normalize("NFC", left + right)
                == unicodedata.normalize("NFC", left) + unicodedata.normalize("NFC", right)
            ):
                break
            end += 1
        value = unicodedata.normalize("NFC", raw[start:end])
        raw_start = min(entry[1] for entry in entries[start:end])
        raw_end = max(entry[2] for entry in entries[start:end])
        for output in value:
            chars.append(output)
            offsets.append((raw_start, raw_end))
        start = end
    return "".join(chars), offsets


def utf16_offsets(text):
    offsets = [0]
    for char in text:
        offsets.append(offsets[-1] + (2 if ord(char) > 0xffff else 1))
    return offsets


def wire_spans(value, offsets):
    """Convert internal code-point indexes to the wire format's UTF-16 indexes."""
    if isinstance(value, list):
        return [wire_spans(entry, offsets) for entry in value]
    if isinstance(value, dict):
        return {key: offsets[item] if key in ("charStart", "charEnd") else wire_spans(item, offsets)
                for key, item in value.items()}
    return value
