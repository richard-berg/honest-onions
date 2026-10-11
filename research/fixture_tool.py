"""Interim fixture checker and renderer (R4). Replaced by the TS engines in R5.

Usage: python research/fixture_tool.py fixtures/recipes/whipped-cream.json [--impl ID]
"""

import argparse
import hashlib
import json
import re
import sys
import unicodedata
from fractions import Fraction

UNIT_NAMES = {
    "[cup_us]": ("cup", "cups"), "[tbs_us]": ("tbsp", "tbsp"), "[tsp_us]": ("tsp", "tsp"),
    "[foz_us]": ("fl oz", "fl oz"), "[qt_us]": ("qt", "qt"), "[gal_us]": ("gal", "gal"),
    "[lb_av]": ("lb", "lb"), "[oz_av]": ("oz", "oz"), "[degF]": ("°F", "°F"), "Cel": ("°C", "°C"),
    "g": ("g", "g"), "kg": ("kg", "kg"), "mL": ("ml", "ml"), "L": ("l", "l"),
    "s": ("sec", "sec"), "min": ("min", "min"), "h": ("hr", "hr"), "%": ("%", "%"),
}
VULGAR = {Fraction(1, 2): "½", Fraction(1, 3): "⅓", Fraction(2, 3): "⅔", Fraction(1, 4): "¼",
          Fraction(3, 4): "¾", Fraction(1, 8): "⅛", Fraction(3, 8): "⅜", Fraction(5, 8): "⅝", Fraction(7, 8): "⅞"}

NUM = r"\d+(?:/\d+)?"
UNIT = r"\[[A-Za-z0-9_]+\]|\{[a-z0-9-]+\}|[A-Za-z%]+"
TERM = re.compile(rf"^(~)?(>=|<=)?({NUM})(?:-({NUM}))?(?: ({UNIT}))?$")

errors: list[str] = []


def err(msg: str) -> None:
    errors.append(msg)


def no_dupes(pairs):
    keys = [k for k, _ in pairs]
    if len(keys) != len(set(keys)):
        err(f"duplicate keys: {sorted(k for k in set(keys) if keys.count(k) > 1)}")
    return dict(pairs)


def reject_float(s):
    err(f"non-integer JSON number {s}; use a quantity string")
    return 0


def parse_num(s: str) -> Fraction:
    f = Fraction(s)
    if "/" in s and (f.denominator == 1 or s != f"{f.numerator}/{f.denominator}"):
        err(f"non-canonical number {s!r} (want {f})")
    return f


def parse_qty(s: str):
    """Returns a list of (approx, bound, lo, hi, unit) terms, or None for non-quantity strings."""
    if s.startswith("$") or s == "remainder":
        return None
    terms = []
    for part in s.split(" + "):
        m = TERM.match(part)
        if not m:
            err(f"bad quantity {s!r}")
            return None
        approx, bound, lo, hi, unit = m.groups()
        if unit and not (unit in UNIT_NAMES or unit.startswith("{")):
            err(f"unknown unit {unit!r} in {s!r}")
        terms.append((approx, bound, parse_num(lo), parse_num(hi) if hi else None, unit))
    return terms


def nice_num(f: Fraction) -> str:
    whole, rest = divmod(f.numerator, f.denominator)
    rest = Fraction(rest, f.denominator)
    if rest == 0:
        return str(whole)
    frac = VULGAR.get(rest, f"{rest.numerator}/{rest.denominator}")
    return f"{whole}{frac}" if whole else frac


def nice_qty(s) -> str:
    if not isinstance(s, str) or not re.match(r"^[~<>=\d]", s):
        return s if isinstance(s, str) else ""
    terms = parse_qty(s)
    if terms is None:
        return s
    out = []
    for approx, bound, lo, hi, unit in terms:
        n = nice_num(lo) + (f"–{nice_num(hi)}" if hi is not None else "")
        if unit:
            name = unit.strip("{}") if unit.startswith("{") else UNIT_NAMES[unit][0 if (hi or lo) <= 1 else 1]
            n = f"{n} {name}" if name != "%" else f"{n}%"
        out.append(("about " if approx else "") + {">=": "at least ", "<=": "at most "}.get(bound, "") + n)
    return " + ".join(out)


