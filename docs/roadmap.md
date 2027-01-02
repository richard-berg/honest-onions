# Honest Onions — roadmap

For people planning releases. The [GitHub Project](https://github.com/users/richard-berg/projects/2) tracks work by phase and epic.

**Release constraints**
- M0 runs in parallel with Tactus. Conductor handles automated work within available machine capacity and credits.
- No crawling, and no public hosted services, until v1.x. The M0 instance serves one household.

## Phases
| Phase | Milestone | Scope | Epics |
|---|---|---|---|
| **R** | [Research and design](https://github.com/richard-berg/honest-onions/milestone/1) | Format, fixtures, pure engines, research and outreach alongside M0 | [Technique lexicon](https://github.com/richard-berg/honest-onions/issues/64), [package publication](https://github.com/richard-berg/honest-onions/issues/75), [outreach](https://github.com/richard-berg/honest-onions/issues/80), [legal and market research](https://github.com/richard-berg/honest-onions/issues/87) |
| **M0** | [Household use](https://github.com/richard-berg/honest-onions/milestone/2) | Online web client for one household, Paprika and URL import, LLM conversion with review, library, editor, recipe view, scaling, focus mode with the scheduler and grocery list | [Import](https://github.com/richard-berg/honest-onions/issues/98), [conversion](https://github.com/richard-berg/honest-onions/issues/99), [web client](https://github.com/richard-berg/honest-onions/issues/103) |
| **v1.0** store launch | [v1.0: Store launch](https://github.com/richard-berg/honest-onions/milestone/3) | Expo apps and offline, meal planner and pantry, OCR import, nutrition, forks and change requests, kitchen profiles, timing telemetry, donations | Placeholder epics |
| **v1.x** and later | [v1.x: Commons and beyond](https://github.com/richard-berg/honest-onions/milestone/4) | Public commons with SSR pages, canonical curation, index-only crawl, GitHub mirror, voice and video, multiple cooks | Placeholder epics; beyond that, the [v2+ backlog](product-requirements.md#v2-backlog-track-dont-build-in-v1) |

Milestones group features for release. Independent work can proceed across milestones when its prerequisites are met. Report problems as they arise during household use.

## How the Project is used

See [project conventions](operator-guide.md#how-the-project-is-used).

## Decision log

See the [decision log](decision-log.md).

## Working mode

See the [operator guide](operator-guide.md#working-mode).
