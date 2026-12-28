const fs = require('fs');
const path = require('path');
const { Client } = require('pg');

const apply = process.argv.includes('--apply');

function env() {
  const parsed = {};
  const envPath = path.join(__dirname, '..', '.env');
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || !trimmed.includes('=')) continue;
    const index = trimmed.indexOf('=');
    parsed[trimmed.slice(0, index)] = trimmed.slice(index + 1).replace(/^["']|["']$/g, '');
  }
  return parsed;
}

function nextCode(index) {
  return `R-${1000 + index}`;
}

(async () => {
  const config = env();
  const db = new Client({
    host: config.DB_HOST,
    port: Number(config.DB_PORT || 5432),
    user: config.DB_USERNAME,
    password: config.DB_PASSWORD,
    database: config.DB_DATABASE,
  });
  await db.connect();

  const columns = await db.query(`
    select column_name
    from information_schema.columns
    where table_name = 'properties' and column_name in ('visibleCode', 'legacyVisibleCode')
  `);
  const hasLegacy = columns.rows.some((row) => row.column_name === 'legacyVisibleCode');
  const properties = await db.query(`
    select id, "visibleCode", ${hasLegacy ? '"legacyVisibleCode"' : 'null as "legacyVisibleCode"'}, "createdAt"
    from properties
    order by "createdAt" asc, id asc
  `);

  const mapping = properties.rows.map((row, index) => ({
    id: row.id,
    from: row.visibleCode,
    to: nextCode(index),
    legacy: row.legacyVisibleCode || (/^R-\d+$/.test(row.visibleCode) ? null : row.visibleCode),
  }));

  console.log(`properties ${mapping.length}`);
  for (const row of mapping) {
    console.log(`${row.from} -> ${row.to}${row.legacy && row.legacy !== row.to ? ` (legacy ${row.legacy})` : ''}`);
  }

  if (!apply) {
    console.log('dry run only; pass --apply to write the new codes');
    await db.end();
    return;
  }

  await db.query('BEGIN');
  try {
    await db.query(`ALTER TABLE properties ADD COLUMN IF NOT EXISTS "legacyVisibleCode" varchar(32)`);
    await db.query(`CREATE SEQUENCE IF NOT EXISTS property_visible_code_seq START WITH 1000 INCREMENT BY 1`);
    await db.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_properties_visibleCode" ON properties ("visibleCode")
    `);

    for (const row of mapping) {
      if (row.legacy) {
        await db.query(
          `UPDATE properties SET "legacyVisibleCode" = $1 WHERE id = $2 AND ("legacyVisibleCode" IS NULL OR "legacyVisibleCode" = '')`,
          [row.legacy, row.id],
        );
      }
    }

    for (const row of mapping) {
      await db.query(`UPDATE properties SET "visibleCode" = $1 WHERE id = $2`, [`~${mapping.indexOf(row)}`, row.id]);
    }
    for (const row of mapping) {
      await db.query(`UPDATE properties SET "visibleCode" = $1 WHERE id = $2`, [row.to, row.id]);
    }

    const last = mapping.length ? 999 + mapping.length : 999;
    await db.query(`SELECT setval('property_visible_code_seq', $1, true)`, [last]);
    await db.query('COMMIT');
    console.log(`migrated ${mapping.length} properties; next code R-${last + 1}`);
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    await db.end();
  }
})().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
