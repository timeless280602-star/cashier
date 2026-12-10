import { Injectable } from '@nestjs/common';
import { DEFAULT_PRICING_SETTINGS, type ModifierGroupDef, type OrderType, type PricingSettings } from '@tenant-os/domain';
import type { Tx } from '@tenant-os/db';
import { notFound } from '../../common/errors';
import { toNum } from '../../common/money';

export interface OutletSettings extends PricingSettings {
  kitchenTrigger: 'on_paid' | 'on_create';
  stockTrigger: 'on_paid' | 'on_prepare';
  receiptHeader: string | null;
  receiptFooter: string | null;
  selfOrderEnabled: boolean;
  selfOrderExpiryMin: number;
  selfOrderTakeaway: boolean;
  selfOrderPayOnline: boolean;
  /** Phase 8: cash sales while offline, synced later */
  offlineCashEnabled: boolean;
  offlineMaxHours: number;
  /** true while the outlet still runs on defaults nobody has confirmed */
  isDefault: boolean;
}

export interface MenuProduct {
  id: string;
  name: string;
  sku: string;
  description: string | null;
  categoryId: string | null;
  imageKey: string | null;
  price: number; // effective price at this outlet
  isAvailable: boolean;
  groups: ModifierGroupDef[];
}

export const SELF_ORDER_DEFAULTS = { selfOrderEnabled: false, selfOrderExpiryMin: 15, selfOrderTakeaway: true, selfOrderPayOnline: false };
export const OFFLINE_DEFAULTS = { offlineCashEnabled: true, offlineMaxHours: 72 };

@Injectable()
export class MenuService {
  async settings(tx: Tx, outletId: string): Promise<OutletSettings> {
    const s = await tx.outletSalesSettings.findUnique({ where: { outletId } });
    if (!s)
      return { ...DEFAULT_PRICING_SETTINGS, kitchenTrigger: 'on_paid', stockTrigger: 'on_paid', receiptHeader: null, receiptFooter: null, ...SELF_ORDER_DEFAULTS, ...OFFLINE_DEFAULTS, isDefault: true };
    return {
      taxEnabled: s.taxEnabled,
      taxName: s.taxName,
      taxRateBp: s.taxRateBp,
      taxIncludesService: s.taxIncludesService,
      serviceEnabled: s.serviceEnabled,
      serviceRateBp: s.serviceRateBp,
      serviceOrderTypes: s.serviceOrderTypes as OrderType[],
      kitchenTrigger: s.kitchenTrigger,
      stockTrigger: s.stockTrigger,
      receiptHeader: s.receiptHeader,
      receiptFooter: s.receiptFooter,
      selfOrderEnabled: s.selfOrderEnabled,
      selfOrderExpiryMin: s.selfOrderExpiryMin,
      selfOrderTakeaway: s.selfOrderTakeaway,
      selfOrderPayOnline: s.selfOrderPayOnline,
      offlineCashEnabled: s.offlineCashEnabled,
      offlineMaxHours: s.offlineMaxHours,
      isDefault: false,
    };
  }

  /** Products sellable at the outlet (listed, active), with sold-out flags and effective prices. */
  async products(tx: Tx, outletId: string, onlyIds?: string[]): Promise<MenuProduct[]> {
    const rows = await tx.product.findMany({
      where: { status: 'active', ...(onlyIds ? { id: { in: onlyIds } } : {}) },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      include: {
        outlets: { where: { outletId } },
        groups: {
          orderBy: { sortOrder: 'asc' },
          include: { group: { include: { options: { where: { status: 'active' }, orderBy: { sortOrder: 'asc' } } } } },
        },
      },
    });
    return rows
      .filter((p) => p.outlets[0]?.isListed !== false)
      .map((p) => {
        const po = p.outlets[0];
        return {
          id: p.id,
          name: p.name,
          sku: p.sku,
          description: p.description,
          categoryId: p.categoryId,
          imageKey: p.imageKey,
          price: toNum(po?.priceOverride ?? p.basePrice),
          isAvailable: po?.isAvailable ?? true,
          groups: p.groups
            .filter((g) => g.group.status === 'active')
            .map((g) => ({
              id: g.group.id,
              name: g.group.name,
              minSelect: g.group.minSelect,
              maxSelect: g.group.maxSelect,
              options: g.group.options.map((o) => ({
                id: o.id,
                name: o.name,
                priceDelta: toNum(o.priceDelta),
                isAvailable: o.isAvailable,
                isDefault: o.isDefault,
              })),
            })),
        };
      });
  }

  async forOutlet(tx: Tx, outletId: string) {
    const outlet = await tx.outlet.findUnique({ where: { id: outletId }, select: { id: true, name: true, code: true, status: true, timezone: true } });
    if (!outlet || outlet.status !== 'active') throw notFound('Outlet');
    const [settings, categories, products] = await Promise.all([
      this.settings(tx, outletId),
      tx.category.findMany({ where: { status: 'active' }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }], select: { id: true, name: true } }),
      this.products(tx, outletId),
    ]);
    return { outlet: { id: outlet.id, name: outlet.name, code: outlet.code, timezone: outlet.timezone }, settings, categories, products };
  }
}
