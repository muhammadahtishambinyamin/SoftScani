-- ============================================================================
-- SoftScani Database Migration 02: Functions (pr_*), Triggers (trg_*) & Views (vw_*)
-- ============================================================================

-- ============================================================================
-- SECTION 1: CORE UTILITY, SECURITY & VALIDATION FUNCTIONS (pr_*)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.pr_trg_set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.updated_at := NOW();
    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.pr_is_platform_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.tb_platform_admins a
        WHERE a.auth_user_id = auth.uid()
          AND a.is_active = TRUE
    );
$$;

CREATE OR REPLACE FUNCTION public.pr_current_vendor_id()
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
    SELECT COALESCE(
        (SELECT vu.vendor_id FROM public.tb_vendor_users vu WHERE vu.auth_user_id = auth.uid() AND vu.is_active = TRUE LIMIT 1),
        (SELECT v.id FROM public.tb_vendors v WHERE v.owner_auth_user_id = auth.uid() AND v.is_active = TRUE LIMIT 1)
    );
$$;

CREATE OR REPLACE FUNCTION public.pr_current_vendor_user_id()
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
    SELECT vu.id
    FROM public.tb_vendor_users vu
    WHERE vu.auth_user_id = auth.uid()
      AND vu.is_active = TRUE
    LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.pr_has_vendor_permission(
    p_vendor_id   UUID,
    p_module_code TEXT,
    p_action      TEXT DEFAULT 'view'
)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
    v_user RECORD;
    v_role_perm RECORD;
    v_override RECORD;
    v_result BOOLEAN := FALSE;
