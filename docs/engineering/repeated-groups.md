# Repeated Groups Design

## 1. Problem & Scope

A2A Form's current form model supports only flat scalar fields (`text`, `textarea`, `date`, `number`, `boolean`, `select`) and top-level `attachment` fields. Real-world forms frequently need repeated groups of related fields (for example: several family members, several expense lines, or prior addresses).

This document defines the full target design for repeated groups and breaks delivery into incremental PR slices. **Slice 1** delivers the narrow end-to-end foundation for simple repeated groups in form definitions, D1 storage, precheck validation, applicant web UI, and confirmation snapshots, without changing existing forms or requiring a D1 schema migration.

---

## 2. Data Model

### 2.1 Field Type & Definition

Add `"group"` to `FieldType`:

```ts
export type SimpleGroupChildFieldType =
  | "text"
  | "textarea"
  | "number"
  | "date"
  | "boolean"
  | "select";

export interface FieldDefinition {
  key: string;
  type: FieldType; // ... | "group"
  required: boolean;
  webOnly: boolean;
  pasteAllowed?: boolean;
  label: LocalizedText;
  help?: LocalizedText;
  visibleWhen?: { key: string; equals: string | number | boolean };
  // For type === "group":
  minItems?: number; // integer >= 0; defaults to (required ? 1 : 0)
  maxItems?: number; // integer >= 1, >= minItems, <= 50 (default cap)
  fields?: FieldDefinition[]; // non-empty child field definitions
}
```

### 2.2 Definition Constraints (Slice 1)

- `type === "group"` **must** define a non-empty `fields` array of child `FieldDefinition` items.
- Allowed child field types in Slice 1: `text`, `textarea`, `number`, `date`, `boolean`, `select`.
- Nested groups (`child.type === "group"`) are **rejected** (`GROUP_NESTED_NOT_SUPPORTED`).
- Attachments inside groups (`child.type === "attachment"`) are **supported** as of Slice 5 (with `acceptedMediaTypes` and `maxBytes` validated identically to top-level attachments, and `pasteAllowed` disallowed).
- Child field keys must match `FIELD_KEY` and be unique within the group.
- `minItems`: optional integer `>= 0`. If omitted, effective minimum is `1` when `group.required === true`, else `0`. If `group.required === true` and `minItems === 0`, definition validation rejects it (`GROUP_MIN_ITEMS_INVALID`).
- `maxItems`: optional integer `>= 1` and `<= 50` (safety bound against unbounded payloads); when both `minItems` and `maxItems` are set, `minItems <= maxItems`.
- Non-group fields must not set `fields`, `minItems`, or `maxItems`.
- Top-level `visibleWhen` and top-level `rules` cannot target a `group` field as a scalar operand in Slice 1.
- `group.pasteAllowed` is `false` in Slice 1 (Copy-to-AI for groups is deferred to Slice 3).

### 2.3 Manifest Representation

`buildManifest()` emits localized child `fields`, `minItems`, and `maxItems` on group `ManifestField` entries. Each child field's `label`, `help`, and `options` are localized using the same `pickText(text, locale, defaultLanguage)` helper.

---

## 3. Storage of Answers

### 3.1 Representation in `cases.fields_json`

Existing cases store a flat JSON object in `cases.fields_json`, e.g.:

```json
{
  "fullName": "Alice",
  "startDate": "2026-05-01"
}
```

A repeated group answer is stored under the group's `key` as a JSON array of item objects, where each item maps child field keys to scalar values (`string | number | boolean | null`):

```json
{
  "fullName": "Alice",
  "familyMembers": [
    { "name": "Bob", "relation": "spouse", "birthDate": "1990-04-12", "dependent": true },
    { "name": "Carol", "relation": "child", "birthDate": "2018-09-03", "dependent": true }
  ]
}
```

### 3.2 Backward Compatibility & PATCH Validation

- Existing cases without group fields continue to deserialize and validate identically.
- `PATCH /api/v1/cases/:caseId` validates group payloads server-side in `D1CaseRepository.patchCase()`:
  - `null` clears the group key (same as scalar fields).
  - Otherwise the value must be a JSON array of plain objects (not `null`, not nested arrays).
  - Each item's keys must belong to the group's declared child fields, and each child value must be a scalar (`string | number | boolean | null`). Unknown child keys or non-scalar values return `400 INVALID_VALUE`.
  - Array length above a hard payload cap (e.g. `maxItems` or 50) is checked: saving a draft allows editing toward valid counts, while an absurdly large array (> 100 items) is rejected at PATCH time to protect storage.
