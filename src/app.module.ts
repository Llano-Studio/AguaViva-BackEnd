import { GeolocationModule } from './geolocation/geolocation.module';
import { Module } from '@nestjs/common';
import { CacheModule } from '@nestjs/cache-manager';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { PersonsModule } from './persons/persons.module';
import { AuthModule } from './auth/auth.module';
import { MailModule } from './mail/mail.module';
import { ZonesModule } from './zones/zones.module';
import { CountriesModule } from './countries/countries.module';
import { ProvincesModule } from './provinces/provinces.module';
import { LocalitiesModule } from './localities/localities.module';
import { VehicleModule } from './vehicule/vehicle.module';
import { VehiculeInventoryModule } from './vehicule-inventory/vehicule-inventory.module';
import { ProductModule } from './product/product.module';
import { ProductCategoryModule } from './product-category/product-category.module';
import { PriceListModule } from './price-list/price-list.module';
import { PriceListItemModule } from './price-list-item/price-list-item.module';
import { OrdersModule } from './orders/orders.module';
import { InventoryModule } from './inventory/inventory.module';
import { RouteSheetModule } from './route-sheet/route-sheet.module';
import { DriverModule } from './driver/driver.module';
import { RouteReconciliationModule } from './route-reconciliation/route-reconciliation.module';
import { DriverCreditModule } from './driver-credit/driver-credit.module';
import { DriverExpensesModule } from './driver-expenses/driver-expenses.module';
import { SubscriptionPlansModule } from './subscription-plans/subscription-plans.module';
import { CustomerSubscriptionModule } from './customer-subscription/customer-subscription.module';
import { CyclePaymentsModule } from './cycle-payments/cycle-payments.module';
import { CommonModule } from './common/common.module';
import { ComodatoModule } from './comodato/comodato.module';
import { AuditModule } from './audit/audit.module';
import { ExportsModule } from './exports/exports.module';
import { ServicesModule } from './common/services/services.module';
import { DatabaseConnectionService } from './common/services/database-connection.service';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { DebugCronService } from './common/services/debug-cron.service';
import environmentConfig from './common/config/environment.config';
import { PrismaModule } from './prisma/prisma.module';
import { PortalModule } from './portal/portal.module';
import { CustomerAccountsModule } from './customer-accounts/customer-accounts.module';

@Module({
  imports: [
    ScheduleModule.forRoot(),
    EventEmitterModule.forRoot(),
    GeolocationModule,
    PrismaModule,
    ServicesModule,
    CommonModule,
    PersonsModule,
    AuthModule,
    MailModule,
    ZonesModule,
    CountriesModule,
    ProvincesModule,
    LocalitiesModule,
    VehicleModule,
    VehiculeInventoryModule,
    ProductModule,
    ProductCategoryModule,
    PriceListModule,
    PriceListItemModule,
    OrdersModule,
    InventoryModule,
    RouteSheetModule,
    DriverModule,
    RouteReconciliationModule,
    DriverCreditModule,
    DriverExpensesModule,
    SubscriptionPlansModule,
    CustomerSubscriptionModule,
    CyclePaymentsModule,
    ComodatoModule,
    AuditModule,
    ExportsModule,
    PortalModule,
    CustomerAccountsModule,
    CacheModule.register({
      isGlobal: true,
      ttl: 60,
    }),
    ConfigModule.forRoot({
      isGlobal: true,
      load: [environmentConfig],
    }),
  ],
  controllers: [AppController],
  providers: [AppService, DatabaseConnectionService, DebugCronService],
})
export class AppModule {}
