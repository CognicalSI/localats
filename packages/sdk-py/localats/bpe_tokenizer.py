"""LocalATS ByteLevel BPE. Token indexes are code points inside the reader."""
from __future__ import annotations

from dataclasses import dataclass
import re
import unicodedata

from .normalize import utf16_offsets

_VISIBLE = set(range(33, 127)) | set(range(161, 173)) | set(range(174, 256))
_BYTE_MAP = dict((b, chr(b)) for b in _VISIBLE)
_BYTE_MAP.update((b, chr(256 + i)) for i, b in enumerate(sorted(set(range(256)) - _VISIBLE)))
_CONTRACTIONS = ("'s", "'t", "'re", "'ve", "'m", "'ll", "'d")
_WHITESPACE = re.compile(r"[\x09-\x0d\x20\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]")


def _category(char):
    if _WHITESPACE.fullmatch(char):
        return "space"
    category = unicodedata.category(char)[0]
    return category if category in ("L", "N") else "other"


def _word(char):
    return bool(char and (char == "_" or unicodedata.category(char)[0] in "LNM"))


def _pretokenize(text):
    start = 0
    while start < len(text):
        contraction = next((part for part in _CONTRACTIONS if text.startswith(part, start)), None)
        if contraction:
            end = start + len(contraction)
        else:
            end = start + 1
            category = _category(text[start])
            if text[start] == " " and end < len(text) and _category(text[end]) != "space":
                category = _category(text[end])
                end += 1
            while end < len(text) and _category(text[end]) == category:
                end += 1
            if category == "space" and end < len(text) and end > start + 1:
                end -= 1
        yield start, end
        start = end


def _nfc_offsets(text):
    normalized = unicodedata.normalize("NFC", text)
    if normalized == text:
        return normalized, [(i, i + 1) for i in range(len(text))]
    # Group combining sequences, including Hangul jamo composition at a starter.
    offsets = []
    start = 0
    while start < len(text):
        end = start + 1
        while end < len(text):
            right = text[end]
            left = text[start:end]
            if not unicodedata.category(right).startswith("M") and (
                unicodedata.normalize("NFC", left + right)
                == unicodedata.normalize("NFC", left) + unicodedata.normalize("NFC", right)
            ):
                break
            end += 1
        original = text[start:end]
        value = unicodedata.normalize("NFC", original)
        offsets.extend([(start + i, start + i + 1) if value == original else (start, end)
                        for i in range(len(value))])
        start = end
    return normalized, offsets


@dataclass(frozen=True)
class Token:
    id: int
    start: int
    end: int


