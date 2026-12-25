# Shared UI Design System (`apps/web/src/ui`)

Owned exclusively by **G04** and exported for **G05** (Admin & Reviewer Workbench) and **G00** (Router / Entry).

## Tokens & Styles
Importing `../ui` loads `tokens.css` and `components.css` implementing `docs/product/design-system.md`:
- Palette: `--ink #142F35`, `--surface #FFFFFF`, `--muted #486069`, `--canvas #F5F8F8`, `--action #00655A`, `--action-hover #004D45`, `--success #145B3A`, `--info #194D84`, `--attention #7B4700`, `--danger #9D2235`, `--line #657E85`, `--focus #005FCC`.
- Accessibility: 44x44px minimum hit target, 3px focus ring with 2px offset, native semantic elements, `prefers-reduced-motion`, 320px/200% zoom safe wrapping.

## Published Components for G05
- `AppShell` — Header with org/domain, title, nav items, `LanguageSwitcher`, skip link, and `role="status"` live region.
- `Button` — `primary | secondary | danger | ghost`, `size="md" | "sm"`, `loading` double-click lock.
- `Card` — Surface container with title, subtitle, and header actions.
- `StatusBadge` — Icon + localized text for `UiCaseStatus` (`DRAFT`, `AWAITING_CONFIRMATION`, `SUBMITTED`, `NEEDS_INFO`, `ACCEPTED`, `WITHDRAWN`).
- `ContributionStatusBadge` — Dedicated dashed-border icon + localized text badge for `ContributionStatus` (kept strictly separate from `StatusBadge`).
- `Badge` — General semantic icon + text badge (`neutral | info | attention | success | danger`, never color-only).
- `AlertBanner` — `info | success | attention | danger` with optional `focusRef` and action buttons.
- `Modal` — Accessible dialog with Escape handling, initial focus target, and automatic scroll + focus restoration.
- `IssueSummary` — Precheck blocking + warning list with jump-to-field and quick action callbacks.
- `DiffTable` — Side-by-side comparison table (for paste preview, conflict merge, and reviewer round diffs).
- `ReceiptCard` — Copyable monospace `receiptId`, formatted timestamp, and round label.
- `AttachmentPreviewModal` — Full-file preview dialog restoring scroll & focus on close.
- `LanguageSwitcher` — `zh-CN | en | ja | es` selector backed by `I18nProvider`.