- `sources_json` records the channel (e.g. `"WEB"`) at the group key level in Slice 1.

---

## 4. Validation & Precheck

### 4.1 Item-Indexed Issue Keys

Validation issues inside a repeated group use a deterministic, parseable key format:

- **Group-level issues** (count or type errors): `key = "<groupKey>"`
  - `TOO_FEW_ITEMS` (BLOCKING): `items.length < effectiveMinItems` (also emitted as `MISSING` when `items` is absent/empty and `effectiveMinItems === 1` and `minItems` was not explicitly set > 1, or consistently `TOO_FEW_ITEMS` when `minItems > 1`; in Slice 1 we use `TOO_FEW_ITEMS` whenever `items.length < minItems` and `items.length > 0` or `minItems > 1`, and `MISSING` when `items.length === 0` and `effectiveMinItems === 1`, or `TOO_FEW_ITEMS` with localized count message). To keep precheck messages maximally clear across all four locales, Slice 1 emits:
    - `TOO_FEW_ITEMS` when `items.length < effectiveMinItems` (with `MISSING` if `effectiveMinItems === 1` and `items.length === 0`? Even simpler and more uniform: `TOO_FEW_ITEMS` whenever `items.length < effectiveMinItems`, and `TOO_MANY_ITEMS` whenever `maxItems !== undefined && items.length > maxItems`).
  - `TOO_MANY_ITEMS` (BLOCKING): `items.length > maxItems`
  - `INVALID_VALUE` (BLOCKING): stored value is not an array of objects.
- **Item child-level issues**: `key = "<groupKey>[<index>].<childKey>"` (0-based `index`, e.g. `expenses[1].amount`, `familyMembers[0].birthDate`).
  - `MISSING`: required child field is missing or blank.
  - `INVALID_DATE`: child `type === "date"` is not a strict `YYYY-MM-DD` calendar date.
  - `INVALID_VALUE`: child `type === "number"` is not a finite number, child `type === "boolean"` is not a boolean, or child `type === "select"` is not in `child.options`.

### 4.2 UI Presentation & Focus

- Precheck issue summary formats `<groupKey>[<index>].<childKey>` using the localized group label, 1-based item number, and localized child label (e.g. `Family members #2 · Birth date`).
- Each child input has `id="field-<groupKey>-<index>-<childKey>"` and `data-testid="field-<groupKey>-<index>-<childKey>"`.
- Clicking a precheck issue jumps to and focuses the exact item's child input.

---

## 5. Confirmation Snapshots & Receipts

- `computeSnapshotRef()` uses `canonicalJson()`, which already recursively sorts object keys and preserves array element order. Adding `GroupItem[]` to `SnapshotInput["fields"]` produces deterministic SHA-256 `snapshot_ref` hashes without changing the hash for any existing flat form.
- `submissions.snapshot_json` stores the full `fields` object including repeated group arrays.
- `ConfirmationView` and `CaseStatusView` render each repeated group as a numbered list of items showing each child field's localized label and formatted value (preserving line breaks via `a2a-prewrap` for `textarea` child fields, localized Yes/No for `boolean`, and localized option labels for `select`).
- Receipts remain bound to `(caseId, version, snapshotRef)` as before.

---

## 6. Corrections Scoped to One Item (Slice 4)

Staff reviewers can request a correction scoped to:
- a whole group (`groupKey`),
- a single item (`groupKey[index]`), or
- a single child field within an item (`groupKey[index].childKey`).

The index is 0-based and refers to the item position in the latest formal submission, the same format precheck issues use (section 4.1).

### 6.1 Reviewer request

- `POST /api/v1/cases/:caseId/corrections` accepts scoped keys in `keys` together with plain field keys. A scoped key must name a group field of the locked form version and an item that exists in the latest submission; a child key must be a declared child of that group. Otherwise the request returns 422 `FIELD_NOT_ALLOWED`.
- The staff console lists, for every submitted group, the whole group, each item, and each child of each item, with localized labels (for example `Family members · Item #2 · Name`).

### 6.2 Stored originals

`originals_json` stores, for each requested key, the targeted value at submission time: the whole array for `groupKey`, the item object for `groupKey[index]`, and the child value (or `null`) for `groupKey[index].childKey`. Comparisons use a canonical form (object keys sorted; missing, `null` and blank strings treated as empty).

### 6.3 patchCase

