const fs = require('fs');
const path = require('path');
const { Client } = require('pg');

const POOLER_HOST = 'aws-1-ap-northeast-1.pooler.supabase.com';
const PROJECT_REF = 'qzpdohgtpnzmicljcevj';

async function main() {
  const password = process.env.SUPABASE_DB_PASSWORD;
  if (!password) {
    console.error('Missing SUPABASE_DB_PASSWORD');
    process.exit(1);
  }

  const client = new Client({
    host: POOLER_HOST,
    port: 5432,
    database: 'postgres',
    user: `postgres.${PROJECT_REF}`,
    password,
    ssl: { rejectUnauthorized: false }
  });

  await client.connect();

  try {
    const args = process.argv.slice(2);
    if (args[0] === '--query') {
      const res = await client.query(args[1]);
      if (res.rows && res.rows.length) {
        console.table(res.rows);
      } else {
        console.log('Query OK, rows:', res.rowCount);
      }
      return;
    }

    for (const fileArg of args) {
      const fullPath = path.resolve(fileArg);
      console.log(`\n==> Executing ${path.basename(fullPath)} ...`);
      const sql = fs.readFileSync(fullPath, 'utf8');
      await client.query(sql);
      console.log(`✔ Completed ${path.basename(fullPath)}`);
    }
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error('SQL ERROR:', err.message);
  if (err.detail) console.error('DETAIL:', err.detail);
  if (err.hint) console.error('HINT:', err.hint);
  if (err.where) console.error('WHERE:', err.where);
  if (err.position) console.error('POSITION:', err.position);
  process.exit(1);
});
