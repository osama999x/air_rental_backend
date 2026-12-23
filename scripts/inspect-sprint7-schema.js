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
  const dbname = await db.query('select current_database() as db, current_user as usr');
  const cols = await db.query(`
    select table_schema, table_name, column_name
    from information_schema.columns
    where table_name in ('chat_messages', 'chat_attachments', 'push_devices')
    order by table_schema, table_name, ordinal_position
  `);
  const tables = await db.query(`
    select table_schema, table_name
    from information_schema.tables
    where table_name in ('chat_messages', 'push_devices')
  `);
  let client = null;
  try {
    client = await db.query(`select id, "clientId", "messageType" from chat_messages where "clientId" is not null limit 3`);
  } catch (error) {
    client = { error: error.message };
  }
  console.log(JSON.stringify({ db: dbname.rows[0], tables: tables.rows, cols: cols.rows, client }, null, 2));
  await db.end();
})().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