- A group that is targeted only by item/child scopes may be patched as a whole array (the existing PATCH shape, also used by MCP/A2A agents), but the server compares the new array with the currently stored array:
  - the number of items must not change (no adding or removing items, no clearing the group);
  - items that are not targeted must stay equal;
  - in an item targeted only by child scopes, every child except the targeted ones must stay equal.
- A violation returns 403 `FIELD_NOT_ALLOWED` and nothing is written. Other top-level fields stay restricted to the requested keys as before.
- A whole-group key (`groupKey`) allows editing the whole group, including adding and removing items within min/max.
- Agents remain unable to write `webOnly` children; their previously saved values are kept by item position. The applicant can always complete the correction on the web.

### 6.4 Precheck

While a correction with group scopes (or a whole-group key) is open, precheck also checks the current data against the submission the correction refers to (`corrections.source_version`):
- each targeted group, item or child must differ from its submitted value, otherwise `REPLACEMENT_REQUIRED` (BLOCKING) on that key;
- nothing outside the requested scope may differ, otherwise `CORRECTION_SCOPE_VIOLATION` (BLOCKING) on the changed key.
Both messages are returned in zh-CN, en, ja or es according to the request language.

### 6.5 Applicant CorrectionView

- A group targeted by item/child scopes is shown with all its items. Only the targeted item, or the targeted child, is editable; other items and children are shown read-only. Add/remove buttons appear only for a whole-group correction.
- A short note says what may be changed. Precheck issues with scoped keys are labelled with the group label, item number and child label.
- Groups outside the correction are listed read-only item by item.

### 6.6 Confirmation

As before, only the applicant confirms and submits on the confirmation page. Agents can patch a case under an open correction but cannot confirm or submit.

## 7. MCP / A2A Contracts (Deferred — Slice 3)

In Slice 3:
- `contracts/openapi.yaml` and `contracts/agent-integration.md` will document `type: "group"`, `minItems`, `maxItems`, `fields`, and array-of-objects answers.
- MCP tool schemas and A2A field descriptors will expose group fields as JSON Schema `{ type: "array", minItems, maxItems, items: { type: "object", properties, required } }`.
- `packages/adapters/identity/src/field-filter.ts` will filter `webOnly` group fields and `webOnly` child fields from agent reads/writes, and support Copy-to-AI serialization in `apps/web/src/applicant/paste.ts`.

---

## 8. Admin Editor (Deferred — Slice 2)

In Slice 2:
- `AdminFormEditor` will support adding a `group` field, configuring `minItems` / `maxItems`, and adding/reordering/removing child fields with four-locale labels and select options.
- Staff review console (`StaffConsoleApp.tsx` and `staff-form-info.ts`) will render repeated group items with localized child labels and option values.

---

## 9. Four Locales (`zh-CN`, `en`, `ja`, `es`)

- `checkTranslations()` in `packages/forms/src/translations.ts` validates that every child field's `label`, optional `help`, and `select` option `label` are present for all enabled locales.
- Applicant web UI dictionaries (`apps/web/src/i18n/dictionaries.ts`) and worker precheck messages (`apps/worker/src/generic-messages.ts`) provide all four locales for:
  - Add item / Remove item buttons,
  - Item heading (`#1`, `#2`, ...),
  - Empty group state and min/max count hints,
  - `TOO_FEW_ITEMS` and `TOO_MANY_ITEMS` precheck issue messages and suggestions.

---

## 10. Migration Plan

**No D1 schema migration is required for Slice 1 (or Slices 2–4).**

- `form_versions.manifest_json` is `TEXT NOT NULL CHECK (json_valid(manifest_json))`.
- `cases.fields_json` is `TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(fields_json))`.
- `submissions.snapshot_json` is `TEXT NOT NULL CHECK (json_valid(snapshot_json))`.

All three columns already accept nested JSON arrays and objects. Existing rows remain untouched and valid. Only Slice 5 (attachments inside repeated groups) may evaluate whether `case_files.field_key` needs a wider convention or additional index, which will be designed if and when Slice 5 starts.

---

## 11. Slice Plan

