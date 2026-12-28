const fs = require('fs');
const { Client } = require('pg');

function env() {
  const parsed = {};
  for (const line of fs.readFileSync('.env', 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || !trimmed.includes('=')) continue;
    const index = trimmed.indexOf('=');
    parsed[trimmed.slice(0, index)] = trimmed.slice(index + 1).replace(/^["']|["']$/g, '');
  }
  return parsed;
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
  const codes = await db.query(`
    select "visibleCode", "legacyVisibleCode"
    from properties
    order by "visibleCode"
  `);
  const dupes = await db.query(`
    select "visibleCode", count(*)::int as n
    from properties
    group by "visibleCode"
    having count(*) > 1
  `);
  const seq = await db.query(`select last_value, is_called from property_visible_code_seq`);
  const apt4 = await db.query(`
    select p."visibleCode", p."legacyVisibleCode", t.status
    from properties p
    left join tenancies t on t."propertyId" = p.id
    where p."legacyVisibleCode" = 'APT-4'
  `);
  console.log(JSON.stringify({
    codes: codes.rows,
    duplicates: dupes.rows,
    sequence: seq.rows[0],
    apt4: apt4.rows,
  }, null, 2));
  await db.end();
})().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
