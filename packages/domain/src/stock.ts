/**
 * Stock and recipe arithmetic shared by the API (which stores it) and the back-office (which previews it).
 * Quantities travel as integer milli-units of the item's base unit (1 g = 1000, 0.5 ml = 500) so sums
 * never drift; the database keeps them as numeric(18,3). Costs are minor units per base unit.
 */
import type { OrderType } from './pricing';

export type BaseUnit = 'g' | 'ml' | 'pcs';

export const toMilli = (q: number): number => Math.round(q * 1000);
export const fromMilli = (m: number): number => m / 1000;

/** The larger unit every item gets for free (kg for grams, L for millilitres). */
export const BIG_UNIT: Record<BaseUnit, { name: string; factor: number } | null> = {
  g: { name: 'kg', factor: 1000 },
  ml: { name: 'L', factor: 1000 },
  pcs: null,
};

export interface ItemUnitDef {
  name: string;
  /** base units in one of this unit */
  factor: number;
}

/** Units the item can be entered in, base unit first. */
export function unitChoices(baseUnit: BaseUnit, units: readonly ItemUnitDef[] = []): ItemUnitDef[] {
  const out: ItemUnitDef[] = [{ name: baseUnit, factor: 1 }];
  const big = BIG_UNIT[baseUnit];
  if (big) out.push(big);
  for (const u of units) if (!out.some((o) => o.name.toLowerCase() === u.name.toLowerCase())) out.push(u);
  return out;
}

/** A quantity typed in some unit, as milli base units; null when the unit is not one of the item's. */
export function enteredToMilli(qty: number, unit: string | null | undefined, baseUnit: BaseUnit, units: readonly ItemUnitDef[] = []): number | null {
  if (!unit || unit === baseUnit) return toMilli(qty);
  const u = unitChoices(baseUnit, units).find((c) => c.name.toLowerCase() === unit.toLowerCase());
  return u ? Math.round(qty * u.factor * 1000) : null;
}

const NUM = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 3 });
const NUM2 = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 2 });

/** "850 g", "1,25 kg", "12 pcs". With scale, 1000 g and up shows in kg (L for ml). */
export function formatQty(milli: number, unit: BaseUnit, scale = true): string {
  const big = BIG_UNIT[unit];
  if (scale && big && Math.abs(milli) >= big.factor * 1000) return `${NUM2.format(milli / 1000 / big.factor)} ${big.name}`;
  return `${NUM.format(milli / 1000)} ${unit}`;
}

// ---------------------------------------------------------------- recipes

export interface RecipeCondition {
  optionId: string;
  selected: boolean;
}
export interface RecipeLineDef {
  itemId: string;
  qtyMilli: number;
  conditions?: readonly RecipeCondition[];
  /** empty = every order type */
  orderTypes?: readonly OrderType[];
}

export function lineApplies(line: RecipeLineDef, selected: ReadonlySet<string>, orderType: OrderType): boolean {
  if (line.orderTypes?.length && !line.orderTypes.includes(orderType)) return false;
  return (line.conditions ?? []).every((c) => selected.has(c.optionId) === c.selected);
}

/**
 * What one unit of a product takes out of stock: its own recipe lines that apply to the chosen options and
 * order type, plus the recipe of every chosen option (an extra shot adds espresso to any drink).
 * Lines for the same item are summed; the result is sorted by item id so locks are always taken in one order.
 */
export function resolveRecipe(input: {
  base: readonly RecipeLineDef[];
  options?: ReadonlyMap<string, readonly RecipeLineDef[]>;
  selectedOptionIds: readonly string[];
  orderType: OrderType;
}): { itemId: string; qtyMilli: number }[] {
  const selected = new Set(input.selectedOptionIds);
  const sum = new Map<string, number>();
  const add = (l: RecipeLineDef) => {
    if (lineApplies(l, selected, input.orderType)) sum.set(l.itemId, (sum.get(l.itemId) ?? 0) + l.qtyMilli);
  };
  input.base.forEach(add);
  for (const id of input.selectedOptionIds) input.options?.get(id)?.forEach(add);
  return [...sum.entries()]
    .filter(([, q]) => q > 0)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([itemId, qtyMilli]) => ({ itemId, qtyMilli }));
}

/** Cost of a set of requirements at the given cost per base unit, rounded once at the end. */
export function recipeCost(req: readonly { itemId: string; qtyMilli: number }[], costPerUnit: ReadonlyMap<string, number>): number {
  const raw = req.reduce((a, r) => a + (r.qtyMilli / 1000) * (costPerUnit.get(r.itemId) ?? 0), 0);
  return Math.round(raw);
}

/** Cost of goods as a share of the selling price, in basis points (3250 = 32,5%). Null without a price. */
export function foodCostBp(cost: number, price: number): number | null {
  if (price <= 0) return null;
  return Math.round((cost * 10_000) / price);
}

// ---------------------------------------------------------------- costing & restock

/**
 * Moving average after a receipt. Stock below zero (sold before it was received) does not drag the
 * average: only what is physically there is weighed against what comes in.
 */
export function movingAverage(onHandMilli: number, avgCost: number, inMilli: number, inCost: number): number {
  const have = Math.max(onHandMilli, 0);
  if (have + inMilli <= 0) return round4(inCost);
  return round4((have * avgCost + inMilli * inCost) / (have + inMilli));
}

const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

/** Value of a quantity at a unit cost, in minor units (signed like the quantity). */
export function stockValue(milli: number, unitCost: number): number {
  const v = Math.round((Math.abs(milli) / 1000) * unitCost);
  return milli < 0 ? -v : v;
}

/** How much to order: up to the par level once available stock is at or below the reorder point. */
export function restockSuggestion(availableMilli: number, reorderPointMilli: number, parLevelMilli: number): number | null {
  if (parLevelMilli <= 0 || availableMilli > reorderPointMilli) return null;
  return Math.max(parLevelMilli - availableMilli, 0);
}

/** Whole days the available stock lasts at the recent daily usage; null when nothing is being used. */
export function daysOfCover(availableMilli: number, dailyUsageMilli: number): number | null {
  if (dailyUsageMilli <= 0) return null;
  return Math.max(Math.floor(availableMilli / dailyUsageMilli), 0);
}

export interface BatchDef {
  id: string;
  remainingMilli: number;
  /** YYYY-MM-DD or null (no expiry) */
  expiresOn: string | null;
  receivedAt: string;
}

/** First-expiry-first-out picking. Batches without an expiry go last, then oldest received first. */
export function fefo(batches: readonly BatchDef[], needMilli: number): { picks: { batchId: string; qtyMilli: number }[]; shortMilli: number } {
  const order = [...batches]
    .filter((b) => b.remainingMilli > 0)
    .sort((a, b) => {
      if (a.expiresOn !== b.expiresOn) {
        if (a.expiresOn === null) return 1;
        if (b.expiresOn === null) return -1;
        return a.expiresOn < b.expiresOn ? -1 : 1;
      }
      return a.receivedAt < b.receivedAt ? -1 : a.receivedAt > b.receivedAt ? 1 : 0;
    });
  const picks: { batchId: string; qtyMilli: number }[] = [];
  let left = needMilli;
  for (const b of order) {
    if (left <= 0) break;
    const take = Math.min(b.remainingMilli, left);
    picks.push({ batchId: b.id, qtyMilli: take });
    left -= take;
  }
  return { picks, shortMilli: Math.max(left, 0) };
}