BEGIN
    IF public.pr_is_platform_admin() THEN
        RETURN TRUE;
    END IF;

    SELECT vu.id, vu.vendor_id, vu.role_id, vu.is_owner, vu.is_active
    INTO v_user
    FROM public.tb_vendor_users vu
    WHERE vu.auth_user_id = auth.uid()
      AND vu.vendor_id = p_vendor_id
      AND vu.is_active = TRUE
    LIMIT 1;

    -- Fallback: vendor owner record without explicit tb_vendor_users row
    IF v_user.id IS NULL THEN
        RETURN EXISTS (
            SELECT 1 FROM public.tb_vendors v
            WHERE v.id = p_vendor_id
              AND v.owner_auth_user_id = auth.uid()
              AND v.is_active = TRUE
        );
    END IF;

    IF v_user.is_owner THEN
        RETURN TRUE;
    END IF;

    SELECT * INTO v_role_perm
    FROM public.tb_vendor_role_permissions rp
    WHERE rp.role_id = v_user.role_id
      AND rp.module_code = p_module_code;

    SELECT * INTO v_override
    FROM public.tb_vendor_user_permission_overrides uo
    WHERE uo.vendor_user_id = v_user.id
      AND uo.module_code = p_module_code;

    v_result := CASE LOWER(p_action)
        WHEN 'view'    THEN COALESCE(v_override.can_view,    v_role_perm.can_view,    FALSE)
        WHEN 'create'  THEN COALESCE(v_override.can_create,  v_role_perm.can_create,  FALSE)
        WHEN 'edit'    THEN COALESCE(v_override.can_edit,    v_role_perm.can_edit,    FALSE)
        WHEN 'delete'  THEN COALESCE(v_override.can_delete,  v_role_perm.can_delete,  FALSE)
        WHEN 'approve' THEN COALESCE(v_override.can_approve, v_role_perm.can_approve, FALSE)
        WHEN 'reverse' THEN COALESCE(v_override.can_reverse, v_role_perm.can_reverse, FALSE)
        ELSE FALSE
    END;

    RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.pr_has_shop_access(p_shop_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
    SELECT
        public.pr_is_platform_admin()
        OR EXISTS (
            SELECT 1
            FROM public.tb_shops s
            JOIN public.tb_vendors v ON v.id = s.vendor_id
            LEFT JOIN public.tb_vendor_users vu ON vu.vendor_id = s.vendor_id AND vu.auth_user_id = auth.uid() AND vu.is_active = TRUE
            WHERE s.id = p_shop_id
              AND (
                  v.owner_auth_user_id = auth.uid()
                  OR (
                      vu.id IS NOT NULL
                      AND (
                          vu.is_owner = TRUE
                          OR NOT EXISTS (SELECT 1 FROM public.tb_vendor_user_shop_access usa WHERE usa.vendor_user_id = vu.id)
                          OR EXISTS (SELECT 1 FROM public.tb_vendor_user_shop_access usa WHERE usa.vendor_user_id = vu.id AND usa.shop_id = p_shop_id)
                      )
                  )
              )
        );
$$;

CREATE OR REPLACE FUNCTION public.pr_hash_agent_secret(p_raw_secret TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SET search_path = public, extensions
AS $$
    SELECT encode(extensions.digest(p_raw_secret, 'sha256'), 'hex');
$$;

CREATE OR REPLACE FUNCTION public.pr_verify_agent_secret(p_shop_id UUID, p_raw_secret TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.tb_shops s
        WHERE s.id = p_shop_id
          AND s.is_active = TRUE
          AND s.agent_secret_hash = encode(extensions.digest(p_raw_secret, 'sha256'), 'hex')
    );
$$;

-- Check if a vendor currently has an active/valid subscription window
CREATE OR REPLACE FUNCTION public.pr_is_vendor_subscription_active(p_vendor_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.tb_vendors v
        JOIN public.tb_vendor_subscriptions sub ON sub.vendor_id = v.id
        WHERE v.id = p_vendor_id
          AND v.is_active = TRUE
          AND (
              sub.auto_lock_override = TRUE
              OR (
                  sub.status IN ('ACTIVE','GRACE_PERIOD')
                  AND CURRENT_DATE >= sub.start_date
                  AND CURRENT_DATE <= COALESCE(sub.grace_until, sub.end_date)
              )
          )
    );
$$;

-- ============================================================================
-- SECTION 2: DATA INTEGRITY & AUTOMATION TRIGGER FUNCTIONS
-- ============================================================================

-- Auto-assign normal_balance if omitted or validate COA category consistency
CREATE OR REPLACE FUNCTION public.pr_trg_coa_defaults()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW.normal_balance IS NULL THEN
        NEW.normal_balance := CASE
            WHEN NEW.account_category IN ('CASH','BANK_WALLET','EXPENSE','RECEIVABLE') THEN 'DEBIT'
            ELSE 'CREDIT'
        END;
    END IF;
    RETURN NEW;
END;
$$;

-- Enforce plan-based max_shops limit (default 1 shop per vendor; multi-shop only if plan allows)
CREATE OR REPLACE FUNCTION public.pr_trg_enforce_shop_limit()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_max_shops INT;
    v_existing_count INT;
BEGIN
    SELECT COALESCE(v.custom_max_shops, p.max_shops, 1)
    INTO v_max_shops
    FROM public.tb_vendors v
    LEFT JOIN public.tb_platform_plans p ON p.id = v.current_plan_id
    WHERE v.id = NEW.vendor_id;

    IF v_max_shops IS NULL THEN
        v_max_shops := 1;
    END IF;

    SELECT COUNT(*) INTO v_existing_count
    FROM public.tb_shops s
    WHERE s.vendor_id = NEW.vendor_id
      AND s.id <> NEW.id;

    IF v_existing_count >= v_max_shops THEN
        RAISE EXCEPTION 'Vendor shop limit reached (% shop(s) allowed under current plan). Upgrade plan to add more branches.', v_max_shops;
    END IF;

    RETURN NEW;
END;
$$;

-- Auto-increment settings_version when shop config or printers change so Windows Agent syncs immediately
CREATE OR REPLACE FUNCTION public.pr_trg_bump_shop_settings_version()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_shop_id UUID;
BEGIN
    IF TG_TABLE_NAME = 'tb_shops' THEN
        IF OLD.per_page_bw IS DISTINCT FROM NEW.per_page_bw
           OR OLD.per_page_color IS DISTINCT FROM NEW.per_page_color
           OR OLD.duplex_discount_percent IS DISTINCT FROM NEW.duplex_discount_percent
           OR OLD.legal_surcharge_per_page IS DISTINCT FROM NEW.legal_surcharge_per_page
           OR OLD.photo_paper_per_page IS DISTINCT FROM NEW.photo_paper_per_page
           OR OLD.supported_paper_sizes IS DISTINCT FROM NEW.supported_paper_sizes
           OR OLD.job_id_mode IS DISTINCT FROM NEW.job_id_mode
           OR OLD.is_active IS DISTINCT FROM NEW.is_active THEN
            NEW.settings_version := OLD.settings_version + 1;
        END IF;
        RETURN NEW;
    ELSE
        v_shop_id := COALESCE(NEW.shop_id, OLD.shop_id);
        UPDATE public.tb_shops
        SET settings_version = settings_version + 1
        WHERE id = v_shop_id;
        RETURN COALESCE(NEW, OLD);
    END IF;
END;
$$;

-- Thread-safe daily per-shop token generator (powers Name - Code like "Ali - 001")
CREATE OR REPLACE FUNCTION public.pr_trg_assign_daily_token()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_next_token INT;
BEGIN
    IF NEW.token_date IS NULL THEN
        NEW.token_date := CURRENT_DATE;
    END IF;

    IF NEW.token_number IS NULL OR NEW.token_number <= 0 THEN
        INSERT INTO public.tb_print_job_counters (shop_id, token_date, last_token)
        VALUES (NEW.shop_id, NEW.token_date, 1)
        ON CONFLICT (shop_id, token_date)
        DO UPDATE SET last_token = public.tb_print_job_counters.last_token + 1
        RETURNING last_token INTO v_next_token;

        NEW.token_number := v_next_token;
    END IF;

    RETURN NEW;
END;
$$;

-- Roll up platform payments ONLY into paid_amount (and post Platform GL). NEVER modifies start_date or end_date!
CREATE OR REPLACE FUNCTION public.pr_trg_platform_payment_rollup()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_total_paid NUMERIC(12,2);
    v_sub_id UUID;
BEGIN
    v_sub_id := NEW.subscription_id;

    SELECT COALESCE(SUM(p.amount), 0.00)
    INTO v_total_paid
    FROM public.tb_platform_payments p
    WHERE p.subscription_id = v_sub_id;

    UPDATE public.tb_vendor_subscriptions
    SET paid_amount = v_total_paid,
        updated_at = NOW()
    WHERE id = v_sub_id;

    -- Post isolated Platform GL entry (Cash/Bank Dr vs Vendor Subscription Receivable Cr, or opposite on reversal)
    IF NEW.amount > 0 THEN
        INSERT INTO public.tb_platform_gl_entries (
            vendor_id, subscription_id, platform_payment_id, entry_date, account_code, account_name, debit, credit, description
        ) VALUES
            (NEW.vendor_id, NEW.subscription_id, NEW.id, NEW.received_at::DATE, '1100_PLATFORM_RECEIVING', 'Platform Cash / Receiving (' || NEW.payment_method || ')', NEW.amount, 0.00, 'Subscription receipt ' || NEW.receipt_number),
            (NEW.vendor_id, NEW.subscription_id, NEW.id, NEW.received_at::DATE, '1200_SUBSCRIPTION_RECEIVABLE', 'Vendor Subscription Receivable', 0.00, NEW.amount, 'Subscription receipt ' || NEW.receipt_number);
    ELSE
        INSERT INTO public.tb_platform_gl_entries (
            vendor_id, subscription_id, platform_payment_id, entry_date, account_code, account_name, debit, credit, description
        ) VALUES
            (NEW.vendor_id, NEW.subscription_id, NEW.id, NEW.received_at::DATE, '1200_SUBSCRIPTION_RECEIVABLE', 'Vendor Subscription Receivable', ABS(NEW.amount), 0.00, 'Reversal ' || NEW.receipt_number),
            (NEW.vendor_id, NEW.subscription_id, NEW.id, NEW.received_at::DATE, '1100_PLATFORM_RECEIVING', 'Platform Cash / Receiving (REVERSAL)', 0.00, ABS(NEW.amount), 'Reversal ' || NEW.receipt_number);
    END IF;

    RETURN NEW;
END;
$$;

-- Post Platform GL charge when subscription is created
CREATE OR REPLACE FUNCTION public.pr_trg_platform_subscription_gl()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW.net_payable > 0 THEN
        INSERT INTO public.tb_platform_gl_entries (
            vendor_id, subscription_id, entry_date, account_code, account_name, debit, credit, description
        ) VALUES
            (NEW.vendor_id, NEW.id, NEW.start_date, '1200_SUBSCRIPTION_RECEIVABLE', 'Vendor Subscription Receivable', NEW.net_payable, 0.00, 'Subscription charge: ' || NEW.billing_cycle_label),
            (NEW.vendor_id, NEW.id, NEW.start_date, '4100_SUBSCRIPTION_REVENUE', 'Platform Subscription Revenue', 0.00, NEW.net_payable, 'Subscription charge: ' || NEW.billing_cycle_label);
    END IF;
    RETURN NEW;
END;
$$;

-- Prevent UPDATE or DELETE on both Vendor GL and Platform GL (immutability guarantee)
CREATE OR REPLACE FUNCTION public.pr_trg_prevent_gl_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'GL entries are immutable. Create a REVERSAL voucher/payment instead of modifying or deleting %.', TG_TABLE_NAME;
END;
$$;

-- Seed default single-level COA, Account Mapping, and Standard Vendor Roles when a new vendor is onboarded
CREATE OR REPLACE FUNCTION public.pr_seed_vendor_defaults(p_vendor_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_cash_id UUID;
    v_bank_id UUID;
    v_income_id UUID;
    v_color_income_id UUID;
    v_discount_id UUID;
    v_owner_role_id UUID;
    v_manager_role_id UUID;
    v_cashier_role_id UUID;
    v_accountant_role_id UUID;
BEGIN
    -- 1. Seed starter Single-Level Chart of Accounts
    INSERT INTO public.tb_vendor_coa (vendor_id, account_code, account_name, account_category, normal_balance, is_system_protected)
    VALUES
        (p_vendor_id, '1001', 'Counter Cash Drawer', 'CASH', 'DEBIT', TRUE),
        (p_vendor_id, '1002', 'Shop Bank / Mobile Wallet', 'BANK_WALLET', 'DEBIT', TRUE),
        (p_vendor_id, '4001', 'Main Print Income', 'INCOME', 'CREDIT', TRUE),
        (p_vendor_id, '4002', 'Color & Photo Print Income', 'INCOME', 'CREDIT', FALSE),
        (p_vendor_id, '4090', 'Other Shop Services Income', 'INCOME', 'CREDIT', FALSE),
        (p_vendor_id, '5001', 'Print Discounts Allowed', 'EXPENSE', 'DEBIT', TRUE),
        (p_vendor_id, '5010', 'Paper & Toner Expense', 'EXPENSE', 'DEBIT', FALSE),
        (p_vendor_id, '5020', 'General Shop Expense', 'EXPENSE', 'DEBIT', FALSE)
    ON CONFLICT (vendor_id, account_code) DO NOTHING;

    SELECT id INTO v_cash_id FROM public.tb_vendor_coa WHERE vendor_id = p_vendor_id AND account_code = '1001';
    SELECT id INTO v_bank_id FROM public.tb_vendor_coa WHERE vendor_id = p_vendor_id AND account_code = '1002';
    SELECT id INTO v_income_id FROM public.tb_vendor_coa WHERE vendor_id = p_vendor_id AND account_code = '4001';
    SELECT id INTO v_color_income_id FROM public.tb_vendor_coa WHERE vendor_id = p_vendor_id AND account_code = '4002';
    SELECT id INTO v_discount_id FROM public.tb_vendor_coa WHERE vendor_id = p_vendor_id AND account_code = '5001';

    -- 2. Seed Default Vendor Account Mapping
    INSERT INTO public.tb_vendor_account_settings (
        vendor_id, shop_id, default_income_account_id, default_color_income_account_id,
        default_cash_account_id, default_bank_account_id, default_discount_account_id
    ) VALUES (
        p_vendor_id, NULL, v_income_id, v_color_income_id, v_cash_id, v_bank_id, v_discount_id
    )
    ON CONFLICT DO NOTHING;

    -- 3. Seed Standard Vendor Roles
    INSERT INTO public.tb_vendor_roles (vendor_id, role_name, description, is_system_default)
    VALUES
        (p_vendor_id, 'Owner', 'Full control over all shops, users, printers, and finances.', TRUE),
        (p_vendor_id, 'Manager', 'Queue approvals, reversals, printer management, and financial reports.', TRUE),
        (p_vendor_id, 'Cashier', 'Live queue monitoring, cash collection, discounts, and receipt/payment vouchers.', TRUE),
        (p_vendor_id, 'Accountant', 'Chart of accounts, vouchers, reversals, account mapping, and financial analytics.', TRUE)
    ON CONFLICT (vendor_id, role_name) DO NOTHING;

    SELECT id INTO v_owner_role_id FROM public.tb_vendor_roles WHERE vendor_id = p_vendor_id AND role_name = 'Owner';
    SELECT id INTO v_manager_role_id FROM public.tb_vendor_roles WHERE vendor_id = p_vendor_id AND role_name = 'Manager';
    SELECT id INTO v_cashier_role_id FROM public.tb_vendor_roles WHERE vendor_id = p_vendor_id AND role_name = 'Cashier';
    SELECT id INTO v_accountant_role_id FROM public.tb_vendor_roles WHERE vendor_id = p_vendor_id AND role_name = 'Accountant';

    -- Owner gets all rights on all modules
    INSERT INTO public.tb_vendor_role_permissions (role_id, module_code, can_view, can_create, can_edit, can_delete, can_approve, can_reverse)
    SELECT v_owner_role_id, m.module_code, TRUE, TRUE, TRUE, TRUE, TRUE, TRUE
    FROM public.tb_system_modules m
    ON CONFLICT (role_id, module_code) DO NOTHING;

    -- Manager gets everything except user deletion/owner overrides
    INSERT INTO public.tb_vendor_role_permissions (role_id, module_code, can_view, can_create, can_edit, can_delete, can_approve, can_reverse)
    SELECT v_manager_role_id, m.module_code, TRUE, TRUE, TRUE, FALSE, TRUE, TRUE
    FROM public.tb_system_modules m
    WHERE m.module_code <> 'USER_MANAGEMENT'
    ON CONFLICT (role_id, module_code) DO NOTHING;

    -- Cashier gets queue, approval, reversals (configurable), and voucher entry
    INSERT INTO public.tb_vendor_role_permissions (role_id, module_code, can_view, can_create, can_edit, can_delete, can_approve, can_reverse)
    VALUES
        (v_cashier_role_id, 'QUEUE_MONITOR', TRUE, FALSE, FALSE, FALSE, FALSE, FALSE),
        (v_cashier_role_id, 'JOB_APPROVAL', TRUE, TRUE, TRUE, FALSE, TRUE, FALSE),
        (v_cashier_role_id, 'JOB_REJECTION_REVERSAL', TRUE, FALSE, FALSE, FALSE, FALSE, TRUE),
        (v_cashier_role_id, 'VOUCHER_ENTRY', TRUE, TRUE, FALSE, FALSE, FALSE, FALSE),
        (v_cashier_role_id, 'PRINTER_MANAGEMENT', TRUE, FALSE, FALSE, FALSE, FALSE, FALSE)
    ON CONFLICT (role_id, module_code) DO NOTHING;

    -- Accountant gets COA, vouchers, reversals, mapping, and reports
    INSERT INTO public.tb_vendor_role_permissions (role_id, module_code, can_view, can_create, can_edit, can_delete, can_approve, can_reverse)
    VALUES
        (v_accountant_role_id, 'COA_MANAGEMENT', TRUE, TRUE, TRUE, FALSE, FALSE, FALSE),
        (v_accountant_role_id, 'VOUCHER_ENTRY', TRUE, TRUE, TRUE, FALSE, FALSE, TRUE),
        (v_accountant_role_id, 'ACCOUNT_MAPPING', TRUE, TRUE, TRUE, FALSE, FALSE, FALSE),
        (v_accountant_role_id, 'FINANCIAL_REPORTS', TRUE, FALSE, FALSE, FALSE, FALSE, FALSE),
        (v_accountant_role_id, 'JOB_REJECTION_REVERSAL', TRUE, FALSE, FALSE, FALSE, FALSE, TRUE)
    ON CONFLICT (role_id, module_code) DO NOTHING;
END;
$$;

CREATE OR REPLACE FUNCTION public.pr_trg_seed_vendor_defaults()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    PERFORM public.pr_seed_vendor_defaults(NEW.id);
    RETURN NEW;
END;
$$;

-- ============================================================================
-- SECTION 3: DOUBLE-ENTRY ACCOUNTING & VOUCHER FUNCTIONS (pr_*)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.pr_next_voucher_no(p_vendor_id UUID, p_voucher_type TEXT)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_prefix TEXT;
    v_seq BIGINT;
BEGIN
    v_prefix := CASE p_voucher_type
        WHEN 'RECEIPT'    THEN 'RV'
        WHEN 'PAYMENT'    THEN 'PV'
        WHEN 'PRINT_SALE' THEN 'PS'
        WHEN 'REVERSAL'   THEN 'REV'
        ELSE 'VC'
    END;

    SELECT COUNT(*) + 1 INTO v_seq
    FROM public.tb_vendor_vouchers
    WHERE vendor_id = p_vendor_id
      AND voucher_type = p_voucher_type;

    RETURN v_prefix || '-' || TO_CHAR(CURRENT_DATE, 'YYYYMM') || '-' || LPAD(v_seq::TEXT, 5, '0');
END;
$$;

-- Posts balanced Double-Entry Vendor GL lines for any tb_vendor_vouchers row
CREATE OR REPLACE FUNCTION public.pr_post_voucher_to_gl(p_voucher_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_v RECORD;
    v_orig RECORD;
    v_line RECORD;
BEGIN
    SELECT * INTO v_v FROM public.tb_vendor_vouchers WHERE id = p_voucher_id;
    IF v_v.id IS NULL THEN
        RAISE EXCEPTION 'Voucher % not found.', p_voucher_id;
    END IF;

    IF EXISTS (SELECT 1 FROM public.tb_vendor_gl_entries WHERE voucher_id = p_voucher_id) THEN
        RETURN;
    END IF;

    IF v_v.voucher_type IN ('RECEIPT', 'PRINT_SALE') THEN
        IF v_v.discount_amount > 0 AND v_v.discount_account_id IS NOT NULL THEN
            -- Dr Cash/Bank (net), Dr Discount Allowed (discount), Cr Income (gross)
            IF v_v.net_amount > 0 THEN
                INSERT INTO public.tb_vendor_gl_entries (vendor_id, shop_id, voucher_id, account_id, entry_date, entry_timestamp, debit, credit, description)
                VALUES (v_v.vendor_id, v_v.shop_id, v_v.id, v_v.cash_bank_account_id, v_v.voucher_date, v_v.voucher_timestamp, v_v.net_amount, 0.00, COALESCE(v_v.narration, v_v.voucher_no));
            END IF;
            INSERT INTO public.tb_vendor_gl_entries (vendor_id, shop_id, voucher_id, account_id, entry_date, entry_timestamp, debit, credit, description)
            VALUES (v_v.vendor_id, v_v.shop_id, v_v.id, v_v.discount_account_id, v_v.voucher_date, v_v.voucher_timestamp, v_v.discount_amount, 0.00, 'Discount - ' || COALESCE(v_v.narration, v_v.voucher_no));
            IF v_v.gross_amount > 0 THEN
                INSERT INTO public.tb_vendor_gl_entries (vendor_id, shop_id, voucher_id, account_id, entry_date, entry_timestamp, debit, credit, description)
                VALUES (v_v.vendor_id, v_v.shop_id, v_v.id, v_v.counter_account_id, v_v.voucher_date, v_v.voucher_timestamp, 0.00, v_v.gross_amount, COALESCE(v_v.narration, v_v.voucher_no));
            END IF;
        ELSE
            -- No discount or no mapped discount account: Dr Cash/Bank (net), Cr Counter/Income (net)
            IF v_v.net_amount > 0 THEN
                INSERT INTO public.tb_vendor_gl_entries (vendor_id, shop_id, voucher_id, account_id, entry_date, entry_timestamp, debit, credit, description)
                VALUES
                    (v_v.vendor_id, v_v.shop_id, v_v.id, v_v.cash_bank_account_id, v_v.voucher_date, v_v.voucher_timestamp, v_v.net_amount, 0.00, COALESCE(v_v.narration, v_v.voucher_no)),
                    (v_v.vendor_id, v_v.shop_id, v_v.id, v_v.counter_account_id, v_v.voucher_date, v_v.voucher_timestamp, 0.00, v_v.net_amount, COALESCE(v_v.narration, v_v.voucher_no));
            END IF;
        END IF;

    ELSIF v_v.voucher_type = 'PAYMENT' THEN
        -- Payment Voucher: Dr Expense/Payable (net), Cr Selected Cash/Bank (net)
        IF v_v.net_amount > 0 THEN
            INSERT INTO public.tb_vendor_gl_entries (vendor_id, shop_id, voucher_id, account_id, entry_date, entry_timestamp, debit, credit, description)
            VALUES
                (v_v.vendor_id, v_v.shop_id, v_v.id, v_v.counter_account_id, v_v.voucher_date, v_v.voucher_timestamp, v_v.net_amount, 0.00, COALESCE(v_v.narration, v_v.voucher_no)),
                (v_v.vendor_id, v_v.shop_id, v_v.id, v_v.cash_bank_account_id, v_v.voucher_date, v_v.voucher_timestamp, 0.00, v_v.net_amount, COALESCE(v_v.narration, v_v.voucher_no));
        END IF;

    ELSIF v_v.voucher_type = 'REVERSAL' THEN
        SELECT * INTO v_orig FROM public.tb_vendor_vouchers WHERE id = v_v.reversal_of_voucher_id;
        FOR v_line IN SELECT * FROM public.tb_vendor_gl_entries WHERE voucher_id = v_orig.id LOOP
            INSERT INTO public.tb_vendor_gl_entries (
                vendor_id, shop_id, voucher_id, account_id, entry_date, entry_timestamp, debit, credit, description
            ) VALUES (
                v_v.vendor_id, v_v.shop_id, v_v.id, v_line.account_id, v_v.voucher_date, v_v.voucher_timestamp,
                v_line.credit, v_line.debit, 'REVERSAL of ' || v_orig.voucher_no || ': ' || COALESCE(v_v.reversal_reason, '')
            );
        END LOOP;
    END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.pr_create_vendor_voucher(
    p_shop_id               UUID,
    p_voucher_type          TEXT,       -- 'RECEIPT' or 'PAYMENT'
    p_cash_bank_account_id  UUID,       -- Selected Cash/Bank account (optional if default mapped)
    p_counter_account_id    UUID,       -- Income account (RECEIPT) or Expense/Payable account (PAYMENT)
    p_gross_amount          NUMERIC,
    p_discount_amount       NUMERIC DEFAULT 0.00,
    p_payment_channel       TEXT DEFAULT 'CASH',
    p_party_name            TEXT DEFAULT NULL,
    p_narration             TEXT DEFAULT NULL,
    p_voucher_date          DATE DEFAULT CURRENT_DATE
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
    v_vendor_id UUID;
    v_user_id UUID;
    v_settings RECORD;
    v_cash_acc UUID;
    v_voucher_id UUID;
    v_voucher_no TEXT;
BEGIN
    IF p_voucher_type NOT IN ('RECEIPT', 'PAYMENT') THEN
        RAISE EXCEPTION 'Manual voucher type must be RECEIPT or PAYMENT.';
    END IF;

    SELECT vendor_id INTO v_vendor_id FROM public.tb_shops WHERE id = p_shop_id;
    IF v_vendor_id IS NULL THEN
        RAISE EXCEPTION 'Shop not found.';
    END IF;

    IF NOT public.pr_has_vendor_permission(v_vendor_id, 'VOUCHER_ENTRY', 'create') THEN
        RAISE EXCEPTION 'Access denied: missing VOUCHER_ENTRY create permission.';
    END IF;

    SELECT id, default_cash_account_id INTO v_user_id, v_cash_acc
    FROM public.tb_vendor_users
    WHERE auth_user_id = auth.uid() AND vendor_id = v_vendor_id
    LIMIT 1;

    SELECT * INTO v_settings
    FROM public.tb_vendor_account_settings
    WHERE vendor_id = v_vendor_id AND (shop_id = p_shop_id OR shop_id IS NULL)
    ORDER BY shop_id NULLS LAST
    LIMIT 1;

    v_cash_acc := COALESCE(
        p_cash_bank_account_id,
        v_cash_acc,
        CASE WHEN p_payment_channel = 'CASH' THEN v_settings.default_cash_account_id ELSE COALESCE(v_settings.default_bank_account_id, v_settings.default_cash_account_id) END
    );

    -- Verify both accounts belong to this vendor
    IF NOT EXISTS (SELECT 1 FROM public.tb_vendor_coa WHERE id = v_cash_acc AND vendor_id = v_vendor_id AND is_active = TRUE) THEN
        RAISE EXCEPTION 'Invalid Cash/Bank account for vendor.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.tb_vendor_coa WHERE id = p_counter_account_id AND vendor_id = v_vendor_id AND is_active = TRUE) THEN
        RAISE EXCEPTION 'Invalid counter account for vendor.';
    END IF;

    v_voucher_no := public.pr_next_voucher_no(v_vendor_id, p_voucher_type);

    INSERT INTO public.tb_vendor_vouchers (
        vendor_id, shop_id, voucher_no, voucher_type, voucher_date,
        cash_bank_account_id, counter_account_id, discount_account_id,
        gross_amount, discount_amount, payment_channel, party_name, narration, created_by_user_id
    ) VALUES (
        v_vendor_id, p_shop_id, v_voucher_no, p_voucher_type, COALESCE(p_voucher_date, CURRENT_DATE),
        v_cash_acc, p_counter_account_id, v_settings.default_discount_account_id,
        p_gross_amount, COALESCE(p_discount_amount, 0.00), p_payment_channel, p_party_name, p_narration, v_user_id
    )
    RETURNING id INTO v_voucher_id;

    PERFORM public.pr_post_voucher_to_gl(v_voucher_id);
    RETURN v_voucher_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.pr_reverse_vendor_voucher(
    p_voucher_id  UUID,
    p_reason      TEXT,
    p_reopen_job  BOOLEAN DEFAULT FALSE
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
    v_orig RECORD;
    v_user_id UUID;
    v_rev_id UUID;
    v_rev_no TEXT;
BEGIN
    SELECT * INTO v_orig FROM public.tb_vendor_vouchers WHERE id = p_voucher_id FOR UPDATE;
    IF v_orig.id IS NULL THEN
        RAISE EXCEPTION 'Voucher not found.';
    END IF;

    IF v_orig.is_reversed THEN
        RAISE EXCEPTION 'Voucher % has already been reversed.', v_orig.voucher_no;
    END IF;

    IF v_orig.voucher_type = 'REVERSAL' THEN
        RAISE EXCEPTION 'Cannot reverse a REVERSAL voucher.';
    END IF;

    IF NOT (
        public.pr_has_vendor_permission(v_orig.vendor_id, 'VOUCHER_ENTRY', 'reverse')
        OR public.pr_has_vendor_permission(v_orig.vendor_id, 'JOB_REJECTION_REVERSAL', 'reverse')
    ) THEN
        RAISE EXCEPTION 'Access denied: missing reversal permission.';
    END IF;

    v_user_id := public.pr_current_vendor_user_id();
    v_rev_no := public.pr_next_voucher_no(v_orig.vendor_id, 'REVERSAL');

    INSERT INTO public.tb_vendor_vouchers (
        vendor_id, shop_id, voucher_no, voucher_type, voucher_date,
        cash_bank_account_id, counter_account_id, discount_account_id,
        gross_amount, discount_amount, payment_channel, party_name,
        narration, print_job_id, created_by_user_id, reversal_of_voucher_id, reversal_reason
    ) VALUES (
        v_orig.vendor_id, v_orig.shop_id, v_rev_no, 'REVERSAL', CURRENT_DATE,
        v_orig.cash_bank_account_id, v_orig.counter_account_id, v_orig.discount_account_id,
        v_orig.gross_amount, v_orig.discount_amount, v_orig.payment_channel, v_orig.party_name,
        'Reversal of ' || v_orig.voucher_no || ': ' || COALESCE(p_reason, 'Correction'),
        v_orig.print_job_id, v_user_id, v_orig.id, p_reason
    )
    RETURNING id INTO v_rev_id;

    UPDATE public.tb_vendor_vouchers
    SET is_reversed = TRUE,
        reversed_by_voucher_id = v_rev_id,
        reversal_reason = p_reason,
        reversed_at = NOW(),
        reversed_by_user_id = v_user_id
    WHERE id = v_orig.id;

    PERFORM public.pr_post_voucher_to_gl(v_rev_id);

    -- If this voucher was linked to a print job, update print job financial/workflow status cleanly
    IF v_orig.print_job_id IS NOT NULL THEN
        IF p_reopen_job THEN
            UPDATE public.tb_print_jobs
            SET payment_status = 'UNPAID',
                paid_amount = 0.00,
                discount_amount = 0.00,
                discount_reason = NULL,
                collected_account_id = NULL,
                voucher_id = NULL,
                status = CASE WHEN status IN ('APPROVED','COMPLETED') THEN 'PENDING_APPROVAL' ELSE status END,
                approved_at = NULL,
                approved_by_user_id = NULL,
                updated_at = NOW()
            WHERE id = v_orig.print_job_id;
        ELSE
            UPDATE public.tb_print_jobs
            SET payment_status = 'REVERSED',
                status = CASE WHEN status = 'APPROVED' THEN 'REVERSED' ELSE status END,
                updated_at = NOW()
            WHERE id = v_orig.print_job_id;
        END IF;
    END IF;

    RETURN v_rev_id;
END;
$$;

-- ============================================================================
-- SECTION 4: PLATFORM SUBSCRIPTION PAYMENT & REVERSAL FUNCTIONS (SEPARATE!)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.pr_record_platform_subscription_payment(
    p_subscription_id   UUID,
    p_amount            NUMERIC,
    p_payment_method    TEXT,
    p_payment_reference TEXT DEFAULT NULL,
    p_notes             TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
    v_sub RECORD;
    v_admin_id UUID;
    v_receipt_no TEXT;
    v_seq BIGINT;
    v_payment_id UUID;
BEGIN
    IF NOT public.pr_is_platform_admin() THEN
        RAISE EXCEPTION 'Only platform Super-Admin can record subscription payments.';
    END IF;

    SELECT * INTO v_sub FROM public.tb_vendor_subscriptions WHERE id = p_subscription_id;
    IF v_sub.id IS NULL THEN
        RAISE EXCEPTION 'Subscription not found.';
    END IF;

    IF p_amount IS NULL OR p_amount <= 0 THEN
        RAISE EXCEPTION 'Payment amount must be greater than zero.';
    END IF;

    SELECT id INTO v_admin_id FROM public.tb_platform_admins WHERE auth_user_id = auth.uid() LIMIT 1;
    SELECT COUNT(*) + 1 INTO v_seq FROM public.tb_platform_payments;
    v_receipt_no := 'PLT-RCV-' || TO_CHAR(CURRENT_DATE, 'YYYYMM') || '-' || LPAD(v_seq::TEXT, 5, '0');

    INSERT INTO public.tb_platform_payments (
        receipt_number, vendor_id, subscription_id, amount,
        payment_method, payment_reference, recorded_by_admin_id, notes
    ) VALUES (
        v_receipt_no, v_sub.vendor_id, v_sub.id, p_amount,
        p_payment_method, p_payment_reference, v_admin_id, p_notes
    )
    RETURNING id INTO v_payment_id;

    RETURN v_payment_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.pr_reverse_platform_payment(
    p_payment_id UUID,
    p_reason     TEXT
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
    v_orig RECORD;
    v_admin_id UUID;
    v_seq BIGINT;
    v_rev_no TEXT;
    v_rev_id UUID;
BEGIN
    IF NOT public.pr_is_platform_admin() THEN
        RAISE EXCEPTION 'Only platform Super-Admin can reverse platform payments.';
    END IF;

    SELECT * INTO v_orig FROM public.tb_platform_payments WHERE id = p_payment_id FOR UPDATE;
    IF v_orig.id IS NULL THEN
        RAISE EXCEPTION 'Platform payment not found.';
    END IF;
    IF v_orig.is_reversed OR v_orig.payment_method = 'REVERSAL' THEN
        RAISE EXCEPTION 'Payment already reversed.';
    END IF;

    SELECT id INTO v_admin_id FROM public.tb_platform_admins WHERE auth_user_id = auth.uid() LIMIT 1;
    SELECT COUNT(*) + 1 INTO v_seq FROM public.tb_platform_payments;
    v_rev_no := 'PLT-REV-' || TO_CHAR(CURRENT_DATE, 'YYYYMM') || '-' || LPAD(v_seq::TEXT, 5, '0');

    INSERT INTO public.tb_platform_payments (
        receipt_number, vendor_id, subscription_id, amount, payment_method,
        payment_reference, recorded_by_admin_id, reversed_payment_id, reversal_reason, notes
    ) VALUES (
        v_rev_no, v_orig.vendor_id, v_orig.subscription_id, -v_orig.amount, 'REVERSAL',
        v_orig.receipt_number, v_admin_id, v_orig.id, p_reason, 'Reversal of ' || v_orig.receipt_number
    )
    RETURNING id INTO v_rev_id;

    UPDATE public.tb_platform_payments
    SET is_reversed = TRUE,
        reversal_reason = p_reason
    WHERE id = v_orig.id;

    RETURN v_rev_id;
END;
$$;

-- Manual Super-Admin date/status maintenance (payments never touch these!)
CREATE OR REPLACE FUNCTION public.pr_admin_update_subscription_dates(
    p_subscription_id UUID,
    p_start_date      DATE,
    p_end_date        DATE,
    p_grace_until     DATE DEFAULT NULL,
    p_status          TEXT DEFAULT 'ACTIVE',
    p_notes           TEXT DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
    v_admin_id UUID;
BEGIN
    IF NOT public.pr_is_platform_admin() THEN
        RAISE EXCEPTION 'Only Super-Admin can update subscription dates.';
    END IF;

    SELECT id INTO v_admin_id FROM public.tb_platform_admins WHERE auth_user_id = auth.uid() LIMIT 1;

    UPDATE public.tb_vendor_subscriptions
    SET start_date = p_start_date,
        end_date = p_end_date,
        grace_until = p_grace_until,
        status = p_status,
        notes = COALESCE(p_notes, notes),
        updated_by_admin_id = v_admin_id,
        updated_at = NOW()
    WHERE id = p_subscription_id;
END;
$$;

-- ============================================================================
-- SECTION 5: CUSTOMER KIOSK, VENDOR PRINT APPROVAL & WINDOWS AGENT RPCs (pr_*)
-- ============================================================================

-- Safe public kiosk metadata lookup (exposes NO secrets, NO subscription financial balances)
CREATE OR REPLACE FUNCTION public.pr_get_public_kiosk_shop(p_shop_identifier TEXT)
RETURNS TABLE (
    shop_id                      UUID,
    shop_code                    TEXT,
    shop_name                    TEXT,
    per_page_bw                  NUMERIC,
    per_page_color               NUMERIC,
    duplex_discount_percent      NUMERIC,
    legal_surcharge_per_page     NUMERIC,
    photo_paper_per_page         NUMERIC,
    supported_paper_sizes        TEXT[],
    online_payment_enabled       BOOLEAN,
    allow_customer_name_optional BOOLEAN,
    is_service_allowed           BOOLEAN,
    unavailable_reason           TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_shop RECORD;
    v_sub_ok BOOLEAN;
BEGIN
    SELECT s.*
    INTO v_shop
    FROM public.tb_shops s
    WHERE s.shop_code = p_shop_identifier
       OR s.qr_slug = p_shop_identifier
       OR s.id::TEXT = p_shop_identifier
    LIMIT 1;

    IF v_shop.id IS NULL THEN
        RETURN;
    END IF;

    v_sub_ok := v_shop.is_active AND public.pr_is_vendor_subscription_active(v_shop.vendor_id);

    RETURN QUERY SELECT
        v_shop.id,
        v_shop.shop_code,
        v_shop.shop_name,
        v_shop.per_page_bw,
        v_shop.per_page_color,
        v_shop.duplex_discount_percent,
        v_shop.legal_surcharge_per_page,
        v_shop.photo_paper_per_page,
        v_shop.supported_paper_sizes,
        v_shop.online_payment_enabled,
        v_shop.allow_customer_name_optional,
        v_sub_ok,
        CASE WHEN v_sub_ok THEN NULL ELSE 'Service temporarily unavailable. Please contact shop counter.' END;
END;
$$;

-- Customer submits job + file metadata (authoritative server price calculation!)
CREATE OR REPLACE FUNCTION public.pr_submit_print_job(
    p_shop_id          UUID,
    p_customer_name    TEXT,
    p_total_pages      INT,
    p_color_pages      INT,
    p_copies           INT,
    p_is_color         BOOLEAN,
    p_is_duplex        BOOLEAN,
    p_paper_size       TEXT,
    p_page_orientation TEXT,
    p_quality_preset   TEXT,
    p_files            JSONB -- array of {original_filename, source_format, stored_format, mime_type, file_size_bytes, page_count, dpi_quality, layout_spec, storage_path}
)
RETURNS TABLE (
    job_id                   UUID,
    token_number             INT,
    customer_display_label   TEXT,
    customer_tracking_secret UUID,
    gross_amount             NUMERIC,
    expires_at               TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_shop RECORD;
    v_bw_pages INT;
    v_effective_color_pages INT;
    v_unit_total NUMERIC(12,2);
    v_gross NUMERIC(12,2);
    v_job_id UUID;
    v_tok INT;
    v_label TEXT;
    v_secret UUID;
    v_exp TIMESTAMPTZ;
    v_file JSONB;
    v_idx INT := 0;
BEGIN
    SELECT * INTO v_shop FROM public.tb_shops WHERE id = p_shop_id AND is_active = TRUE;
    IF v_shop.id IS NULL THEN
        RAISE EXCEPTION 'Shop not found or inactive.';
    END IF;

    IF NOT public.pr_is_vendor_subscription_active(v_shop.vendor_id) THEN
        RAISE EXCEPTION 'Shop printing service is currently suspended/expired.';
    END IF;

    IF NOT (p_paper_size = ANY (v_shop.supported_paper_sizes)) THEN
        RAISE EXCEPTION 'Paper size % is not supported by this shop.', p_paper_size;
    END IF;

    IF p_files IS NULL OR jsonb_array_length(p_files) = 0 THEN
        RAISE EXCEPTION 'At least one print file record is required.';
    END IF;

    v_effective_color_pages := CASE WHEN p_is_color THEN GREATEST(COALESCE(p_color_pages, p_total_pages), 0) ELSE 0 END;
    v_bw_pages := GREATEST(p_total_pages - v_effective_color_pages, 0);

    IF UPPER(p_paper_size) = 'PHOTO' THEN
        v_unit_total := p_total_pages * v_shop.photo_paper_per_page;
    ELSE
        v_unit_total := (v_bw_pages * v_shop.per_page_bw) + (v_effective_color_pages * v_shop.per_page_color);
        IF UPPER(p_paper_size) = 'LEGAL' THEN
            v_unit_total := v_unit_total + (p_total_pages * v_shop.legal_surcharge_per_page);
        END IF;
    END IF;

    IF p_is_duplex AND v_shop.duplex_discount_percent > 0 THEN
        v_unit_total := v_unit_total * (1.0 - (v_shop.duplex_discount_percent / 100.0));
    END IF;

    v_gross := ROUND(v_unit_total * GREATEST(p_copies, 1), 2);

    INSERT INTO public.tb_print_jobs (
        vendor_id, shop_id, customer_name, total_pages, color_pages, copies,
        is_color, is_duplex, paper_size, page_orientation, quality_preset, gross_amount
    ) VALUES (
        v_shop.vendor_id, v_shop.id, NULLIF(BTRIM(p_customer_name), ''), p_total_pages, v_effective_color_pages, p_copies,
        p_is_color, p_is_duplex, p_paper_size, COALESCE(p_page_orientation, 'AUTO'), COALESCE(p_quality_preset, 'HIGH_PRINT'), v_gross
    )
    RETURNING id, tb_print_jobs.token_number, tb_print_jobs.customer_display_label,
              tb_print_jobs.customer_tracking_secret, tb_print_jobs.gross_amount, tb_print_jobs.expires_at
    INTO v_job_id, v_tok, v_label, v_secret, v_gross, v_exp;

    FOR v_file IN SELECT * FROM jsonb_array_elements(p_files) LOOP
        v_idx := v_idx + 1;
        INSERT INTO public.tb_print_job_files (
            job_id, shop_id, file_order, original_filename, source_format, stored_format,
            mime_type, file_size_bytes, page_count, dpi_quality, layout_spec, storage_path
        ) VALUES (
            v_job_id,
            v_shop.id,
            v_idx,
            v_file->>'original_filename',
            COALESCE(v_file->>'source_format', 'PDF'),
            COALESCE(v_file->>'stored_format', 'PDF'),
            COALESCE(v_file->>'mime_type', 'application/pdf'),
            (v_file->>'file_size_bytes')::BIGINT,
            COALESCE((v_file->>'page_count')::INT, 1),
            COALESCE((v_file->>'dpi_quality')::INT, 300),
            COALESCE(v_file->'layout_spec', '{}'::jsonb),
            v_file->>'storage_path'
        );
    END LOOP;

    RETURN QUERY SELECT v_job_id, v_tok, v_label, v_secret, v_gross, v_exp;
END;
$$;

-- Customer live status lookup secured by random tracking secret UUID
CREATE OR REPLACE FUNCTION public.pr_get_customer_job_status(
    p_job_id          UUID,
    p_tracking_secret UUID
)
RETURNS TABLE (
    job_id                 UUID,
    customer_display_label TEXT,
    token_number           INT,
    status                 TEXT,
    payment_status         TEXT,
    total_pages            INT,
    copies                 INT,
    gross_amount           NUMERIC,
    discount_amount        NUMERIC,
    net_payable            NUMERIC,
    assigned_printer_name  TEXT,
    failure_reason         TEXT,
    created_at             TIMESTAMPTZ,
    approved_at            TIMESTAMPTZ,
    completed_at           TIMESTAMPTZ
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT
        j.id, j.customer_display_label, j.token_number, j.status, j.payment_status,
        j.total_pages, j.copies, j.gross_amount, j.discount_amount, j.net_payable,
        j.assigned_printer_name, j.failure_reason, j.created_at, j.approved_at, j.completed_at
    FROM public.tb_print_jobs j
    WHERE j.id = p_job_id
      AND j.customer_tracking_secret = p_tracking_secret;
$$;

-- Vendor/Cashier Cash Approval with Discount, Switchable Cash/Bank Account & Balanced GL Posting!
CREATE OR REPLACE FUNCTION public.pr_approve_cash_print_job(
    p_job_id                UUID,
    p_cash_bank_account_id  UUID DEFAULT NULL,
    p_discount_amount       NUMERIC DEFAULT 0.00,
    p_discount_reason       TEXT DEFAULT NULL,
    p_payment_channel       TEXT DEFAULT 'CASH'
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
    v_job RECORD;
    v_user RECORD;
    v_settings RECORD;
    v_cash_acc UUID;
    v_income_acc UUID;
    v_discount NUMERIC(12,2);
    v_voucher_id UUID;
    v_voucher_no TEXT;
BEGIN
    SELECT * INTO v_job FROM public.tb_print_jobs WHERE id = p_job_id FOR UPDATE;
    IF v_job.id IS NULL THEN
        RAISE EXCEPTION 'Print job not found.';
    END IF;

    IF v_job.status <> 'PENDING_APPROVAL' THEN
        RAISE EXCEPTION 'Job % cannot be approved (current status: %).', v_job.customer_display_label, v_job.status;
    END IF;

    IF NOT public.pr_has_vendor_permission(v_job.vendor_id, 'JOB_APPROVAL', 'approve') THEN
        RAISE EXCEPTION 'Access denied: missing JOB_APPROVAL permission.';
    END IF;

    SELECT id, default_cash_account_id, max_discount_percent
    INTO v_user
    FROM public.tb_vendor_users
    WHERE auth_user_id = auth.uid() AND vendor_id = v_job.vendor_id AND is_active = TRUE
    LIMIT 1;

    v_discount := COALESCE(p_discount_amount, 0.00);
    IF v_discount < 0 OR v_discount > v_job.gross_amount THEN
        RAISE EXCEPTION 'Invalid discount amount (%). Must be between 0 and %.', v_discount, v_job.gross_amount;
    END IF;

    IF v_user.id IS NOT NULL AND v_job.gross_amount > 0 THEN
        IF ((v_discount / v_job.gross_amount) * 100.0) > v_user.max_discount_percent THEN
            RAISE EXCEPTION 'Discount exceeds cashier maximum allowed limit (% percent).', v_user.max_discount_percent;
        END IF;
    END IF;

    SELECT * INTO v_settings
    FROM public.tb_vendor_account_settings
    WHERE vendor_id = v_job.vendor_id AND (shop_id = v_job.shop_id OR shop_id IS NULL)
    ORDER BY shop_id NULLS LAST
    LIMIT 1;

    v_cash_acc := COALESCE(
        p_cash_bank_account_id,
        v_user.default_cash_account_id,
        CASE WHEN p_payment_channel = 'CASH' THEN v_settings.default_cash_account_id ELSE COALESCE(v_settings.default_bank_account_id, v_settings.default_cash_account_id) END
    );

    v_income_acc := CASE
        WHEN v_job.is_color AND v_settings.default_color_income_account_id IS NOT NULL THEN v_settings.default_color_income_account_id
        ELSE v_settings.default_income_account_id
    END;

    IF v_cash_acc IS NULL OR v_income_acc IS NULL THEN
        RAISE EXCEPTION 'Vendor Account Mapping is incomplete. Configure Default Cash and Print Income accounts first.';
    END IF;

    v_voucher_no := public.pr_next_voucher_no(v_job.vendor_id, 'PRINT_SALE');

    INSERT INTO public.tb_vendor_vouchers (
        vendor_id, shop_id, voucher_no, voucher_type, voucher_date,
        cash_bank_account_id, counter_account_id, discount_account_id,
        gross_amount, discount_amount, payment_channel, party_name,
        narration, print_job_id, created_by_user_id
    ) VALUES (
        v_job.vendor_id, v_job.shop_id, v_voucher_no, 'PRINT_SALE', CURRENT_DATE,
        v_cash_acc, v_income_acc, v_settings.default_discount_account_id,
        v_job.gross_amount, v_discount, p_payment_channel, v_job.customer_display_label,
        'Print job ' || v_job.customer_display_label || ' (' || v_job.total_pages || 'p x ' || v_job.copies || ')',
        v_job.id, v_user.id
    )
    RETURNING id INTO v_voucher_id;

    PERFORM public.pr_post_voucher_to_gl(v_voucher_id);

    -- Customer always pays 100% of net_payable on approval
    UPDATE public.tb_print_jobs
    SET discount_amount = v_discount,
        discount_reason = p_discount_reason,
        paid_amount = GREATEST(gross_amount - v_discount, 0),
        payment_mode = 'CASH',
        payment_status = 'PAID',
        collected_account_id = v_cash_acc,
        approved_by_user_id = v_user.id,
        voucher_id = v_voucher_id,
        status = 'APPROVED',
        approved_at = NOW(),
        updated_at = NOW()
    WHERE id = v_job.id;

    RETURN v_voucher_id;
END;
$$;

-- Future-Ready Online Gateway Webhook Confirmation (Auto-Approves & Direct-Prints without Vendor tap!)
CREATE OR REPLACE FUNCTION public.pr_confirm_online_print_payment(
    p_job_id           UUID,
    p_gateway_provider TEXT,
    p_gateway_txn_ref  TEXT,
    p_amount           NUMERIC,
    p_platform_fee     NUMERIC DEFAULT 0.00,
    p_payload          JSONB DEFAULT '{}'::jsonb
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_job RECORD;
    v_settings RECORD;
    v_bank_acc UUID;
    v_income_acc UUID;
    v_voucher_id UUID;
    v_voucher_no TEXT;
    v_pay_id UUID;
BEGIN
    SELECT * INTO v_job FROM public.tb_print_jobs WHERE id = p_job_id FOR UPDATE;
    IF v_job.id IS NULL THEN
        RAISE EXCEPTION 'Job not found.';
    END IF;

    IF v_job.status <> 'PENDING_APPROVAL' THEN
        RAISE EXCEPTION 'Job % is no longer pending approval (status: %).', v_job.customer_display_label, v_job.status;
    END IF;

    IF p_amount < v_job.net_payable THEN
        RAISE EXCEPTION 'Online payment (%) is less than full payable (%).', p_amount, v_job.net_payable;
    END IF;

    INSERT INTO public.tb_customer_online_payments (
        job_id, shop_id, vendor_id, gateway_provider, gateway_txn_ref,
        amount, platform_fee_amount, gateway_status, settlement_status, webhook_payload, verified_at
    ) VALUES (
        v_job.id, v_job.shop_id, v_job.vendor_id, p_gateway_provider, p_gateway_txn_ref,
        p_amount, COALESCE(p_platform_fee, 0.00), 'VERIFIED', 'PENDING', p_payload, NOW()
    )
    RETURNING id INTO v_pay_id;

    SELECT * INTO v_settings
    FROM public.tb_vendor_account_settings
    WHERE vendor_id = v_job.vendor_id AND (shop_id = v_job.shop_id OR shop_id IS NULL)
    ORDER BY shop_id NULLS LAST
    LIMIT 1;

    v_bank_acc := COALESCE(v_settings.default_bank_account_id, v_settings.default_cash_account_id);
    v_income_acc := CASE
        WHEN v_job.is_color AND v_settings.default_color_income_account_id IS NOT NULL THEN v_settings.default_color_income_account_id
        ELSE v_settings.default_income_account_id
    END;

    v_voucher_no := public.pr_next_voucher_no(v_job.vendor_id, 'PRINT_SALE');
    INSERT INTO public.tb_vendor_vouchers (
        vendor_id, shop_id, voucher_no, voucher_type, voucher_date,
        cash_bank_account_id, counter_account_id,
        gross_amount, discount_amount, payment_channel, party_name,
        narration, print_job_id
    ) VALUES (
        v_job.vendor_id, v_job.shop_id, v_voucher_no, 'PRINT_SALE', CURRENT_DATE,
        v_bank_acc, v_income_acc,
        v_job.gross_amount, v_job.discount_amount,
        CASE WHEN p_gateway_provider IN ('JAZZCASH','EASYPAISA') THEN p_gateway_provider ELSE 'CARD' END,
        v_job.customer_display_label,
        'Online auto-approved print ' || v_job.customer_display_label || ' Ref: ' || p_gateway_txn_ref,
        v_job.id
    )
    RETURNING id INTO v_voucher_id;

    PERFORM public.pr_post_voucher_to_gl(v_voucher_id);

    UPDATE public.tb_print_jobs
    SET paid_amount = p_amount,
        payment_mode = 'ONLINE_GATEWAY',
        payment_status = 'PAID',
        collected_account_id = v_bank_acc,
        voucher_id = v_voucher_id,
        status = 'APPROVED',
        approved_at = NOW(),
        updated_at = NOW()
    WHERE id = v_job.id;

    RETURN v_pay_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.pr_reject_print_job(
    p_job_id UUID,
    p_reason TEXT DEFAULT 'Cancelled by vendor'
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_job RECORD;
BEGIN
    SELECT * INTO v_job FROM public.tb_print_jobs WHERE id = p_job_id FOR UPDATE;
    IF v_job.id IS NULL THEN
        RAISE EXCEPTION 'Job not found.';
    END IF;

    IF v_job.status <> 'PENDING_APPROVAL' THEN
        RAISE EXCEPTION 'Only PENDING_APPROVAL jobs can be rejected directly; use pr_reverse_vendor_voucher for paid jobs.';
    END IF;

    IF NOT public.pr_has_vendor_permission(v_job.vendor_id, 'JOB_REJECTION_REVERSAL', 'edit') THEN
        RAISE EXCEPTION 'Access denied: missing rejection permission.';
    END IF;

    UPDATE public.tb_print_jobs
    SET status = 'CANCELLED',
        failure_reason = p_reason,
        updated_at = NOW()
    WHERE id = v_job.id;

    UPDATE public.tb_print_job_files
    SET storage_status = 'EXPIRED',
        purged_at = NOW()
    WHERE job_id = v_job.id
      AND storage_status = 'ACTIVE';
END;
$$;

-- Windows Desktop Agent: Sync Subscription Status, Shop Config & Upsert Printer Inventory/Health
CREATE OR REPLACE FUNCTION public.pr_agent_sync_and_heartbeat(
    p_shop_id       UUID,
    p_raw_secret    TEXT,
    p_agent_version TEXT DEFAULT NULL,
    p_machine_name  TEXT DEFAULT NULL,
    p_printers      JSONB DEFAULT NULL -- [{os_printer_name, display_name, is_color, supported_paper_sizes, supports_duplex, spooler_status, work_offline, jobs_in_queue}]
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_shop RECORD;
    v_sub_allowed BOOLEAN;
    v_p JSONB;
    v_printers_out JSONB;
BEGIN
    IF NOT public.pr_verify_agent_secret(p_shop_id, p_raw_secret) THEN
        RAISE EXCEPTION 'Invalid shop credentials for Windows Print Agent.';
    END IF;

    SELECT * INTO v_shop FROM public.tb_shops WHERE id = p_shop_id;
    v_sub_allowed := v_shop.is_active AND public.pr_is_vendor_subscription_active(v_shop.vendor_id);

    UPDATE public.tb_shops
    SET agent_last_seen_at = NOW(),
        agent_version = COALESCE(p_agent_version, agent_version),
        agent_machine_name = COALESCE(p_machine_name, agent_machine_name)
    WHERE id = p_shop_id;

    -- Sync discovered OS printers & live WMI health without overwriting portal-managed priority/enable flags
    IF p_printers IS NOT NULL AND jsonb_typeof(p_printers) = 'array' THEN
        FOR v_p IN SELECT * FROM jsonb_array_elements(p_printers) LOOP
            INSERT INTO public.tb_shop_printers (
                shop_id, os_printer_name, display_name, is_color, supported_paper_sizes,
                supports_duplex, spooler_status, work_offline, jobs_in_queue, last_heartbeat_at
            ) VALUES (
                p_shop_id,
                v_p->>'os_printer_name',
                COALESCE(NULLIF(v_p->>'display_name', ''), v_p->>'os_printer_name'),
                COALESCE((v_p->>'is_color')::BOOLEAN, FALSE),
                COALESCE(ARRAY(SELECT jsonb_array_elements_text(v_p->'supported_paper_sizes')), ARRAY['A4','Letter']),
                COALESCE((v_p->>'supports_duplex')::BOOLEAN, FALSE),
                COALESCE(v_p->>'spooler_status', 'UNKNOWN'),
                COALESCE((v_p->>'work_offline')::BOOLEAN, FALSE),
                COALESCE((v_p->>'jobs_in_queue')::INT, 0),
                NOW()
            )
            ON CONFLICT (shop_id, os_printer_name)
            DO UPDATE SET
                spooler_status = EXCLUDED.spooler_status,
                work_offline = EXCLUDED.work_offline,
                jobs_in_queue = EXCLUDED.jobs_in_queue,
                last_heartbeat_at = NOW();
        END LOOP;
    END IF;

    INSERT INTO public.tb_agent_sync_logs (shop_id, sync_type, subscription_allowed, settings_version)
    VALUES (p_shop_id, 'HEARTBEAT', v_sub_allowed, v_shop.settings_version);

    SELECT COALESCE(jsonb_agg(
        jsonb_build_object(
            'id', sp.id,
            'os_printer_name', sp.os_printer_name,
            'display_name', sp.display_name,
            'priority', sp.priority,
            'is_color', sp.is_color,
            'supported_paper_sizes', sp.supported_paper_sizes,
            'supports_duplex', sp.supports_duplex,
            'max_queue_threshold', sp.max_queue_threshold,
            'is_enabled', sp.is_enabled,
            'is_default_fallback', sp.is_default_fallback
        ) ORDER BY sp.priority ASC
    ), '[]'::jsonb)
    INTO v_printers_out
    FROM public.tb_shop_printers sp
    WHERE sp.shop_id = p_shop_id;

    RETURN jsonb_build_object(
        'shop_id', v_shop.id,
        'shop_code', v_shop.shop_code,
        'shop_name', v_shop.shop_name,
        'subscription_allowed', v_sub_allowed,
        'settings_version', v_shop.settings_version,
        'job_id_mode', v_shop.job_id_mode,
        'printers', v_printers_out
    );
END;
$$;

-- Windows Desktop Agent: Fetch FIFO Approved Jobs waiting to print
CREATE OR REPLACE FUNCTION public.pr_agent_fetch_approved_jobs(
    p_shop_id    UUID,
    p_raw_secret TEXT
)
RETURNS TABLE (
    job_id                  UUID,
    token_number            INT,
    customer_display_label  TEXT,
    total_pages             INT,
    copies                  INT,
    is_color                BOOLEAN,
    is_duplex               BOOLEAN,
    paper_size              TEXT,
    page_orientation        TEXT,
    quality_preset          TEXT,
    job_id_mode             TEXT,
    files                   JSONB
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_shop RECORD;
BEGIN
    IF NOT public.pr_verify_agent_secret(p_shop_id, p_raw_secret) THEN
        RAISE EXCEPTION 'Unauthorized Windows Print Agent.';
    END IF;

    SELECT * INTO v_shop FROM public.tb_shops WHERE id = p_shop_id;

    IF NOT (v_shop.is_active AND public.pr_is_vendor_subscription_active(v_shop.vendor_id)) THEN
        RAISE EXCEPTION 'Vendor subscription is inactive or expired. Printing locked.';
    END IF;

    RETURN QUERY
    SELECT
        j.id,
        j.token_number,
        j.customer_display_label,
        j.total_pages,
        j.copies,
        j.is_color,
        j.is_duplex,
        j.paper_size,
        j.page_orientation,
        j.quality_preset,
        v_shop.job_id_mode,
        COALESCE(
            (
                SELECT jsonb_agg(
                    jsonb_build_object(
                        'file_id', f.id,
                        'file_order', f.file_order,
                        'original_filename', f.original_filename,
                        'stored_format', f.stored_format,
                        'storage_bucket', f.storage_bucket,
                        'storage_path', f.storage_path,
                        'layout_spec', f.layout_spec
                    ) ORDER BY f.file_order ASC
                )
                FROM public.tb_print_job_files f
                WHERE f.job_id = j.id AND f.storage_status = 'ACTIVE'
            ),
            '[]'::jsonb
        )
    FROM public.tb_print_jobs j
    WHERE j.shop_id = p_shop_id
      AND j.status = 'APPROVED'
    ORDER BY j.queue_position_ts ASC;
END;
$$;

-- Windows Desktop Agent: Atomic claim APPROVED -> PRINTING (prevents duplicate printing!)
CREATE OR REPLACE FUNCTION public.pr_claim_print_job_for_agent(
    p_shop_id      UUID,
    p_raw_secret   TEXT,
    p_job_id       UUID,
    p_printer_name TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_printer_id UUID;
    v_updated INT;
BEGIN
    IF NOT public.pr_verify_agent_secret(p_shop_id, p_raw_secret) THEN
        RAISE EXCEPTION 'Unauthorized Windows Print Agent.';
    END IF;

    SELECT id INTO v_printer_id
    FROM public.tb_shop_printers
    WHERE shop_id = p_shop_id AND os_printer_name = p_printer_name
    LIMIT 1;

    UPDATE public.tb_print_jobs
    SET status = 'PRINTING',
        assigned_printer_id = v_printer_id,
        assigned_printer_name = p_printer_name,
        printing_started_at = NOW(),
        updated_at = NOW()
    WHERE id = p_job_id
      AND shop_id = p_shop_id
      AND status = 'APPROVED';

    GET DIAGNOSTICS v_updated = ROW_COUNT;
    RETURN v_updated = 1;
END;
$$;

-- Windows Desktop Agent: Mark COMPLETED & purge ephemeral file pointers
CREATE OR REPLACE FUNCTION public.pr_complete_print_job_from_agent(
    p_shop_id      UUID,
    p_raw_secret   TEXT,
    p_job_id       UUID,
    p_printer_name TEXT DEFAULT NULL
)
RETURNS TABLE (storage_bucket TEXT, storage_path TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
    IF NOT public.pr_verify_agent_secret(p_shop_id, p_raw_secret) THEN
        RAISE EXCEPTION 'Unauthorized Windows Print Agent.';
    END IF;

    UPDATE public.tb_print_jobs
    SET status = 'COMPLETED',
        assigned_printer_name = COALESCE(p_printer_name, assigned_printer_name),
        completed_at = NOW(),
        updated_at = NOW()
    WHERE id = p_job_id
      AND shop_id = p_shop_id
      AND status IN ('PRINTING','APPROVED');

    RETURN QUERY
    UPDATE public.tb_print_job_files
    SET storage_status = 'PURGED',
        purged_at = NOW()
    WHERE job_id = p_job_id
      AND shop_id = p_shop_id
      AND storage_status = 'ACTIVE'
    RETURNING tb_print_job_files.storage_bucket, tb_print_job_files.storage_path;
END;
$$;

CREATE OR REPLACE FUNCTION public.pr_fail_print_job_from_agent(
    p_shop_id    UUID,
    p_raw_secret TEXT,
    p_job_id     UUID,
    p_reason     TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
    IF NOT public.pr_verify_agent_secret(p_shop_id, p_raw_secret) THEN
        RAISE EXCEPTION 'Unauthorized Windows Print Agent.';
    END IF;

    UPDATE public.tb_print_jobs
    SET status = 'FAILED',
        failure_reason = p_reason,
        updated_at = NOW()
    WHERE id = p_job_id
      AND shop_id = p_shop_id
      AND status IN ('PRINTING','APPROVED');
END;
$$;

-- Ephemeral Storage Auto-Purge & 15-Minute Expiry Cleanup Job
CREATE OR REPLACE FUNCTION public.pr_cleanup_stale_print_files()
RETURNS TABLE (expired_jobs_count INT, purged_objects_count INT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, storage
AS $$
DECLARE
    v_expired INT := 0;
    v_purged INT := 0;
BEGIN
    -- 1. Expire abandoned PENDING_APPROVAL jobs past expires_at (default 15 mins)
    WITH expired AS (
        UPDATE public.tb_print_jobs
        SET status = 'EXPIRED',
            updated_at = NOW()
        WHERE status = 'PENDING_APPROVAL'
          AND expires_at < NOW()
        RETURNING id
    )
    SELECT COUNT(*) INTO v_expired FROM expired;

    -- 2. Mark active file metadata for completed/failed/expired/cancelled jobs as EXPIRED/PURGED
    UPDATE public.tb_print_job_files f
    SET storage_status = CASE WHEN j.status = 'COMPLETED' THEN 'PURGED' ELSE 'EXPIRED' END,
        purged_at = NOW()
    FROM public.tb_print_jobs j
    WHERE f.job_id = j.id
      AND f.storage_status = 'ACTIVE'
      AND (
          j.status IN ('COMPLETED','FAILED','EXPIRED','CANCELLED','REVERSED')
          OR j.expires_at < NOW()
      );

    -- 3. Remove matching objects from storage.objects bucket ephemeral-print-jobs
    WITH deleted_objs AS (
        DELETE FROM storage.objects o
        USING public.tb_print_job_files f
        WHERE o.bucket_id = f.storage_bucket
          AND o.name = f.storage_path
          AND f.storage_status IN ('PURGED','EXPIRED')
        RETURNING o.id
    )
    SELECT COUNT(*) INTO v_purged FROM deleted_objs;

    RETURN QUERY SELECT v_expired, v_purged;
END;
$$;

-- ============================================================================
-- SECTION 6: TRIGGERS (trg_*)
-- ============================================================================

DROP TRIGGER IF EXISTS trg_tb_platform_admins_updated_at ON public.tb_platform_admins;
CREATE TRIGGER trg_tb_platform_admins_updated_at BEFORE UPDATE ON public.tb_platform_admins FOR EACH ROW EXECUTE FUNCTION public.pr_trg_set_updated_at();

DROP TRIGGER IF EXISTS trg_tb_platform_plans_updated_at ON public.tb_platform_plans;
CREATE TRIGGER trg_tb_platform_plans_updated_at BEFORE UPDATE ON public.tb_platform_plans FOR EACH ROW EXECUTE FUNCTION public.pr_trg_set_updated_at();

DROP TRIGGER IF EXISTS trg_tb_vendors_updated_at ON public.tb_vendors;
CREATE TRIGGER trg_tb_vendors_updated_at BEFORE UPDATE ON public.tb_vendors FOR EACH ROW EXECUTE FUNCTION public.pr_trg_set_updated_at();

DROP TRIGGER IF EXISTS trg_tb_vendors_seed_defaults ON public.tb_vendors;
CREATE TRIGGER trg_tb_vendors_seed_defaults AFTER INSERT ON public.tb_vendors FOR EACH ROW EXECUTE FUNCTION public.pr_trg_seed_vendor_defaults();

DROP TRIGGER IF EXISTS trg_tb_vendor_subscriptions_updated_at ON public.tb_vendor_subscriptions;
CREATE TRIGGER trg_tb_vendor_subscriptions_updated_at BEFORE UPDATE ON public.tb_vendor_subscriptions FOR EACH ROW EXECUTE FUNCTION public.pr_trg_set_updated_at();

DROP TRIGGER IF EXISTS trg_tb_vendor_subscriptions_post_gl ON public.tb_vendor_subscriptions;
CREATE TRIGGER trg_tb_vendor_subscriptions_post_gl AFTER INSERT ON public.tb_vendor_subscriptions FOR EACH ROW EXECUTE FUNCTION public.pr_trg_platform_subscription_gl();

DROP TRIGGER IF EXISTS trg_tb_platform_payments_rollup ON public.tb_platform_payments;
CREATE TRIGGER trg_tb_platform_payments_rollup AFTER INSERT ON public.tb_platform_payments FOR EACH ROW EXECUTE FUNCTION public.pr_trg_platform_payment_rollup();

DROP TRIGGER IF EXISTS trg_tb_platform_gl_entries_immutable ON public.tb_platform_gl_entries;
CREATE TRIGGER trg_tb_platform_gl_entries_immutable BEFORE UPDATE OR DELETE ON public.tb_platform_gl_entries FOR EACH ROW EXECUTE FUNCTION public.pr_trg_prevent_gl_mutation();

DROP TRIGGER IF EXISTS trg_tb_shops_updated_at ON public.tb_shops;
CREATE TRIGGER trg_tb_shops_updated_at BEFORE UPDATE ON public.tb_shops FOR EACH ROW EXECUTE FUNCTION public.pr_trg_set_updated_at();

DROP TRIGGER IF EXISTS trg_tb_shops_enforce_plan_limit ON public.tb_shops;
CREATE TRIGGER trg_tb_shops_enforce_plan_limit BEFORE INSERT OR UPDATE OF vendor_id ON public.tb_shops FOR EACH ROW EXECUTE FUNCTION public.pr_trg_enforce_shop_limit();

DROP TRIGGER IF EXISTS trg_tb_shops_bump_version ON public.tb_shops;
CREATE TRIGGER trg_tb_shops_bump_version BEFORE UPDATE ON public.tb_shops FOR EACH ROW EXECUTE FUNCTION public.pr_trg_bump_shop_settings_version();

DROP TRIGGER IF EXISTS trg_tb_shop_printers_updated_at ON public.tb_shop_printers;
CREATE TRIGGER trg_tb_shop_printers_updated_at BEFORE UPDATE ON public.tb_shop_printers FOR EACH ROW EXECUTE FUNCTION public.pr_trg_set_updated_at();

DROP TRIGGER IF EXISTS trg_tb_shop_printers_bump_version ON public.tb_shop_printers;
CREATE TRIGGER trg_tb_shop_printers_bump_version AFTER INSERT OR UPDATE OF priority, is_color, supported_paper_sizes, supports_duplex, max_queue_threshold, is_enabled, is_default_fallback OR DELETE ON public.tb_shop_printers FOR EACH ROW EXECUTE FUNCTION public.pr_trg_bump_shop_settings_version();

DROP TRIGGER IF EXISTS trg_tb_vendor_roles_updated_at ON public.tb_vendor_roles;
CREATE TRIGGER trg_tb_vendor_roles_updated_at BEFORE UPDATE ON public.tb_vendor_roles FOR EACH ROW EXECUTE FUNCTION public.pr_trg_set_updated_at();

DROP TRIGGER IF EXISTS trg_tb_vendor_coa_defaults ON public.tb_vendor_coa;
CREATE TRIGGER trg_tb_vendor_coa_defaults BEFORE INSERT ON public.tb_vendor_coa FOR EACH ROW EXECUTE FUNCTION public.pr_trg_coa_defaults();

DROP TRIGGER IF EXISTS trg_tb_vendor_coa_updated_at ON public.tb_vendor_coa;
CREATE TRIGGER trg_tb_vendor_coa_updated_at BEFORE UPDATE ON public.tb_vendor_coa FOR EACH ROW EXECUTE FUNCTION public.pr_trg_set_updated_at();

DROP TRIGGER IF EXISTS trg_tb_vendor_users_updated_at ON public.tb_vendor_users;
CREATE TRIGGER trg_tb_vendor_users_updated_at BEFORE UPDATE ON public.tb_vendor_users FOR EACH ROW EXECUTE FUNCTION public.pr_trg_set_updated_at();

DROP TRIGGER IF EXISTS trg_tb_vendor_gl_entries_immutable ON public.tb_vendor_gl_entries;
CREATE TRIGGER trg_tb_vendor_gl_entries_immutable BEFORE UPDATE OR DELETE ON public.tb_vendor_gl_entries FOR EACH ROW EXECUTE FUNCTION public.pr_trg_prevent_gl_mutation();

DROP TRIGGER IF EXISTS trg_tb_print_jobs_assign_token ON public.tb_print_jobs;
CREATE TRIGGER trg_tb_print_jobs_assign_token BEFORE INSERT ON public.tb_print_jobs FOR EACH ROW EXECUTE FUNCTION public.pr_trg_assign_daily_token();

DROP TRIGGER IF EXISTS trg_tb_print_jobs_updated_at ON public.tb_print_jobs;
CREATE TRIGGER trg_tb_print_jobs_updated_at BEFORE UPDATE ON public.tb_print_jobs FOR EACH ROW EXECUTE FUNCTION public.pr_trg_set_updated_at();

-- ============================================================================
-- SECTION 7: OPTIMIZED REPORTING & ANALYTICAL VIEWS (vw_*)
-- ============================================================================

-- 1. Live FIFO Queue View for Cashiers (Name - Code identification)
CREATE OR REPLACE VIEW public.vw_vendor_queue_fifo AS
SELECT
    j.id AS job_id,
    j.vendor_id,
    j.shop_id,
    s.shop_code,
    s.shop_name,
    j.token_date,
    j.token_number,
    j.customer_name,
    j.customer_display_label,
    j.status,
    j.payment_mode,
    j.payment_status,
    j.total_pages,
    j.color_pages,
    j.bw_pages,
    j.copies,
    j.is_color,
    j.is_duplex,
    j.paper_size,
    j.page_orientation,
    j.quality_preset,
    j.gross_amount,
    j.discount_amount,
    j.net_payable,
    j.assigned_printer_name,
    j.failure_reason,
    j.queue_position_ts,
    j.expires_at,
    GREATEST(EXTRACT(EPOCH FROM (NOW() - j.queue_position_ts))::INT, 0) AS waiting_seconds,
    (SELECT COUNT(*) FROM public.tb_print_job_files f WHERE f.job_id = j.id) AS file_count,
    (SELECT STRING_AGG(DISTINCT f.source_format, ', ') FROM public.tb_print_job_files f WHERE f.job_id = j.id) AS source_formats,
    j.created_at
FROM public.tb_print_jobs j
JOIN public.tb_shops s ON s.id = j.shop_id
WHERE j.status IN ('PENDING_APPROVAL','APPROVED','PRINTING','FAILED')
ORDER BY j.queue_position_ts ASC;

-- 2. Single-Level Chart of Accounts Live Balances (Vendor GL)
CREATE OR REPLACE VIEW public.vw_vendor_coa_balances AS
SELECT
    c.id AS account_id,
    c.vendor_id,
    c.account_code,
    c.account_name,
    c.account_category,
    c.normal_balance,
    c.opening_balance,
    COALESCE(SUM(g.debit), 0.00) AS total_debits,
    COALESCE(SUM(g.credit), 0.00) AS total_credits,
    CASE
        WHEN c.normal_balance = 'DEBIT'
            THEN c.opening_balance + COALESCE(SUM(g.debit), 0.00) - COALESCE(SUM(g.credit), 0.00)
        ELSE
            c.opening_balance + COALESCE(SUM(g.credit), 0.00) - COALESCE(SUM(g.debit), 0.00)
    END AS current_balance,
    c.is_active
FROM public.tb_vendor_coa c
LEFT JOIN public.tb_vendor_gl_entries g ON g.account_id = c.id
GROUP BY c.id;

-- 3. Vendor Single-Voucher Chronological Receipts & Payments Ledger
CREATE OR REPLACE VIEW public.vw_vendor_voucher_ledger AS
SELECT
    v.id AS voucher_id,
    v.vendor_id,
    v.shop_id,
    s.shop_name,
    v.voucher_no,
    v.voucher_type,
    v.voucher_date,
    v.voucher_timestamp,
    cb.account_code AS cash_bank_code,
    cb.account_name AS cash_bank_account,
    ca.account_code AS counter_code,
    ca.account_name AS counter_account,
    v.gross_amount,
    v.discount_amount,
    v.net_amount,
    v.payment_channel,
    v.party_name,
    v.narration,
    v.print_job_id,
    pj.customer_display_label,
    vu.full_name AS created_by_name,
    v.is_reversed,
    v.reversal_of_voucher_id,
    v.reversed_by_voucher_id,
    v.reversal_reason,
    v.created_at
FROM public.tb_vendor_vouchers v
JOIN public.tb_shops s ON s.id = v.shop_id
JOIN public.tb_vendor_coa cb ON cb.id = v.cash_bank_account_id
JOIN public.tb_vendor_coa ca ON ca.id = v.counter_account_id
LEFT JOIN public.tb_print_jobs pj ON pj.id = v.print_job_id
LEFT JOIN public.tb_vendor_users vu ON vu.id = v.created_by_user_id;

-- 4. Daily Vendor Financial & Operational Summary (GL-accurate Receipts/Payments + Print Volume)
CREATE OR REPLACE VIEW public.vw_vendor_daily_financials AS
WITH gl_cash AS (
    SELECT
        g.vendor_id,
        g.shop_id,
        g.entry_date AS summary_date,
        COALESCE(SUM(CASE WHEN c.account_category IN ('CASH','BANK_WALLET') THEN g.debit ELSE 0 END), 0.00) AS total_receipts,
        COALESCE(SUM(CASE WHEN c.account_category IN ('CASH','BANK_WALLET') THEN g.credit ELSE 0 END), 0.00) AS total_payments,
        COALESCE(SUM(CASE WHEN c.account_category = 'CASH' THEN g.debit - g.credit ELSE 0 END), 0.00) AS net_cash_drawer_change,
        COALESCE(SUM(CASE WHEN c.account_category = 'BANK_WALLET' THEN g.debit - g.credit ELSE 0 END), 0.00) AS net_bank_wallet_change
    FROM public.tb_vendor_gl_entries g
    JOIN public.tb_vendor_coa c ON c.id = g.account_id
    GROUP BY g.vendor_id, g.shop_id, g.entry_date
),
print_stats AS (
    SELECT
        j.vendor_id,
        j.shop_id,
        j.completed_at::DATE AS summary_date,
        COUNT(*) AS completed_jobs,
        COALESCE(SUM(j.bw_pages * j.copies), 0) AS total_bw_pages,
        COALESCE(SUM(j.color_pages * j.copies), 0) AS total_color_pages,
        COALESCE(SUM(j.discount_amount), 0.00) AS total_discounts,
        COALESCE(SUM(CASE WHEN j.payment_mode = 'CASH' THEN j.net_payable ELSE 0 END), 0.00) AS cash_print_sales,
        COALESCE(SUM(CASE WHEN j.payment_mode = 'ONLINE_GATEWAY' THEN j.net_payable ELSE 0 END), 0.00) AS online_print_sales
    FROM public.tb_print_jobs j
    WHERE j.status = 'COMPLETED'
      AND j.completed_at IS NOT NULL
    GROUP BY j.vendor_id, j.shop_id, j.completed_at::DATE
)
SELECT
    COALESCE(gl.vendor_id, ps.vendor_id) AS vendor_id,
    COALESCE(gl.shop_id, ps.shop_id) AS shop_id,
    COALESCE(gl.summary_date, ps.summary_date) AS summary_date,
    COALESCE(ps.completed_jobs, 0) AS completed_jobs,
    COALESCE(ps.total_bw_pages, 0) AS total_bw_pages,
    COALESCE(ps.total_color_pages, 0) AS total_color_pages,
    COALESCE(ps.total_discounts, 0.00) AS total_discounts,
    COALESCE(ps.cash_print_sales, 0.00) AS cash_print_sales,
    COALESCE(ps.online_print_sales, 0.00) AS online_print_sales,
    COALESCE(gl.total_receipts, 0.00) AS total_receipts,
    COALESCE(gl.total_payments, 0.00) AS total_payments,
    COALESCE(gl.total_receipts, 0.00) - COALESCE(gl.total_payments, 0.00) AS net_cashflow,
    COALESCE(gl.net_cash_drawer_change, 0.00) AS net_cash_drawer_change,
    COALESCE(gl.net_bank_wallet_change, 0.00) AS net_bank_wallet_change
FROM gl_cash gl
FULL OUTER JOIN print_stats ps
  ON ps.vendor_id = gl.vendor_id
 AND ps.shop_id = gl.shop_id
 AND ps.summary_date = gl.summary_date;

-- 5. Weekly Vendor Financials
CREATE OR REPLACE VIEW public.vw_vendor_weekly_financials AS
SELECT
    vendor_id,
    shop_id,
    DATE_TRUNC('week', summary_date)::DATE AS week_start_date,
    SUM(completed_jobs) AS completed_jobs,
    SUM(total_bw_pages) AS total_bw_pages,
    SUM(total_color_pages) AS total_color_pages,
    SUM(total_discounts) AS total_discounts,
    SUM(cash_print_sales) AS cash_print_sales,
    SUM(online_print_sales) AS online_print_sales,
    SUM(total_receipts) AS total_receipts,
    SUM(total_payments) AS total_payments,
    SUM(net_cashflow) AS net_cashflow
FROM public.vw_vendor_daily_financials
GROUP BY vendor_id, shop_id, DATE_TRUNC('week', summary_date)::DATE;

-- 6. Monthly Vendor Financials
CREATE OR REPLACE VIEW public.vw_vendor_monthly_financials AS
SELECT
    vendor_id,
    shop_id,
    DATE_TRUNC('month', summary_date)::DATE AS month_start_date,
    TO_CHAR(summary_date, 'YYYY-MM') AS year_month,
    SUM(completed_jobs) AS completed_jobs,
    SUM(total_bw_pages) AS total_bw_pages,
    SUM(total_color_pages) AS total_color_pages,
    SUM(total_discounts) AS total_discounts,
    SUM(cash_print_sales) AS cash_print_sales,
    SUM(online_print_sales) AS online_print_sales,
    SUM(total_receipts) AS total_receipts,
    SUM(total_payments) AS total_payments,
    SUM(net_cashflow) AS net_cashflow
FROM public.vw_vendor_daily_financials
GROUP BY vendor_id, shop_id, DATE_TRUNC('month', summary_date)::DATE, TO_CHAR(summary_date, 'YYYY-MM');

-- 7. Vendor Peak Time Analysis (Hourly & Day-of-Week distribution)
CREATE OR REPLACE VIEW public.vw_vendor_peak_hours AS
SELECT
    j.vendor_id,
    j.shop_id,
    EXTRACT(DOW FROM j.created_at)::INT AS day_of_week, -- 0=Sun..6=Sat
    EXTRACT(HOUR FROM j.created_at)::INT AS hour_of_day, -- 0..23
    COUNT(*) AS total_jobs_submitted,
    COUNT(*) FILTER (WHERE j.status = 'COMPLETED') AS completed_jobs,
    COALESCE(SUM(j.total_pages * j.copies) FILTER (WHERE j.status = 'COMPLETED'), 0) AS total_pages_printed,
    COALESCE(SUM(j.net_payable) FILTER (WHERE j.status = 'COMPLETED'), 0.00) AS total_revenue
FROM public.tb_print_jobs j
GROUP BY j.vendor_id, j.shop_id, EXTRACT(DOW FROM j.created_at)::INT, EXTRACT(HOUR FROM j.created_at)::INT;

-- 8. Platform Subscription Status & Vendor Shop Entitlement View
CREATE OR REPLACE VIEW public.vw_platform_vendor_subscription_status AS
SELECT
    v.id AS vendor_id,
    v.vendor_code,
    v.business_name,
    v.owner_name,
    v.is_active AS vendor_active,
    p.plan_code,
    p.plan_name,
    COALESCE(v.custom_max_shops, p.max_shops, 1) AS max_shops_allowed,
    (SELECT COUNT(*) FROM public.tb_shops s WHERE s.vendor_id = v.id AND s.is_active = TRUE) AS active_shops_count,
    sub.id AS latest_subscription_id,
    sub.billing_cycle_label,
    sub.start_date,
    sub.end_date,
    sub.grace_until,
    sub.status AS subscription_status,
    sub.agreed_amount,
    sub.discount_amount,
    sub.net_payable,
    sub.paid_amount,
    sub.balance_amount,
    public.pr_is_vendor_subscription_active(v.id) AS is_service_allowed
FROM public.tb_vendors v
LEFT JOIN public.tb_platform_plans p ON p.id = v.current_plan_id
LEFT JOIN LATERAL (
    SELECT s.*
    FROM public.tb_vendor_subscriptions s
    WHERE s.vendor_id = v.id
    ORDER BY s.end_date DESC, s.created_at DESC
    LIMIT 1
) sub ON TRUE;

-- 9. Separate Platform Receiving & Vendor Balance Ledger (Super-Admin Only!)
CREATE OR REPLACE VIEW public.vw_platform_receiving_ledger AS
SELECT
    v.id AS vendor_id,
    v.vendor_code,
    v.business_name,
    sub.id AS subscription_id,
    p.plan_name,
    sub.billing_cycle_label,
    sub.start_date,
    sub.end_date,
    sub.status AS subscription_status,
    sub.agreed_amount,
    sub.discount_amount,
    sub.net_payable,
    sub.paid_amount,
    sub.balance_amount AS subscription_balance_due,
    SUM(sub.balance_amount) OVER (PARTITION BY v.id) AS vendor_total_balance_due,
    (
        SELECT COUNT(*)
        FROM public.tb_platform_payments pp
        WHERE pp.subscription_id = sub.id
          AND pp.payment_method <> 'REVERSAL'
          AND pp.is_reversed = FALSE
    ) AS active_payment_count,
    (
        SELECT MAX(pp.received_at)
        FROM public.tb_platform_payments pp
        WHERE pp.subscription_id = sub.id
    ) AS last_payment_at
FROM public.tb_vendor_subscriptions sub
JOIN public.tb_vendors v ON v.id = sub.vendor_id
JOIN public.tb_platform_plans p ON p.id = sub.plan_id
WHERE sub.status <> 'CANCELLED';

-- 10. Windows Desktop Agent Sync Snapshot View
CREATE OR REPLACE VIEW public.vw_agent_shop_sync AS
SELECT
    s.id AS shop_id,
    s.vendor_id,
    s.shop_code,
    s.shop_name,
    s.settings_version,
    s.job_id_mode,
    s.per_page_bw,
    s.per_page_color,
    s.is_active AS shop_active,
    public.pr_is_vendor_subscription_active(s.vendor_id) AS subscription_allowed,
    s.agent_last_seen_at,
    s.agent_version,
    COALESCE(
        (
            SELECT jsonb_agg(
                jsonb_build_object(
                    'id', sp.id,
                    'os_printer_name', sp.os_printer_name,
                    'display_name', sp.display_name,
                    'priority', sp.priority,
                    'is_color', sp.is_color,
                    'supported_paper_sizes', sp.supported_paper_sizes,
                    'supports_duplex', sp.supports_duplex,
                    'max_queue_threshold', sp.max_queue_threshold,
                    'is_enabled', sp.is_enabled,
                    'is_default_fallback', sp.is_default_fallback,
                    'spooler_status', sp.spooler_status,
                    'work_offline', sp.work_offline,
                    'jobs_in_queue', sp.jobs_in_queue
                ) ORDER BY sp.priority ASC
            )
            FROM public.tb_shop_printers sp
            WHERE sp.shop_id = s.id
        ),
        '[]'::jsonb
    ) AS printers
FROM public.tb_shops s;
