# App store additional permission (AGPL-3.0 §7)

**Status: Proposed draft, not in force** ([#78](https://github.com/richard-berg/honest-onions/issues/78)). It grants nothing until the operator adopts it. No lawyer has reviewed it.

Some app stores make their users accept terms (usage rules, device limits, a bar on redistributing the download) that AGPL-3.0 §10 counts as "further restrictions", and a store-signed app may not be replaceable with a modified build on a locked device. This permission lets the app be distributed that way anyway, while the source stays fully under the AGPL. It is why roadmap D2 and [ADR-008](../technical-design.md#adr-008-licensing-mechanics-settled-2026-10-11-roadmap-d2-d5) require it before app-store distribution and before outside contributions.

## The text

> **Additional permission under GNU AGPL version 3 section 7: app store distribution**
>
> As an additional permission under section 7 of the GNU Affero General Public License, version 3 ("the License"), the copyright holders of this Program give you permission to convey a covered work in object code form through an application store or similar distribution service (an "App Store"), even though the App Store requires recipients to accept terms of service or usage rules, or applies digital signing, technical protection measures, or device restrictions, that the License would otherwise not allow.
>
> This permission applies only if all of the following are true:
>
> 1. The complete Corresponding Source of the object code you convey is available to anyone, at no charge, under the License (with or without this additional permission), from a publicly accessible network server that is not controlled by the App Store. It stays available for as long as you offer the object code, and for at least three years after you last offer it.
> 2. The App Store listing, or the application itself, states that the application is free software under the License and says where to get the Corresponding Source.
> 3. You do not yourself add restrictions on the recipients' exercise of the rights the License grants in the Corresponding Source.
>
> When you convey a covered work under this permission, you need not provide the Installation Information that section 6 would otherwise require, to the extent that the App Store or the device it serves prevents it.
>
> This permission does not change any obligation under section 13 (remote network interaction), and it does not apply to any part of the work whose copyright holders have not granted it. As section 7 of the License allows, you may remove this additional permission from your copy, or from any part of it.

## Where it goes

`LICENSE` stays the unmodified AGPL text. On adoption:

1. Add the text above, without the quote marks, as `LICENSE.app-store` at the repository root.
2. Add one line under "License" in `README.md`, linking that file: "The app (`apps/`) and the other AGPL-3.0 packages carry an additional permission for app store distribution under AGPL §7."
3. Record the adoption in ADR-008.

The MIT, MPL-2.0, CC0, and CC BY parts need no such permission.

## What it depends on

- **Who can grant it.** Only copyright holders. Contributions under the [CLA](cla.md) (§2) let the owner license them with this permission, so the CLA must be in force before the first outside contribution ([#77](https://github.com/richard-berg/honest-onions/issues/77)).
- **Borrowed AGPL or GPL code.** The permission can't cover someone else's code unless they grant it too (ADR-016). Today the only borrowed AGPL code is from the operator's own Tactus repository (`packages/db/THIRD_PARTY.md`), so it is covered if the operator holds all of its copyright. A later port from another AGPL app (ADR-016 lists Mealie and Tandoor importers) would have to stay out of the store builds, or be permitted by its authors.

## Choices for the operator

1. **Condition 1's three years.** It mirrors §6(b)'s written-offer period. Recommended: keep.
2. **Forks may use it too.** It is granted to "you", so anyone can publish a fork to a store under the same conditions; a fork may also remove it. Trademarks, not copyright, stop a fork from using the name. Recommended: keep.
3. **Any app store.** The text doesn't name Apple or Google. Recommended: keep it general.
