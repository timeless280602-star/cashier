import { Injectable } from '@nestjs/common';
import type { RecipeSaveInput } from '@tenant-os/contracts';
import { Prisma, type Tx } from '@tenant-os/db';
import {
  foodCostBp,
  recipeCost,
  resolveRecipe,
  toMilli,
  type OrderType,
  type RecipeLineDef,
} from '@tenant-os/domain';
import { badRequest, conflict, notFound } from '../../common/errors';
import { StockLedger, num } from './ledger.service';

type Line = RecipeLineDef & { position: number; name: string; unit: string; qty: number };
interface Version {
  id: string;
  version: number;
  effectiveFrom: Date;
  lines: Line[];
}

/** One unit of a product as it leaves stock: copied onto the order line when the order is taken. */
export interface RecipeSnapshotLine {
  itemId: string;
  name: string;
  unit: string;
  qty: number;
}

@Injectable()
export class RecipeService {
  constructor(private readonly ledger: StockLedger) {}

  /** Recipe versions in force at `at` for products and options (one query each, plus their lines). */
  async current(tx: Tx, ids: { productIds?: string[]; optionIds?: string[] }, at = new Date()) {
    const pIds = [...new Set(ids.productIds ?? [])];
    const oIds = [...new Set(ids.optionIds ?? [])];
    const heads = [
      ...(pIds.length
        ? await tx.$queryRaw<{ id: string; owner: string; version: number; effective_from: Date }[]>`
            SELECT DISTINCT ON (product_id) id, product_id AS owner, version, effective_from FROM recipe_versions
            WHERE product_id = ANY(${pIds}::uuid[]) AND effective_from <= ${at} ORDER BY product_id, effective_from DESC, version DESC`
        : []),
      ...(oIds.length
        ? await tx.$queryRaw<{ id: string; owner: string; version: number; effective_from: Date }[]>`
            SELECT DISTINCT ON (option_id) id, option_id AS owner, version, effective_from FROM recipe_versions
            WHERE option_id = ANY(${oIds}::uuid[]) AND effective_from <= ${at} ORDER BY option_id, effective_from DESC, version DESC`
        : []),
    ];
    const lines = await this.lines(
      tx,
      heads.map((h) => h.id),
    );
    const out = new Map<string, Version>();
    for (const h of heads)
      out.set(h.owner, {
        id: h.id,
        version: h.version,
        effectiveFrom: h.effective_from,
        lines: lines.get(h.id) ?? [],
      });
    return out;
  }

  private async lines(tx: Tx, versionIds: string[]) {
    const out = new Map<string, Line[]>();
    if (!versionIds.length) return out;
    const rows = await tx.recipeLine.findMany({
      where: { versionId: { in: versionIds } },
      orderBy: { position: 'asc' },
    });
    const items = await this.ledger.items(
      tx,
      rows.map((r) => r.itemId),
    );
    for (const r of rows) {
      const it = items.get(r.itemId);
      const l: Line = {
        position: r.position,
        itemId: r.itemId,
        name: it?.name ?? '—',
        unit: it?.baseUnit ?? '',
        qty: num(r.qty),
        qtyMilli: toMilli(num(r.qty)),
        conditions: (r.conditions as { optionId: string; selected: boolean }[]) ?? [],
        orderTypes: r.orderTypes as OrderType[],
      };
      out.set(r.versionId, [...(out.get(r.versionId) ?? []), l]);
    }
    return out;
  }

  /** Cost per base unit: the location's moving average, or the item's planning cost before any receipt. */
  async costs(tx: Tx, locationId: string | null, itemIds: string[]): Promise<Map<string, number>> {
    const ids = [...new Set(itemIds)];
    if (!ids.length) return new Map();
    const items = await this.ledger.items(tx, ids);
    const bal = locationId
      ? await tx.stockBalance.findMany({
          where: { locationId, itemId: { in: ids } },
          select: { itemId: true, avgCost: true },
        })
      : [];
    const avg = new Map(bal.map((b) => [b.itemId, num(b.avgCost)]));
    return new Map(
      ids.map((id) => [id, (avg.get(id) ?? 0) > 0 ? avg.get(id)! : (items.get(id)?.standardCost ?? 0)]),
    );
  }

