-- ============================================================================
-- SoftScani Database Migration 03: RLS Security, Storage Buckets, Realtime & Cron
-- ============================================================================

-- ============================================================================
-- SECTION 1: ENABLE ROW LEVEL SECURITY ON EVERY tb_* TABLE
-- ============================================================================

ALTER TABLE public.tb_platform_admins               ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tb_platform_plans                ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tb_vendors                       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tb_vendor_subscriptions          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tb_platform_payments             ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tb_platform_gl_entries           ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tb_shops                         ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tb_shop_printers                 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tb_agent_sync_logs               ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tb_system_modules                ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tb_vendor_roles                  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tb_vendor_role_permissions       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tb_vendor_coa                    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tb_vendor_account_settings       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tb_vendor_users                  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tb_vendor_user_shop_access       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tb_vendor_user_permission_overrides ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tb_vendor_vouchers               ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tb_vendor_gl_entries             ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tb_print_job_counters            ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tb_print_jobs                    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tb_print_job_files               ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tb_customer_online_payments      ENABLE ROW LEVEL SECURITY;

-- Views inherit invoker permissions cleanly in PG 15+ using security_invoker
ALTER VIEW public.vw_vendor_queue_fifo                     SET (security_invoker = true);
ALTER VIEW public.vw_vendor_coa_balances                   SET (security_invoker = true);
ALTER VIEW public.vw_vendor_voucher_ledger                 SET (security_invoker = true);
ALTER VIEW public.vw_vendor_daily_financials               SET (security_invoker = true);
ALTER VIEW public.vw_vendor_weekly_financials              SET (security_invoker = true);
ALTER VIEW public.vw_vendor_monthly_financials             SET (security_invoker = true);
ALTER VIEW public.vw_vendor_peak_hours                     SET (security_invoker = true);
ALTER VIEW public.vw_platform_vendor_subscription_status   SET (security_invoker = true);
ALTER VIEW public.vw_platform_receiving_ledger             SET (security_invoker = true);
ALTER VIEW public.vw_agent_shop_sync                       SET (security_invoker = true);

-- ============================================================================
-- SECTION 2: PLATFORM SUPER-ADMIN & VENDOR POLICIES
-- ============================================================================

-- Platform Admins
DROP POLICY IF EXISTS pol_platform_admins_self_or_admin ON public.tb_platform_admins;
CREATE POLICY pol_platform_admins_self_or_admin ON public.tb_platform_admins
    FOR ALL TO authenticated
    USING (public.pr_is_platform_admin() OR auth_user_id = auth.uid())
    WITH CHECK (public.pr_is_platform_admin());

-- Platform Plans (Publicly readable active plans; Super-Admin writes)
DROP POLICY IF EXISTS pol_platform_plans_read ON public.tb_platform_plans;
CREATE POLICY pol_platform_plans_read ON public.tb_platform_plans
    FOR SELECT TO anon, authenticated
    USING (is_active = TRUE OR public.pr_is_platform_admin());

DROP POLICY IF EXISTS pol_platform_plans_admin_write ON public.tb_platform_plans;
CREATE POLICY pol_platform_plans_admin_write ON public.tb_platform_plans
    FOR ALL TO authenticated
    USING (public.pr_is_platform_admin())
    WITH CHECK (public.pr_is_platform_admin());

-- System Modules Catalog (Authenticated read; Admin write)
DROP POLICY IF EXISTS pol_system_modules_read ON public.tb_system_modules;
CREATE POLICY pol_system_modules_read ON public.tb_system_modules
    FOR SELECT TO authenticated
    USING (TRUE);

-- Vendors
DROP POLICY IF EXISTS pol_vendors_select ON public.tb_vendors;
CREATE POLICY pol_vendors_select ON public.tb_vendors
    FOR SELECT TO authenticated
    USING (public.pr_is_platform_admin() OR id = public.pr_current_vendor_id());

DROP POLICY IF EXISTS pol_vendors_admin_write ON public.tb_vendors;
CREATE POLICY pol_vendors_admin_write ON public.tb_vendors
    FOR ALL TO authenticated
    USING (public.pr_is_platform_admin())
    WITH CHECK (public.pr_is_platform_admin());