| Slice | Scope | Migration |
|---|---|---|
| **Slice 1 (this PR)** | Design doc; `group` field model, definition validation, manifest, translation checks; D1 storage & PATCH validation; precheck with `groupKey[index].childKey` and `TOO_FEW_ITEMS`/`TOO_MANY_ITEMS`; applicant web UI (add/remove within min/max, reload persistence, confirmation & status display); four-locale copy; unit, worker & Playwright tests. | No |
| **Slice 2** | Admin form editor support for `group` fields and child fields; staff review console display for repeated groups. | No |
| **Slice 3** | MCP & A2A contracts (`openapi.yaml`, `agent-integration.md`), agent field filtering for group/child `webOnly`, Copy-to-AI paste support. | No |
| **Slice 4** | Item-scoped corrections (`groupKey`, `groupKey[index]` / `groupKey[index].childKey`) in reviewer request (staff console and API), `patchCase`, precheck, `CorrectionView`, and MCP/A2A patches under an open correction. Leftovers fixed: server-rendered staff pages, admin preview placeholder, legacy locales-map child labels. | No |
| **Slice 5** | Attachments inside repeated groups (per-item upload, scan, preview, cleanup, snapshot, `DELETE /attachments/:key`, MCP/A2A upload). | No |

---

## 12. Slice 5: Attachments Inside Repeated Groups

### 12.1 `case_files.field_key` Convention (No Migration)

- Group item attachments use the deterministic, item-indexed key format `<groupKey>[<index>].<childKey>` (0-based integer `index`, e.g. `expenses[0].receipt`).
- This matches the precheck issue key format (Section 4.1) and is strictly disjoint from flat field keys (`/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/`).
- **No D1 schema migration is required**: `uploads.field_key`, `case_files.field_key`, and `submission_files.field_key` are already `TEXT NOT NULL` with no length or regex `CHECK` constraint, and are already indexed by `PRIMARY KEY (tenant_id, case_id, field_key)`, `PRIMARY KEY (tenant_id, case_id, version, field_key)`, and `uploads_by_case (tenant_id, case_id, field_key, state)`.
- `DELETE /api/v1/cases/:caseId/attachments/:key` records idempotency in `idempotency` using `method = 'POST'` and `path = '/api/v1/cases/:caseId/attachments/<encodedKey>#delete'` so the existing `CHECK (method IN ('POST','PATCH'))` constraint needs no migration.

### 12.2 Upload, Scan, Authorization, and Snapshots

- `POST /api/v1/cases/:caseId/attachments` and MCP/A2A `upload_attachment` accept `key = "<groupKey>[<index>].<childKey>"`.
- Server-side validation in `D1CaseRepository.putAttachment()` verifies that `groupKey` is a `group` field, `childKey` is an `attachment` child, the item `index` exists in `cases.fields_json`, and the uploaded file satisfies the child's `acceptedMediaTypes`, `maxBytes`, magic-byte sniff, and heuristic security scan.
- Authorization remains strictly per tenant, per case, and per applicant. For MCP/A2A agents, a group item attachment is forbidden (`403 FIELD_NOT_ALLOWED`) and omitted from `get_case` if either the parent group or the attachment child has `webOnly: true`, or if neither `groupKey` nor `key` is in `allowedFields`. Agents still cannot confirm or submit.
- `computeSnapshotRef()` and `submission_files` freeze `<groupKey>[<index>].<childKey>` bindings identically to flat attachments. Confirmation, status, and staff review views render group item attachments inline inside each item and with localized `<Group label> #<n> · <Child label>` labels in attachment lists; staff download uses URL-encoded keys on `GET /api/v1/cases/:caseId/submissions/:receiptId/files/:key`.

### 12.3 Cleanup & Historical Receipt Protection

- **Group shortened or cleared (`PATCH /api/v1/cases/:caseId`)**: any `case_files` binding matching `<groupKey>[idx].*` with `idx >= newItems.length` (or any `idx` when cleared to `null`) is deleted from `case_files` in the same atomic D1 batch.
- **Explicit file removal (`DELETE /api/v1/cases/:caseId/attachments/:key`)**: removes the `case_files` binding atomically, increments `cases.version`, and invalidates any open confirmation. When removing a non-last item with a bound attachment in the applicant web UI, the UI unbinds that item's attachment before saving the shortened list so a shifted item never inherits the removed item's file.
- **Safe orphan cleanup**: whenever a `case_files` binding is removed, its `uploads` row is transitioned to `PURGE_PENDING` only when `NOT EXISTS` in `submission_files` and `NOT EXISTS` in `case_files`. Unreferenced `PURGE_PENDING` objects are blocked from further reads immediately and purged from R2 and `uploads` by the G07 `cleanupFiles()` job. Files referenced by any historical `submission_files` row remain `READY` so prior receipts remain intact.
