# Honest Onions

**Honest Onions** is the product name; honestonions.org is the canonical domain (see [product-requirements.md](docs/product-requirements.md#branding)).
- **Code names:** `hon` is the code and CLI short form, and `@honestonions/*` is the npm scope.
- **Format id:** fixtures use the vendor-neutral `recipe-graph/<version>`.
- **Former codename:** `grapheaty`, which still appears in git history and older notes.

It is a FOSS (AGPL) recipe app built on the idea of **recipes as code**:
- recipes are versioned, composable, typed DAGs;
- parents depend on abstract **Products** ("whipped cream, soft peaks"), and interchangeable **Implementations** (recipes) produce them.

It follows the same "Lichess model" as [../tactus](../tactus/AGENTS.md): one flagship hosted instance, free and donation-funded. **Households come first** (replacing the operator's family's Paprika); a public commons grows later.

## Status
- Concept interview: **done** (2026-10-11).
- Domain model v0 sketch, technical design v0, and competitor landscape: **done** (2026-10-11).
- Academic prior-art review: **done** (2026-10-11).
- **Tactus has priority until Sept 2027.** Work here is limited to design, research, and pure-engine prototypes. See [docs/roadmap.md](docs/roadmap.md) for the phases and decisions (D1–D5, all settled).
- **Backlog:** every concrete task, operator action, and open design decision is a GitHub issue in the [Honest Onions Project](https://github.com/users/richard-berg/projects/2). The docs hold design and research, not todo lists.

## Read first
- [docs/product-requirements.md](docs/product-requirements.md): positioning, pillars, v1 scope, the content and legal posture, licensing, and **open design gaps G1–G13**.
- [docs/domain-model.md](docs/domain-model.md): Products and Implementations, Versions (content-addressed), the recipe-graph nodes and edges, quantities and scaling, the time model, equipment, Cook (execution instance), provenance, maturity levels L0–L3, and invariants.
- [docs/technical-design.md](docs/technical-design.md): ADRs. **Inherit Tactus ADRs by default** and record any divergence.
- [docs/competitor-landscape.md](docs/competitor-landscape.md): RecipeSage, KitchenCadence, Time To Plate, Git Cookin', Cooklang, flow-graph research, and B2B kitchen software.
- [docs/academic-prior-art.md](docs/academic-prior-art.md): flow-graph corpora (Kyoto/Tokyo), NAIST scheduling, the Ashoka action-graph DSL, Corel, Peterson's recipe DAGs, reusable code and data, and collaborator candidates.
- [docs/roadmap.md](docs/roadmap.md): phases, Project conventions, and the decision log.
- [docs/fixture-authoring.md](docs/fixture-authoring.md): sources, conventions, operator rules, and workflow for fixture work.

## Conventions for agents
- Items marked **Settled** in the docs stand unless the user reopens them. Items marked **Proposed** await review; items marked **Open** need research.
- **Two graphs, never just "the graph":**
  - the **recipe graph** (the DAG of operations in a Version);
  - the **history graph** (commits, branches, merges).
- Engines (`packages/engines`: `core`, `units`, `scale`, `schedule`, `lint`, `render`; MPL-2.0) are **pure TypeScript with no I/O**, tested against the golden fixtures in `fixtures/recipes/`. The schema with hashing (`packages/recipe-schema`) and the converters (`packages/converters`) are MIT. Never import MPL code into MIT packages.
- **Workspace:** a pnpm workspace on Node 24.
  - Packages: `@honestonions/recipe-schema` (MIT), `@honestonions/engines` (MPL-2.0), and `@honestonions/reference-data` (CC0 JSON data, e.g. equipment types; engines take it as arguments, only the CLI and tests read it).
  - Commands: `pnpm test` (Vitest), `pnpm typecheck`, and `pnpm hon <command>` for the fixture CLI.
  - After a package rename, run `pnpm install` so the workspace links in `node_modules` are refreshed.
- **Windows dev box (PowerShell):**
  - Node comes from fnm. In a new shell, run `fnm env --use-on-cd --shell powershell | Out-String | Invoke-Expression`.
  - For `½` and `°F`, set `[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)`.
  - Put multi-line commands in a script file; pasted multi-line commands get split.
  - Commit with explicit paths, never `git add -A`: other sessions may be editing.
- **Current work:** take the top item in the Project's **Agent queue** view (Status Ready, Executor Agent, by priority). Each issue is a self-contained spec, and its "Blocked by" list must be closed first.
  - When you finish, comment a short outcome on the issue and update the docs it names.
  - Record decision outcomes in the referenced doc (marked *Settled*).
  - Don't add task lists to the docs: file an issue instead (labels `type:*` and `area:*`, a milestone, and the Project fields).
- Never put verbatim third-party recipe prose or images into fixtures, commits, or public content. Paraphrase it and record provenance.
- **Borrowing code or data:** follow the license tiers in technical-design ADR-016.
  - Record every source in that package's `THIRD_PARTY.md`.
  - Never copy RecipeSage code.
  - Never commit NC, ND, or unlicensed data.
- Mark claims about competitors ✅ (verified on a date) or ⚠️ (unverified).