-- Vendor Subscriptions (Vendor can view own subscription; only Super-Admin writes/updates dates!)
DROP POLICY IF EXISTS pol_vendor_subscriptions_select ON public.tb_vendor_subscriptions;
CREATE POLICY pol_vendor_subscriptions_select ON public.tb_vendor_subscriptions
    FOR SELECT TO authenticated
    USING (public.pr_is_platform_admin() OR vendor_id = public.pr_current_vendor_id());

DROP POLICY IF EXISTS pol_vendor_subscriptions_admin_write ON public.tb_vendor_subscriptions;
CREATE POLICY pol_vendor_subscriptions_admin_write ON public.tb_vendor_subscriptions
    FOR ALL TO authenticated
    USING (public.pr_is_platform_admin())
    WITH CHECK (public.pr_is_platform_admin());

-- Platform Payments & Platform GL (STRICTLY Super-Admin + Vendor read own receipts; Vendor cannot modify!)
DROP POLICY IF EXISTS pol_platform_payments_select ON public.tb_platform_payments;
CREATE POLICY pol_platform_payments_select ON public.tb_platform_payments
    FOR SELECT TO authenticated
    USING (public.pr_is_platform_admin() OR vendor_id = public.pr_current_vendor_id());

DROP POLICY IF EXISTS pol_platform_payments_admin_write ON public.tb_platform_payments;
CREATE POLICY pol_platform_payments_admin_write ON public.tb_platform_payments
    FOR ALL TO authenticated
    USING (public.pr_is_platform_admin())
    WITH CHECK (public.pr_is_platform_admin());

DROP POLICY IF EXISTS pol_platform_gl_admin_only ON public.tb_platform_gl_entries;
CREATE POLICY pol_platform_gl_admin_only ON public.tb_platform_gl_entries
    FOR ALL TO authenticated
    USING (public.pr_is_platform_admin())
    WITH CHECK (public.pr_is_platform_admin());

-- ============================================================================
-- SECTION 3: SHOPS, PRINTERS & VENDOR MULTI-USER RBAC POLICIES
-- ============================================================================

DROP POLICY IF EXISTS pol_shops_select ON public.tb_shops;
CREATE POLICY pol_shops_select ON public.tb_shops
    FOR SELECT TO authenticated
    USING (public.pr_has_shop_access(id));

DROP POLICY IF EXISTS pol_shops_insert ON public.tb_shops;
CREATE POLICY pol_shops_insert ON public.tb_shops
    FOR INSERT TO authenticated
    WITH CHECK (
        public.pr_is_platform_admin()
        OR public.pr_has_vendor_permission(vendor_id, 'SHOP_BRANCH_SETTINGS', 'create')
    );

DROP POLICY IF EXISTS pol_shops_update ON public.tb_shops;
CREATE POLICY pol_shops_update ON public.tb_shops
    FOR UPDATE TO authenticated
    USING (
        public.pr_is_platform_admin()
        OR (
            public.pr_has_shop_access(id)
            AND (
                public.pr_has_vendor_permission(vendor_id, 'SHOP_BRANCH_SETTINGS', 'edit')
                OR public.pr_has_vendor_permission(vendor_id, 'PRICING_SETTINGS', 'edit')
            )
        )
    )
    WITH CHECK (
        public.pr_is_platform_admin()
        OR public.pr_has_vendor_permission(vendor_id, 'SHOP_BRANCH_SETTINGS', 'edit')
        OR public.pr_has_vendor_permission(vendor_id, 'PRICING_SETTINGS', 'edit')
    );

DROP POLICY IF EXISTS pol_shop_printers_select ON public.tb_shop_printers;
CREATE POLICY pol_shop_printers_select ON public.tb_shop_printers
    FOR SELECT TO authenticated
    USING (public.pr_has_shop_access(shop_id));

