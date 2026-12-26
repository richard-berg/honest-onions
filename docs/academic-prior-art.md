# Honest Onions — academic prior art (2026-10-11)

Research on representing recipes as graphs: which ideas to borrow, what can be reused, and who might collaborate. This doc complements [competitor-landscape.md](competitor-landscape.md), which covers products.

**Legend:**
- 📖 full text read;
- 📄 abstract and metadata only (paywalled or bot-blocked);
- ⚠️ from memory or citation only, not yet verified.

Contact details appear in the papers themselves. Don't copy personal emails into this repo.

## TL;DR
1. **The Kyoto/Tokyo flow-graph schema is the closest academic relative of our recipe graph,** and it has a **300-recipe English gold set**. Use it to score our LLM importer at the edge level.
   - Their key lesson: **identity and coreference edges are where automatic extraction fails.**
     - Examples: "the batter" = the output of step 2, or "pot lid" is part of "pot".
     - Recall was 12–37% even with gold entities.
   - Our import review UI should focus on exactly those edges.
2. **We are missing control edges.**
   - Flow graphs have `V-tm` ("when the water boils, add…"), and the Action-Graph DSL has *interjections* ("add the garlic halfway through", "add water every 2 min").
   - Our domain model has data edges and a polling attention class, but no **start-when triggers** and no **mid-op additions**.
   - **Adopt both** (see the domain-model update).
3. **A shared technique lexicon is the missing piece across the field:** verbs with parameter slots, defaults, pre- and postconditions, and attention-class defaults.
   - Ashoka (Kumbhakern et al.) plans one, and UQAC built a curated action vocabulary over 2M graphs.
   - We need one too. **This is the most natural first collaboration.**
4. **Products are functional roles, not compositions.** Peterson's analysis found that intermediates with the same name ("batter", "dry mixture") overlap in only about 5% of their ingredients (mean Jaccard 0.052). This is direct evidence for gap G13: define Products by state, role, and sensory spec, not by ingredient lists.
5. **Optimal multi-dish scheduling measurably helps real cooks.** NAIST's user study (Nakabe et al.) cut actual cooking time by up to 13 min (14.8%) against free cooking. Small home menus are within reach of exact branch-and-bound search, so use it to validate our heuristic scheduler.
6. **Nobody in academia does versioning, composition (Products and Implementations), demand-driven scaling, or households.** Those remain ours. Academic work is about representation and extraction, which is exactly what we need to borrow.

## Paper-by-paper

### Flow-graph lineage: Kyoto University / University of Tokyo
- **Mori, Maeta, Yamakata, Sasada (LREC 2014), "Flow Graph Corpus from Recipe Texts"** 📖
  - **Corpus:** 266 Japanese recipes from Cookpad; 200 random plus 66 of one dish (nikujaga).
  - **Entity tags (r-NE):**
    - F: food
    - T: tool
    - D: duration
    - Q: quantity
    - Ac: action by chef
    - Af: action by food
    - Sf: state of food
    - St: state of tool
  - **Edge labels:**
    - subj, d-obj, i-obj;
    - F-comp, T-comp (food or tool used as an instrument);
    - F-eq, T-eq, A-eq (coreference);
    - F-part-of, T-part-of;
    - F-set (a category name referring to several foods);
    - **V-tm** (a timing or condition verb: "when it boils…");
    - other-mod.
  - **The graph is a DAG, not a tree.** About 3 extra arcs per recipe come from splits, merges, and coreference.
  - Data license not stated.
- **Yamakata, Imahori, Maeta, Mori (ICMEW 2016), "A method for extracting major workflow composed of ingredients, tools, and actions from cooking procedural text"** 📄
  - Summarizes a full flow graph into a "major workflow" DAG, evaluated against major workflows extracted by hand.
  - **Borrow for semantic zoom:** the zoomed-out view should be a principled summary of the graph, not just collapsed sub-recipes.
