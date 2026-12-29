import { Logger } from '@nestjs/common';
import { config as loadEnv } from 'dotenv';
import { Client } from 'pg';

const logger = new Logger('PhoneUniqueness');

export async function preparePhoneUniqueness() {
  loadEnv();
  if (process.env.NODE_ENV) {
    loadEnv({ path: `.env.${process.env.NODE_ENV}` });
  }

  const client = new Client({
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 5432),
    user: process.env.DB_USERNAME || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_DATABASE || 'air_rental',
  });

  try {
    await client.connect();
  } catch (error) {
    logger.warn(`Skipped phone cleanup because the database is not reachable: ${(error as Error).message}`);
    return;
  }

  try {
    const table = await client.query(`SELECT to_regclass('public.users') AS name`);
    if (!table.rows[0]?.name) return;

    await client.query(`
      UPDATE users
      SET phone = NULL,
          "phoneVerifiedAt" = NULL
      WHERE phone IS NOT NULL
        AND btrim(phone) = ''
    `);

    await client.query(`
      UPDATE users
      SET phone = regexp_replace(phone, '[\\s()-]', '', 'g')
      WHERE phone IS NOT NULL
        AND phone <> regexp_replace(phone, '[\\s()-]', '', 'g')
    `);

    const cleared = await client.query(`
      WITH ranked AS (
        SELECT
          id,
          row_number() OVER (
            PARTITION BY phone
            ORDER BY
              ("phoneVerifiedAt" IS NOT NULL) DESC,
              ("emailVerifiedAt" IS NOT NULL) DESC,
              "createdAt" ASC
          ) AS keep_rank
        FROM users
        WHERE phone IS NOT NULL
      )
      UPDATE users
      SET phone = NULL,
          "phoneVerifiedAt" = NULL
      WHERE id IN (SELECT id FROM ranked WHERE keep_rank > 1)
    `);

    if (cleared.rowCount) {
      logger.warn(
        `Cleared ${cleared.rowCount} duplicate phone number(s) so the unique phone index can be created. The kept account is the verified or oldest one.`,
      );
    }
  } finally {
    await client.end();
  }
}