DROP POLICY IF EXISTS pol_shop_printers_write ON public.tb_shop_printers;
CREATE POLICY pol_shop_printers_write ON public.tb_shop_printers
    FOR ALL TO authenticated
    USING (
        public.pr_has_shop_access(shop_id)
        AND public.pr_has_vendor_permission((SELECT s.vendor_id FROM public.tb_shops s WHERE s.id = shop_id), 'PRINTER_MANAGEMENT', 'edit')
    )
    WITH CHECK (
        public.pr_has_shop_access(shop_id)
        AND public.pr_has_vendor_permission((SELECT s.vendor_id FROM public.tb_shops s WHERE s.id = shop_id), 'PRINTER_MANAGEMENT', 'edit')
    );

DROP POLICY IF EXISTS pol_agent_sync_logs_select ON public.tb_agent_sync_logs;
CREATE POLICY pol_agent_sync_logs_select ON public.tb_agent_sync_logs
    FOR SELECT TO authenticated
    USING (public.pr_has_shop_access(shop_id));

-- Vendor Roles & Permissions
DROP POLICY IF EXISTS pol_vendor_roles_select ON public.tb_vendor_roles;
CREATE POLICY pol_vendor_roles_select ON public.tb_vendor_roles
    FOR SELECT TO authenticated
    USING (public.pr_is_platform_admin() OR vendor_id = public.pr_current_vendor_id());

DROP POLICY IF EXISTS pol_vendor_roles_write ON public.tb_vendor_roles;
CREATE POLICY pol_vendor_roles_write ON public.tb_vendor_roles
    FOR ALL TO authenticated
    USING (public.pr_has_vendor_permission(vendor_id, 'USER_MANAGEMENT', 'edit'))
    WITH CHECK (public.pr_has_vendor_permission(vendor_id, 'USER_MANAGEMENT', 'create'));

DROP POLICY IF EXISTS pol_vendor_role_perms_select ON public.tb_vendor_role_permissions;
CREATE POLICY pol_vendor_role_perms_select ON public.tb_vendor_role_permissions
    FOR SELECT TO authenticated
    USING (
        public.pr_is_platform_admin()
        OR EXISTS (SELECT 1 FROM public.tb_vendor_roles r WHERE r.id = role_id AND r.vendor_id = public.pr_current_vendor_id())
    );

DROP POLICY IF EXISTS pol_vendor_role_perms_write ON public.tb_vendor_role_permissions;
CREATE POLICY pol_vendor_role_perms_write ON public.tb_vendor_role_permissions
    FOR ALL TO authenticated
    USING (
        EXISTS (
            SELECT 1 FROM public.tb_vendor_roles r
            WHERE r.id = role_id AND public.pr_has_vendor_permission(r.vendor_id, 'USER_MANAGEMENT', 'edit')
        )
    )
    WITH CHECK (
        EXISTS (
            SELECT 1 FROM public.tb_vendor_roles r
            WHERE r.id = role_id AND public.pr_has_vendor_permission(r.vendor_id, 'USER_MANAGEMENT', 'edit')
        )
    );

DROP POLICY IF EXISTS pol_vendor_users_select ON public.tb_vendor_users;
CREATE POLICY pol_vendor_users_select ON public.tb_vendor_users
    FOR SELECT TO authenticated
    USING (public.pr_is_platform_admin() OR auth_user_id = auth.uid() OR vendor_id = public.pr_current_vendor_id());

DROP POLICY IF EXISTS pol_vendor_users_write ON public.tb_vendor_users;
CREATE POLICY pol_vendor_users_write ON public.tb_vendor_users
    FOR ALL TO authenticated
    USING (public.pr_has_vendor_permission(vendor_id, 'USER_MANAGEMENT', 'edit'))
    WITH CHECK (public.pr_has_vendor_permission(vendor_id, 'USER_MANAGEMENT', 'create'));

