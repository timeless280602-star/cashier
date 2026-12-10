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

## Entities (Phase 5, purchasing and finance)

Money stays `BIGINT` rupiah. Every amount that reaches the books goes through a journal entry; reports are sums of journal lines.

| Table | Purpose |
| --- | --- |
| `doc_counters` | per-tenant sequences for document numbers: `po` (PO-0001), `bill` (TGH-), `pay` (BYR-), `ret` (RTR-), `exp` (BYA-), `je` (JU-) |
| `suppliers`, `supplier_items` | suppliers with payment terms (days), tax id, bank account; per supplier and item the purchase unit, supplier SKU and last price (updated by every receipt) |
| `purchase_orders`, `purchase_order_lines` | draft → submitted → approved → partially_received → received, or closed (rest not coming) / cancelled. A PO never moves stock. Lines keep the entered unit, factor, price and `received_qty` in PO units |
| `goods_receipts` (new columns) | `supplier_id`, `purchase_order_id`, `payment` (`cash`/`bank`/`payable`), `pay_account_id`, `due_on`; `goods_receipt_lines.po_line_id`. A receipt against a PO can only take what is still open (`OVER_RECEIPT`) |
| `supplier_bills` | what is owed: from a credit receipt or a credit expense (unique per source); total, paid, credited (returns), `due_on`; status open/partially_paid/paid/void |
| `supplier_payments` | payments of a bill from a cash/bank account, each with its journal entry; idempotent by `client_ref` |
| `purchase_returns`, `purchase_return_lines` | goods sent back: stock leaves at average cost (`purchase_return` movement); the supplier credits a bill or pays back to cash/bank; the difference is a purchase price variance |
| `accounts` | chart of accounts per tenant, 34 seeded by `seed_finance(tenant)` (trigger on `tenants`, backfilled). `system_key` marks the accounts automatic postings use (CASH, BANK, GATEWAY, INVENTORY, INVENTORY_TRANSIT, AP, TAX, SALES, COGS, …); `is_cash` marks cash/bank accounts |
| `journal_entries`, `journal_lines` | the books. Append-only for every role: a `BEFORE UPDATE OR DELETE` trigger raises `JOURNAL_IMMUTABLE` even for the owner. A deferred constraint trigger requires debit = credit, at least two lines and a nonzero total. `source_type` + `source_key` unique per tenant make every automatic posting idempotent. `reversal_of` is unique (an entry is reversed at most once, a reversal cannot be reversed). A `BEFORE INSERT` trigger refuses dates on or before the closed period (`PERIOD_CLOSED`); automatic postings move to the first open day and keep `original_date` |
| `expenses` | operating costs and asset purchases paid in cash, by bank, or on credit (then a bill); voiding writes a reversing entry, never deletes |
| `finance_settings` | per tenant: `closed_through` (forward-only period close), who closed and when |
| `finance_queue` | work list for the poster, filled by triggers in the same transaction as the business event: `stock_movements` insert, `orders` becoming paid, `refunds` insert, order-related `waste_records` insert. Unique per (type, key) |

Posting: the API drains `finance_queue` per tenant under a Redis lock (`FOR UPDATE SKIP LOCKED`, savepoint per unit, failed units retried with backoff and their error kept). Each unit's journal is written in the same transaction that deletes its queue row, so a sale is journalled exactly once. Reports drain first, and show `posting.pending/failing` so a number is never silently stale. Interval `FINANCE_POST_MS` (default 10 s; 0 in tests).

Rules: sale paid → Cr sales (gross), Dr discount, Cr service, Cr tax, Dr cash / gateway / bank per payment; refund → Dr returns / service / tax, Cr where the money went; stock movements grouped per source document → inventory against COGS (sale), waste, transfer in transit, count variance, opening equity, or the receipt's payable/cash/bank with any rounding to purchase price variance. Manual journals cannot touch inventory, inventory in transit or payables (`AUTO_ONLY_ACCOUNT`). Only manual and cash-transfer entries can be reversed by hand; automatic ones are corrected through their source (refund, stock count, void expense).

`tos_app` has SELECT/INSERT only on `journal_entries`, `journal_lines`, `supplier_payments`, `purchase_returns(_lines)`; the balance sheet cross-checks inventory = sum of stock ledger values, inventory in transit = transfers not yet received, payables = open bills.

## Entities (Phase 6, customers, loyalty, promotions, reviews)

