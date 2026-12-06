const assert = require('assert');
const { Client } = require('pg');

const POOLER_HOST = 'aws-1-ap-northeast-1.pooler.supabase.com';
const PROJECT_REF = 'qzpdohgtpnzmicljcevj';

async function main() {
  const password = process.env.SUPABASE_DB_PASSWORD;
  if (!password) throw new Error('Missing SUPABASE_DB_PASSWORD');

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
    // 1. Structural & Naming Verification
    const tables = await client.query(`
      SELECT c.relname AS table_name, c.relrowsecurity AS rls_enabled
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r'
      ORDER BY c.relname;
    `);
    console.log(`\n[1] Tables count: ${tables.rows.length}`);
    for (const row of tables.rows) {
      assert(row.table_name.startsWith('tb_'), `Table missing tb_ prefix: ${row.table_name}`);
      assert(row.rls_enabled === true, `RLS NOT enabled on ${row.table_name}`);
    }

    const views = await client.query(`
      SELECT table_name FROM information_schema.views
      WHERE table_schema = 'public' ORDER BY table_name;
    `);
    console.log(`[2] Views count: ${views.rows.length}`);
    for (const row of views.rows) {
      assert(row.table_name.startsWith('vw_'), `View missing vw_ prefix: ${row.table_name}`);
    }

    const funcs = await client.query(`
      SELECT p.proname FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' ORDER BY p.proname;
    `);
    console.log(`[3] Functions count: ${funcs.rows.length}`);
    for (const row of funcs.rows) {
      assert(row.proname.startsWith('pr_'), `Function missing pr_ prefix: ${row.proname}`);
    }

    const trgs = await client.query(`
      SELECT DISTINCT trigger_name FROM information_schema.triggers
      WHERE trigger_schema = 'public' ORDER BY trigger_name;
    `);
    console.log(`[4] Triggers count: ${trgs.rows.length}`);
    for (const row of trgs.rows) {
      assert(row.trigger_name.startsWith('trg_'), `Trigger missing trg_ prefix: ${row.trigger_name}`);
    }

    const buckets = await client.query(`
      SELECT id, public, file_size_limit FROM storage.buckets
      WHERE id IN ('ephemeral-print-jobs', 'shop-assets') ORDER BY id;
    `);
    console.log('[5] Storage buckets:');
    console.table(buckets.rows);
    assert.strictEqual(buckets.rows.length, 2, 'Expected 2 storage buckets');

    const rt = await client.query(`
      SELECT tablename FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime' AND schemaname = 'public' ORDER BY tablename;
    `);
    console.log('[6] Realtime tables:', rt.rows.map(r => r.tablename).join(', '));
    assert(rt.rows.some(r => r.tablename === 'tb_print_jobs'));
    assert(rt.rows.some(r => r.tablename === 'tb_shop_printers'));

    // 2. End-to-End Transactional Functional Verification (rolled back at end)
    console.log('\n[7] Running transactional end-to-end smoke test (will ROLLBACK cleanly)...');
    await client.query('BEGIN');

    // Create dummy auth users inside transaction
    const adminAuthRes = await client.query(`
      INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
      VALUES (gen_random_uuid(), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'smoke_admin@softscani.test', 'x', NOW(), NOW(), NOW())
      RETURNING id;
    `);
    const adminAuthId = adminAuthRes.rows[0].id;

    const ownerAuthRes = await client.query(`
      INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
      VALUES (gen_random_uuid(), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'smoke_owner@softscani.test', 'x', NOW(), NOW(), NOW())
      RETURNING id;
    `);
    const ownerAuthId = ownerAuthRes.rows[0].id;

    await client.query(`
      INSERT INTO public.tb_platform_admins (auth_user_id, full_name, email)
      VALUES ($1, 'Smoke Super Admin', 'smoke_admin@softscani.test');
    `, [adminAuthId]);

    const basicPlanRes = await client.query(`SELECT id FROM public.tb_platform_plans WHERE plan_code = 'BASIC_SINGLE';`);
    const multiPlanRes = await client.query(`SELECT id FROM public.tb_platform_plans WHERE plan_code = 'MULTI_BRANCH';`);
    const basicPlanId = basicPlanRes.rows[0].id;
    const multiPlanId = multiPlanRes.rows[0].id;

    // Insert vendor -> triggers auto-seed COA, Account Mapping, and Roles
    const vendorRes = await client.query(`
      INSERT INTO public.tb_vendors (vendor_code, business_name, owner_name, owner_auth_user_id, email, current_plan_id)
      VALUES ('VND-SMOKE-01', 'Alpha Copy Center', 'Usman', $1, 'smoke_owner@softscani.test', $2)
      RETURNING id;
    `, [ownerAuthId, basicPlanId]);
    const vendorId = vendorRes.rows[0].id;

    const coaCount = await client.query(`SELECT COUNT(*)::INT AS cnt FROM public.tb_vendor_coa WHERE vendor_id = $1;`, [vendorId]);
    assert.strictEqual(coaCount.rows[0].cnt, 8, 'Expected 8 auto-seeded COA accounts');
    const roleCount = await client.query(`SELECT COUNT(*)::INT AS cnt FROM public.tb_vendor_roles WHERE vendor_id = $1;`, [vendorId]);
    assert.strictEqual(roleCount.rows[0].cnt, 4, 'Expected 4 auto-seeded roles');

    // Create subscription as Super-Admin
    await client.query(`SELECT set_config('request.jwt.claims', json_build_object('sub', $1::text, 'role', 'authenticated')::text, true);`, [adminAuthId]);

    const subRes = await client.query(`
      INSERT INTO public.tb_vendor_subscriptions (
        vendor_id, plan_id, billing_cycle_label, agreed_amount, discount_amount, start_date, end_date, status
      ) VALUES ($1, $2, 'Dec 2026', 2500.00, 0.00, '2026-12-01', '2026-12-31', 'ACTIVE')
      RETURNING id;
    `, [vendorId, basicPlanId]);
    const subId = subRes.rows[0].id;

    // Partial & multi-payments on subscription
    const p1 = (await client.query(`SELECT public.pr_record_platform_subscription_payment($1, 1000.00, 'JAZZCASH', 'JC-111', 'Part 1') AS id;`, [subId])).rows[0].id;
    const p2 = (await client.query(`SELECT public.pr_record_platform_subscription_payment($1, 700.00, 'CASH', 'CASH-222', 'Part 2') AS id;`, [subId])).rows[0].id;

    let subCheck = (await client.query(`SELECT paid_amount, balance_amount, start_date::TEXT, end_date::TEXT FROM public.tb_vendor_subscriptions WHERE id = $1;`, [subId])).rows[0];
    assert.strictEqual(Number(subCheck.paid_amount), 1700);
    assert.strictEqual(Number(subCheck.balance_amount), 800);
    assert.strictEqual(subCheck.start_date, '2026-12-01');
    assert.strictEqual(subCheck.end_date, '2026-12-31');

    // Reverse p2 and verify balance recalculation
    await client.query(`SELECT public.pr_reverse_platform_payment($1, 'Wrong receipt entry');`, [p2]);
    subCheck = (await client.query(`SELECT paid_amount, balance_amount FROM public.tb_vendor_subscriptions WHERE id = $1;`, [subId])).rows[0];
    assert.strictEqual(Number(subCheck.paid_amount), 1000);
    assert.strictEqual(Number(subCheck.balance_amount), 1500);

    // Create Shop 1 + verify Shop 2 blocked on BASIC_SINGLE, then allowed on MULTI_BRANCH
    const rawSecret = 'agent_secret_test_12345';
    const shop1 = (await client.query(`
      INSERT INTO public.tb_shops (vendor_id, shop_code, shop_name, qr_slug, agent_secret_hash, agent_key_prefix)
      VALUES ($1, 'SHOP-SMK-1', 'Alpha Main', 'alpha-main', public.pr_hash_agent_secret($2), 'agent_se')
      RETURNING id;
    `, [vendorId, rawSecret])).rows[0].id;

    let multiBlocked = false;
    try {
      await client.query('SAVEPOINT sp_shop_limit');
      await client.query(`
        INSERT INTO public.tb_shops (vendor_id, shop_code, shop_name, qr_slug, agent_secret_hash, agent_key_prefix)
        VALUES ($1, 'SHOP-SMK-2', 'Alpha Branch 2', 'alpha-b2', public.pr_hash_agent_secret($2), 'agent_se');
      `, [vendorId, rawSecret]);
    } catch (e) {
      multiBlocked = true;
      await client.query('ROLLBACK TO SAVEPOINT sp_shop_limit');
    }
    assert(multiBlocked, 'Expected 2nd shop to be blocked on 1-shop plan');

    await client.query(`UPDATE public.tb_vendors SET current_plan_id = $1 WHERE id = $2;`, [multiPlanId, vendorId]);
    await client.query(`
      INSERT INTO public.tb_shops (vendor_id, shop_code, shop_name, qr_slug, agent_secret_hash, agent_key_prefix)
      VALUES ($1, 'SHOP-SMK-2', 'Alpha Branch 2', 'alpha-b2', public.pr_hash_agent_secret($2), 'agent_se');
    `, [vendorId, rawSecret]);

    // Check public kiosk function
    const kiosk = (await client.query(`SELECT * FROM public.pr_get_public_kiosk_shop('SHOP-SMK-1');`)).rows[0];
    assert.strictEqual(kiosk.is_service_allowed, true);

    // Submit 2 customer jobs: one named "Ali", one unnamed -> "Guest - 002"
    const filesJson = JSON.stringify([{
      original_filename: 'notes.pdf',
      source_format: 'PDF',
      stored_format: 'PDF',
      mime_type: 'application/pdf',
      file_size_bytes: 204800,
      page_count: 10,
      dpi_quality: 300,
      layout_spec: { paper: 'A4', orientation: 'PORTRAIT' },
      storage_path: `${shop1}/job1/notes.pdf`
    }]);

    const j1 = (await client.query(`SELECT * FROM public.pr_submit_print_job($1, 'Ali', 10, 0, 1, false, false, 'A4', 'PORTRAIT', 'BW_SCAN_CONTRAST', $2::jsonb);`, [shop1, filesJson])).rows[0];
    assert.strictEqual(j1.customer_display_label, 'Ali - 001');
    assert.strictEqual(Number(j1.gross_amount), 50);

    const j2 = (await client.query(`SELECT * FROM public.pr_submit_print_job($1, NULL, 2, 2, 1, true, false, 'A4', 'AUTO', 'HIGH_PRINT', $2::jsonb);`, [shop1, filesJson])).rows[0];
    assert.strictEqual(j2.customer_display_label, 'Guest - 002');
    assert.strictEqual(Number(j2.gross_amount), 40);

    // Switch JWT context to Vendor Owner, pick Bank/Wallet account + Rs. 10 discount
    await client.query(`SELECT set_config('request.jwt.claims', json_build_object('sub', $1::text, 'role', 'authenticated')::text, true);`, [ownerAuthId]);
    const bankAccId = (await client.query(`SELECT id FROM public.tb_vendor_coa WHERE vendor_id = $1 AND account_code = '1002';`, [vendorId])).rows[0].id;
    const expAccId = (await client.query(`SELECT id FROM public.tb_vendor_coa WHERE vendor_id = $1 AND account_code = '5010';`, [vendorId])).rows[0].id;

    const v1 = (await client.query(`SELECT public.pr_approve_cash_print_job($1, $2, 10.00, 'Regular student discount', 'JAZZCASH') AS vid;`, [j1.job_id, bankAccId])).rows[0].vid;

    // Verify Double-Entry GL Balance for voucher v1
    const glCheck = (await client.query(`SELECT SUM(debit) AS dr, SUM(credit) AS cr FROM public.tb_vendor_gl_entries WHERE voucher_id = $1;`, [v1])).rows[0];
    assert.strictEqual(Number(glCheck.dr), 50);
    assert.strictEqual(Number(glCheck.cr), 50);

    // Reverse mistaken collection & reopen job, then re-approve cleanly
    await client.query(`SELECT public.pr_reverse_vendor_voucher($1, 'Selected wrong account', true);`, [v1]);
    await client.query(`SELECT public.pr_approve_cash_print_job($1, NULL, 5.00, 'Corrected discount', 'CASH');`, [j1.job_id]);

    // Also test manual Payment Voucher (buying paper)
    await client.query(`SELECT public.pr_create_vendor_voucher($1, 'PAYMENT', NULL, $2, 1200.00, 0.00, 'CASH', 'Paper Supplier', 'Bought 2 A4 reams');`, [shop1, expAccId]);

    // Test future-ready Online Gateway payment webhook on Job 2 (auto-approves without vendor action!)
    await client.query(`SELECT public.pr_confirm_online_print_payment($1, 'EASYPAISA', 'EP-998877', 40.00, 1.00, '{"ok":true}'::jsonb);`, [j2.job_id]);

    // Test Windows Agent Heartbeat, Printer Discovery, Fetch, Atomic Claim & Complete
    const printersJson = JSON.stringify([
      { os_printer_name: 'HP_Laser_BW_1', display_name: 'Fast B&W Main', is_color: false, supported_paper_sizes: ['A4','Letter'], supports_duplex: true, spooler_status: 'READY', work_offline: false, jobs_in_queue: 0 },
      { os_printer_name: 'Epson_Color_L805', display_name: 'Color Printer', is_color: true, supported_paper_sizes: ['A4','Photo'], supports_duplex: false, spooler_status: 'READY', work_offline: false, jobs_in_queue: 0 }
    ]);
    const hb = (await client.query(`SELECT public.pr_agent_sync_and_heartbeat($1, $2, '1.0.0', 'COUNTER-PC', $3::jsonb) AS res;`, [shop1, rawSecret, printersJson])).rows[0].res;
    assert.strictEqual(hb.subscription_allowed, true);
    assert.strictEqual(hb.printers.length, 2);

    const approvedJobs = (await client.query(`SELECT * FROM public.pr_agent_fetch_approved_jobs($1, $2);`, [shop1, rawSecret])).rows;
    assert.strictEqual(approvedJobs.length, 2);
    assert.strictEqual(approvedJobs[0].customer_display_label, 'Ali - 001');

    const claimed1 = (await client.query(`SELECT public.pr_claim_print_job_for_agent($1, $2, $3, 'HP_Laser_BW_1') AS ok;`, [shop1, rawSecret, j1.job_id])).rows[0].ok;
    const claimedDup = (await client.query(`SELECT public.pr_claim_print_job_for_agent($1, $2, $3, 'HP_Laser_BW_1') AS ok;`, [shop1, rawSecret, j1.job_id])).rows[0].ok;
    assert.strictEqual(claimed1, true);
    assert.strictEqual(claimedDup, false, 'Duplicate atomic claim must return false');

    const purgedRows = (await client.query(`SELECT * FROM public.pr_complete_print_job_from_agent($1, $2, $3, 'HP_Laser_BW_1');`, [shop1, rawSecret, j1.job_id])).rows;
    assert.strictEqual(purgedRows.length, 1);

    // Query ALL 10 vw_* views to guarantee runtime correctness
    const viewNames = views.rows.map(v => v.table_name);
    for (const vn of viewNames) {
      await client.query(`SELECT * FROM public.${vn} LIMIT 5;`);
    }

    // Verify GL global balance (Total Debits == Total Credits across entire vendor GL)
    const totalGl = (await client.query(`SELECT SUM(debit) AS dr, SUM(credit) AS cr FROM public.tb_vendor_gl_entries WHERE vendor_id = $1;`, [vendorId])).rows[0];
    assert.strictEqual(totalGl.dr, totalGl.cr, `Vendor GL unbalanced! Dr=${totalGl.dr} Cr=${totalGl.cr}`);

    const totalPlatGl = (await client.query(`SELECT SUM(debit) AS dr, SUM(credit) AS cr FROM public.tb_platform_gl_entries WHERE vendor_id = $1;`, [vendorId])).rows[0];
    assert.strictEqual(totalPlatGl.dr, totalPlatGl.cr, `Platform GL unbalanced! Dr=${totalPlatGl.dr} Cr=${totalPlatGl.cr}`);

    await client.query('ROLLBACK');
    console.log('✔ ALL structural, RLS, storage, realtime, double-entry GL, reversal, partial payment, multi-shop, and agent checks PASSED (smoke test rolled back cleanly)!');
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error('VERIFICATION FAILED:', err);
  process.exit(1);
});
