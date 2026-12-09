# Database

## Roles

Created once by `infra/postgres/init-roles.sh` (Docker runs it automatically on an empty volume):

| Role | Used by | Notes |
| --- | --- | --- |
| `tos_owner` | migrations | owns the schema |
| `tos_app` | API, all tenant data | `NOBYPASSRLS`, explicit grants per table |
| `tos_system` | auth, device sign-in, platform admin | `BYPASSRLS`; keep its use narrow |

Table grants are written in migrations, never via default privileges, so a new table is unreachable until a migration grants it. When adding a tenant table in later phases: add `tenant_id`, a composite unique `(tenant_id, id)`, enable + force RLS with the `tenant_isolation` policy, and grant only the verbs the app needs.

## Entities (Phase 1)

`plans`, `users`, `sessions`, `tenants`, `outlets`, `roles`, `tenant_memberships`, `membership_outlets`, `invitations`, `devices`, `audit_logs`. Schema: `packages/db/prisma/schema.prisma`.

## Entities (Phase 2, sales)

| Table | Purpose |
| --- | --- |
| `categories`, `products`, `media` | catalog; product photos are re-encoded WebP files referenced by `media.key` |
| `modifier_groups`, `modifier_options`, `product_modifier_groups` | variants and add-ons (min/max select, price delta, default, availability) |
| `product_outlets` | per-outlet price override, listed, sold out |
| `outlet_sales_settings` | tax (rate in basis points, on net or net+service), service charge per order type, kitchen trigger `on_paid`/`on_create`, receipt texts; absent row = defaults |
| `order_counters` | per outlet per business date sequence for `#0001` numbers |
| `orders`, `order_items` | order header with channel `pos`/`self_order`, short unguessable `code`, payment and fulfillment statuses, money totals; items are price snapshots (name, SKU, unit price, chosen modifiers, per-line allocated discount/service/tax) |
| `payments`, `refunds` | payment attempts per method/provider with `idempotency_key` unique per tenant; refunds likewise |
| `payment_webhook_events` | raw gateway callbacks, signature result, de-duplicated by provider event id |
| `outbox_events` | `order.created/paid/refunded/cancelled/fulfillment_changed`, written in the same transaction; a worker publishes them in a later phase |

## Entities (Phase 2+, payment gateways)

| Table | Purpose |
| --- | --- |
| `payment_gateways` | one per tenant: provider (`midtrans`/`xendit`/`mock`), environment, enabled methods, credentials encrypted with AES-256-GCM and never returned by the API |

## Entities (Phase 3, operations)

| Table | Purpose |
| --- | --- |
| `stations` | kitchen/bar/pastry stations of an outlet; at most one default per outlet (`stations_one_default` partial unique index) |
| `station_categories` | which station prepares a menu category at an outlet (one station per category per outlet) |
| `dining_areas`, `dining_tables` | floor plan: areas and tables with label (unique per outlet), seats, shape and grid geometry (x, y, w, h) |
| `table_sessions` | a table in use: guests, opened/closed, `merged_into`. `table_sessions_one_open` (partial unique on `table_id` where `closed_at IS NULL`) is what makes two devices opening the same table race to exactly one winner |
| `reservations` | guest, party size, `starts_at`/`ends_at`, status `booked/seated/cancelled/no_show/completed`; an `EXCLUDE USING gist (table_id WITH =, tstzrange(starts_at, ends_at) WITH &&)` constraint for `booked`/`seated` rows makes double-booking a table impossible |

New columns: `order_items.status` (`pending/preparing/ready/cancelled`), `station_id`, `started_at`, `ready_at`; `orders.table_id`, `table_session_id`, `completed_at`; `devices.station_id` (a KDS screen locked to one station). An order's fulfilment (`Ready` when every live item is ready) is derived from its items by `packages/domain` (`deriveFulfillment`).

## Entities (Phase 3b, self-order paid at the cashier)

| Table | Purpose |
| --- | --- |
| `self_order_points` | a QR code: one per table (`table_id`) or the outlet's counter (`table_id` null). `token` (≥ 20 chars, random) is what the printed QR carries; rotating a code sets `revoked_at` on the old row. Partial unique indexes allow one live code per table and one live counter code per outlet |