- **Yamakata, Mori, Carroll (LREC 2020), "English Recipe Flow Graph Corpus"** 📖
  - **Corpus:** 300 recipes from Allrecipes UK/Ireland (100 popular, 200 random).
  - **Tags:** adds **Ac2** (a discontinuous action, e.g. "Preheat [oven] … to 180 °C") and **At** (action by tool, e.g. "skewer comes out clean").
  - **Inter-annotator agreement:** r-NE F1 90.5; flow graph F1 82.3.
  - **Baselines:**
    - BERT-NER F1 87.6;
    - edge F1 71.1 with gold entities, **43.3 end-to-end**.
  - **Per-label recall with gold entities:**
    - Targ 82%, Dest 80%, V-tm 74%;
    - **F-eq 20%, F-part-of 12%, T-eq 13%, A-eq 36%.**
  - **Data:** `github.com/yamakata/recipe_dataset` (r-100 and r-200 as `.list` and `.flow` files).
  - **License:**
    - The repo has no license file.
    - The *paper* is CC BY-NC.
    - The underlying recipe text is Allrecipes'.
    - **Treat it as internal evaluation only: never commit it, never redistribute it.** Ask the authors for terms.
- **Shirai, Hashimoto, Nishimura, Kameko, Kurita, Mori (COLING 2022; JNLP 2023), "Visual Recipe Flow"** 📄
  - Pairs flow graphs with images of object state after each action.
  - **Relevant to:** per-step photos and visual sensory endpoints ("until golden").

### Scheduling: NAIST (Yasumoto lab)
- **Nakabe, Mizumoto, Suwa, Yasumoto (Algorithms 14(2):67, 2021, CC BY), "Optimal Cooking Procedure Presentation System for Multiple Recipes and Investigating Its Effect"** 📄 (the MDPI PDF was bot-blocked)
  - **Approach:**
    - Treats each recipe as a task graph and multi-dish cooking as a task-scheduling problem.
    - Solves it with **PDF/IHS**, a sequential optimization algorithm for task scheduling.
    - Adds two cooking-specific extensions to its preprocessing and bounding steps, cutting run time by up to 44%.
    - Accounts for **per-user skill and environment**.
  - **User study:** 3 recipes × 10 participants; actual cooking time fell by up to 13 min (14.8%).
  - **Borrow:**
    - an exact scheduler as an oracle for our heuristic on golden fixtures;
    - per-user duration multipliers (already G10).
  - **Their study is evidence for our core value claim.**