  /**
   * Recipe and estimated cost of goods for each cart line, as the order is taken. Lines without any
   * recipe get null and never touch stock (a menu can be sold before its recipe is written).
   */
  async snapshot(
    tx: Tx,
    tenantId: string,
    outletId: string,
    type: OrderType,
    lines: { productId: string; optionIds: string[]; qty: number }[],
  ) {
    const vers = await this.current(tx, {
      productIds: lines.map((l) => l.productId),
      optionIds: lines.flatMap((l) => l.optionIds),
    });
    if (!vers.size) return lines.map(() => ({ recipe: null, recipeVersionId: null, costEstimate: null }));
    const names = new Map<string, { name: string; unit: string }>();
    for (const v of vers.values())
      for (const l of v.lines) names.set(l.itemId, { name: l.name, unit: l.unit });
    const locationId = await this.ledger.outletLocation(tx, tenantId, outletId);
    const cost = await this.costs(tx, locationId, [...names.keys()]);
    const optionMap = new Map<string, RecipeLineDef[]>();
    for (const l of lines)
      for (const id of l.optionIds) if (vers.has(id)) optionMap.set(id, vers.get(id)!.lines);
    return lines.map((l) => {
      const base = vers.get(l.productId);
      const req = resolveRecipe({
        base: base?.lines ?? [],
        options: optionMap,
        selectedOptionIds: l.optionIds,
        orderType: type,
      });
      if (!req.length) return { recipe: null, recipeVersionId: base?.id ?? null, costEstimate: null };
      const recipe: RecipeSnapshotLine[] = req.map((r) => ({
        itemId: r.itemId,
        name: names.get(r.itemId)!.name,
        unit: names.get(r.itemId)!.unit,
        qty: r.qtyMilli / 1000,
      }));
      return { recipe, recipeVersionId: base?.id ?? null, costEstimate: recipeCost(req, cost) * l.qty };
    });
  }

  // ================================================================ management

  private async product(tx: Tx, id: string) {
    const p = await tx.product.findUnique({
      where: { id },
      include: {
        groups: {
          orderBy: { sortOrder: 'asc' },
          include: {
            group: { include: { options: { where: { status: 'active' }, orderBy: { sortOrder: 'asc' } } } },
          },
        },
      },
    });
    if (!p) throw notFound('Menu');
    return p;
  }

  private priceAt(p: { basePrice: bigint }, override: bigint | null | undefined) {
    return Number(override ?? p.basePrice);
  }