DROP POLICY IF EXISTS pol_vendor_user_shop_access_all ON public.tb_vendor_user_shop_access;
CREATE POLICY pol_vendor_user_shop_access_all ON public.tb_vendor_user_shop_access
    FOR ALL TO authenticated
    USING (
        public.pr_is_platform_admin()
        OR EXISTS (SELECT 1 FROM public.tb_vendor_users vu WHERE vu.id = vendor_user_id AND (vu.auth_user_id = auth.uid() OR public.pr_has_vendor_permission(vu.vendor_id, 'USER_MANAGEMENT', 'edit')))
    )
    WITH CHECK (
        EXISTS (SELECT 1 FROM public.tb_vendor_users vu WHERE vu.id = vendor_user_id AND public.pr_has_vendor_permission(vu.vendor_id, 'USER_MANAGEMENT', 'edit'))
    );

DROP POLICY IF EXISTS pol_vendor_user_overrides_all ON public.tb_vendor_user_permission_overrides;
CREATE POLICY pol_vendor_user_overrides_all ON public.tb_vendor_user_permission_overrides
    FOR ALL TO authenticated
    USING (
        public.pr_is_platform_admin()
        OR EXISTS (SELECT 1 FROM public.tb_vendor_users vu WHERE vu.id = vendor_user_id AND (vu.auth_user_id = auth.uid() OR public.pr_has_vendor_permission(vu.vendor_id, 'USER_MANAGEMENT', 'edit')))
    )
    WITH CHECK (
        EXISTS (SELECT 1 FROM public.tb_vendor_users vu WHERE vu.id = vendor_user_id AND public.pr_has_vendor_permission(vu.vendor_id, 'USER_MANAGEMENT', 'edit'))
    );

-- ============================================================================
-- SECTION 4: VENDOR COA, ACCOUNT MAPPING, VOUCHERS & GL POLICIES
-- ============================================================================

DROP POLICY IF EXISTS pol_vendor_coa_select ON public.tb_vendor_coa;
CREATE POLICY pol_vendor_coa_select ON public.tb_vendor_coa
    FOR SELECT TO authenticated
    USING (public.pr_is_platform_admin() OR vendor_id = public.pr_current_vendor_id());

DROP POLICY IF EXISTS pol_vendor_coa_write ON public.tb_vendor_coa;
CREATE POLICY pol_vendor_coa_write ON public.tb_vendor_coa
    FOR ALL TO authenticated
    USING (public.pr_has_vendor_permission(vendor_id, 'COA_MANAGEMENT', 'edit'))
    WITH CHECK (public.pr_has_vendor_permission(vendor_id, 'COA_MANAGEMENT', 'create'));

DROP POLICY IF EXISTS pol_vendor_account_settings_select ON public.tb_vendor_account_settings;
CREATE POLICY pol_vendor_account_settings_select ON public.tb_vendor_account_settings
    FOR SELECT TO authenticated
    USING (public.pr_is_platform_admin() OR vendor_id = public.pr_current_vendor_id());

DROP POLICY IF EXISTS pol_vendor_account_settings_write ON public.tb_vendor_account_settings;
CREATE POLICY pol_vendor_account_settings_write ON public.tb_vendor_account_settings
    FOR ALL TO authenticated
    USING (public.pr_has_vendor_permission(vendor_id, 'ACCOUNT_MAPPING', 'edit'))
    WITH CHECK (public.pr_has_vendor_permission(vendor_id, 'ACCOUNT_MAPPING', 'edit'));

DROP POLICY IF EXISTS pol_vendor_vouchers_select ON public.tb_vendor_vouchers;
CREATE POLICY pol_vendor_vouchers_select ON public.tb_vendor_vouchers
    FOR SELECT TO authenticated
    USING (
        public.pr_has_shop_access(shop_id)
        AND (
            public.pr_has_vendor_permission(vendor_id, 'VOUCHER_ENTRY', 'view')
            OR public.pr_has_vendor_permission(vendor_id, 'FINANCIAL_REPORTS', 'view')
        )
    );

