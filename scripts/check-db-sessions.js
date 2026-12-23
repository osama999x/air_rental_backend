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
  .then(() => client.query(`
    select pid, usename, application_name, client_addr, state, backend_start
    from pg_stat_activity
    where datname = current_database()
    order by backend_start
  `))
  .then((result) => {
    console.log(JSON.stringify(result.rows, null, 2));
    return client.end();
  })
  .catch((error) => {
    console.error(error.message);
    client.end().finally(() => process.exit(1));
  });
