# Honest Onions — roadmap

**The backlog lives in the [Honest Onions GitHub Project](https://github.com/users/richard-berg/projects/2).** Every concrete task, operator action, and open design decision is an issue there, grouped by phase (milestones) and by epic (sub-issues). This file keeps only the phase outline, the decision log, and the working mode.

**Constraint (Settled; revised 2026-12-19, D7):**
- M0 runs now, in parallel with Tactus, as an autonomous agent loop limited by machines and credits, not by operator time. Tactus Phase 0 keeps its own sessions.
- No crawling, and no public hosted services, until v1.x. The M0 instance serves one household.

## Phases
| Phase | Milestone | Scope | Epics |
|---|---|---|---|
| **R** (now; alongside M0 since D7) | [Phase R: Research and design](https://github.com/richard-berg/honest-onions/milestone/1) | Format, fixtures, pure engines, research, outreach | [R4 close-out](https://github.com/richard-berg/honest-onions/issues/1), [format spec](https://github.com/richard-berg/honest-onions/issues/14), [engines](https://github.com/richard-berg/honest-onions/issues/22), [diff/merge](https://github.com/richard-berg/honest-onions/issues/43), [conversion spike](https://github.com/richard-berg/honest-onions/issues/49), [taxonomy](https://github.com/richard-berg/honest-onions/issues/57), [lexicon](https://github.com/richard-berg/honest-onions/issues/64), [converters](https://github.com/richard-berg/honest-onions/issues/68), [package publication](https://github.com/richard-berg/honest-onions/issues/75), [outreach](https://github.com/richard-berg/honest-onions/issues/80), [legal and market](https://github.com/richard-berg/honest-onions/issues/87) |
| **M0** dogfood (started 2026-12-19, D7) | [M0: Dogfood](https://github.com/richard-berg/honest-onions/milestone/2) | Online-only web client, one household, Paprika and URL import, LLM conversion with review, focus mode with the scheduler, grocery list. **Exit:** the operator's family cooks from Honest Onions instead of Paprika for 4 weeks | [Scaffold](https://github.com/richard-berg/honest-onions/issues/95), [households](https://github.com/richard-berg/honest-onions/issues/96), [objects](https://github.com/richard-berg/honest-onions/issues/97), [import](https://github.com/richard-berg/honest-onions/issues/98), [conversion](https://github.com/richard-berg/honest-onions/issues/99), [editor](https://github.com/richard-berg/honest-onions/issues/100), [focus mode](https://github.com/richard-berg/honest-onions/issues/101), [grocery list](https://github.com/richard-berg/honest-onions/issues/102), [web client](https://github.com/richard-berg/honest-onions/issues/103) |
| **v1.0** store launch | [v1.0: Store launch](https://github.com/richard-berg/honest-onions/milestone/3) | Expo apps and offline, meal planner and pantry, OCR import, nutrition, forks and change requests, kitchen profiles, timing telemetry, donations | Placeholder epics |
| **v1.x** and later | [v1.x: Commons and beyond](https://github.com/richard-berg/honest-onions/milestone/4) | Public commons with SSR pages, canonical curation, index-only crawl, GitHub mirror, voice and video, multiple cooks | Placeholder epics; beyond that, the [v2+ backlog](product-requirements.md#v2-backlog-track-dont-build-in-v1) |

**Phase R priorities (operator, 2026-10-23):**
- **P0:** R4 close-out.
- **P1:** format spec and conformance (required for publishing packages); the R5 scheduler; the R3 conversion spike.
- **P2:** R8 diff/merge, R7 taxonomy, R10 lexicon, converters, package publication, and the legal brief.
- **P3:** competitor teardown, outreach, the essay, and trademarks.

## How the Project is used
The Project is a copy of the Tactus project layout.
- **Labels:**
  - **Type:** `type:epic` (parent; its tasks are sub-issues), `type:task` (PR-sized, self-contained spec), `type:operator`, `type:decision`.
  - **Area:** `area:*` (mirrored in the *Workstream* field).
  - **Flags:** `format-change` (changes the schema, canonical form, or content hashes); `agent-brief` (a strong model hardened it, so a cheap builder may take it; [ADR-017](technical-design.md)).
- **Fields:**
  - **Status:** Backlog → Needs spec → Ready → In progress → In review → Done, plus Blocked.
  - **Executor:** Agent, Operator, or Pair.
  - **Also:** Priority, Size, and ADRs.
- **Dependencies:** native "blocked by" relationships, also listed in each issue body.
- **Agents:**
  - Cheap-model builders (Pi) take only what `pwsh scripts/agent-queue.ps1 -Briefed` lists, unattended through `pnpm pi:runs <n> …` or paired through `/issue <n>` ([ADR-017](technical-design.md)); strong-model sessions brief the next batch with `harden-spec`.
  - Builds land as PRs from branch `pi/<n>` (Status *In review*); the operator merges green ones in batches with `pnpm agent:merge`, which sets them *Done*.
  - Otherwise, take the top item in the *Agent queue* view (Ready, Executor Agent, sorted by priority).
  - Fixture work follows [fixture-authoring.md](fixture-authoring.md).
  - When done, comment a short outcome, and update the docs the issue names.
- **Decision issues:** record their outcome in the design doc they reference (marked *Settled*) before closing.
- **Settled by use** (operator, 2026-10-31): notation is *Settled* when an engine or lint rule implements it, or a reviewed fixture from a real source exercises it, not by reading the docs alone. Until then it stays *Proposed* and names the issue that will exercise it (control edges: #119 or #28). Fixture reviews start from `pnpm hon check` (lint) and a source check, not a read-through.

## Decision log
- **D1 [settled 2026-10-11] Scope staging (G1):**
  - **M0 "dogfood":**
    - an **online-only** web client;
    - one household;
    - Paprika and URL import;
    - LLM conversion to L2 plus a review UI;
    - focus mode with the scheduler;
    - grocery list.
  - **v1.0 store launch** = the rest of the v1 list, including offline (with the Expo apps).
  - **v1.x:** voice and video per step.
- **D2 [settled 2026-10-11] Licensing mechanics (G3):**
  - a **CLA**: a lightweight, Apache-style individual agreement through CLA-assistant;
  - an **AGPL §7 additional permission** for app-store distribution.
  - Tactus should adopt the same (tracked in the Tactus repo).
- **D3 [settled 2026-10-11]:** a meal-planner entry *is* a planned Cook (G12).
- **D4 [settled 2026-10-11] Build, with hedges against abandonware** (option A; see [technical-design](technical-design.md) ADR-014 to ADR-016).
  - **Hedges:**
    - independently reusable recipe-graph packages in this public repository (revised 2026-12-24, [#501](https://github.com/richard-berg/honest-onions/issues/501));
    - a design essay after R4;
    - start M0 from a copy-and-paste Tactus scaffold;
    - one-way borrowing under license tiers;
    - a sunset protocol.
  - **Revisit before M0 starts**, or sooner if any of these happens:
    - Cooklang adopts explicit edges and typed intermediates;
    - RecipeSage's maintainer wants a graph-based recipe model *and* relaxes the no-AI-code policy;
    - an open-source app ships reusable shared sub-recipes.
  - **Revisited 2026-12-19 ([#144](https://github.com/richard-berg/honest-onions/issues/144)): confirmed.** No trigger has fired since 2026-10-11:
    - **Cooklang:** not adopted. [Proposal 0027](https://github.com/cooklang/spec/pull/165) (named intermediate products, so explicit edges, without types) has been an open, unmerged PR since 2026-11-14 ✅. Watch it.
    - **RecipeSage:** its [README](https://github.com/julianpoy/RecipeSage#contributions-with-ai-content) still refuses any AI-assisted code ✅, and we found no plan there for a graph model.
    - **Sub-recipes:** nothing new. Read literally, this one was already true when D4 was settled: Mealie has shipped "recipe as ingredient" since [v3.5.0](https://github.com/mealie-recipes/mealie/releases/tag/v3.5.0) (2025-11-14) ✅, Tandoor lets a step be another recipe ✅, and Cooklang references recipes by path. We read the trigger as meaning what none of them has: a dependency on an abstract Product that interchangeable, versioned recipes satisfy.
- **D5 [settled 2026-10-11, revised the same day] License for each public surface** (ADR-008 table):
  - CC BY 4.0 for the specification text and MIT for the schema, conformance cases and format converters;
  - **MPL-2.0 for engines**;
  - **CC0 for reference data and the recipe commons**;
  - CC BY for the Technique lexicon;
  - AGPL-3.0-only for the app.
  - Data from sources that require attribution or share-alike (Open Food Facts, CIQUAL) lives in separate linked datasets.
  - The data contributor terms include a relicense clause.
- **ADR review [2026-10-11]:**
  - Settled: ADR-004, ADR-006 (Python still open until R3), ADR-009, ADR-011, ADR-013, ADR-014.
  - Still Proposed: ADR-005 (R6), ADR-007 (G2), ADR-010 (later).
- **D6 [settled 2026-11-28] Trust the cheap builder more, and spend the strong model on reaching M0:**
  - Light briefs by default: the goal, files, canonical functions, and acceptance tests, with no steps or fix text. Full briefs only for the format, fixtures, and licensing.
  - Builds run unattended in batches and land as PRs the operator merges in batches.
  - Strong-model review by sample: about every 10 builds, any failed build, and a red-team at each milestone.
  - Red-team findings are filed only when they affect M0 or the format; the rest go to one post-M0 hardening issue.
  - The harness is frozen except for failed builds and stumbles seen in 3 or more builds. Tactus shares this process, so a speed-up in one helps both.
- **D7 [settled 2026-12-19] Start M0 now, autonomously:**
  - M0 starts now instead of after the Tactus cutover, in parallel with Tactus. Every M0 epic stays in scope, including the editor (#100) and the sync protocol (#97).
  - A Claude Code session in the devcontainer drives the work (`.claude/skills/drive`): it briefs issues, runs the cheap builders, builds the strong-model ("Pair") tasks itself, and merges green PRs. It stops for the operator only for a real decision (product direction, spend, accounts and credentials, reversing a *Settled* doc) or an intractable problem.
  - Hosting: Cloud Run, as in Tactus (its ADR-014), in its own GCP project under the billing account Tactus will share; Postgres on Neon's free plan, as Tactus's testbed plans, until usage outgrows it. A home server is the fallback. The OpenTofu is written to be copied into Tactus.
  - The conversion model is chosen by an eval on a gold set from the operator's Paprika library (#99), not up front.
  - Format work that changes stored hashes (#15, #18) lands before the app stores Versions.
- **D8 [settled 2026-12-19] Pi builds app work too; Sonnet drives; Opus reviews in batches:**
  - Cheap builders take any task or bug a brief can pin down with tests, app code included (ADR-017's scope, widened). Pair is kept for copying from another repo, cloud and credentials, designs, docs, decisions, evals, research, fixtures, the harness, and the foundations later app issues copy (#145, #150).
  - The driver runs on Sonnet (`DRIVE_MODEL`). `scripts/drive.sh` runs `review-build` on Opus (`DRIVE_REVIEW_MODEL`) in its own session between iterations: when 10 builds by Pi or the driver have landed since the last review, and for any build that failed twice (label `needs-review`). The driver's own builds and briefs are reviewed too.
- **Backlog moved to GitHub [2026-10-23]:** the R/H task lists in this file became issues in the Project. Concrete todos no longer live in the docs.
- **D9 [settled 2026-12-22] `recipe-graph/1.0` and semantic versioning (#366, #404):**
  - the format is versioned by semantic versioning, starting at 1.0, and content ids hash only the major version;
  - 1.0 replaced the `0.x` drafts, breaking every earlier recipe and Version id once, before anyone depended on them;
  - the deployed app's stored data (all raw L0 imports) is wiped, not migrated.

- **D10 [settled 2026-12-22] Two driver workflows, one attempt and one retry, and bakeoffs:**
  - `pnpm drive` with `--agent pi` (the default, now `--driver claude --agent pi`) is D8: the driver briefs, Pi builds. With `--agent claude` (requires `--driver claude`) the driver builds Agent issues with Claude Code's own subagents instead: a `builder` in its own worktree, straight from the issue, then a `build-reviewer` with fresh context. It needs no briefs and no OpenRouter credit, but uses more of the Claude plan.
  - Every build is one attempt and one retry, then `needs-review`. This replaces best of three: in 45 of the first 60 funded runs all three attempts passed, and in 8 none did, mostly for one shared cause in the brief or the guard. Picking the smallest passing diff chose the wrong build in #168 (both rejected attempts handled the case that became #262) and the worst of three in #395.
  - `pnpm bakeoff <model A> <model B>` compares any two models, each on Pi or Claude Code, on the same 8 issues, with a blind review. Workflow and model choices rest on its results.
- **D11 [settled 2026-12-23] Pi driver mode; separate driver and agent choices:**
  - `pnpm drive --driver claude|pi --agent pi|claude` separates who runs the loop from who builds Agent issues (defaults: `claude`, `pi`; `--driver pi --agent claude` is refused). No automatic fallback between harnesses.
  - A Pi driver handles all driver duties except strong-model review: what is due stays in the existing signals (the cadence and `needs-review`), copied to `~/.honest-onions/drive/review-queue.json` with notes for any other oversight work, and a Claude driver runs it all when it is back: never skipped, never run by Pi. It stays clear that Pi fresh-eyes pre-PR reviews are cheap reviews, never full strong-model review.
  - A Pi driver keeps `specs/` and issue briefs read-only unless `--allow-pi-specs` is passed, builds only code-shaped Pair issues, leaves failed builds and SPEC QUESTIONs for Claude or the operator, always prefers Ready coding work over review or oversight work, and counts its own session as one of the `--parallel` ones. Both drivers share one guard; a Pi driver also can't change the harness, golden data, or the format, which the guard checks again on each push. A Pi outage exits and informs the operator.
  - Commits use harness-and-model identities on `@honestonions.org` (versions and `-latest` omitted), for both harnesses; the STOP file and logs are harness-neutral under `~/.honest-onions/drive/`.
- **D12 [settled 2026-12-23] A Claude usage limit doesn't stop the work that needs no Claude:** while it lasts, `scripts/drive.sh` merges green `pi/<n>` and `drive/<n>` PRs and starts briefed Pi builds, by the rules a session follows. What needs judgment (a retry, a held PR, a red `main`, specs, reviews) waits for Claude.

## Working mode
- A few hours per week of operator time; agents do most of the work.
- The app and reusable packages share one public repository. Keep the [license map](../README.md#license) and local license files aligned. Apply ADR-015 before distributing any package.

## Done so far
- **Concept interview, domain model v0, technical design v0, competitor landscape, academic prior-art review** (2026-10-11).
- **R4a schema adoption** (2026-10-11):
  - our own JSON format;
  - JCS plus canonicalization rules;
  - `sha-256:<hex>` ids;
  - a JSON-LD projection;
  - JSON-only authoring;
  - UCUM unit codes;
  - inline edges.

  See [schema-adoption](research/schema-adoption.md). The YAML probes are in `fixtures/probes-yaml/`.
- **R4b composition corpus and first engine pieces** (2026-10-11 to 2026-10-14, operator-reviewed). The operator confirmed or revised the notation and composition rules; answers are in each fixture's `expect.resolved` and the [domain model](domain-model.md).
  - **Fixtures:** whipped cream, staples, buttermilk, pie dough (H1), stock (H2), and the dinner menu (H3).
  - **Code:** the TS workspace with `@honestonions/recipe-schema` (MIT) and `@honestonions/engines` (MPL-2.0), and the `pnpm hon` CLI.
- **R4c fixtures drafted** (2026-10-15): pasta night (F1), marinades and braises (F2), baking pan geometry (F3), and an L0 raw import (F4). Their reviews are in the [R4 close-out epic](https://github.com/richard-berg/honest-onions/issues/1).
- **R9 naming** (2026-10-11):
  - the name is Honest Onions;
  - honestonions.org is registered;
  - the repo, packages and format id are renamed.

  Trademark and domain checks remain ([epic](https://github.com/richard-berg/honest-onions/issues/87)).
