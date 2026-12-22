# Product states against R3's top 100 candidates

2026-12-22, [#58](https://github.com/richard-berg/honest-onions/issues/58). A test of the state algebra in [domain model › Product](../domain-model.md#product-the-interface) (*Proposed*) on the 100 most frequent intermediate names in `research/products/candidates.csv`. The names come from a cheap model on unreviewed conversions (see [the conversion spike](conversion-spike.md)), so the verdicts are by hand.

## Verdicts

- **state** (48): a base food or Product plus values on the dimensions.
- **Product** (16): a part of a food (zest) or something with its own role and endpoint (roux, soffritto, custard, a dough).
- **local** (33): an intermediate that stays inside its recipe: a whole dish, a generic mixture, or a step that adds ingredients (coated, seasoned, salted). An author may still extract any of them.
- **as bought** (3): the food itself, with no state to record.

## What the test showed

- Every state word in the top 100 fits a dimension except *coated*, *seasoned*, and *mixed*. All three add or combine ingredients, so they are steps and not states.
- Method words split in two. Most name only the degree reached (*sautéed*, *browned*, *baked*). A few also change what a parent gets (boiled or roasted potatoes, fried onion); those carry `method` too.
- Some names are naming noise: "oil, cooked" is hot oil, and "beef-ground, minced" is ground beef as bought.
- A dish's name (`soup`, `salad`, `cocktail`) recurs without naming anything a parent could ask for, which matches the *Settled* rule that identity is a role and a sensory spec.

## The table

| Rank | Base (as named) | State (as named) | Verdict | Dimensions |
| --- | --- | --- | --- | --- |
| 1 | water | boiled | state | `temp=boiling` |
| 2 | butter-unsalted | melted | state | `texture=melted` |
| 3 | batter-cake | — | local |  |
| 4 | oil-neutral | preheated | state | `temp=hot` |
| 5 | olive-oil-extra-virgin | preheated | state | `temp=hot` |
| 6 | cake | baked | state | `stage=baked` |
| 7 | salad | — | local |  |
| 8 | cake | cooled | state | `temp=room` |
| 9 | lemon | zested | Product |  |
| 10 | oil-neutral | — | as bought |  |
| 11 | onion-yellow | sauteed | state | `doneness=sauteed` |
| 12 | water | chilled | state | `temp=chilled` |
| 13 | butter-sugar | creamed | local |  |
| 14 | dough-bread | kneaded | state | `stage=kneaded` |
| 15 | marinade | — | local |  |
| 16 | roux | — | Product |  |
| 17 | soup | seasoned | local |  |
| 18 | dough-bread | coated | local |  |
| 19 | dressing | — | local |  |
| 20 | dry-ingredients | mixed | local |  |
| 21 | egg | beaten | state | `texture=beaten` |
| 22 | flour-all-purpose | — | as bought |  |
| 23 | margarine | melted | state | `texture=melted` |
| 24 | oil-neutral | cooked | state | `temp=hot` |
| 25 | smoothie | — | local |  |
| 26 | soup | — | local |  |
| 27 | soup | mixed | local |  |
| 28 | soup-base | — | local |  |
| 29 | water-salted | boiled | local |  |
| 30 | apples-baking | sliced | state | `cut=sliced` |
| 31 | aromatics | sauteed | local |  |
| 32 | cheddar-white-aged | grated | state | `cut=grated` |
| 33 | dough-bread | proved | state | `stage=proofed` |
| 34 | dough-bread | rolled | state | `stage=rolled` |
| 35 | dough-bread | shaped | state | `stage=shaped` |
| 36 | garlic | chopped | state | `cut=chopped` |
| 37 | mix-dry | — | local |  |
| 38 | parmesan | grated | state | `cut=grated` |
| 39 | parsley | chopped | state | `cut=chopped` |
| 40 | soup | simmered | local |  |
| 41 | aromatics | mixed | local |  |
| 42 | beef-ground | minced | as bought |  |
| 43 | biscuits | crushed | state | `cut=crushed` |
| 44 | curry-base | — | local |  |
| 45 | dough-bread | — | Product |  |
| 46 | dough-cookie | — | Product |  |
| 47 | dough-cookie | shaped | state | `stage=shaped` |
| 48 | dry-ingredients | — | local |  |
| 49 | garlic | crushed | state | `cut=crushed` |
| 50 | onion-garlic | sauteed | local |  |
| 51 | onion-yellow | chopped | state | `cut=chopped` |
| 52 | pasta | cooked | state | `doneness=cooked` |
| 53 | potatoes | drained | state | `liquid=drained` |
| 54 | potatoes-russet | boiled | state | `method=boiled, doneness=cooked` |
| 55 | potatoes-russet | drained | state | `liquid=drained` |
| 56 | sauce-curry | — | local |  |
| 57 | sauce-white | — | Product |  |
| 58 | slurry-cornstarch | — | local |  |
| 59 | soffritto | — | Product |  |
| 60 | soup | cooked | local |  |
| 61 | soup | pureed | local |  |
| 62 | soup-base | cooked | local |  |
| 63 | tomato-sauce | — | Product |  |
| 64 | tomatoes-fresh | seasoned | local |  |
| 65 | tomatoes-fresh | sliced | state | `cut=sliced` |
| 66 | yeast-mixture | — | local |  |
| 67 | batter-cake | coated | local |  |
| 68 | beef-chuck-roast | browned | state | `doneness=browned` |
| 69 | biscuits | baked | state | `stage=baked` |
| 70 | black-pepper | ground | state | `cut=ground` |
| 71 | bread-white-sandwich | coated | local |  |
| 72 | bread-white-sandwich | sliced | state | `cut=sliced` |
| 73 | butter-unsalted | softened | state | `texture=softened` |
| 74 | cake-chocolate | baked | state | `stage=baked` |
| 75 | cake-frosting | — | Product |  |
| 76 | celery | chopped | state | `cut=chopped` |
| 77 | cheese | grated | state | `cut=grated` |
| 78 | chicken | marinated | state | `treatment=marinated` |
| 79 | cilantro | chopped | state | `cut=chopped` |
| 80 | cinnamon-sugar | — | Product |  |
| 81 | cocktail | — | local |  |
| 82 | couscous | cooked | state | `doneness=cooked` |
| 83 | crumble | — | local |  |
| 84 | crumble-topping | — | Product |  |
| 85 | curry-paste | — | Product |  |
| 86 | curry-sauce | — | local |  |
| 87 | custard | — | Product |  |
| 88 | dough-scone | — | Product |  |
| 89 | dough-scone | kneaded | state | `stage=kneaded` |
| 90 | egg-white | whipped | state | `peak=stiff` |
| 91 | lemon | sliced | state | `cut=sliced` |
| 92 | meringue | — | Product |  |
| 93 | mirepoix | — | Product |  |
| 94 | omelette | cooked | local |  |
| 95 | onion | sauteed | state | `doneness=sauteed` |
| 96 | onion-white | chopped | state | `cut=chopped` |
| 97 | onion-yellow | fried | state | `method=fried, doneness=browned` |
| 98 | onion-yellow | softened | state | `doneness=sweated` |
| 99 | pasta | drained | state | `liquid=drained` |
| 100 | pizza-base | — | Product |  |
