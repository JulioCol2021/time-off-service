import { DynamicModule } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { EntityClassOrSchema } from '@nestjs/typeorm/dist/interfaces/entity-class-or-schema.type';

/**
 * Test-only helper: a fresh in-memory SQLite database wired through TypeORM.
 * Each call produces an isolated schema (`dropSchema: true`) so suites cannot
 * leak state into one another.
 */
export function inMemoryTypeOrm(
  entities: EntityClassOrSchema[],
): DynamicModule[] {
  return [
    TypeOrmModule.forRoot({
      type: 'better-sqlite3',
      database: ':memory:',
      entities,
      synchronize: true,
      dropSchema: true,
    }),
    TypeOrmModule.forFeature(entities),
  ];
}
