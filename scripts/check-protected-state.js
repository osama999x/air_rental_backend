const fs = require('fs');
const path = require('path');
const { Client } = require('pg');

const env = {};
for (const line of fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8').split(/\r?\n/)) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('#') || !trimmed.includes('=')) continue;
  const index = trimmed.indexOf('=');
  env[trimmed.slice(0, index)] = trimmed.slice(index + 1).replace(/^["']|["']$/g, '');
}

const client = new Client({
  host: env.DB_HOST,
  port: Number(env.DB_PORT || 5432),
  user: env.DB_USERNAME,
  password: env.DB_PASSWORD,
  database: env.DB_DATABASE,
});

client.connect()
  .then(async () => {
    const apt = await client.query(
      `select id, status from tenancies where id = $1`,
      ['30cd8d4d-8376-478b-86d1-f1ecd3e0b43f'],
    );
    const lang = await client.query(
      `select email, "preferredLanguage" from users where email = $1`,
      ['osamakhan99@hotmail.com'],
    );
    const tests = await client.query(
      `select email, "emailVerifiedAt" is not null as verified, "preferredLanguage"
       from users
       where email like 'local.%.s7@example.com'
       order by email`,
    );
    const admin = await client.query(
      `select email, "mfaEnabled", status from admin_accounts where email = $1`,
      ['local.admin.s7@example.com'],
    );
    const cols = await client.query(
      `select column_name from information_schema.columns
       where table_name = 'chat_messages' and column_name in ('clientId', 'messageType')
       order by column_name`,
    );
    console.log(JSON.stringify({
      apt4: apt.rows[0] || null,
      existingLanguage: lang.rows[0] || null,
      tests: tests.rows,
      admin: admin.rows[0] || null,
      chatColumns: cols.rows.map((row) => row.column_name),
    }, null, 2));
    return client.end();
  })
  .catch((error) => {
    console.error(error.message);
    client.end().finally(() => process.exit(1));
  });
