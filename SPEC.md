# ALDA parity specification

## §G
Clone observed ALDA website 1:1 per role; preserve appearance, icons, routes,
permissions and usable workflows. Reference: https://alda-b2m.pages.dev/.

## §C
- Compare original before changing each surface. Screenshots alone do not prove workflows.
- Current scope: sales, purchasing, accountant, engineer, QC. Admin and warehouse
  await credentials; user explicitly deferred these roles on 2026-12-07.
- Original system: inspect only. Do not create/edit business records, send messages,
  approve documents, change permissions or settings during reference capture.
- Clone writes/tests use isolated local data. Never use production credentials in
  clone fixtures or repository files. Session storage files remain outside repo.
- Keep React/TypeScript/Vite + Supabase. Existing migration data remains intact.
- Preserve damaged Docker Desktop disk. Test stack uses Ubuntu Docker separately.
- Do not declare parity from build success, mock preview, empty lists or labels.
- User priority update: complete desktop web first; mobile audit/implementation deferred.

## §I
- I.original: official site; authenticated read-only browser inspection per role.
- I.accounts: user-provided Google Sheet; secrets excluded from logs and fixtures.
- I.routes: original observed paths and query tabs, with compatible legacy aliases.
- I.database: Supabase migrations, RLS, RPCs, auth, realtime and storage.
- I.ui: existing local assets; original Be Vietnam Pro and MaterialIcons font.
- I.evidence: ../../.playwright-mcp/audit-* screenshots and text; URL recorded.

## §V
V1: Each completed surface has original and clone captures at the same viewport,
    role and UI state; review layout, exact icons, text, spacing and responsive behavior.
V2: Each visible action performs its observed function; no inert filter/column/help
    buttons, fabricated totals, substitute pages or invented workflows.
V3: UI permissions and backend authorization match observed role access; denied
    actions also fail through direct API calls. Never infer permissions from job title.
V4: Create/edit/submit/approve/receive workflows persist and survive reload; errors
    are visible and do not silently render as empty success.
V5: Sorting, filtering, column selection/order/width, pagination and exports agree
    with the original and work with populated records, including nested/computed fields.
V6: Inventory quantities, reservations, weighted cost and purchasing totals derive
    from transactions, with transactional stock constraints and repeat-safe posting.
V7: Original URLs navigate to equivalent screens and tab states in clone.
V8: Tests use isolated local records. Reference inspection does not mutate business data.
V9: Production build excludes mock bypass. Verification claims identify mock preview.
V10: Deferred/unobserved surfaces stay incomplete; no guessed admin/warehouse parity claims.

## §T
id|status|task|cites
---|---|---|---
T1|~|Capture original screens, interactions and access for five available roles|V1,V3,V8,V10,I.original,I.accounts
T2|x|Bring up independent local Supabase; apply migrations; provision synthetic role fixtures|V3,V4,V8,V9,I.database
T3|~|Match shell, exact icon glyphs, typography, login and canonical routes|V1,V2,V7,I.routes,I.ui
T4|~|Implement shared table behavior from original: filter, columns, width, page, export, selection|V1,V2,V5,I.ui
T5|~|Match purchasing PR/quotes/PO screens, forms, state transitions and permissions|V1,V2,V3,V4,V5,I.database
T6|~|Match warehouse screens, costing, trace and locations; verify available-role behavior|V1,V2,V3,V4,V5,V6,I.database
T7|.|Match projects, progress, cutting, welding and QC workflows|V1,V2,V3,V4,V5,I.database
T8|~|Match catalog products, BOM, materials, partners and employees|V1,V2,V3,V4,V5,I.database
T9|~|Implement observed reports separately from BI; match dashboard configuration|V1,V2,V3,V4,I.database
T10|.|Match inbox, delegation, notifications, chat and observed collaboration functions|V1,V2,V3,V4,V8,I.database
T11|.|Match sales contracts, customers, orders and approval workflow|V1,V2,V3,V4,V5,I.database
T12|.|Run populated workflow, negative-permission, responsive and screenshot audit across five roles|V1,V2,V3,V4,V5,V6,V7,V8,V9
T13|.|Deferred: observe and implement admin and warehouse roles after credentials supplied|V10,I.accounts

### Verification checkpoint
- T2: independent Ubuntu Docker and local Supabase running; migrations through
  20261207000600 applied; six synthetic accounts; Vite 5180 uses real local API.
