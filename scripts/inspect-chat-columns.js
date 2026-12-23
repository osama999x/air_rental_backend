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
  for (const table of ['chat_messages', 'chat_participants', 'message_read_receipts', 'chat_attachments']) {
    const cols = await db.query(
      `select column_name from information_schema.columns where table_name = $1 order by ordinal_position`,
      [table],
    );
    console.log(table, cols.rows.map((row) => row.column_name).join(','));
  }
  await db.end();
})().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
