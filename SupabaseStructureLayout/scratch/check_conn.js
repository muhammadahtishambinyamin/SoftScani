const { Client } = require('pg');

const PROJECT_REF = 'qzpdohgtpnzmicljcevj';
const PASSWORD = process.env.SUPABASE_DB_PASSWORD;

if (!PASSWORD) {
  console.error('Missing SUPABASE_DB_PASSWORD env var');
  process.exit(1);
}

const REGIONS = [
  'ap-south-1', 'ap-southeast-1', 'ap-southeast-2', 'ap-northeast-1',
  'me-central-1', 'eu-central-1', 'eu-west-1', 'eu-west-2',
  'us-east-1', 'us-east-2', 'us-west-1', 'us-west-2'
];

async function tryConnect(label, config) {
  const client = new Client({
    ...config,
    ssl: { rejectUnauthorized: false },
    connectionTimeoutMillis: 6000
  });
  try {
    await client.connect();
    console.log(`CONNECTED VIA: ${label}`);
    return client;
  } catch (err) {
    console.log(`FAILED (${label}): ${err.code || err.message}`);
    try { await client.end(); } catch (_) {}
    return null;
  }
}

async function main() {
  let client = await tryConnect('direct-db-5432', {
    host: `db.${PROJECT_REF}.supabase.co`,
    port: 5432,
    database: 'postgres',
    user: 'postgres',
    password: PASSWORD
  });

  if (!client) {
    for (const prefix of ['aws-0', 'aws-1']) {
      for (const region of REGIONS) {
        const host = `${prefix}-${region}.pooler.supabase.com`;
        client = await tryConnect(`pooler-${host}:5432`, {
          host,
          port: 5432,
          database: 'postgres',
          user: `postgres.${PROJECT_REF}`,
          password: PASSWORD
        });
        if (client) break;
      }
      if (client) break;
    }
  }

  if (!client) {
    console.error('Could not connect via direct IPv6 or any tested pooler region.');
    process.exit(2);
  }

  try {
    const ver = await client.query('SELECT version();');
    console.log('\n--- VERSION ---\n', ver.rows[0].version);

    const exts = await client.query('SELECT extname, extversion FROM pg_extension ORDER BY extname;');
    console.log('\n--- EXTENSIONS ---');
    console.table(exts.rows);

    const tables = await client.query(`
      SELECT schemaname, tablename
      FROM pg_tables
      WHERE schemaname IN ('public', 'storage')
      ORDER BY schemaname, tablename;
    `);
    console.log('\n--- TABLES (public & storage) ---');
    console.table(tables.rows);

    const objs = await client.query(`
      SELECT n.nspname AS schema, p.proname AS name, 'function' AS kind
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public'
      UNION ALL
      SELECT table_schema, table_name, 'view'
      FROM information_schema.views
      WHERE table_schema = 'public'
      ORDER BY kind, name;
    `);
    console.log('\n--- PUBLIC FUNCTIONS & VIEWS ---');
    console.table(objs.rows);

    const buckets = await client.query('SELECT id, name, public, file_size_limit, allowed_mime_types FROM storage.buckets;');
    console.log('\n--- STORAGE BUCKETS ---');
    console.table(buckets.rows);

    const pub = await client.query(`
      SELECT pubname, schemaname, tablename
      FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime';
    `);
    console.log('\n--- REALTIME PUBLICATION ---');
    console.table(pub.rows);
  } finally {
    await client.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