- T3 partial: original MaterialIcons glyphs, purchasing help, eight sampled color
  sets, user appearance persistence, canonical purchasing query tabs, phone shell.
  Other help screens, exact desktop/mobile spacing, scanner and login parity remain.
- T4 partial: 24-record browser check passes filtering, sorting, pagination,
  column visibility/order persistence, width drag and real XLSX content.
  Suggestions, bulk actions, user preference synchronization and remaining visual audit pending.
- T5 partial: transactional PR save, estimates and suppliers, reload/submit/approve,
  stale writes and failed saves tested; permission-aware prices and notifications.
  Quotes/PO workflows and complete original PR action parity remain pending.
- V3 partial: all 113 observed role entries verified through local permission RPC;
  five-role browser routes and create controls checked. Negative PR/raw-price API
  tests pass. Remaining modules still need per-action backend audit.
- Verification scripts: ../../.playwright-mcp/verify-{table,pr,permissions,shell}.cjs;
  frontend/test/table.test.ts (3 passing); npm run build passes with chunk-size warning.
- T9 partial: ReportsPage now separate from BiPage; reports?r=spend,po_status,
  price_trend,supplier_perf,cycle_time,project_short implemented with guarded RPC,
  filters, sort, 50-row paging, sums, resize, hidden columns, saved views and XLSX.
  verify-reports.cjs passes populated totals/tax, receipt balances, trend, supplier,
  cycle-time, project allocation/shortage and UI save/export checks. Remaining:
  original export menu options, mobile parity, all filter combinations, PO receipt
  workflow integration, reservation lifecycle, dashboard/BI parity.
- Latest migration: 20261207000700_reports.sql; new report tests use local fixtures
  and clean up created records. Report screenshots/network retained in I.evidence.
- T5 additional: original quotation/PO list, empty forms, free lines, Excel paste
  and PR picker captured. Quote access denied for engineer/QC/accountant; these
  roles see PO without prices or Create. Clone enforces UI and API boundaries.
- Migrations 20261207000800/000900: transactional quote/PO saves, persisted header
  fields/lines/taxes, stale-version rejection, submission, private quote attachments.
  verify-purchase.cjs passes rollback, unauthorized/raw-write denial, hidden prices,
  browser Excel paste, file upload/download, quote/PO save-reload and PO submission.
  PO approval/receipt, inline supplier, quote comparison/actions and full mobile
  parity still pending. Desktop comparison in progress; no T5 completion claim.
- T5 checkpoint: migrations through 20261207001500 applied. Original PO detail
  renders captured with synthetic responses (explicitly labeled; no reference writes).
  Original approval_rules read: PO <50m purchasing, >=50m purchasing then admin.
  Canonical /purchasing/po/:id now displays detail, process, decisions, histories,
  discussions, files and PDF. Local tests cover ordered quantities, step version,
  reject/edit/resubmit, copy, cancel, sent, Vietnamese PDF and persisted files/comments.
  This does not verify original admin interface or original server transitions.
- Quotation form now supports multiple linked PRs and optional qty/price, observed
  in the published form handler. Tests cover empty quote and null values, two PRs.
  Quote detail/comparison/request/select, supplier creation, post-approval edits,
  PR-to-PO generation and receiving remain incomplete. Mobile intentionally deferred.
- Verification: verify-purchase.cjs, verify-po-workflow.cjs and verify-reports.cjs pass;
  five pure table/paste tests pass; build passes (bundle warning). REA full Flutter
  analysis timed out; direct bundle snippets and Playwright remain source evidence.
- T5 checkpoint: quote detail at /purchasing/quotes/:id, original status set, pre-tax
  line amounts, multiple PR links, versioned cancel/files/edit, duplicate supplier
  reference guard, document breadcrumb, task/share/thread actions implemented.
  Migrations through 20261207002000 applied. Local quote browser/API and existing
  purchase/PO suites pass. Quote child permission checks match published cv helper:
  explicit child denials apply separately from parent purchasing:delete.
- Quote PDF compared with original downloaded PDF: Noto Sans regular/bold,
  QR to local canonical URL, supplier box, tax totals, signatures, pagination,
  orientation/copies/1-2-4 pages per sheet, A4/A5/A6/Letter, PDF.js preview.
  Exact layout refinement remains; original capture uses synthetic read response.
  Collaboration dialogs observed; full original chat/thread interface remains T10.
