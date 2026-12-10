import { Controller, Delete, Get, HttpCode, Logger, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  accountSchema,
  accountUpdateSchema,
  billPaymentSchema,
  cashTransferSchema,
  closePeriodSchema,
  expenseSchema,
  manualJournalSchema,
  poReceiveSchema,
  purchaseOrderSchema,
  purchaseReturnSchema,
  reasonSchema,
  reportRangeSchema,
  reverseJournalSchema,
  supplierItemSchema,
  supplierSchema,
  supplierUpdateSchema,
} from '@tenant-os/contracts';
import type { Tx } from '@tenant-os/db';
import type { Request } from 'express';
import { z } from 'zod';
import { clientIp, RequirePermissions, TenantAuthParam, TenantRequired, type TenantAuth } from '../../common/auth-context';
import { forbidden } from '../../common/errors';
import { ApiZodBody, ZBody, ZQuery } from '../../common/zod';
import { DbService } from '../../infra/db.service';
import { FinanceService } from './finance.service';
import { FinancePoster } from './journal.service';
import { PayablesService } from './payables.service';
import { PurchasingService } from './purchasing.service';
import { ReportsService } from './reports.service';

const ctx = (a: TenantAuth) => ({ tenantId: a.tenant.id, userId: a.user.id });
const uuid = z.string().uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const anyOf = (a: TenantAuth, ...perms: string[]) => {
  if (!perms.some((p) => a.tenant.permissions.includes(p))) throw forbidden();
};
const listQuery = z.object({ status: z.string().max(30).optional(), q: z.string().max(60).optional() }).strict();
const poQuery = z.object({ status: z.string().max(30).optional(), supplierId: uuid.optional(), locationId: uuid.optional() }).strict();
const billQuery = z.object({ status: z.string().max(30).optional(), supplierId: uuid.optional() }).strict();
const asOfQuery = z.object({ asOf: date }).strict();
const ledgerQuery = z.object({ from: date, to: date, outletId: uuid.optional() }).strict();
const journalQuery = z
  .object({
    from: date.optional(),
    to: date.optional(),
    sourceType: z.string().max(30).optional(),
    accountId: uuid.optional(),
    q: z.string().max(60).optional(),
    page: z.coerce.number().int().min(1).max(10_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();
const expenseQuery = z.object({ from: date.optional(), to: date.optional(), outletId: uuid.optional(), accountId: uuid.optional() }).strict();

@ApiTags('purchasing')
@Controller('purchasing')
export class PurchasingController {
  constructor(
    private readonly db: DbService,
    private readonly purchasing: PurchasingService,
    private readonly payables: PayablesService,
  ) {}

  // ---------------------------------------------------------------- suppliers
  @Get('suppliers')
  @TenantRequired()
  suppliers(@TenantAuthParam() auth: TenantAuth, @ZQuery(listQuery) q: z.infer<typeof listQuery>) {
    anyOf(auth, 'purchasing.read', 'inventory.receive', 'finance.expense', 'finance.read');
    return this.db.tenant(ctx(auth), (tx) => this.purchasing.suppliers(tx, auth.tenant.id, q));
  }

  @Post('suppliers')
  @TenantRequired()
  @RequirePermissions('purchasing.manage')
  @ApiZodBody(supplierSchema)
  createSupplier(@TenantAuthParam() auth: TenantAuth, @ZBody(supplierSchema) body: z.infer<typeof supplierSchema>, @Req() req: Request) {
    return this.db.tenant(ctx(auth), (tx) => this.purchasing.createSupplier(tx, auth, body, clientIp(req)));
  }

  @Get('suppliers/:id')
  @TenantRequired()
  @RequirePermissions('purchasing.read')
  supplier(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tenant(ctx(auth), (tx) => this.purchasing.supplier(tx, id));
  }

  @Patch('suppliers/:id')
  @TenantRequired()
  @RequirePermissions('purchasing.manage')
  @ApiZodBody(supplierUpdateSchema)
  updateSupplier(
    @TenantAuthParam() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @ZBody(supplierUpdateSchema) body: z.infer<typeof supplierUpdateSchema>,
    @Req() req: Request,
  ) {
    return this.db.tenant(ctx(auth), (tx) => this.purchasing.updateSupplier(tx, auth, id, body, clientIp(req)));
  }

  @Put('suppliers/:id/items')
  @TenantRequired()
  @RequirePermissions('purchasing.manage')
  @ApiZodBody(supplierItemSchema)
  setItem(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string, @ZBody(supplierItemSchema) body: z.infer<typeof supplierItemSchema>) {
    return this.db.tenant(ctx(auth), (tx) => this.purchasing.setSupplierItem(tx, auth, id, body));
  }

  @Delete('suppliers/:id/items/:itemId')
  @TenantRequired()
  @RequirePermissions('purchasing.manage')
  removeItem(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string, @Param('itemId', ParseUUIDPipe) itemId: string) {
    return this.db.tenant(ctx(auth), (tx) => this.purchasing.removeSupplierItem(tx, id, itemId));
  }

  // ---------------------------------------------------------------- purchase orders
  @Get('orders')
  @TenantRequired()
  orders(@TenantAuthParam() auth: TenantAuth, @ZQuery(poQuery) q: z.infer<typeof poQuery>) {
    anyOf(auth, 'purchasing.read', 'inventory.receive');
    return this.db.tenant(ctx(auth), (tx) => this.purchasing.orders(tx, auth, q));
  }

  @Get('orders/:id')
  @TenantRequired()
  order(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string) {
    anyOf(auth, 'purchasing.read', 'inventory.receive');
    return this.db.tenant(ctx(auth), (tx) => this.purchasing.order(tx, auth, id));
  }

  @Post('orders')
  @TenantRequired()
  @RequirePermissions('purchasing.manage')
  @ApiZodBody(purchaseOrderSchema)
  createOrder(@TenantAuthParam() auth: TenantAuth, @ZBody(purchaseOrderSchema) body: z.infer<typeof purchaseOrderSchema>, @Req() req: Request) {
    return this.db.tenant(ctx(auth), (tx) => this.purchasing.createOrder(tx, auth, body, clientIp(req)));
  }

  @Put('orders/:id')
  @TenantRequired()
  @RequirePermissions('purchasing.manage')
  @ApiZodBody(purchaseOrderSchema)
  updateOrder(
    @TenantAuthParam() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @ZBody(purchaseOrderSchema) body: z.infer<typeof purchaseOrderSchema>,
    @Req() req: Request,
  ) {
    return this.db.tenant(ctx(auth), (tx) => this.purchasing.updateOrder(tx, auth, id, body, clientIp(req)));
  }

  @Post('orders/:id/submit')
  @HttpCode(200)
  @TenantRequired()
  @RequirePermissions('purchasing.manage')
  submit(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    return this.db.tenant(ctx(auth), (tx) => this.purchasing.submit(tx, auth, id, clientIp(req)));
  }

  @Post('orders/:id/approve')
  @HttpCode(200)
  @TenantRequired()
  @RequirePermissions('purchasing.approve')
  approve(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    return this.db.tenant(ctx(auth), (tx) => this.purchasing.approve(tx, auth, id, clientIp(req)));
  }

  @Post('orders/:id/cancel')
  @HttpCode(200)
  @TenantRequired()
  @RequirePermissions('purchasing.manage')
  @ApiZodBody(reasonSchema)
  cancel(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string, @ZBody(reasonSchema) body: z.infer<typeof reasonSchema>, @Req() req: Request) {
    return this.db.tenant(ctx(auth), (tx) => this.purchasing.cancel(tx, auth, id, body.reason, clientIp(req)));
  }

  @Post('orders/:id/close')
  @HttpCode(200)
  @TenantRequired()
  @RequirePermissions('purchasing.manage')
  @ApiZodBody(reasonSchema)
  close(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string, @ZBody(reasonSchema) body: z.infer<typeof reasonSchema>, @Req() req: Request) {
    return this.db.tenant(ctx(auth), (tx) => this.purchasing.close(tx, auth, id, body.reason, clientIp(req)));
  }

  @Post('orders/:id/receipts')
  @TenantRequired()
  @RequirePermissions('inventory.receive')
  @ApiZodBody(poReceiveSchema)
  receive(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string, @ZBody(poReceiveSchema) body: z.infer<typeof poReceiveSchema>, @Req() req: Request) {
    return this.db.tenant(ctx(auth), (tx) => this.purchasing.receive(tx, auth, id, body, clientIp(req)));
  }

  @Get('suggestions')
  @TenantRequired()
  @RequirePermissions('purchasing.manage', 'inventory.read')
  suggestions(@TenantAuthParam() auth: TenantAuth, @ZQuery(z.object({ locationId: uuid }).strict()) q: { locationId: string }) {
    return this.db.tenant(ctx(auth), (tx) => this.purchasing.suggestions(tx, auth, q.locationId));
  }

  // ---------------------------------------------------------------- bills and payments
  @Get('bills')
  @TenantRequired()
  bills(@TenantAuthParam() auth: TenantAuth, @ZQuery(billQuery) q: z.infer<typeof billQuery>) {
    anyOf(auth, 'purchasing.read', 'finance.read');
    return this.db.tenant(ctx(auth), (tx) => this.payables.list(tx, auth.tenant.id, q));
  }

  @Get('bills/:id')
  @TenantRequired()
  bill(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string) {
    anyOf(auth, 'purchasing.read', 'finance.read');
    return this.db.tenant(ctx(auth), (tx) => this.payables.get(tx, id));
  }

  @Post('bills/:id/payments')
  @TenantRequired()
  @RequirePermissions('finance.manage')
  @ApiZodBody(billPaymentSchema)
  pay(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string, @ZBody(billPaymentSchema) body: z.infer<typeof billPaymentSchema>, @Req() req: Request) {
    return this.db.tenant(ctx(auth), (tx) => this.payables.pay(tx, auth, id, body, clientIp(req)));
  }

  @Get('aging')
  @TenantRequired()
  aging(@TenantAuthParam() auth: TenantAuth) {
    anyOf(auth, 'purchasing.read', 'finance.read');
    return this.db.tenant(ctx(auth), (tx) => this.payables.aging(tx, auth.tenant.id));
  }

  // ---------------------------------------------------------------- returns
  @Get('returns')
  @TenantRequired()
  @RequirePermissions('purchasing.read')
  returns(@TenantAuthParam() auth: TenantAuth) {
    return this.db.tenant(ctx(auth), (tx) => this.purchasing.returns(tx, auth));
  }

  @Post('returns')
  @TenantRequired()
  @RequirePermissions('purchasing.manage')
  @ApiZodBody(purchaseReturnSchema)
  createReturn(@TenantAuthParam() auth: TenantAuth, @ZBody(purchaseReturnSchema) body: z.infer<typeof purchaseReturnSchema>, @Req() req: Request) {
    return this.db.tenant(ctx(auth), (tx) => this.purchasing.createReturn(tx, auth, body, clientIp(req)));
  }
}

@ApiTags('finance')
@Controller('finance')
export class FinanceController {
  private readonly log = new Logger('FinanceController');

  constructor(
    private readonly db: DbService,
    private readonly finance: FinanceService,
    private readonly reports: ReportsService,
    private readonly poster: FinancePoster,
  ) {}

  /** Reports first post whatever is waiting, so today's sales are in them. */
  private async fresh(auth: TenantAuth) {
    try {
      await this.poster.drain(auth.tenant.id);
    } catch (e) {
      this.log.warn(`drain before report failed: ${e instanceof Error ? e.message : e}`);
    }
  }

  private async withStatus<T extends object>(auth: TenantAuth, fn: (tx: Tx) => Promise<T>) {
    await this.fresh(auth);
    return this.db.tenant(ctx(auth), async (tx) => ({ ...(await fn(tx)), posting: await this.poster.status(tx) }));
  }

  // ---------------------------------------------------------------- accounts
  @Get('accounts')
  @TenantRequired()
  async accounts(@TenantAuthParam() auth: TenantAuth, @Query('all') all?: string) {
    anyOf(auth, 'finance.read', 'finance.expense', 'finance.manage');
    if (auth.tenant.permissions.includes('finance.read')) await this.fresh(auth);
    return this.db.tenant(ctx(auth), (tx) => this.finance.accounts(tx, auth, { all: all === '1' }));
  }

  @Get('cash-accounts')
  @TenantRequired()
  cashAccounts(@TenantAuthParam() auth: TenantAuth) {
    anyOf(auth, 'finance.read', 'finance.expense', 'finance.manage', 'inventory.receive', 'purchasing.manage');
    return this.db.tenant(ctx(auth), (tx) => this.finance.cashAccounts(tx, auth));
  }

  @Post('accounts')
  @TenantRequired()
  @RequirePermissions('finance.manage')
  @ApiZodBody(accountSchema)
  createAccount(@TenantAuthParam() auth: TenantAuth, @ZBody(accountSchema) body: z.infer<typeof accountSchema>, @Req() req: Request) {
    return this.db.tenant(ctx(auth), (tx) => this.finance.createAccount(tx, auth, body, clientIp(req)));
  }

  @Patch('accounts/:id')
  @TenantRequired()
  @RequirePermissions('finance.manage')
  @ApiZodBody(accountUpdateSchema)
  updateAccount(
    @TenantAuthParam() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @ZBody(accountUpdateSchema) body: z.infer<typeof accountUpdateSchema>,
    @Req() req: Request,
  ) {
    return this.db.tenant(ctx(auth), (tx) => this.finance.updateAccount(tx, auth, id, body, clientIp(req)));
  }

  // ---------------------------------------------------------------- journals
  @Get('journals')
  @TenantRequired()
  @RequirePermissions('finance.read')
  journals(@TenantAuthParam() auth: TenantAuth, @ZQuery(journalQuery) q: z.infer<typeof journalQuery>) {
    return this.withStatus(auth, (tx) => this.reports.journalList(tx, q));
  }

  @Get('journals/:id')
  @TenantRequired()
  @RequirePermissions('finance.read')
  journal(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.tenant(ctx(auth), (tx) => this.reports.journal(tx, id));
  }

  @Post('journals')
  @TenantRequired()
  @RequirePermissions('finance.manage')
  @ApiZodBody(manualJournalSchema)
  manual(@TenantAuthParam() auth: TenantAuth, @ZBody(manualJournalSchema) body: z.infer<typeof manualJournalSchema>, @Req() req: Request) {
    return this.db.tenant(ctx(auth), (tx) => this.finance.manual(tx, auth, body, clientIp(req)));
  }

  @Post('journals/:id/reverse')
  @TenantRequired()
  @RequirePermissions('finance.manage')
  @ApiZodBody(reverseJournalSchema)
  reverse(
    @TenantAuthParam() auth: TenantAuth,
    @Param('id', ParseUUIDPipe) id: string,
    @ZBody(reverseJournalSchema) body: z.infer<typeof reverseJournalSchema>,
    @Req() req: Request,
  ) {
    return this.db.tenant(ctx(auth), (tx) => this.finance.reverse(tx, auth, id, body, clientIp(req)));
  }

  @Get('ledger/:accountId')
  @TenantRequired()
  @RequirePermissions('finance.read')
  ledger(@TenantAuthParam() auth: TenantAuth, @Param('accountId', ParseUUIDPipe) id: string, @ZQuery(ledgerQuery) q: z.infer<typeof ledgerQuery>) {
    return this.withStatus(auth, (tx) => this.reports.ledger(tx, id, q));
  }

  // ---------------------------------------------------------------- reports
  @Get('reports/profit-loss')
  @TenantRequired()
  @RequirePermissions('finance.read')
  pnl(@TenantAuthParam() auth: TenantAuth, @ZQuery(reportRangeSchema) q: z.infer<typeof reportRangeSchema>) {
    return this.withStatus(auth, (tx) => this.reports.pnl(tx, q));
  }

  @Get('reports/balance-sheet')
  @TenantRequired()
  @RequirePermissions('finance.read')
  balance(@TenantAuthParam() auth: TenantAuth, @ZQuery(asOfQuery) q: z.infer<typeof asOfQuery>) {
    return this.withStatus(auth, (tx) => this.reports.balanceSheet(tx, auth.tenant.id, q.asOf));
  }

  @Get('reports/cash-flow')
  @TenantRequired()
  @RequirePermissions('finance.read')
  cashFlow(@TenantAuthParam() auth: TenantAuth, @ZQuery(reportRangeSchema) q: z.infer<typeof reportRangeSchema>) {
    return this.withStatus(auth, (tx) => this.reports.cashFlow(tx, q));
  }

  @Get('reports/trial-balance')
  @TenantRequired()
  @RequirePermissions('finance.read')
  trial(@TenantAuthParam() auth: TenantAuth, @ZQuery(asOfQuery) q: z.infer<typeof asOfQuery>) {
    return this.withStatus(auth, (tx) => this.reports.trialBalance(tx, q.asOf));
  }

  // ---------------------------------------------------------------- expenses and cash
  @Get('expenses')
  @TenantRequired()
  expenses(@TenantAuthParam() auth: TenantAuth, @ZQuery(expenseQuery) q: z.infer<typeof expenseQuery>) {
    anyOf(auth, 'finance.read', 'finance.expense');
    return this.db.tenant(ctx(auth), (tx) => this.finance.expenses(tx, auth, q));
  }

  @Post('expenses')
  @TenantRequired()
  @RequirePermissions('finance.expense')
  @ApiZodBody(expenseSchema)
  createExpense(@TenantAuthParam() auth: TenantAuth, @ZBody(expenseSchema) body: z.infer<typeof expenseSchema>, @Req() req: Request) {
    return this.db.tenant(ctx(auth), (tx) => this.finance.createExpense(tx, auth, body, clientIp(req)));
  }

  @Post('expenses/:id/void')
  @HttpCode(200)
  @TenantRequired()
  @RequirePermissions('finance.expense')
  @ApiZodBody(reasonSchema)
  voidExpense(@TenantAuthParam() auth: TenantAuth, @Param('id', ParseUUIDPipe) id: string, @ZBody(reasonSchema) body: z.infer<typeof reasonSchema>, @Req() req: Request) {
    return this.db.tenant(ctx(auth), (tx) => this.finance.voidExpense(tx, auth, id, body.reason, clientIp(req)));
  }

  @Post('transfers')
  @TenantRequired()
  @RequirePermissions('finance.manage')
  @ApiZodBody(cashTransferSchema)
  transfer(@TenantAuthParam() auth: TenantAuth, @ZBody(cashTransferSchema) body: z.infer<typeof cashTransferSchema>, @Req() req: Request) {
    return this.db.tenant(ctx(auth), (tx) => this.finance.transfer(tx, auth, body, clientIp(req)));
  }

  // ---------------------------------------------------------------- closing
  @Get('settings')
  @TenantRequired()
  @RequirePermissions('finance.read')
  settings(@TenantAuthParam() auth: TenantAuth) {
    return this.withStatus(auth, (tx) => this.finance.settings(tx, auth));
  }

  @Post('close')
  @HttpCode(200)
  @TenantRequired()
  @RequirePermissions('finance.close')
  @ApiZodBody(closePeriodSchema)
  async close(@TenantAuthParam() auth: TenantAuth, @ZBody(closePeriodSchema) body: z.infer<typeof closePeriodSchema>, @Req() req: Request) {
    await this.fresh(auth);
    return this.db.tenant(ctx(auth), (tx) => this.finance.close(tx, auth, body.through, clientIp(req)));
  }
}
