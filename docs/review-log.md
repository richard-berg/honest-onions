# Review log

Batch reviews that found nothing to fix (`.claude/skills/review-build`). A review that fixed something is its own commit, so it isn't listed here. Newest last.

- 2026-12-24, the builds after c471e3c through b2001aa (#485, #493, #494, #495, #497, #498, #506, and the briefs for #485, #494, #495, #497): nothing to fix. One finding that does not affect M0 went to #141.
- 2026-12-24, the held build of #502 (#543): nothing to fix in the build, which landed as it was. `review-check` held it wrongly: a multi-line block outside **Contracts** whose lead-in says "replace" or "delete" must match unindented, so code to paste inside a function never matches. First time seen; until a third (the harness freeze), put a bold label directly above such a fence in the brief.
