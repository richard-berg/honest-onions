# @honestonions/converters

Converters between other recipe formats and the recipe graph format (MIT).

## Cooklang

`toCooklang(implementation, { products })` writes [Cooklang](https://cooklang.org/docs/spec/) with the
[cooklang-rs](https://github.com/cooklang/cooklang-rs/blob/main/extensions.md) step references
(`@&(~1)dough{}`) for the edges between steps. `fromCooklang(text, { retrieved })` reads Cooklang into an L1
bundle. Both are written from the public syntax; nothing is borrowed from Cooklang's code.

### What doesn't survive export

| In the recipe graph | In Cooklang |
|---|---|
| Edges between steps | A step reference; which output port it took is only in the reference's name |
| Split and remainder amounts on edges | The ingredient's whole amount, at its first mention |
| `use` of a pinned recipe | A recipe reference by Implementation id (`@./pie-dough{}`); Version, binds, choices, hold, and `step` are lost |
| Choices | The default option only |
| Parameters and scaling rules | The default amounts; per-unit rates ("1 cup per guest") are left out |
| Compound amounts ("1 cup + 2 tbsp") | Words |
| Endpoints, attention, duration tables, control edges | Lost; a fixed duration becomes timers |
| Storage, yields, losses, conversions, provenance | Lost |
| Equipment size, settings, and which step uses which slot | Each kind of cookware once, at first use |
| `@ # ~` and braces in prose | Rewritten as words |

### What import doesn't read

- Techniques are always `step`, and a timed step is `active`: Cooklang states neither.
- A step's food can be taken once; a second reference to it only orders the steps.
- A recipe reference becomes a plain ingredient with a note, not a `use`: the text doesn't say which Version.
- Amounts in words ("a pinch") become a note. Section references (`@&(=2)`), aliases' hidden names, the hidden
  and new modifiers, and timer names are dropped.
- Front matter is read as flat `key: value` lines; only `title` and `servings` are used.