New columns: `orders.customer_phone`, `orders.track_token` (unique, 32 chars, the guest's status page; never the short code), `orders.expires_at` (pay-first outlets only: unpaid self-orders are cancelled after it), `orders.self_order_point_id`; `orders.created_by` is nullable, and `orders_author` requires it for every channel except `self_order`. `orders_self_order_fields` keeps `track_token`/`expires_at` empty on POS orders. `outlet_sales_settings.self_order_enabled`, `self_order_expiry_min` (5–240, default 15), `self_order_takeaway`. Index `orders_self_order_queue` serves the cashier's unpaid queue.

Guests have no session: public endpoints resolve the point token with the system role, then read and write only inside that tenant's RLS context. An expired order is cancelled by the sweeper (one API instance at a time via a Redis lock) with reason `Kedaluwarsa: tidak dibayar di kasir` and audit action `order.expired`.

## Entities (Phase 4, stock and recipes)

Quantities are `numeric(18,3)` in the item's base unit (`g`, `ml`, `pcs`); in code they are integer milli-units (`packages/domain/src/stock.ts`), so 1 mg / 1 ml / 0.001 pcs is exact. Cost per base unit is `numeric(18,4)` (a gram of coffee can cost Rp0,26); stock values are `BIGINT` rupiah.

| Table | Purpose |
| --- | --- |
| `stock_locations` | where stock is kept: one per outlet (created by trigger `outlets_stock_location` with the outlet, name and status follow the outlet) and any number of warehouses |
| `inventory_items`, `inventory_item_units` | ingredients and packaging for the whole business: SKU (unique per tenant), base unit (immutable), standard cost, `track_batches`; extra units for entry (`pak` = 1000 g) |
| `stock_movements` | **the ledger**, append-only (UPDATE/DELETE revoked from `tos_app`). Kinds `opening, receipt, sale, waste, transfer_out, transfer_in, count, adjustment, purchase_return`; signed qty, unit cost, value, qty after, `negative` flag, the lots it touched, and its source (`order`/`receipt`/`waste`/`transfer`/`count`/`adjustment`). Unique per (source, item, location, kind) so a retried request cannot post twice |
| `stock_balances` | cache of the ledger per (location, item): qty and moving-average cost. Updated in the same transaction as each movement by an `INSERT … ON CONFLICT DO UPDATE` whose row lock serialises concurrent sales; items are always locked in id order so two orders cannot deadlock |
| `stock_batches` | lots with code, expiry, qty received/remaining, unit cost; consumption takes the earliest expiry first (FEFO) |
| `goods_receipts`, `goods_receipt_lines` | deliveries without a PO (and opening balances): supplier, reference, price per entered unit; lines append-only; idempotent by `client_ref` |
| `waste_records` | what was thrown away and why (`expired, damaged, spilled, prep_error, other`, plus system reasons `returned, voided, transfer_loss`), with its value at cost |
| `stock_transfers`, `stock_transfer_lines` | requested → approved → sent → received (or cancelled); stock leaves the source at send and arrives at receive with the source's cost; a short receipt records `transfer_loss` waste at the destination |
| `stock_counts`, `stock_count_lines` | stock takes: one open per location (partial unique index); each line keeps the system qty at the moment it was counted, so sales during the count do not create false variances; posting writes `count` movements |
| `reorder_rules` | per (location, item): reorder point and par level; the stock view suggests par − on hand |
| `recipe_versions`, `recipe_lines` | versioned recipes of a product or of a modifier option (an extra shot adds coffee to any drink). Versions are never edited (append-only lines); `effective_from` may be in the future to schedule a change. Lines may apply only when an option is or is not chosen, or only for some order types |

New columns: `order_items.recipe` (snapshot of what one unit takes out of stock, resolved when the order is taken), `recipe_version_id`, `cost_estimate` (at the average cost of that moment), `cost` (actual, when consumed), `consumed_at`; `outlet_sales_settings.stock_trigger` (`on_paid` default, or `on_prepare` for outlets with a KDS). A void after the kitchen started records the made items as waste (`voided`); a refund records a proportional `returned` waste. Cost of goods is returned by `GET /orders/:id` only to signed-in members with `inventory.read`, never to POS devices.

Every table with `tenant_id` has RLS **forced**; a test (`tenant-isolation.test.ts`) fails if a new table forgets it (only `sessions`, which is looked up before the tenant is known, is exempt).

Money columns are `BIGINT` rupiah. CHECK constraints enforce non-negative amounts, `paid_total ≤ total` style invariants and `refunded_total ≤ paid_total`. Totals are computed only by `packages/domain` (`priceOrder`), used by both the POS and the API, and the API rejects an order whose POS total differs (`TOTAL_MISMATCH`).

## Migrations

```
packages/db/prisma/migrations/
  20261206000000_init/             tables, indexes, composite foreign keys (generated by Prisma)
  20261206000100_rls_and_grants/   RLS policies, CHECK constraints, grants (hand-written)
  20261209000000_sales/            catalog, orders, payments, refunds, outbox (generated by Prisma)
  20261209000100_sales_rls/        RLS on the 14 new tables, money CHECKs, grants, new permissions added to existing system roles
  20261209000200_payment_gateways/ per-tenant gateway table, RLS, grants; catch-up of role permissions (temporarily lifts FORCE RLS on roles)
  20261209000300_brand_default/    default tenant brand colour #943F2D
  20261209010000_operations/       stations, floor, table sessions, reservations, item kitchen state; btree_gist exclusion, partial unique indexes, RLS, grants
  20261209010100_operations_permissions/  floor.manage, reservations.manage, payments.settings added to existing system roles
  20261209020000_self_order/       self-order points, guest order columns, expiry, queue index, RLS, grants
  20261210000000_stock/            Phase 4 stock and recipes: 16 tables, order item recipe/cost columns, stock trigger setting,
                                   outlet → stock location trigger and backfill, partial unique indexes, CHECKs, append-only
                                   grants, RLS, eight inventory/recipe permissions added to existing system roles
```

Apply with `pnpm db:migrate` (`prisma migrate deploy`, uses `DATABASE_OWNER_URL`).

## Backups and restore

Phase 1 ships a manual procedure; automated scheduled backups with off-site copies and point-in-time recovery are part of Phase 9.

Backup (from the VPS):

```bash
docker compose exec -T postgres pg_dump -U postgres -Fc tenant_os > tenant_os_$(date +%F_%H%M).dump
```

Restore into a fresh stack:

```bash
docker compose up -d postgres                 # roles are created by init-roles.sh
docker compose exec -T postgres pg_restore -U postgres -d tenant_os --clean --if-exists --no-owner --role=tos_owner < tenant_os_YYYY-MM-DD_HHMM.dump
docker compose up -d                           # migrate job is a no-op when already applied
```

Grants and RLS policies are part of the dump. Test a restore before relying on it.
