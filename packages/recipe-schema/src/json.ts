export class StrictJsonError extends SyntaxError {}

/**
 * JSON.parse with the canonical-form input rules: rejects duplicate keys and non-integer or
 * unsafe numbers (quantities are strings), and lone surrogates. Returns plain JSON values.
 */
export function parseStrictJson(text: string): unknown {
  let i = 0;
  const fail = (msg: string): never => {
    const line = text.slice(0, i).split("\n").length;
    throw new StrictJsonError(`${msg} at line ${line}`);
  };
  const ws = () => {
    while (i < text.length && " \t\n\r".includes(text[i]!)) i++;
  };
  const expect = (ch: string) => {
    if (text[i] !== ch) fail(`expected ${JSON.stringify(ch)}`);
    i++;
  };
  const str = (): string => {
    const start = i;
    expect('"');
    while (i < text.length && text[i] !== '"') i += text[i] === "\\" ? 2 : 1;
    expect('"');
    let s: string;
    try {
      s = JSON.parse(text.slice(start, i)) as string;
    } catch {
      return fail("invalid string");
    }
    if (!s.isWellFormed()) fail("lone surrogate in string");
    return s;
  };
  const value = (depth = 0): unknown => {
    ws();
    const c = text[i];
    if (c === "{") {
      if (depth >= 256) fail("nested more than 256 deep");
      i++;
      const obj: Record<string, unknown> = {};
      ws();
      if (text[i] === "}") return (i++, obj);
      for (;;) {
        ws();
        const k = str();
        if (Object.hasOwn(obj, k)) fail(`duplicate key ${JSON.stringify(k)}`);
        ws();
        expect(":");
        Object.defineProperty(obj, k, {
          value: value(depth + 1),
          enumerable: true,
          writable: true,
          configurable: true,
        });
        ws();
        if (text[i] === ",") i++;
        else return (expect("}"), obj);
      }
    }
    if (c === "[") {
      if (depth >= 256) fail("nested more than 256 deep");
      i++;
      const arr: unknown[] = [];
      ws();
      if (text[i] === "]") return (i++, arr);
      for (;;) {
        arr.push(value(depth + 1));
        ws();
        if (text[i] === ",") i++;
        else return (expect("]"), arr);
      }
    }
    if (c === '"') return str();
    const m = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(text.slice(i));
    if (!m) return fail("unexpected token");
    i += m[0].length;
    if (m[0] === "true" || m[0] === "false" || m[0] === "null") return JSON.parse(m[0]);
    if (/[.eE]/.test(m[0])) fail(`non-integer number ${m[0]}; write quantities as strings`);
    const n = Number(m[0]);
    if (!Number.isSafeInteger(n)) fail(`unsafe integer ${m[0]}`);
    return n;
  };
  const v = value();
  ws();
  if (i !== text.length) fail("trailing content");
  return v;
}
