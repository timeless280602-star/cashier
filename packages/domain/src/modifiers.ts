/**
 * Validates a modifier selection against a product's groups and returns the unit price
 * and the snapshot stored on the order line. Shared by the POS (to enable "Tambahkan")
 * and the API (to refuse a selection the POS should never have sent).
 * Variants such as size or hot/iced are modelled as required single-choice groups.
 */
export interface ModifierOptionDef {
  id: string;
  name: string;
  priceDelta: number;
  isAvailable?: boolean;
  /** pre-selected in the POS; has no effect on price or validation */
  isDefault?: boolean;
}
export interface ModifierGroupDef {
  id: string;
  name: string;
  minSelect: number;
  maxSelect: number;
  options: ModifierOptionDef[];
}
export interface SelectedModifier {
  groupId: string;
  groupName: string;
  optionId: string;
  name: string;
  priceDelta: number;
}

export type SelectionProblem =
  | { code: 'UNKNOWN_OPTION'; optionId: string }
  | { code: 'OPTION_UNAVAILABLE'; optionId: string; name: string }
  | { code: 'DUPLICATE_OPTION'; optionId: string }
  | { code: 'TOO_FEW'; groupId: string; groupName: string; min: number }
  | { code: 'TOO_MANY'; groupId: string; groupName: string; max: number };

export interface SelectionResult {
  unitPrice: number;
  modifiers: SelectedModifier[];
  problems: SelectionProblem[];
}

export function resolveSelection(basePrice: number, groups: readonly ModifierGroupDef[], optionIds: readonly string[]): SelectionResult {
  const byOption = new Map<string, { g: ModifierGroupDef; o: ModifierOptionDef }>();
  for (const g of groups) for (const o of g.options) byOption.set(o.id, { g, o });
  const problems: SelectionProblem[] = [];
  const seen = new Set<string>();
  const count = new Map<string, number>();
  const modifiers: SelectedModifier[] = [];
  for (const id of optionIds) {
    if (seen.has(id)) {
      problems.push({ code: 'DUPLICATE_OPTION', optionId: id });
      continue;
    }
    seen.add(id);
    const hit = byOption.get(id);
    if (!hit) {
      problems.push({ code: 'UNKNOWN_OPTION', optionId: id });
      continue;
    }
    if (hit.o.isAvailable === false) problems.push({ code: 'OPTION_UNAVAILABLE', optionId: id, name: hit.o.name });
    count.set(hit.g.id, (count.get(hit.g.id) ?? 0) + 1);
    modifiers.push({ groupId: hit.g.id, groupName: hit.g.name, optionId: id, name: hit.o.name, priceDelta: hit.o.priceDelta });
  }
  for (const g of groups) {
    const n = count.get(g.id) ?? 0;
    if (n < g.minSelect) problems.push({ code: 'TOO_FEW', groupId: g.id, groupName: g.name, min: g.minSelect });
    if (n > g.maxSelect) problems.push({ code: 'TOO_MANY', groupId: g.id, groupName: g.name, max: g.maxSelect });
  }
  // keep the snapshot in the product's group order, then option order
  const order = new Map<string, number>();
  let k = 0;
  for (const g of groups) for (const o of g.options) order.set(o.id, k++);
  modifiers.sort((a, b) => order.get(a.optionId)! - order.get(b.optionId)!);
  return { unitPrice: basePrice + modifiers.reduce((a, m) => a + m.priceDelta, 0), modifiers, problems };
}

export function problemMessage(p: SelectionProblem): string {
  switch (p.code) {
    case 'TOO_FEW':
      return `${p.groupName}: pilih minimal ${p.min}`;
    case 'TOO_MANY':
      return `${p.groupName}: maksimal ${p.max} pilihan`;
    case 'OPTION_UNAVAILABLE':
      return `${p.name} sedang habis`;
    case 'DUPLICATE_OPTION':
      return 'Pilihan ganda';
    default:
      return 'Pilihan tidak dikenal untuk menu ini';
  }
}
