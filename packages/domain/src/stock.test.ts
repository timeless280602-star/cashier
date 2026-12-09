import { describe, expect, it } from 'vitest';
import {
  daysOfCover,
  enteredToMilli,
  fefo,
  foodCostBp,
  formatQty,
  movingAverage,
  recipeCost,
  resolveRecipe,
  restockSuggestion,
  stockValue,
  unitChoices,
  type RecipeLineDef,
} from './stock';

const BEANS = 'a-beans';
const MILK = 'b-milk';
const OAT = 'c-oat';
const CUP = 'd-cup';
const ICE = 'e-ice';
const OPT_OAT = 'opt-oat';
const OPT_ICED = 'opt-iced';
const OPT_SHOT = 'opt-shot';

const latte: RecipeLineDef[] = [
  { itemId: BEANS, qtyMilli: 18_000 },
  { itemId: MILK, qtyMilli: 150_000, conditions: [{ optionId: OPT_OAT, selected: false }] },
  { itemId: OAT, qtyMilli: 150_000, conditions: [{ optionId: OPT_OAT, selected: true }] },
  { itemId: ICE, qtyMilli: 100_000, conditions: [{ optionId: OPT_ICED, selected: true }] },
  { itemId: CUP, qtyMilli: 1_000, orderTypes: ['takeaway', 'delivery', 'pickup'] },
];
const options = new Map<string, RecipeLineDef[]>([[OPT_SHOT, [{ itemId: BEANS, qtyMilli: 18_000 }]]]);

describe('recipes', () => {
  it('a hot dine-in latte takes beans and dairy milk, no cup', () => {
    expect(resolveRecipe({ base: latte, options, selectedOptionIds: [], orderType: 'dine_in' })).toEqual([
      { itemId: BEANS, qtyMilli: 18_000 },
      { itemId: MILK, qtyMilli: 150_000 },
    ]);
  });

  it('oat milk replaces dairy, iced adds ice, takeaway adds a cup, an extra shot adds beans to the same line', () => {
    expect(resolveRecipe({ base: latte, options, selectedOptionIds: [OPT_OAT, OPT_ICED, OPT_SHOT], orderType: 'takeaway' })).toEqual([
      { itemId: BEANS, qtyMilli: 36_000 },
      { itemId: OAT, qtyMilli: 150_000 },
      { itemId: CUP, qtyMilli: 1_000 },
      { itemId: ICE, qtyMilli: 100_000 },
    ]);
  });

  it('result is sorted by item id so every transaction locks balances in the same order', () => {
    const r = resolveRecipe({ base: [...latte].reverse(), options, selectedOptionIds: [OPT_ICED], orderType: 'takeaway' });
    expect(r.map((x) => x.itemId)).toEqual([...r.map((x) => x.itemId)].sort());
  });

  it('costs a recipe once, rounding at the end', () => {
    const costs = new Map([
      [BEANS, 0.25], // Rp 0,25 per gram
      [MILK, 18.5],
    ]);
    // 18 g × 0.25 + 150 ml × 18.5 = 4.5 + 2775 = 2779.5 → 2780
    expect(recipeCost([{ itemId: BEANS, qtyMilli: 18_000 }, { itemId: MILK, qtyMilli: 150_000 }], costs)).toBe(2780);
    expect(foodCostBp(8_500, 34_000)).toBe(2500);
    expect(foodCostBp(1, 0)).toBeNull();
  });
});

describe('units', () => {
  it('accepts base, built-in and item units; refuses unknown ones', () => {
    expect(enteredToMilli(1.5, 'kg', 'g')).toBe(1_500_000);
    expect(enteredToMilli(250, null, 'g')).toBe(250_000);
    expect(enteredToMilli(2, 'karton', 'pcs', [{ name: 'Karton', factor: 50 }])).toBe(100_000);
    expect(enteredToMilli(1, 'L', 'g')).toBeNull();
    expect(unitChoices('ml', [{ name: 'botol', factor: 1000 }]).map((u) => u.name)).toEqual(['ml', 'L', 'botol']);
  });

  it('formats Indonesian quantities and scales big ones', () => {
    expect(formatQty(850_000, 'g')).toBe('850 g');
    expect(formatQty(1_250_000, 'g')).toBe('1,25 kg');
    expect(formatQty(500, 'ml')).toBe('0,5 ml');
    expect(formatQty(12_000, 'pcs')).toBe('12 pcs');
    expect(formatQty(-2_000_000, 'ml')).toBe('-2 L');
  });
});

describe('costing and restock', () => {
  it('moving average weighs only stock that is physically there', () => {
    expect(movingAverage(1_000_000, 200, 1_000_000, 300)).toBe(250);
    expect(movingAverage(-500_000, 200, 1_000_000, 300)).toBe(300);
    expect(movingAverage(0, 0, 3_000, 10)).toBe(10);
  });

  it('values signed quantities', () => {
    expect(stockValue(-18_000, 250)).toBe(-4_500);
    expect(stockValue(150_500, 18.5)).toBe(2_784);
  });

  it('suggests a reorder up to par only at or below the reorder point', () => {
    expect(restockSuggestion(2_000_000, 2_000_000, 10_000_000)).toBe(8_000_000);
    expect(restockSuggestion(2_000_001, 2_000_000, 10_000_000)).toBeNull();
    expect(restockSuggestion(-1_000_000, 0, 5_000_000)).toBe(6_000_000);
    expect(restockSuggestion(0, 0, 0)).toBeNull();
    expect(daysOfCover(10_000, 3_000)).toBe(3);
    expect(daysOfCover(10_000, 0)).toBeNull();
    expect(daysOfCover(-5, 3)).toBe(0);
  });

  it('picks the batch that expires first, undated batches last', () => {
    const r = fefo(
      [
        { id: 'late', remainingMilli: 5_000, expiresOn: '2026-12-30', receivedAt: '2026-12-01' },
        { id: 'none', remainingMilli: 5_000, expiresOn: null, receivedAt: '2026-11-01' },
        { id: 'soon', remainingMilli: 2_000, expiresOn: '2026-12-12', receivedAt: '2026-12-05' },
      ],
      8_000,
    );
    expect(r).toEqual({ picks: [{ batchId: 'soon', qtyMilli: 2_000 }, { batchId: 'late', qtyMilli: 5_000 }, { batchId: 'none', qtyMilli: 1_000 }], shortMilli: 0 });
    expect(fefo([{ id: 'x', remainingMilli: 1_000, expiresOn: null, receivedAt: 'a' }], 3_000).shortMilli).toBe(2_000);
  });
});
