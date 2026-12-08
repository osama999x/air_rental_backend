const fs = require('fs');
const path = require('path');
const { Client } = require('pg');

const envPath = path.join(__dirname, '..', '.env');
const sqlPath = path.join(__dirname, '..', '..', 'docs', 'backend', 'sprint-6.sql');
const env = {};
for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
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
  .then(() => client.query(fs.readFileSync(sqlPath, 'utf8')))
  .then(() => {
    console.log(`Sprint 6 database update applied on ${env.DB_HOST}/${env.DB_DATABASE}`);
    return client.end();
  })
  .catch((error) => {
    console.error(error.message);
    client.end().finally(() => process.exit(1));
  });
