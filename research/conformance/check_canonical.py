"""Independent cross-check of conformance/canonical/ (standard library only; shares no code with the TypeScript).

    python3 research/conformance/check_canonical.py

For every accepted vector it checks that the canonical text is its own canonical JSON and that the id is its
SHA-256. For `value` vectors it also derives the canonical text (or the rejection) from the input. It does not
reimplement the recipe rules (sorted sets, omitted defaults) of the other kinds.
"""

import hashlib
import json
import sys
import unicodedata
from pathlib import Path

LIMIT = 2**53 - 1


class Rejected(Exception):
    pass


def no_duplicates(pairs):
    keys = [k for k, _ in pairs]
    if len(set(keys)) != len(keys):
        raise Rejected("duplicate-key")
    return dict(pairs)


def no_fraction(text):
    raise Rejected("non-integer-number")


def parse(text):
    return json.loads(text, object_pairs_hook=no_duplicates, parse_float=no_fraction, parse_constant=no_fraction)


def string(s):
    if any("\ud800" <= c <= "\udfff" for c in s):
        raise Rejected("lone-surrogate")
    if unicodedata.normalize("NFC", s) != s:
        raise Rejected("not-nfc")
    # Python escapes exactly what RFC 8785 does when non-ASCII is written literally.
    return json.dumps(s, ensure_ascii=False)


def canonical(v):
    if v is None:
        raise Rejected("null")
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, int):
        if abs(v) > LIMIT:
            raise Rejected("unsafe-integer")
        return str(v)
    if isinstance(v, str):
        return string(v)
    if isinstance(v, list):
        return "[" + ",".join(map(canonical, v)) + "]"
    # RFC 8785 sorts keys by UTF-16 code units; big-endian bytes compare the same way.
    keys = sorted(v, key=lambda k: k.encode("utf-16-be", "surrogatepass"))
    return "{" + ",".join(string(k) + ":" + canonical(v[k]) for k in keys) + "}"


def check(vector):
    """The vector's problem, or None."""
    if "reject" in vector:
        if vector["kind"] != "value":
            return None
        try:
            canonical(parse(vector["input"]))
        except Rejected as why:
            return None if str(why) == vector["reject"] else f"rejected for {why}, not {vector['reject']}"
        return "accepted an input it should reject"
    text = vector["canonical"]
    if canonical(parse(text)) != text:
        return "canonical text is not canonical JSON"
    if "sha-256:" + hashlib.sha256(text.encode("utf-8")).hexdigest() != vector["id"]:
        return "digest differs"
    if vector["kind"] == "value" and canonical(parse(vector["input"])) != text:
        return "input canonicalizes differently"
    return None


def main():
    files = sorted((Path(__file__).resolve().parents[2] / "conformance" / "canonical").glob("*.json"))
    failures = [(f.name, p) for f in files if (p := check(json.loads(f.read_text(encoding="utf-8"))))]
    for name, problem in failures:
        print(f"{name}: {problem}")
    print(f"{len(files) - len(failures)} of {len(files)} vectors agree")
    return 1 if failures or not files else 0


if __name__ == "__main__":
    sys.exit(main())
