# Legal consult brief (G2)

**Status: Proposed** ([#88](https://github.com/richard-berg/honest-onions/issues/88)). Questions for a lawyer; nothing here is legal advice, and no lawyer has reviewed our posture. Answers get recorded here ([#89](https://github.com/richard-berg/honest-onions/issues/89)).

**The project.** Honest Onions is a free and open source recipe app (AGPL-3.0 server and apps; MPL-2.0 and MIT libraries), maintained by one individual in the US. Users keep a private recipe library. Later they can publish recipes to a public commons under CC0. Today it serves one household: there is no public service, publish action, or crawler.

**Wanted, in priority order:** questions 1–4 (they gate crawling and publishing), then 5, then 6 and 7.

## 1. Private user imports

**Posture.** A user imports a page, app export, or (later) a photo of a cookbook. We keep the original text in that user's private library, visible to their household. Our server sends it to a third-party LLM to structure it.

**Questions.** Is storing, converting, and sharing within a household defensible for a hosted service? Does the LLM processing change that? Do a source site's terms of service bind us when we fetch one page at the user's request?

**If no.** Store only structured facts and a link, or keep originals only on the user's device.

## 2. Paraphrase and publish

**Posture.** We treat ingredient lists, quantities, and bare procedural facts as unprotected in the US, and prose, photos, and arguably selection and arrangement as protected. Publishing requires a human action, a recipe restructured into our typed graph, rewritten prose (no verbatim sentences; headnotes and stories dropped), our own or openly licensed media, and provenance naming the source. An LLM may draft the rewrite.

**Questions.** Is a recipe rewritten this way free enough of the source to dedicate under CC0? What similarity test should we apply? Does publishing many recipes from one cookbook or site create a compilation claim? Does naming the source help or hurt?

**If no.** Publish only original recipes, or require the source's permission.

## 3. Crawl index (not built)

**Posture.** Index only: URL, title, parsed ingredient facts, a fingerprint, and crawl metadata. No instruction prose and no images. We obey robots.txt, rate-limit, identify ourselves, honor opt-outs, and send users to the original.

**Questions.** Is this safe under US copyright and contract law (terms of service, anti-bot measures)? Are titles and ingredient lists safe to store and show? What must the opt-out process do?

**If no.** Index only sites that permit it, or only pages our users have imported, or drop the index.

## 4. EU database right

**Posture.** We assume the sui generis right (Directive 96/9/EC) can reach systematic extraction from EU-hosted recipe collections even where each recipe's facts are free. We have no rule for it yet beyond the index-only limits above.

**Questions.** Does it apply to a US operator indexing or importing from EU sites? Do the crawl index, or many users each importing from one site, count as substantial or repeated and systematic extraction? Does it affect taking facts into our CC0 data?

**If no** (we are exposed). Exclude EU-hosted sites from the crawl, or cap how much we take from any one source.

## 5. Terms for public submissions

**Posture.** Drafts, not in force: [data contributor terms](legal/data-contributor-terms.md) (CC0 dedication on publish, CC BY 4.0 for the Technique lexicon, and a right to relicense under any other free and open license) and a [CLA](legal/cla.md) for code.

**Questions.** Are the CC0 dedication plus relicense grant enforceable, including where moral rights cannot be waived? Is a click at publish enough assent? What else must the service's terms of use contain (DMCA agent and takedown, minimum age, privacy)? Should an entity, not an individual, be the counterparty, and under which governing law?

**If no.** Revise the drafts before the first outside contribution, and form an entity before public launch.

## 6. Open Food Facts next to CC0 data

**Posture.** Open Food Facts (database under ODbL) stays a separate dataset, joined to our CC0 Products by ID, never merged.

**Question.** Under ODbL §4.5, is this a Collective Database, so share-alike doesn't spread to our data? Or does our ID mapping or a joined API response make a Derivative Database or Produced Work with its own duties?

**If no.** License the mapping under ODbL, or don't use Open Food Facts.

## 7. UCUM (low priority)

**Posture.** We write measurement units as UCUM codes, unmodified, in our own quantity grammar, with our own unit table and NIST conversion factors. We ship no UCUM files. We read [the license](https://ucum.org/license) (§1.3, §2) as allowing software that interoperates with an unmodified UCUM.

**Question.** Does a unit lexicon that maps to UCUM codes, alongside our own named units (clove, pinch), count as "a different standard" the license forbids?

**If no.** Use our own unit IDs and map to QUDT (CC BY 4.0). This changes the recipe format, so we want the answer before the format is widely adopted.