### Recipe DSLs and ontologies
- **Kumbhakern, Gupta, Dey, Das (MMFood '25 @ ACM MM; arXiv 2509.04159, CC BY-NC-ND), "Towards an Action-Centric Ontology for Cooking Procedures Using Temporal Graphs"** 📖
  - **Affiliation:** Ashoka University, funded by the Mphasis AI & Applied Tech Lab.
  - **Three action types:**
    - **Process:** a state change;
    - **Transfer:** a change of environment (container, location, optional geometry);
    - **Plate:** final assembly (not yet developed).
  - **Partially Processed Components (PPCs):** unnamed intermediate outputs, implicit in the graph but recoverable by walking backward. This matches our anonymous intermediates.
  - **Environment lineage:** an item stays in its environment until an explicit Transfer moves it. This makes **pan occupancy and reuse** explicit (e.g. take the sausages out, then put the mushrooms in the same pan).
  - **Concurrency:**
    - independent branches;
    - **interjections** inside a Process, either *breaking* ("add garlic halfway through sautéing") or *repeating* ("add water every 2 min").
  - **Technique lexicon** (planned, with one example given): entries such as `dry_fry` and `baste(agent, target, frequency)`, with parameter slots, defaults, and pre- and postconditions.
  - **Planned pipeline:**
    1. LLM **simplification** (atomic steps, coreferences resolved);
    2. LLM **standardization** against ingredient and technique lexicons;
    3. NER/IE **parsing**;
    4. an **implicit-step recovery** module.

    This is nearly identical to our ADR-006.
  - **Evaluation:**
    - A **29-item 2/1/0 coverage rubric** (explicit / implicit / missing, max 58): their Action-Graph scored 72.4%, MILK 46.6%, Bagler's Culinary Grammar 43.1%, Corel 31.0%.
    - Only one recipe (a full English breakfast) was encoded by hand.
    - No code.
  - **Gaps they admit:**
    - Transfer quantity and partial transfers are underspecified;
    - residue (fat, fond);
    - transfer mode (pour, drain, scrape).
  - **Gaps vs us:**
    - no units or density;
    - no scaling;
    - no versioning;
    - no Products/Implementations.
- **Roorda (Groningen BSc, 2021; supervisors T. van der Storm and V. Andrikopoulos), "Corel: A DSL for Cooking Recipes"** 📖
  - **Design:**
    - Markdown-like syntax with `{ingredient}` definitions, `@ref@` references, `<350 °F>` temperatures, and `|8 minutes|` timers;
    - implemented in **Rascal** (about 2.1k lines);
    - an Eclipse IDE plugin;
    - compiles to an interactive web page.
  - **Method:** a **FODA feature diagram** of recipe features, derived from 20 Food.com recipes.
  - **Unit handling:**
    - units validated with **Frink**;
    - **volume → mass via the FAO/INFOODS density database**, with fuzzy matching and the match shown to the author for confirmation;
    - nutrition from the Dutch **NEVO** database;
    - scaled output keeps fractions.
  - **Evaluation on 20 held-out recipes:** the most frequent features Corel *couldn't* express were:
    - **appliance or vessel references** (48);
    - **target states / "until…"** (32);
    - ingredient notes (20);
    - time-range guidelines (15).

    This independently supports our priorities on equipment, endpoints, and ranges.
  - No composition, concurrency, or edges.
- **Peterson (Ramapo College of New Jersey MS CS thesis, Fall 2025; advisor L. D'Antonio), "Methodology for Abstracting and Comparing Recipes using Directed Acyclic Graphs"** 📖
  - **Model:**
    - a DAG of ingredients, equipment, actions, and intermediates;
    - **producer-consumer edges** plus prerequisite edges;
    - a JSON schema with `input_ingredients`, `output_intermediate`, `duration`, and `concurrentWith`;
    - a MariaDB table of **canonical symbols plus aliases**.
  - **Metrics:**
    - **critical path length**;
    - **branch count**;
    - a complexity score `C = 0.5·branches + 0.35·actions + 0.15·ingredients` with percentile buckets (beginner, advanced, expert), not validated against users.
  - **Dataset:** 76 hand-entered family *baking* recipes. **93% had a single branch**, so baking recipes are mostly linear; DAG value concentrates in multi-component dishes and meals.
  - **Finding:** intermediates with the same name don't share composition (mean Jaccard 0.052); a name signals the intermediate's role, not its contents.
  - **Stack:** Python/FastAPI, MongoDB/MariaDB, Laravel/Vue, NetworkX. **No public code.**
- **Nguemtchom, Doukaga, Fortin, Bouchard (Intelligent Environments 2026 workshops, AISE vol. 35, CC BY-NC), "A Graph-Based Dataset for Cooking Activity Recognition from Recipe Structures"** 📄
  - **Affiliation:** UQAC (Université du Québec à Chicoutimi), whose ambient-assisted-living work supports independent cooking for older adults with cognitive decline.
  - **Pipeline:**
    - Recipe1M is converted into sequences of atomic, observable actions by a **controlled LLM pipeline against a curated culinary action vocabulary**;
    - multi-stage validation: automated checks, taxonomy rules, and targeted manual review;
    - the result is **>2M action graphs**, described as "freely available".
  - **Borrow:**
    - the action vocabulary as a seed for our technique lexicon;
    - their validation design for our LLM importer.
  - **Caveat:** Recipe1M is for non-commercial research (the Recipe1M+ paper's repository lists [CC BY-NC-SA](https://dspace.mit.edu/handle/1721.1/130340); access needs an account that accepts its terms) ✅ (2026-12-23). The paper calls the dataset "freely available" but names no dataset license ([publisher page](https://ebooks.iospress.nl/volumearticle/79502)); CC BY-NC covers the article.
  - **Relevant to accessibility:** one-step-at-a-time focus mode is an assistive feature.

### Adjacent work (found via citation graphs; metadata verified)
- **Donatelli, Schmidt, Biswas, Köhn, Zhai, Koller (EMNLP 2021), "Aligning Actions Across Recipe Graphs"** (Saarland). The **ARA** corpus aligns individual actions across different recipes for the same dish.
  - **Directly relevant to Products/Implementations:**
    - aligning forks;
    - detecting duplicate imports;
    - suggesting which steps differ between implementations.
  - Follow-up: Stein, Donatelli, Koller (DMR 2023), "From Sentence to Action: Splitting AMR Graphs for Recipe Instructions".
- **Mizrahi & Shahaf (CIKM 2021), "50 Ways to Bake a Cookie: Mapping the Landscape of Procedural Texts"** (Hebrew University). Summarizes *many* recipes for one dish into a single graph of what they share and where they differ. User studies support its use for adapting and spicing up recipes.
  - **This is the UX for a commons Product page:** "all the implementations of whipped cream, and where they diverge."
- **Shirai & Kim (2022), "EaT-PIM: Substituting Entities in Procedural Instructions Using Flow Graphs and Embeddings"**. Suggests substitutions using graph structure. Relevant to `choice` nodes and substitution suggestions.
- **Cao et al. (TACL 2024), "Cultural Adaptation of Recipes"** (Copenhagen; with Donatelli and Hershcovich). Relevant to forks as adaptations.
- **Nevens et al. (LREC-COLING 2024), "A Benchmark for Recipe Understanding in Artificial Agents"** (VUB / Bremen). Maps recipes to executable kitchen actions and evaluates them in simulators.
  - **Critique worth noting:** a single gold plan per recipe penalizes valid alternative orderings. Partial-order (DAG) evaluation avoids that, and we should evaluate the same way.
- **Pan et al. (ACM MM 2020), "Multi-modal Cooking Workflow Construction for Food Recipes"** (NUS).
- **Ohsugi & Matsushita (CEA@IJCAI 2018), "Presentation of failure-prone processes in a cooking recipe"**. Relevant to focus-mode warnings at risky steps.
- **Kagawa et al. (ICADL 2023, with Yamakata).** Studies how document structure affects users' decisions about recipes. Relevant to how we render recipes.
- **Earlier work**, citations checked 2026-12-23 ✅ (abstracts and citing papers, not full reads):
  - [Jermsurawong & Habash (EMNLP 2015)](https://aclanthology.org/D15-1090/), SIMMR: ingredient–instruction dependency trees;
  - [Kiddon et al. (EMNLP 2015)](https://aclanthology.org/D15-1114/), "Mise en Place": unsupervised extraction of action graphs;
  - [Tasse & Smith (2008)](https://www.cs.cmu.edu/~ark/CURD), the MILK language and its annotated corpus (CURD);
  - [Bagler (2022)](https://arxiv.org/abs/2211.09059), "A Generative Grammar of Cooking", and [Diwan, Batra, Bagler (2020)](https://arxiv.org/abs/2004.12184), recipe entities and step order;
  - Hamada et al. (ACM MM 2005) "Cooking Navi", an early multimedia cooking assistant; later work cites it for modeling a recipe as a workflow graph;
  - Müller & Bergmann (Trier), [CookingCAKE](https://ceur-ws.org/Vol-1520/paper23.pdf): adapting recipes held as workflows with case-based reasoning;
  - [Papadopoulos et al. (CVPR 2022)](https://arxiv.org/abs/2203.16071), recipes as program representations.
- **Venues:** CEA (the Cooking and Eating Activities workshop series), MMFood (ACM MM), LREC/COLING, and Intelligent Environments.

## Reusable code and data

| Resource | What | License | Use |
|---|---|---|---|
| `yamakata/recipe_dataset` | 300 English recipes with flow graphs | **Unstated** (paper CC BY-NC; source text from Allrecipes) | Internal edge-level eval for R3. Don't commit it. Ask the authors. |
| `hhursev/recipe-scrapers` ✅ | Python scraper for schema.org/HTML; about 250 contributors; does not get around bot protection | MIT | Reference for site quirks in TypeScript URL imports (ADR-006). |
| [strangetom/ingredient-parser](https://github.com/strangetom/ingredient-parser) ✅ | Python CRF model for ingredient lines trained on about 88k sentences with 95% reported sentence-level accuracy. Outputs name, amount, size, preparation, purpose, a **`PREPARED_INGREDIENT` flag** (whether the amount is measured before or after a transform), and **`foundation_foods`** (links to USDA FDC) | MIT (Python code) | Upstream project for the TypeScript port under consideration. |
| [FAO/INFOODS Density Database 2.0](https://www.fao.org/4/ap815e/ap815e.pdf) (2012) ✅ (2026-12-23) | Food densities | **All rights reserved:** non-commercial use on request; commercial use may incur fees. Effectively NC | **Don't commit or ship it.** Take volume↔mass facts from USDA FDC. Local evaluation only ([ADR-016](technical-design.md)). |
| USDA FoodData Central | Nutrients and portion weights | Public domain | Already planned (ADR-011). |
| UQAC action graphs ✅ (2026-12-23) | More than 2M action graphs plus an action vocabulary | No dataset license stated and no download found; built from Recipe1M (non-commercial) | Ideas only until the authors grant a license. |
| [ARA corpus](https://github.com/interactive-cookbook/ara) ✅ (2026-12-23) | Action alignments across recipes | The repository states Apache-2.0 and CC BY 4.0. Its recipes come from Microsoft's [aligned recipe corpus](https://github.com/microsoft/multimodal-aligned-recipe-corpus) (repository: MIT), scraped from recipe sites | Local eval for fork and duplicate alignment, later; don't commit the recipe text. |

**Production imports stay in TypeScript** ([ADR-006](technical-design.md#adr-006-import-and-conversion-pipeline-settled-2026-10-11-revised-2026-12-25), [#56](https://github.com/richard-berg/honest-onions/issues/56), 2026-12-25). The existing [ingredient-parser-typescript](https://github.com/vnekhai-personal/ingredient-parser-typescript) port is a candidate for evaluation only. The Python project's reported accuracy and code license do not establish the port's accuracy or the right to redistribute its model.

The [R3 conversion spike](research/conversion-spike.md) ([#55](https://github.com/richard-berg/honest-onions/issues/55)) used directions without ingredient lines. [#162](https://github.com/richard-berg/honest-onions/issues/162) will compare whole-recipe LLM refinement with and without parser suggestions on the reviewed gold set. Adopt only if the suggestions demonstrably improve results and the release, model provenance and redistribution terms pass review under ADR-016.

## People and possible collaborations

| Who | Where | Why us | Ask / offer |
|---|---|---|---|
| **Yoko Yamakata, Shinsuke Mori** | U Tokyo, Kyoto U | The flow-graph schema and corpora; 10+ years in this niche; Mori's group also did Visual Recipe Flow | Ask: license terms for the English corpus. Offer: an LLM-era benchmark on their gold set; an open schema mapping r-FG to ours. |
| **Keiichi Yasumoto lab** (Nakabe, Mizumoto, Suwa) | NAIST | Multi-dish scheduling with user studies | Ask: their task-graph formulation and data. Offer: real-world timing telemetry (opt-in, anonymized) as a research dataset, later. |
| **Kumbhakern, Gupta, Dey, Das** | Ashoka University (Mphasis lab) | An action-graph DSL; a planned technique lexicon; a planned LLM pipeline almost identical to ours | **Best first contact.** Co-develop an **open (CC BY or MIT) technique lexicon**. Map Process/Transfer onto our ops. Share fixtures. |
| **Cole Peterson** | Ramapo College, NJ (near NYC) | A recipe-DAG thesis just finished; producer-consumer model; metrics | Possible contributor. Port his metrics (critical path, branch count, complexity) into `lint` and `render`. |
| **Tijs van der Storm** | CWI / Groningen | Language workbench (Rascal); supervised Corel | Advice on DSL tooling and structured editing for the WYSIWYG editor. |
| **Alexander Koller, Lucia Donatelli** | [Koller](https://www.coli.uni-saarland.de/~koller/): Saarland; [Donatelli](https://www.uni-saarland.de/en/department/lst/news/new-appointment-for-dr-lucia-donatelli-at-vrije-universiteit-amsterdam-26326.html): VU Amsterdam (✅ 2026-12-23) | Recipe graph alignment (ARA) | Aligning forks and implementations; deduplicating the commons. |
| **Dafna Shahaf** | Hebrew University | Recipe landscape graphs with user studies | UX research for commons Product pages. |
| **Bruno Bouchard (UQAC)** | Québec | Assisted cooking for cognitive impairment; 2M-graph dataset | Accessibility partner for focus mode; action vocabulary. |
| **Ganesh Bagler** | [IIIT-Delhi](https://cosylab.iiitd.edu.in/) (✅ 2026-12-23) | Computational gastronomy, RecipeDB, Culinary Grammar | Catalog-scale data; non-Western cuisines. |

**Open-source maintainers, for catalog, import, and moderation:**
- recipe-scrapers (`hhursev`, `jknndy`; jknndy also contributes to ingredient-parser);
- ingredient-parser (`strangetom`);
- Cooklang (format interop);
- RecipeSage (`julianpoy`, the Lichess-model peer);
- Mealie and Tandoor (import formats);
- Open Food Facts, as a model for commons moderation and governance.

## Changes adopted into our docs
- **[domain-model.md](domain-model.md):**
  - **control edges** (start-when triggers);
  - **interjections** (breaking or repeating additions during an op);
  - **vessel occupancy**, inspired by Transfer and environment lineage;
  - a **Technique** lexicon entity;
  - Product identity as a functional role (G13 evidence);
  - op variants driven by food or by an appliance (Af/At).
- **[technical-design.md](technical-design.md) ADR-006:**
  - Kumbhakern's stages: simplify → standardize → parse → recover implicit steps;
  - deterministic TypeScript extraction that preserves unparsed ingredient lines at L0.
- **The backlog** ([Project](https://github.com/users/richard-berg/projects/2)):
  - R3 uses the English r-FG corpus for edge-level eval and the coreference-recall lesson ([#51](https://github.com/richard-berg/honest-onions/issues/51), [#53](https://github.com/richard-berg/honest-onions/issues/53));
  - R4 runs the 2/1/0 coverage rubric and a FODA feature diagram ([#11](https://github.com/richard-berg/honest-onions/issues/11), [#12](https://github.com/richard-berg/honest-onions/issues/12));
  - R5 uses an exact scheduling oracle ([#33](https://github.com/richard-berg/honest-onions/issues/33));
  - R10 (technique lexicon v0, [#64](https://github.com/richard-berg/honest-onions/issues/64)) and R11 (academic outreach, [#81](https://github.com/richard-berg/honest-onions/issues/81), [#82](https://github.com/richard-berg/honest-onions/issues/82), [#83](https://github.com/richard-berg/honest-onions/issues/83)).