def walk_strings(node, path=""):
    if isinstance(node, dict):
        for k, v in node.items():
            if v is None:
                err(f"null at {path}/{k}")
            walk_strings(v, f"{path}/{k}")
    elif isinstance(node, list):
        for i, v in enumerate(node):
            walk_strings(v, f"{path}[{i}]")
    elif isinstance(node, str) and unicodedata.normalize("NFC", node) != node:
        err(f"string not NFC at {path}")


QTY_KEYS = {"qty", "max", "min", "min_volume", "volume", "duration", "default", "per", "measurable", "below", "above"}


def check_quantities(node, path=""):
    if isinstance(node, dict):
        for k, v in node.items():
            if k in QTY_KEYS and isinstance(v, str) and re.match(r"^[~<>=\d]", v) and " per " not in v:
                parse_qty(v)
            check_quantities(v, f"{path}/{k}")
    elif isinstance(node, list):
        for v in node:
            check_quantities(v, path)


def refs_of(item):
    ref = item if isinstance(item, str) else item.get("from")
    return ref.split(".")[0] if ref else None


def topo(impl) -> list[dict]:
    nodes = {n["id"]: n for n in impl["nodes"]}
    deps = {nid: [] for nid in nodes}
    for n in impl["nodes"]:
        for item in n.get("in", []):
            r = refs_of(item)
            if r not in nodes:
                err(f"{impl['id']}/{n['id']}: unknown input {r!r}")
            else:
                deps[n["id"]].append(r)
        for r in n.get("after", []):
            if r not in nodes:
                err(f"{impl['id']}/{n['id']}: unknown 'after' {r!r}")
            else:
                deps[n["id"]].append(r)
        for b in n.get("bind", {}).values():
            if "from" in b and b["from"] not in nodes:
                err(f"{impl['id']}/{n['id']}: unknown bind source {b['from']!r}")
        for slot in n.get("uses", []):
            if slot not in impl.get("equipment", {}):
                err(f"{impl['id']}/{n['id']}: unknown equipment slot {slot!r}")
    order, done = [], set()
    while len(done) < len(nodes):
        ready = [nid for nid in nodes if nid not in done and all(d in done for d in deps[nid])]
        if not ready:
            err(f"{impl['id']}: cycle among {sorted(set(nodes) - done)}")
            break
        done.add(ready[0])
        order.append(nodes[ready[0]])
    for port, out in impl.get("outputs", {}).items():
        if out["from"] not in nodes:
            err(f"{impl['id']}: output {port} from unknown node {out['from']!r}")
    return order


