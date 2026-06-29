import type { Config } from 'drizzle-kit';

/**
 * Schema authoring config for drizzle-kit. The app creates tables at runtime via
 * idempotent DDL in `src/data/db.ts`; this lets `drizzle-kit generate` produce
 * SQL migrations from the same schema when needed.
 */
export default {
  schema: './src/data/schema.ts',
  out: './drizzle',
  dialect: 'sqlite',
  driver: 'expo',
} satisfies Config;