- Still incomplete: PR detail/comparison/request/select and PR-to-PO, inline supplier,
  custom fields, post-approval PO edits/receipts, attachment storage cleanup,
  exact create-form navigation and remaining desktop screenshot audit. T5 stays ~.

- T5 checkpoint: PR detail now canonical, with owner-aware in-place edit, submit,
  versioned step approval/rejection/cancel, copy, files, history, collaboration,
  comparison/request/link/select and PR-to-PO. Migrations through 20261207002500.
  Original approval_rule_steps confirms project_mgr first for allocated PRs,
  purchasing first for stock PRs; both add admin at >=20m. Local qc maps to the
  observed project_mgr account; its explicit approval denial remains authoritative.
- verify-pr-detail.cjs covers direct/RPC child denials, foreign-owner draft edits,
  project/stock steps, stale decisions, resubmission rounds, price masking,
  quote requests, rollback, concurrent retry idempotency, tax totals, reserved
  quantities, copying, cross-PR file rejection and browser PR->quote->PO.
  verify-pr.cjs passes with canonical detail then explicit edit after reload.
- PR PDF: original template captured; separate Noto Sans/QR/metadata/line table,
  estimate and three signatures. 100-row, landscape, A6, four-up, Vietnamese,
  bounds and QR decode checks pass. Shared quote print remains regression-tested.
- Still partial: exact screenshot parity; workflow preview/custom fields; attachments
  deletion/cleanup; full collaboration interface; inline supplier creation; PO
  approved edits/receipts. Quote selection reserves draft PO quantities and caps
  offered quantity by remaining demand: local consistency tested, original server
  mutation behavior unobserved. No T5 completion claim.

- T6 checkpoint: original stock current/movement/bins and material-stock detail
  observed; synthetic reference responses now render after exposing Content-Range.
  Original available quantity includes reservations plus pending outbound drafts;
  low threshold inclusive. Local snapshot/report/bins and canonical detail use real
  ledger quantities, private weighted costs and observed role price masking.
- Migrations through 20261207002900 applied. Atomic stock draft saves, repeat-safe
  posting, ordered material/warehouse locks, transfer-cost preservation, posted
  immutability and stocktake closure guards tested. Editing without unit_cost keeps
  existing price. Legacy entries remain zero-valued where historical cost unknown.
- verify-stock.cjs passes real API/browser: receipt/issue/transfer, concurrent
  shortages, repeat posting/closure, atomic rollback, incomplete/negative counts,
  closed-record immutability, price masking, scoped detail/reload, XLSX and bins.
  Shared verify-table.cjs and build pass. Stocktake adjustments retain counted-minus-
  book delta and reject negative resulting stock; original write behavior unobserved.
- T6 still incomplete: exact desktop layout/icons; stock location pages; full trace;
  receipt/issue/count UI parity; PO receiving linkage; unit conversions/remnants/coil
  alerts. Material detail link and full catalog workflow remain T8. No T6 completion.
- T6 further checkpoint: locations route and missing-location menu now read real
  hierarchical bins/stock, switch warehouses, filter/search, expand/collapse tree.
  Original populated location list and map captured with synthetic read responses.
  Trace material deep link, picker, date bounds in Vietnam time, error reporting and
  stable paginated ledger reads tested. Date dialog is input-based; original calendar,
  full trace-code dossiers and location edit/create remain incomplete.
- T8 partial: canonical material detail, observed read-only tabs, real signed private
  file downloads, suppliers with price masking, transactions and QR labels. Original
  label PDF inspected: 60x30 mm, Noto Sans, QR payload is material code. Copies,
  paper/orientation, margins/gaps, skipped labels, automatic/manual grid implemented.
  verify-material.cjs and verify-material-labels.py pass populated metadata/files,
  price/RLS denial, browser preview, PDF counts/pagination/text/bounds/decoded QR.
  Catalog write workflows, full supplier/media lifecycle and other catalogs remain.
- Migrations through 20261207003200 applied; latest build and verify-stock, table,
  permissions (all 113 entries), material and five pure tests pass. Stock detail
  reference/clone fixture sections now align at y=68/234/398; further visual work
  pending. Material labels load PDF libraries lazily; no completion claim.

