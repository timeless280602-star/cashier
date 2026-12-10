-- Phase 8d: the notification scanner (system role, every tenant) reads the facts it turns into notifications.
-- Read-only: it never changes these tables.
GRANT SELECT ON "reorder_rules", "stock_balances", "inventory_items", "stock_batches", "purchase_orders", "suppliers",
  "supplier_bills", "refunds", "cash_sessions" TO tos_system;