DROP POLICY IF EXISTS pol_vendor_gl_select ON public.tb_vendor_gl_entries;
CREATE POLICY pol_vendor_gl_select ON public.tb_vendor_gl_entries
    FOR SELECT TO authenticated
    USING (
        public.pr_has_shop_access(shop_id)
        AND (
            public.pr_has_vendor_permission(vendor_id, 'FINANCIAL_REPORTS', 'view')
            OR public.pr_has_vendor_permission(vendor_id, 'COA_MANAGEMENT', 'view')
        )
    );

-- ============================================================================
-- SECTION 5: PRINT JOBS, FILES & ONLINE GATEWAY POLICIES
-- ============================================================================

DROP POLICY IF EXISTS pol_print_jobs_vendor_select ON public.tb_print_jobs;
CREATE POLICY pol_print_jobs_vendor_select ON public.tb_print_jobs
    FOR SELECT TO authenticated
    USING (
        public.pr_has_shop_access(shop_id)
        AND (
            public.pr_has_vendor_permission(vendor_id, 'QUEUE_MONITOR', 'view')
            OR public.pr_has_vendor_permission(vendor_id, 'FINANCIAL_REPORTS', 'view')
        )
    );

DROP POLICY IF EXISTS pol_print_job_files_vendor_select ON public.tb_print_job_files;
CREATE POLICY pol_print_job_files_vendor_select ON public.tb_print_job_files
    FOR SELECT TO authenticated
    USING (
        public.pr_has_shop_access(shop_id)
        AND public.pr_has_vendor_permission((SELECT s.vendor_id FROM public.tb_shops s WHERE s.id = shop_id), 'QUEUE_MONITOR', 'view')
    );

DROP POLICY IF EXISTS pol_customer_online_payments_select ON public.tb_customer_online_payments;
CREATE POLICY pol_customer_online_payments_select ON public.tb_customer_online_payments
    FOR SELECT TO authenticated
    USING (
        public.pr_is_platform_admin()
        OR (
            public.pr_has_shop_access(shop_id)
            AND public.pr_has_vendor_permission(vendor_id, 'FINANCIAL_REPORTS', 'view')
        )
    );

-- ============================================================================
-- SECTION 6: STORAGE BUCKETS & STRICT EPHEMERAL OBJECT POLICIES
-- ============================================================================

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
    'ephemeral-print-jobs',
    'ephemeral-print-jobs',
    FALSE,
    52428800, -- 50 MB max per high-quality document/scan
    ARRAY[
        'application/pdf',
        'image/jpeg',
        'image/png',
        'image/webp',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'application/msword'
    ]
)
ON CONFLICT (id) DO UPDATE SET
    public = EXCLUDED.public,
    file_size_limit = EXCLUDED.file_size_limit,
    allowed_mime_types = EXCLUDED.allowed_mime_types;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
    'shop-assets',
    'shop-assets',
    TRUE,
    5242880, -- 5 MB max for shop logos / QR branding
    ARRAY['image/jpeg','image/png','image/webp','image/svg+xml']
)
ON CONFLICT (id) DO UPDATE SET
    public = EXCLUDED.public,
    file_size_limit = EXCLUDED.file_size_limit,
    allowed_mime_types = EXCLUDED.allowed_mime_types;

-- Customer Kiosk (anon or authenticated) can upload ONLY to folder <shop_id>/<job_uuid>/<file> for an active subscribed shop.
-- Anon CANNOT list or SELECT files from ephemeral-print-jobs!
DROP POLICY IF EXISTS pol_storage_ephemeral_anon_upload ON storage.objects;
CREATE POLICY pol_storage_ephemeral_anon_upload ON storage.objects
    FOR INSERT TO anon, authenticated
    WITH CHECK (
        bucket_id = 'ephemeral-print-jobs'
        AND EXISTS (
            SELECT 1
            FROM public.tb_shops s
            WHERE s.id::TEXT = (storage.foldername(name))[1]
              AND s.is_active = TRUE
              AND public.pr_is_vendor_subscription_active(s.vendor_id)
        )
    );

