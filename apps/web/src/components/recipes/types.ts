import type { BaseUnit } from '@/lib/stock';
import type { ORDER_TYPE_LABEL } from '@/lib/sales';

export type OrderTypeKey = keyof typeof ORDER_TYPE_LABEL;

export interface RecipeLine {
  itemId: string;
  name: string;
  unit: BaseUnit;
  qty: number;
  conditions: { optionId: string; selected: boolean }[];
  orderTypes: OrderTypeKey[];
}

export interface RecipeListRow {
  id: string;
  name: string;
  sku: string | null;
  category: string | null;
  price: number;
  recipe: { versionId: string; version: number; effectiveFrom: string; lines: number } | null;
  scheduled: boolean;
  cost: { dineIn: number | null; takeaway: number | null };
  foodCostBp: number | null;
  defaults: string[];
}

export interface RecipeDetail {
  product: { id: string; name: string; sku: string | null; price: number };
  groups: {
    id: string;
    name: string;
    minSelect: number;
    maxSelect: number;
    options: { id: string; name: string; priceDelta: number; hasRecipe: boolean }[];
  }[];
  current: { id: string; version: number; effectiveFrom: string } | null;
  lines: (RecipeLine & { unitCost: number; cost: number })[];
  versions: {
    id: string;
    version: number;
    effectiveFrom: string;
    note: string | null;
    createdBy: string | null;
    createdAt: string;
    state: 'current' | 'past' | 'scheduled';
    lines: RecipeLine[];
  }[];
  variants: {
    options: string[];
    price: number;
    dineIn: number;
    takeaway: number;
    foodCostBp: number | null;
  }[];
}

export interface OptionGroupRecipes {
  id: string;
  name: string;
  options: {
    id: string;
    name: string;
    priceDelta: number;
    recipe: { versionId: string; version: number; effectiveFrom: string; lines: RecipeLine[] } | null;
    cost: number | null;
  }[];
}
