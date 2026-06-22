import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import configuration from './config/configuration';
import { BalancesModule } from './balances/balances.module';
import { TimeOffModule } from './time-off/time-off.module';
import { SyncModule } from './sync/sync.module';
import { HcmModule } from './hcm/hcm.module';
import { HealthController } from './health.controller';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, load: [configuration] }),
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        type: 'better-sqlite3',
        database: config.get<string>('databasePath', './data/time-off.sqlite'),
        autoLoadEntities: true,
        // Schema is auto-synced for this exercise; production would use
        // versioned migrations (see TRD §Operational Concerns).
        synchronize: true,
      }),
    }),
    HcmModule,
    BalancesModule,
    TimeOffModule,
    SyncModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
