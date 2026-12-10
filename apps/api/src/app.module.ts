import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { loadConfig } from './config';
import { AuthGuard } from './common/auth.guard';
import { AllExceptionsFilter } from './common/exception.filter';
import { OriginCheckMiddleware } from './common/origin.middleware';
import { InfraModule } from './infra/infra.module';
import { AuditController } from './modules/audit/audit.controller';
import { AuthController } from './modules/auth/auth.controller';
import { AuthService } from './modules/auth/auth.service';
import { SessionService } from './modules/auth/session.service';
import { DevicesController } from './modules/devices/devices.controller';
import { HealthController } from './modules/health/health.controller';
import { MembersController } from './modules/members/members.controller';
import { MembersService } from './modules/members/members.service';
import { PlatformController } from './modules/platform/platform.controller';
import { TenantController } from './modules/tenant/tenant.controller';
import { CatalogController } from './modules/catalog/catalog.controller';
import { MenuService } from './modules/catalog/menu.service';
import { MediaController } from './modules/media/media.controller';
import { ApprovalService } from './modules/sales/approval.service';
import { GatewayController, GatewayService } from './modules/sales/gateway.service';
import { BillsService } from './modules/operations/bills.service';
import { FloorService } from './modules/operations/floor.service';
import { KitchenService } from './modules/operations/kitchen.service';
import { OperationsController } from './modules/operations/operations.controller';
import { DrawerController } from './modules/sales/drawer.controller';
import { DrawerService } from './modules/sales/drawer.service';
import { OfflineSyncController } from './modules/sales/offline.controller';
import { OfflineSyncService } from './modules/sales/offline.service';
import { SalesController } from './modules/sales/sales.controller';
import { SalesService } from './modules/sales/sales.service';
import { WebhooksController } from './modules/sales/webhooks.controller';
import { SelfOrderController, SelfOrderPublicController } from './modules/selforder/selforder.controller';
import { SelfOrderService } from './modules/selforder/selforder.service';
import { CountsService } from './modules/inventory/counts.service';
import { InventoryController, RecipesController } from './modules/inventory/inventory.controller';
import { InventoryService } from './modules/inventory/inventory.service';
import { StockLedger } from './modules/inventory/ledger.service';
import { RecipeService } from './modules/inventory/recipe.service';
import { TransfersService } from './modules/inventory/transfers.service';
import { FinanceController, PurchasingController } from './modules/finance/finance.controller';
import { FinanceService } from './modules/finance/finance.service';
import { FinancePoster, Journals } from './modules/finance/journal.service';
import { PayablesService } from './modules/finance/payables.service';
import { PurchasingService } from './modules/finance/purchasing.service';
import { ReportsService } from './modules/finance/reports.service';
import { CustomersController, PromotionsController, ReviewsController } from './modules/customers/customers.controller';
import { CustomersService } from './modules/customers/customers.service';
import { LoyaltyService } from './modules/customers/loyalty.service';
import { PromotionService } from './modules/customers/promotions.service';
import { ReviewsService } from './modules/customers/reviews.service';
import { InsightController } from './modules/insight/insight.controller';
import { InsightService } from './modules/insight/insight.service';
import { NotificationsController } from './modules/notifications/notifications.controller';
import { NotificationsService } from './modules/notifications/notifications.service';

@Module({
  imports: [InfraModule],
  controllers: [
    HealthController,
    GatewayController,
    OperationsController,
    AuthController,
    TenantController,
    MembersController,
    DevicesController,
    AuditController,
    PlatformController,
    CatalogController,
    SalesController,
    OfflineSyncController,
    DrawerController,
    WebhooksController,
    SelfOrderPublicController,
    SelfOrderController,
    MediaController,
    InventoryController,
    RecipesController,
    PurchasingController,
    FinanceController,
    CustomersController,
    PromotionsController,
    ReviewsController,
    InsightController,
    NotificationsController,
  ],
  providers: [
    NotificationsService,
    AuthService,
    SessionService,
    MembersService,
    MenuService,
    ApprovalService,
    GatewayService,
    KitchenService,
    FloorService,
    BillsService,
    SalesService,
    OfflineSyncService,
    DrawerService,
    SelfOrderService,
    StockLedger,
    RecipeService,
    InventoryService,
    TransfersService,
    CountsService,
    Journals,
    FinancePoster,
    PayablesService,
    PurchasingService,
    FinanceService,
    ReportsService,
    PromotionService,
    LoyaltyService,
    ReviewsService,
    InsightService,
    CustomersService,
    { provide: APP_GUARD, useExisting: AuthGuard },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    const origin = loadConfig().WEB_ORIGIN;
    consumer.apply((req: any, res: any, next: any) => new OriginCheckMiddleware(origin).use(req, res, next)).forRoutes('*');
  }
}