## §B
id|date|cause|fix
---|---|---|---
B1|2026-12-07|Shared filter/column buttons render without handlers|V2,V5; T4 pending
B2|2026-12-07|Reports route points to BiPage instead of five observed purchasing reports|V2; T9 pending
B3|2026-12-07|Proposed seed permission matrix differs from observed accounts|V3; T1,T5-T12 pending
B4|2026-12-07|Inventory value hardcoded zero; purchase group absent|V6; T6 pending
B5|2026-12-07|Inferred routes differ: /viec vs /inbox, /projects vs /orders, /production/welding vs /welding|V7; T3 pending
B6|2026-12-07|SVG/emoji icons approximate original MaterialIcons|V1; T3 pending
B7|2026-12-07|Docker Desktop ext4 metadata invalid; backend unavailable|External environment; T2 uses separate Ubuntu Docker, original disk untouched
B8|2026-12-07|Table menu referenced glyph omitted from original subset; typecheck caught it|V1; use only names extracted from subset, no new invariant needed
B9|2026-12-07|Password label includes visibility button text; exact accessible name fails|V2; explicit input name; browser login test
B10|2026-12-07|PR save deletes lines before sequential inserts and ignores allocation errors; partial save can lose data|V4; transactional draft save and rollback/concurrency tests required
B11|2026-12-07|PR BOM action referenced absent baseline glyph; original subset has outlined glyph|V1; use bolt_outlined, typecheck
B12|2026-12-07|Column dialog protects first two columns but saved visibility did not; creator filter used wrong name key|V5; align visibility rules and joined-label lookup
B13|2026-12-07|Legacy PR header policy permits direct state/owner changes outside approval RPC|V3,V4; workflow trigger plus direct REST negative tests
B14|2026-12-07|Price fields shown to roles without prices:view; original QC form and accountant list omit them|V1,V3; hide controls, mask view values, deny raw price reads/writes
B15|2026-12-07|Desktop shell minimum widths clip mobile viewport; original has bottom navigation and PR cards|V1,V2; mobile shell/cards/form verified with viewport overflow assertion
B16|2026-12-07|Later tablet media rule overrides phone grid; overflow-only test misses collapsed content cell|V1; constrain tablet breakpoint and assert content rectangle dimensions
B17|2026-12-07|PR submission validates lines before header lock and notification lookup still uses obsolete pr module|V4; lock before validation, resolve purchasing approvers, test notification delivery and my_turn
B18|2026-12-07|Report fixture bulk insert has inconsistent JSON object keys; PostgREST rejects before assertions|Test harness only; explicit null fields, no new invariant
B19|2026-12-07|Report menu omitted Escape dismissal; blanket overlay test click targeted menu overlap|V2; keyboard dismiss plus browser test
B20|2026-12-07|Generic quote/PO forms accept manual totals and states but lack line editing and atomic persistence|V2,V4,V6; dedicated forms and transactional RPCs, populated browser/API tests
B21|2026-12-07|Purchasing create used for every tab; original price-restricted roles cannot create PO or access quotes|V3; separate observed price gate, direct API negative tests
B22|2026-12-07|Storage policy reads price-private attachment column under caller privileges|V3,V4; guarded definer helper, uploaded attachment download test
B23|2026-12-07|Flutter reference semantics activation before app readiness produces empty captures; Excel Escape does not dismiss|V1; wait/retry activation and inspect actual screenshot, avoid interpreting empty text as empty UI
B24|2026-12-07|PowerShell pipes UTF8 BOM into Python source, causing parse failure before file write|Tool transport only; use apply_patch, no new invariant
B25|2026-12-07|Failed detail load leaves default editable document state|V4; disable editing after load failure
B26|2026-12-07|Admin duplicate decisions could advance two approval levels|V4; bind decision to expected step ID under PO lock; stale-step API test
B27|2026-12-07|Quote schema assumed one PR and mandatory positive quantity/price; original form accepts multiple PRs and blanks|V1,V4; junction links and nullable quote values; local API tests
B28|2026-12-07|First PDF browser download timed out after dependency install; isolated generation and full reruns pass|V4; record transient unconfirmed cause, retain download signature/browser checks
B29|2026-12-07|Replayed read-only browser request copied HTTP2 pseudoheaders into HTTP client|Reference harness only; strip colon headers and content-length, no new invariant
B30|2026-12-07|REA full Flutter analysis exceeds 60s limit|External analysis limit; retain partial evidence, inspect focused bundle slices and runtime screens
B31|2026-12-07|Quote detail missing canonical page/actions; schema states differ from original|V1,V2,V4,V7; detail/action migrations and browser persistence tests
B32|2026-12-07|Quote picker selects absent PR line_count column|V4,V5; guarded picker RPC derives actual line/quote counts
B33|2026-12-07|Quote test PR fixture omits required need_date|Test harness only; supply complete fixture, no new invariant
B34|2026-12-07|Google Fonts default font excludes Vietnamese glyphs|V1,V4; full Noto font, parsed PDF text plus QR/page-bound tests
B35|2026-12-07|PDF library types differ: cleanup belongs to loading task and gray fill overload expects RGB|Mechanical typecheck failure; use actual API types, no new invariant
B36|2026-12-07|Inherited parent delete denial incorrectly hides original quote cancel action|V3; observed explicit-child veto helper and API override tests
B37|2026-12-07|Global dropdown display:none hides conditionally mounted PO/quote action menu|V2; scoped display:block and browser menu/cancel test
B38|2026-12-07|Quote form row amount includes tax; original edit/detail rows exclude tax|V1,V6; pre-tax row, inclusive document total retained
B39|2026-12-07|PowerShell interprets backticks in inline JS rewrite; Flutter menus ignore Escape|Audit harness only; stdin scripts and explicit dismiss controls
B40|2026-12-07|PR view replacement added submitted_at outside original projection|One-time migration shape; preserve existing columns; migration applied
B41|2026-12-07|Legacy submit_pr bypasses explicit child denial|V3; direct legacy RPC denial test; guarded submit function
B42|2026-12-07|Intermediate PR approval announces final approval; pending legacy rows lack steps|V4; accurate step notice, next approver delivery and one-time step backfill
B43|2026-12-07|Raw PR insert/update policies bypass child-create deny and owner-only edit|V3; direct REST negative tests, matching RLS and RPC gates
B44|2026-12-07|PR comparison submits stale reason from React closure; unlink lacks original confirmation|V2,V4; explicit reason argument and confirmation dialog
B45|2026-12-07|PR detail tab query changes document breadcrumb to quotation|V7; only list tabs select breadcrumb document type
B46|2026-12-07|Stock-only PR workflow ignores observed higher-priority project rule|V3,V4; original rule-step capture, project allocation routing and resubmit tests
B47|2026-12-07|PowerShell stdin BOM recurs in Python script generation|Tool transport; strip BOM before exec, no new invariant; see B24
B48|2026-12-07|Returning from quote edit briefly renders stale requested comparison; immediate select-all selects nothing|V4; clear stale comparison during reload; browser edit-select-PO regression
B49|2026-12-07|Stock save reset omitted unit_cost to zero during header-only edit|V6; preserve existing private cost when field absent; regression before posting
B50|2026-12-07|Original Flutter count parser cannot read mocked Content-Range without CORS exposure|Reference harness only; expose Content-Range; populated screenshot succeeds
B51|2026-12-07|Raw stock headers bypass child action gates; stocktake closure misses concurrent quantity and editable closed lines|V3,V4,V6; matching RLS, parent and quantity locks, immutable closed state, concurrent closure tests
B52|2026-12-07|Stricter posted-header RLS returns empty PATCH instead of trigger error expected by test|Test assertion update; verify no row changed, no new invariant
B53|2026-12-07|Stock external warehouse filter survives reset; KPI totals ignore active filters|V5; external reset/count hooks and opt-in filtered KPIs; table regression
B54|2026-12-07|Stock document load ignores failures and retains editable defaults|V4; explicit load readiness/error, child-aware controls and posting busy state
B55|2026-12-07|Trace drops errors, ignores canonical material query and stops at 500 rows|V4,V5,V7; selected material load, visible errors, stable pagination/date filters and browser regression
B56|2026-12-07|Stock form discarded bin/note fields and regenerated new line IDs after failed posting|V4,V6; preserve loaded fields and persist stable local IDs after save
B57|2026-12-07|Materials raw writes use parent grants despite explicit child denials|V3; child-action RLS; sales direct insert/update negative tests
B58|2026-12-07|Static label option import pulled jsPDF into main bundle despite dynamic generator import|V9; lazily import PDF/QR libraries inside generator; build check