def version_hash(impl) -> str:
    # Matches JCS for our profile: integer-free of floats, BMP-only keys (sort order then equals UTF-16 order).
    canon = json.dumps(impl, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return "sha-256:" + hashlib.sha256(canon.encode("utf-8")).hexdigest()


def fmt_time(t) -> str:
    if not t:
        return ""
    d = t.get("duration")
    if isinstance(d, dict):
        d = ", ".join(f"{k} {nice_qty(v)}" for k, v in d.items() if k not in ("by", "per"))
    else:
        d = nice_qty(d)
    att = t.get("attention")
    att = att["class"] if isinstance(att, dict) else att
    return f"[{d}; {att}]"


def render(impl, products) -> list[str]:
    lines = [f"## {impl.get('name', impl['id'])}  ({impl['id']})", f"   {version_hash(impl)}"]
    for p in impl.get("produces", []):
        lines.append(f"   makes: {products.get(p['product'], p['product'])} {p.get('state', '')} {nice_qty(p.get('qty'))}".rstrip())
    params = ", ".join(f"{k}={nice_qty(v.get('default'))}" for k, v in impl.get("params", {}).items())
    lines.append(f"   params: {params}")
    if impl.get("applies"):
        lines.append("   applies: " + "; ".join(f"{k} {' '.join(f'{b} {nice_qty(q)}' for b, q in v.items())}" for k, v in impl["applies"].items()))
    lines.append("   equipment: " + ", ".join(impl.get("equipment", {})))
    lines.append("   ingredients:")
    for n in impl["nodes"]:
        tag = " (optional)" if n.get("optional") else ""
        if n["kind"] == "input":
            if n.get("open"):
                lines.append(f"     - [{n['id']}] open input: {n['product']}{tag}")
            else:
                util = " (utility)" if n.get("utility") else ""
                lines.append(f"     - {nice_qty(n.get('qty'))} {n['product']} {n.get('state', '')}{util}".rstrip())
        elif n["kind"] == "use":
            bind = "; ".join(f"{k} <- {v.get('from', v.get('product'))} {nice_qty(v.get('qty'))}" for k, v in n.get("bind", {}).items())
            hold = f"; hold max {nice_qty(n['hold']['max'])}" if "hold" in n else ""
            lines.append(f"     - USE {n['product']} {n.get('state', '')}: {nice_qty(n['qty'])} measured {n.get('measured', 'after')}"
                         + (f"; bind {bind}" if bind else "") + hold)
        elif n["kind"] == "choice":
            opts = " | ".join(
                f"{k}: " + (" + ".join(f"{nice_qty(i['qty'])} {i['product']}" for i in v["inputs"]) if "inputs" in v
                             else f"{nice_qty(v.get('qty', v.get('qty_text', '')))} {v['product']}")
                for k, v in n["options"].items())
            lines.append(f"     - CHOICE {n['id']}{tag} (default {n['default']}): {opts}")
    lines.append("   steps:")
    step = 0
    for n in topo(impl):
        if n["kind"] != "op":
            continue
        step += 1
        extra = []
        if "when" in n:
            extra.append(f"only if {n['when']}")
        if "hold" in n:
            extra.append(f"hold {n['hold'].get('condition', '')} max {nice_qty(n['hold']['max'])}".replace("  ", " "))
        ep = n.get("time", {}).get("endpoint", {})
        if ep:
            extra.append("until " + (nice_qty(ep["measurable"]) + "; " if "measurable" in ep else "") + ep.get("sensory", ""))
        inputs = ", ".join(i if isinstance(i, str) else f"{i['from']}({nice_qty(i['qty'])})" for i in n.get("in", []))
        lines.append(f"     {step:>2}. {n['text']} {fmt_time(n.get('time'))}")
        lines.append(f"         <- {inputs or '-'}" + ("".join(f"\n         {e}" for e in extra)))
    for port, out in impl.get("outputs", {}).items():
        hold = out.get("hold")
        lines.append(f"   output {port} from {out['from']}" + (f"; hold max {nice_qty(hold['max'])} ({hold.get('note', '')})" if hold else ""))
    return lines


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("fixture")
    ap.add_argument("--impl")
    args = ap.parse_args()
    with open(args.fixture, encoding="utf-8") as f:
        doc = json.load(f, object_pairs_hook=no_dupes, parse_float=reject_float)
    walk_strings(doc)
    check_quantities(doc)
    products = {p["id"]: p["name"] for p in doc.get("products", [])}
    out = []
    for impl in doc["implementations"]:
        if args.impl and impl["id"] != args.impl:
            continue
        out += render(impl, products) + [""]
    print("\n".join(out))
    if errors:
        print(f"{len(errors)} problem(s):", *sorted(set(errors)), sep="\n  ", file=sys.stderr)
        return 1
    print("checks: OK (no floats, no nulls, NFC, unique keys, canonical quantities, refs resolve, acyclic)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
