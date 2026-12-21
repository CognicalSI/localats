import re


def plan_windows(text, tokens, capacity, overlap=256):
    if type(capacity) is not int or capacity < 1:
        raise ValueError("Resume token capacity must be positive")
    ends = set()
    cursor = 0
    for match in re.finditer(r"\n+|[.!?](?=\s|$)", text):
        while cursor < len(tokens) and tokens[cursor].end <= match.end():
            cursor += 1
        if cursor:
            ends.add(cursor)
    windows = []
    start = 0
    while start < len(tokens):
        limit = min(len(tokens), start + capacity)
        end = limit
        if limit < len(tokens):
            while end > start and end not in ends:
                end -= 1
            if end == start:
                end = limit
        windows.append(dict(tokenStart=start, tokenEnd=end, charStart=tokens[start].start, charEnd=tokens[end - 1].end))
        if end == len(tokens):
            break
        configured = max(0, int(overlap)) if isinstance(overlap, int) else 256
        earliest = max(start + 1, end - min(configured, capacity // 2))
        next_start = earliest
        while next_start < end and next_start not in ends:
            next_start += 1
        start = next_start if next_start < end else earliest
        if start >= end:
            start = end
    return windows