  /** Every active menu with its recipe status and cost of goods at an outlet (dine-in and takeaway). */
  async list(tx: Tx, tenantId: string, outletId: string) {
    const products = await tx.product.findMany({
      where: { status: 'active' },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      include: {
        category: { select: { name: true } },
        outlets: { where: { outletId }, select: { priceOverride: true } },
        groups: {
          orderBy: { sortOrder: 'asc' },
          include: {
            group: { include: { options: { where: { status: 'active' }, orderBy: { sortOrder: 'asc' } } } },
          },
        },
      },
    });
    const now = new Date();
    const vers = await this.current(
      tx,
      {
        productIds: products.map((p) => p.id),
        optionIds: products.flatMap((p) => p.groups.flatMap((g) => g.group.options.map((o) => o.id))),
      },
      now,
    );
    const scheduled = new Set(
      (
        await tx.recipeVersion.findMany({
          where: { productId: { in: products.map((p) => p.id) }, effectiveFrom: { gt: now } },
          select: { productId: true },
        })
      ).map((v) => v.productId!),
    );
    const locationId = await this.ledger.outletLocation(tx, tenantId, outletId);
    const cost = await this.costs(
      tx,
      locationId,
      [...vers.values()].flatMap((v) => v.lines.map((l) => l.itemId)),
    );
    const optionMap = new Map([...vers.entries()].map(([k, v]) => [k, v.lines]));
    return products.map((p) => {
      const v = vers.get(p.id);
      const defaults = defaultSelection(p.groups.map((g) => g.group));
      const price = this.priceAt(p, p.outlets[0]?.priceOverride) + defaults.delta;
      const at = (type: OrderType) =>
        recipeCost(
          resolveRecipe({
            base: v?.lines ?? [],
            options: optionMap,
            selectedOptionIds: defaults.ids,
            orderType: type,
          }),
          cost,
        );
      const dineIn = v ? at('dine_in') : null;
      const takeaway = v ? at('takeaway') : null;
      return {
        id: p.id,
        name: p.name,
        sku: p.sku,
        category: p.category?.name ?? null,
        price,
        recipe: v
          ? { versionId: v.id, version: v.version, effectiveFrom: v.effectiveFrom, lines: v.lines.length }
          : null,
        scheduled: scheduled.has(p.id),
        cost: { dineIn, takeaway },
        foodCostBp: dineIn === null ? null : foodCostBp(Math.max(dineIn, takeaway ?? 0), price),
        defaults: defaults.names,
      };
    });
  }

  /** A product's recipe history, the current lines with their cost, and cost per variant and order type. */
  async detail(tx: Tx, tenantId: string, productId: string, outletId: string) {
    const p = await this.product(tx, productId);
    const override = (
      await tx.productOutlet.findUnique({
        where: { productId_outletId: { productId, outletId } },
        select: { priceOverride: true },
      })
    )?.priceOverride;
    const versions = await tx.recipeVersion.findMany({
      where: { productId },
      orderBy: [{ effectiveFrom: 'desc' }, { version: 'desc' }],
    });
    const lines = await this.lines(
      tx,
      versions.map((v) => v.id),
    );
    const now = new Date();
    const current = versions.find((v) => v.effectiveFrom <= now) ?? null;
    const groups = p.groups.map((g) => g.group);
    const optionIds = groups.flatMap((g) => g.options.map((o) => o.id));
    const optVers = await this.current(tx, { optionIds }, now);
    const locationId = await this.ledger.outletLocation(tx, tenantId, outletId);
    const allItems = [...lines.values(), ...[...optVers.values()].map((v) => v.lines)]
      .flat()
      .map((l) => l.itemId);
    const cost = await this.costs(tx, locationId, allItems);
    const optionMap = new Map([...optVers.entries()].map(([k, v]) => [k, v.lines]));
    const base = this.priceAt(p, override);
    const curLines = current ? (lines.get(current.id) ?? []) : [];
    const users = await this.userNames(
      tx,
      versions.map((v) => v.createdBy),
    );

    // variants: every combination of the single-choice groups (size, hot/iced...), capped for big menus
    const variantGroups = groups.filter((g) => g.maxSelect === 1 && g.options.length > 0);
    let combos: { ids: string[]; names: string[]; delta: number }[] = [{ ids: [], names: [], delta: 0 }];
    for (const g of variantGroups) {
      const opts = g.minSelect >= 1 ? g.options : [null, ...g.options];
      combos = combos.flatMap((c) =>
        opts.map((o) =>
          o
            ? { ids: [...c.ids, o.id], names: [...c.names, o.name], delta: c.delta + Number(o.priceDelta) }
            : c,
        ),
      );
      if (combos.length > 24) break;
    }
    combos = combos.slice(0, 24);
    const variants = current
      ? combos.map((c) => {
          const price = base + c.delta;
          const costs = (['dine_in', 'takeaway'] as const).map((t) =>
            recipeCost(
              resolveRecipe({ base: curLines, options: optionMap, selectedOptionIds: c.ids, orderType: t }),
              cost,
            ),
          );
          return {
            options: c.names,
            price,
            dineIn: costs[0]!,
            takeaway: costs[1]!,
            foodCostBp: foodCostBp(Math.max(costs[0]!, costs[1]!), price),
          };
        })
      : [];

    return {
      product: { id: p.id, name: p.name, sku: p.sku, price: base },
      groups: groups.map((g) => ({
        id: g.id,
        name: g.name,
        minSelect: g.minSelect,
        maxSelect: g.maxSelect,
        options: g.options.map((o) => ({
          id: o.id,
          name: o.name,
          priceDelta: Number(o.priceDelta),
          hasRecipe: optVers.has(o.id),
        })),
      })),
      current: current
        ? { id: current.id, version: current.version, effectiveFrom: current.effectiveFrom }
        : null,
      lines: curLines.map((l) => ({
        ...lineOut(l),
        unitCost: cost.get(l.itemId) ?? 0,
        cost: Math.round((l.qtyMilli / 1000) * (cost.get(l.itemId) ?? 0)),
      })),
      versions: versions.map((v) => ({
        id: v.id,
        version: v.version,
        effectiveFrom: v.effectiveFrom,
        note: v.note,
        createdBy: users.get(v.createdBy) ?? null,
        createdAt: v.createdAt,
        state: v.effectiveFrom > now ? 'scheduled' : v.id === current?.id ? 'current' : 'past',
        lines: (lines.get(v.id) ?? []).map(lineOut),
      })),
      variants,
    };
  }