DROP POLICY IF EXISTS pol_storage_ephemeral_vendor_read ON storage.objects;
CREATE POLICY pol_storage_ephemeral_vendor_read ON storage.objects
    FOR SELECT TO authenticated
    USING (
        bucket_id = 'ephemeral-print-jobs'
        AND (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        AND public.pr_has_shop_access(((storage.foldername(name))[1])::UUID)
    );

DROP POLICY IF EXISTS pol_storage_ephemeral_vendor_delete ON storage.objects;
CREATE POLICY pol_storage_ephemeral_vendor_delete ON storage.objects
    FOR DELETE TO authenticated
    USING (
        bucket_id = 'ephemeral-print-jobs'
        AND (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        AND public.pr_has_shop_access(((storage.foldername(name))[1])::UUID)
    );

DROP POLICY IF EXISTS pol_storage_shop_assets_public_read ON storage.objects;
CREATE POLICY pol_storage_shop_assets_public_read ON storage.objects
    FOR SELECT TO anon, authenticated
    USING (bucket_id = 'shop-assets');

DROP POLICY IF EXISTS pol_storage_shop_assets_vendor_write ON storage.objects;
CREATE POLICY pol_storage_shop_assets_vendor_write ON storage.objects
    FOR ALL TO authenticated
    USING (
        bucket_id = 'shop-assets'
        AND (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        AND public.pr_has_shop_access(((storage.foldername(name))[1])::UUID)
    )
    WITH CHECK (
        bucket_id = 'shop-assets'
        AND (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        AND public.pr_has_shop_access(((storage.foldername(name))[1])::UUID)
    );

-- ============================================================================
-- SECTION 7: GRANT FUNCTION ACCESS FOR PUBLIC KIOSK, VENDOR PORTAL & AGENT
-- ============================================================================

GRANT EXECUTE ON FUNCTION public.pr_get_public_kiosk_shop(TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pr_submit_print_job(UUID, TEXT, INT, INT, INT, BOOLEAN, BOOLEAN, TEXT, TEXT, TEXT, JSONB) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pr_get_customer_job_status(UUID, UUID) TO anon, authenticated;

GRANT EXECUTE ON FUNCTION public.pr_agent_sync_and_heartbeat(UUID, TEXT, TEXT, TEXT, JSONB) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pr_agent_fetch_approved_jobs(UUID, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pr_claim_print_job_for_agent(UUID, TEXT, UUID, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pr_complete_print_job_from_agent(UUID, TEXT, UUID, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pr_fail_print_job_from_agent(UUID, TEXT, UUID, TEXT) TO anon, authenticated;

GRANT EXECUTE ON FUNCTION public.pr_approve_cash_print_job(UUID, UUID, NUMERIC, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.pr_reject_print_job(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.pr_create_vendor_voucher(UUID, TEXT, UUID, UUID, NUMERIC, NUMERIC, TEXT, TEXT, TEXT, DATE) TO authenticated;
GRANT EXECUTE ON FUNCTION public.pr_reverse_vendor_voucher(UUID, TEXT, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.pr_record_platform_subscription_payment(UUID, NUMERIC, TEXT, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.pr_reverse_platform_payment(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.pr_admin_update_subscription_dates(UUID, DATE, DATE, DATE, TEXT, TEXT) TO authenticated;

-- ============================================================================
-- SECTION 8: REALTIME PUBLICATION & SCHEDULED CLEANUP CRON
-- ============================================================================

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'tb_print_jobs'
    ) THEN
        ALTER PUBLICATION supabase_realtime ADD TABLE public.tb_print_jobs;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'tb_shop_printers'
    ) THEN
        ALTER PUBLICATION supabase_realtime ADD TABLE public.tb_shop_printers;
    END IF;
END $$;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
        PERFORM cron.schedule(
            'softscani-ephemeral-purge-every-5m',
            '*/5 * * * *',
            'SELECT public.pr_cleanup_stale_print_files();'
        );
    END IF;
EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'Could not schedule pg_cron job automatically (%). Run pr_cleanup_stale_print_files() via Supabase Edge Cron.', SQLERRM;
END $$;