Points change only through `loyalty_ledger`; promotion discounts are priced by the shared `domain` engine on the till, the guest page and the server.

| Table | Purpose |
| --- | --- |
| `loyalty_settings` | per tenant: enabled, `earn_per` (1 point per this much net spend), `expiry_months` (null = never), referral on/off and bonuses |
| `membership_tiers` | name, `min_spend` over the last 365 days, `earn_multiplier_bp` (10000 = ×1), colour, benefits text, status |
| `customers` | members per tenant: phone normalised to `+62…` (unique per tenant, CHECK on the format), name, email, birthday, home outlet, note, `referral_code` (unique), tier, `points_balance`, `lifetime_points`, visits, net spend, marketing opt-in, status active/blocked/erased. `points_balance` can only change through the ledger trigger (`POINTS_LEDGER_ONLY`); erased rows keep numbers but no personal data (CHECK) |
| `customer_consents` | append-only history of membership and marketing consent (granted/withdrawn, by whom, channel) |
| `loyalty_ledger` | append-only points ledger: earn, redeem, redeem_reversal, clawback (refund), referral, adjust, expire. A `BEFORE INSERT` trigger applies the row to the balance and refuses a negative balance (`POINTS_INSUFFICIENT`); partial unique indexes make earn/redeem/reversal once per order, clawback once per refund, referral once per order and member |
| `rewards` | points-for-reward catalogue: `amount` off or one `free_item` of a product, points cost, status |
| `referrals` | who brought whom (referee unique, not oneself); bonus paid once on the friend's first paid order |
| `customer_segments` | saved member filters, evaluated when opened |
| `promotions` | kind (order_percent, order_amount, item_percent, item_amount, buy_x_get_y), value, cap, buy/get, targets (products, categories), conditions (outlets, channels, order types, days, time window, dates, minimum subtotal, member only, tiers, voucher only), stackable, priority, status |
| `vouchers` | codes per tenant (unique, case-insensitive), optional batch, `usage_limit`, `per_customer_limit`, dates, active. CHECK `used_count <= usage_limit` makes the quota hold under parallel orders (the 101st use of a 100-use code fails in the database) |
| `voucher_redemptions` | one per voucher and order; released (with time) when the order is cancelled, which frees the quota |
| `order_promotions` | what each order got: promotion/voucher or reward, name, amount and the split per line position. Insert only |
| `orders` / `order_items` (new columns) | `promo_discount` on both, `customer_id` on orders. The money CHECKs now read `net = subtotal − promo_discount − order_discount ≥ 0` (order) and `net = gross − item_discount − promo_discount − order_discount ≥ 0` (item) |
| `product_reviews`, `order_feedback` | 1–5 stars per ordered item (unique per order item) and per visit (unique per order); hidden only with a reason |
| `outlet_sales_settings.self_order_pay_online` | guests may pay from their phone through the tenant's gateway |

Rules: the server re-prices every order with the same engine (promotions, voucher, reward) and refuses a total that differs (`TOTAL_MISMATCH`). Stackable promotions combine in priority order (on a tie item promotions before order promotions, then id); an exclusive promotion applies alone; the larger discount wins. Points are earned on payment (net × tier multiplier), returned on cancellation, clawed back pro rata on refunds, and lapse after `expiry_months` without points activity (hourly sweep, `LOYALTY_SWEEP_MS`). Member promotions never apply on the guest page because the phone number is not verified.

`tos_app` has SELECT/INSERT only on `loyalty_ledger`, `customer_consents` and `order_promotions`. New permissions: `customers.read`, `customers.manage`, `loyalty.manage`, `promotions.manage`, `reviews.moderate`.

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
  20261211000000_finance/          Phase 5 purchasing and finance: 15 tables, receipt payment columns, composite tenant FKs,
                                   CHECKs, journal balance/immutability/closed-period/reversal triggers, finance_queue triggers,
                                   chart of accounts seed + backfill, RLS, grants, seven purchasing/finance permissions
  20261212000000_customers/        Phase 6 customers: 14 tables, order promo columns, redefined money CHECKs, voucher quota CHECK,
                                   points ledger triggers (balance, append-only, ledger-only), once-only partial indexes,
                                   RLS, grants, five customer/loyalty/promotion/review permissions
  20261213000000_insight_permissions/ Phase 7 insight: insight.read + data.export for existing system roles,
                                   orders_insight_idx (tenant, business_date, outlet; paid orders only),
                                   refunds_tenant_created_idx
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