  /** Recipes of add-on options (extra shot, syrup...), applied to whatever product they are chosen on. */
  async options(tx: Tx, tenantId: string, outletId: string) {
    const groups = await tx.modifierGroup.findMany({
      where: { status: 'active' },
      orderBy: { name: 'asc' },
      include: { options: { where: { status: 'active' }, orderBy: { sortOrder: 'asc' } } },
    });
    const vers = await this.current(tx, { optionIds: groups.flatMap((g) => g.options.map((o) => o.id)) });
    const locationId = await this.ledger.outletLocation(tx, tenantId, outletId);
    const cost = await this.costs(
      tx,
      locationId,
      [...vers.values()].flatMap((v) => v.lines.map((l) => l.itemId)),
    );
    return groups.map((g) => ({
      id: g.id,
      name: g.name,
      options: g.options.map((o) => {
        const v = vers.get(o.id);
        return {
          id: o.id,
          name: o.name,
          priceDelta: Number(o.priceDelta),
          recipe: v
            ? {
                versionId: v.id,
                version: v.version,
                effectiveFrom: v.effectiveFrom,
                lines: v.lines.map(lineOut),
              }
            : null,
          cost: v ? recipeCost(v.lines, cost) : null,
        };
      }),
    }));
  }

  /** Saves a new version (versions are never edited, so orders keep pointing at what they used). */
  async save(
    tx: Tx,
    input: { tenantId: string; userId: string; productId?: string; optionId?: string; body: RecipeSaveInput },
  ) {
    const { body } = input;
    const now = Date.now();
    const effectiveFrom = body.effectiveFrom ? new Date(body.effectiveFrom) : new Date(now);
    if (effectiveFrom.getTime() < now - 5 * 60_000)
      throw badRequest(
        'RECIPE_BACKDATED',
        'Resep tidak bisa berlaku mundur. Pesanan lama tetap memakai resep lamanya.',
      );
    if (effectiveFrom.getTime() > now + 366 * 86_400_000)
      throw badRequest('RECIPE_TOO_FAR', 'Jadwal resep maksimal satu tahun ke depan');

    let allowedOptions = new Set<string>();
    if (input.productId) {
      const p = await this.product(tx, input.productId);
      allowedOptions = new Set(p.groups.flatMap((g) => g.group.options.map((o) => o.id)));
    } else {
      const o = await tx.modifierOption.findUnique({ where: { id: input.optionId! } });
      if (!o || o.status !== 'active') throw notFound('Pilihan');
      if (body.lines.some((l) => l.conditions.length))
        throw badRequest('OPTION_RECIPE_CONDITIONS', 'Resep pilihan tambahan tidak memakai syarat');
    }
    for (const [i, l] of body.lines.entries())
      for (const c of l.conditions)
        if (!allowedOptions.has(c.optionId))
          throw badRequest('UNKNOWN_OPTION', 'Syarat memakai pilihan yang bukan milik menu ini', {
            lineIndex: i,
          });
    const items = await tx.inventoryItem.findMany({
      where: { id: { in: body.lines.map((l) => l.itemId) } },
      select: { id: true, status: true },
    });
    for (const [i, l] of body.lines.entries()) {
      const it = items.find((x) => x.id === l.itemId);
      if (!it) throw badRequest('UNKNOWN_ITEM', 'Bahan tidak ditemukan', { lineIndex: i });
      if (it.status !== 'active')
        throw badRequest('ITEM_ARCHIVED', 'Bahan sudah diarsipkan', { lineIndex: i });
    }

    const owner = input.productId ? { productId: input.productId } : { optionId: input.optionId! };
    const ownerCol = input.productId ? Prisma.sql`product_id` : Prisma.sql`option_id`;
    const ownerId = input.productId ?? input.optionId!;
    // one writer per recipe at a time: version numbers come from max+1
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'recipe:' + ownerId}))`;
    const [{ next }] = await tx.$queryRaw<
      { next: number }[]
    >`SELECT COALESCE(MAX(version), 0)::int + 1 AS next FROM recipe_versions WHERE ${ownerCol} = ${ownerId}::uuid`;
    try {
      return await tx.recipeVersion.create({
        data: {
          tenantId: input.tenantId,
          ...owner,
          version: next!,
          effectiveFrom,
          note: body.note ?? null,
          createdBy: input.userId,
          lines: {
            create: body.lines.map((l, i) => ({
              position: i,
              itemId: l.itemId,
              qty: new Prisma.Decimal(l.qty.toFixed(3)),
              conditions: l.conditions as Prisma.InputJsonValue,
              orderTypes: l.orderTypes,
            })),
          },
        },
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')
        throw conflict('RECIPE_CHANGED', 'Resep baru saja diubah orang lain. Muat ulang.');
      throw e;
    }
  }

  private async userNames(tx: Tx, ids: string[]) {
    const uniq = [...new Set(ids.filter(Boolean))];
    if (!uniq.length) return new Map<string, string>();
    const rows = await tx.$queryRaw<
      { id: string; name: string }[]
    >`SELECT id, name FROM users WHERE id = ANY(${uniq}::uuid[])`;
    return new Map(rows.map((r) => [r.id, r.name]));
  }
}

function lineOut(l: Line) {
  return {
    itemId: l.itemId,
    name: l.name,
    unit: l.unit,
    qty: l.qty,
    conditions: l.conditions ?? [],
    orderTypes: l.orderTypes ?? [],
  };
}

/** What the POS pre-selects: default options, else the first option of a required group. */
function defaultSelection(
  groups: {
    minSelect: number;
    options: { id: string; name: string; isDefault: boolean; priceDelta: bigint }[];
  }[],
) {
  const ids: string[] = [];
  const names: string[] = [];
  let delta = 0;
  for (const g of groups) {
    const picks = g.options.filter((o) => o.isDefault);
    const chosen = picks.length ? picks : g.minSelect >= 1 && g.options[0] ? [g.options[0]] : [];
    for (const o of chosen.slice(0, Math.max(g.minSelect, picks.length))) {
      ids.push(o.id);
      names.push(o.name);
      delta += Number(o.priceDelta);
    }
  }
  return { ids, names, delta };
}