class ByteLevelBpeTokenizer:
    def __init__(self, raw):
        model = raw["model"]
        if model.get("type", "BPE") != "BPE":
            raise ValueError("Expected a ByteLevel BPE tokenizer")
        if any(model.get(key) for key in ("dropout", "continuing_subword_prefix", "end_of_word_suffix",
                                          "fuse_unk", "byte_fallback", "ignore_merges")):
            raise ValueError("Unsupported ByteLevel BPE model options")
        if raw.get("normalizer") is not None and raw["normalizer"].get("type") != "NFC":
            raise ValueError("Expected NFC or no ByteLevel normalizer")
        self.vocab = model["vocab"]
        if not isinstance(self.vocab, dict) or any(type(i) is not int or i < 0 for i in self.vocab.values()):
            raise ValueError("Invalid tokenizer vocabulary")
        self.merges = {}
        for index, entry in enumerate(model.get("merges", [])):
            pair = tuple(entry.split(" ", 1) if isinstance(entry, str) else entry)
            if len(pair) == 2 and all(pair):
                self.merges.setdefault(pair, index)
        pre = raw.get("pre_tokenizer") or {}
        if pre.get("type") == "Sequence":
            pre = next((entry for entry in pre.get("pretokenizers", pre.get("pre_tokenizers", []))
                        if entry["type"] == "ByteLevel"), {})
        self.prefix = pre.get("add_prefix_space", False)
        self.use_regex = pre.get("use_regex", True)
        self.nfc = (raw.get("normalizer") or {}).get("type") == "NFC"
        self.added = {False: {}, True: {}}
        lookup = dict(self.vocab)
        for entry in raw.get("added_tokens", []):
            content, token_id = entry.get("content"), entry.get("id")
            if not content or type(token_id) is not int or token_id < 0:
                continue
            lookup[content] = token_id
            normalized = entry.get("normalized", True)
            if normalized and self.nfc:
                content = unicodedata.normalize("NFC", content)
            self.added[normalized][content] = entry
        self.patterns = {}
        for phase, values in self.added.items():
            # Search candidate start positions, then apply single_word per alternative.
            self.patterns[phase] = re.compile("|".join(re.escape(part) for part in sorted(values, key=len, reverse=True))) if values else None

        def find(keys, default):
            return next((lookup[key] for key in keys if key in lookup), default)

        self.cls_id = find(("[CLS]", "<s>", "<|startoftext|>"), 50281)
        self.sep_id = find(("[SEP]", "</s>", "<|endoftext|>"), 50282)
        self.unk_id = find((model.get("unk_token"), "[UNK]", "<unk>", "<|endoftext|>"), 0)

    def _split(self, text, normalized):
        cursor = search = 0
        pattern = self.patterns[normalized]
        while pattern and (match := pattern.search(text, search)):
            start = match.start()
            for part, entry in sorted(self.added[normalized].items(), key=lambda pair: -len(pair[0])):
                if not text.startswith(part, start):
                    continue
                end = start + len(part)
                if entry.get("single_word") and (_word(text[start - 1] if start else "") or _word(text[end:end + 1])):
                    continue
                if entry.get("lstrip"):
                    while start > cursor and _WHITESPACE.fullmatch(text[start - 1]):
                        start -= 1
                if entry.get("rstrip"):
                    while end < len(text) and _WHITESPACE.fullmatch(text[end]):
                        end += 1
                yield cursor, start, None
                yield start, end, entry["id"]
                cursor = search = end
                break
            else:
                search = match.start() + 1
        yield cursor, len(text), None

    def _pieces(self, text):
        symbols = [(_BYTE_MAP[b], i, i + 1) for i, char in enumerate(text)
                   for b in char.encode("utf-8")]
        while len(symbols) > 1:
            best = None
            rank = float("inf")
            for left, right in zip(symbols, symbols[1:]):
                pair = left[0], right[0]
                candidate = self.merges.get(pair, float("inf"))
                if candidate < rank:
                    best, rank = pair, candidate
            if best is None:
                break
            merged = []
            i = 0
            while i < len(symbols):
                value, start, end = symbols[i]
                if i + 1 < len(symbols) and (value, symbols[i + 1][0]) == best:
                    merged.append((value + symbols[i + 1][0], start, symbols[i + 1][2]))
                    i += 2
                else:
                    merged.append((value, start, end))
                    i += 1
            symbols = merged
        return [(self.vocab.get(value, self.unk_id), start, end) for value, start, end in symbols]

    def tokenize(self, source):
        tokens = []
        for first, last, raw_token in self._split(source, False):
            if raw_token is not None:
                tokens.append(Token(raw_token, first, last))
                continue
            if first == last:
                continue
            fragment = source[first:last]
            value, offsets = _nfc_offsets(fragment) if self.nfc else (fragment, None)

            def emit(token_id, a, b):
                start = offsets[a][0] if offsets else a
                end = (offsets[b - 1][1] if offsets else b) if a != b else start
                tokens.append(Token(token_id, first + start, first + end))

            for a, b, added in self._split(value, True):
                if added is not None:
                    emit(added, a, b)
                elif b > a:
                    part = value[a:b]
                    prefix = int(self.prefix and not part.startswith(" "))
                    part = " " * prefix + part
                    for start, end in _pretokenize(part) if self.use_regex else [(0, len(part))]:
                        for token_id, left, right in self._pieces(part[start:end]):
                            emit(token_id, a + max(0, start + left - prefix), a + max(0, start + right - prefix))
        return tokens

    def encode(self, source):
        return [token.id for token in self.tokenize(source)]

    def encode_with_offsets(self, source):
        chars = utf16_offsets(source)
        bytes_at = [0]
        for char in source:
            bytes_at.append(bytes_at[-1] + len(char.encode("utf-8")))
        return [{"id": t.id, "text": source[t.start:t.end], "charStart": chars[t.start], "charEnd": chars[t.end],
                 "byteStart": bytes_at[t.start], "byteEnd": bytes_at[t.end]} for t in self.tokenize(source)]
