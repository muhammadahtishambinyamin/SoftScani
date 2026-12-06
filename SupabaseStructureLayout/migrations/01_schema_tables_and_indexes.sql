-- ============================================================================
-- SoftScani Database Migration 01: Core Schema, Tables, Indexes & Seed Catalogs
-- Target: PostgreSQL 17+ / Supabase
-- Conventions:
--   Tables    : tb_*
--   Views     : vw_*  (defined in 02)
--   Triggers  : trg_* (defined in 02)
--   Functions : pr_*  (defined in 02)
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp" WITH SCHEMA extensions;

-- Best-effort pg_cron enablement (depends on Supabase project permissions)
DO $$
BEGIN
    CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;
EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'pg_cron extension not enabled automatically (%). Use Edge/external cron to call public.pr_cleanup_stale_print_files().', SQLERRM;
END $$;

-- ============================================================================
-- SECTION 1: PLATFORM SUPER-ADMIN, PLANS, VENDORS & SEPARATE PLATFORM LEDGER
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.tb_platform_admins (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    auth_user_id    UUID UNIQUE NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    full_name       TEXT NOT NULL,
    email           TEXT UNIQUE NOT NULL,
    is_active       BOOLEAN NOT NULL DEFAULT TRUE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.tb_platform_plans (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    plan_code               TEXT UNIQUE NOT NULL,
    plan_name               TEXT NOT NULL,
    description             TEXT,
    billing_cycle_days      INT NOT NULL DEFAULT 30 CHECK (billing_cycle_days > 0),
    base_monthly_fee        NUMERIC(12,2) NOT NULL DEFAULT 0.00 CHECK (base_monthly_fee >= 0),
    commission_percent      NUMERIC(5,2) NOT NULL DEFAULT 0.00 CHECK (commission_percent >= 0 AND commission_percent <= 100),
    max_shops               INT NOT NULL DEFAULT 1 CHECK (max_shops >= 1),
    max_users_per_shop      INT NOT NULL DEFAULT 3 CHECK (max_users_per_shop >= 1),
    monthly_page_limit      INT NULL CHECK (monthly_page_limit IS NULL OR monthly_page_limit > 0),
    allow_online_payments   BOOLEAN NOT NULL DEFAULT TRUE,
    allow_custom_branding   BOOLEAN NOT NULL DEFAULT FALSE,
    is_active               BOOLEAN NOT NULL DEFAULT TRUE,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.tb_vendors (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    vendor_code         TEXT UNIQUE NOT NULL,
    business_name       TEXT NOT NULL,
    owner_name          TEXT NOT NULL,
    owner_auth_user_id  UUID UNIQUE REFERENCES auth.users(id) ON DELETE SET NULL,
    email               TEXT,
    phone               TEXT,
    city                TEXT,
    address             TEXT,
    current_plan_id     UUID REFERENCES public.tb_platform_plans(id) ON DELETE RESTRICT,
    custom_max_shops    INT NULL CHECK (custom_max_shops IS NULL OR custom_max_shops >= 1),
    is_active           BOOLEAN NOT NULL DEFAULT TRUE,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_tb_vendors_owner_auth
    ON public.tb_vendors(owner_auth_user_id) WHERE owner_auth_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_tb_vendors_active
    ON public.tb_vendors(is_active, created_at DESC);

-- Subscriptions: start_date, end_date, and status are updated MANUALLY by Super-Admin.
-- Payments update paid_amount & balance_amount ONLY and never alter start_date/end_date.
CREATE TABLE IF NOT EXISTS public.tb_vendor_subscriptions (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    vendor_id               UUID NOT NULL REFERENCES public.tb_vendors(id) ON DELETE CASCADE,
    plan_id                 UUID NOT NULL REFERENCES public.tb_platform_plans(id) ON DELETE RESTRICT,
    billing_cycle_label     TEXT NOT NULL,
    agreed_amount           NUMERIC(12,2) NOT NULL CHECK (agreed_amount >= 0),
    discount_amount         NUMERIC(12,2) NOT NULL DEFAULT 0.00 CHECK (discount_amount >= 0),
    net_payable             NUMERIC(12,2) GENERATED ALWAYS AS (GREATEST(agreed_amount - discount_amount, 0)) STORED,
    paid_amount             NUMERIC(12,2) NOT NULL DEFAULT 0.00,
    balance_amount          NUMERIC(12,2) GENERATED ALWAYS AS (GREATEST(agreed_amount - discount_amount, 0) - paid_amount) STORED,
    start_date              DATE NOT NULL,
    end_date                DATE NOT NULL,
    grace_until             DATE NULL,
    status                  TEXT NOT NULL DEFAULT 'ACTIVE'
                            CHECK (status IN ('ACTIVE','GRACE_PERIOD','SUSPENDED','EXPIRED','CANCELLED')),
    auto_lock_override      BOOLEAN NOT NULL DEFAULT FALSE,
    notes                   TEXT,
    updated_by_admin_id     UUID REFERENCES public.tb_platform_admins(id) ON DELETE SET NULL,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (end_date >= start_date),
    CHECK (grace_until IS NULL OR grace_until >= end_date)
);

CREATE INDEX IF NOT EXISTS idx_tb_vendor_subscriptions_vendor_status
    ON public.tb_vendor_subscriptions(vendor_id, status, end_date DESC);
CREATE INDEX IF NOT EXISTS idx_tb_vendor_subscriptions_dates
    ON public.tb_vendor_subscriptions(start_date, end_date);

-- Platform-only receiving ledger supporting partial & multi-payments + reversals.
CREATE TABLE IF NOT EXISTS public.tb_platform_payments (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    receipt_number          TEXT UNIQUE NOT NULL,
    vendor_id               UUID NOT NULL REFERENCES public.tb_vendors(id) ON DELETE CASCADE,
    subscription_id         UUID NOT NULL REFERENCES public.tb_vendor_subscriptions(id) ON DELETE RESTRICT,
    amount                  NUMERIC(12,2) NOT NULL,
    payment_method          TEXT NOT NULL
                            CHECK (payment_method IN ('CASH','BANK_TRANSFER','JAZZCASH','EASYPAISA','CARD','ADJUSTMENT','REVERSAL')),
    payment_reference       TEXT,
    received_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    recorded_by_admin_id    UUID REFERENCES public.tb_platform_admins(id) ON DELETE SET NULL,
    is_reversed             BOOLEAN NOT NULL DEFAULT FALSE,
    reversed_payment_id     UUID REFERENCES public.tb_platform_payments(id) ON DELETE RESTRICT,
    reversal_reason         TEXT,
    notes                   TEXT,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (
        (payment_method = 'REVERSAL' AND amount < 0 AND reversed_payment_id IS NOT NULL)
        OR
        (payment_method <> 'REVERSAL' AND amount > 0)
    )
);

CREATE INDEX IF NOT EXISTS idx_tb_platform_payments_vendor
    ON public.tb_platform_payments(vendor_id, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_tb_platform_payments_subscription
    ON public.tb_platform_payments(subscription_id, received_at DESC);

-- Completely separate Platform Receiving GL (isolated from every vendor's GL)
CREATE TABLE IF NOT EXISTS public.tb_platform_gl_entries (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    vendor_id           UUID NOT NULL REFERENCES public.tb_vendors(id) ON DELETE RESTRICT,
    subscription_id     UUID REFERENCES public.tb_vendor_subscriptions(id) ON DELETE RESTRICT,
    platform_payment_id UUID REFERENCES public.tb_platform_payments(id) ON DELETE RESTRICT,
    entry_date          DATE NOT NULL DEFAULT CURRENT_DATE,
    entry_timestamp     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    account_code        TEXT NOT NULL, -- e.g. 1100_PLATFORM_BANK, 1200_VENDOR_RECEIVABLE, 4100_SUBSCRIPTION_REVENUE
    account_name        TEXT NOT NULL,
    debit               NUMERIC(14,2) NOT NULL DEFAULT 0.00 CHECK (debit >= 0),
    credit              NUMERIC(14,2) NOT NULL DEFAULT 0.00 CHECK (credit >= 0),
    description         TEXT NOT NULL,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK ((debit > 0 AND credit = 0) OR (credit > 0 AND debit = 0))
);

CREATE INDEX IF NOT EXISTS idx_tb_platform_gl_vendor_date
    ON public.tb_platform_gl_entries(vendor_id, entry_date DESC);

-- ============================================================================
-- SECTION 2: SHOPS, RATE CARDS, WINDOWS AGENT SYNC & MULTI-PRINTER ENGINE
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.tb_shops (
    id                              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    vendor_id                       UUID NOT NULL REFERENCES public.tb_vendors(id) ON DELETE CASCADE,
    shop_code                       TEXT UNIQUE NOT NULL,
    shop_name                       TEXT NOT NULL,
    qr_slug                         TEXT UNIQUE NOT NULL,
    agent_secret_hash               TEXT NOT NULL,
    agent_key_prefix                TEXT NOT NULL,
    per_page_bw                     NUMERIC(10,2) NOT NULL DEFAULT 5.00 CHECK (per_page_bw >= 0),
    per_page_color                  NUMERIC(10,2) NOT NULL DEFAULT 20.00 CHECK (per_page_color >= 0),
    duplex_discount_percent         NUMERIC(5,2) NOT NULL DEFAULT 0.00 CHECK (duplex_discount_percent >= 0 AND duplex_discount_percent <= 100),
    legal_surcharge_per_page        NUMERIC(10,2) NOT NULL DEFAULT 0.00 CHECK (legal_surcharge_per_page >= 0),
    photo_paper_per_page            NUMERIC(10,2) NOT NULL DEFAULT 50.00 CHECK (photo_paper_per_page >= 0),
    supported_paper_sizes           TEXT[] NOT NULL DEFAULT ARRAY['A4','Letter','Legal'],
    job_id_mode                     TEXT NOT NULL DEFAULT 'SCREEN_ONLY'
                                    CHECK (job_id_mode IN ('SCREEN_ONLY','HEADER_STAMP','BANNER_SLIP')),
    online_payment_enabled          BOOLEAN NOT NULL DEFAULT FALSE,
    auto_print_on_online_pay        BOOLEAN NOT NULL DEFAULT TRUE,
    allow_customer_name_optional    BOOLEAN NOT NULL DEFAULT TRUE,
    agent_last_seen_at              TIMESTAMPTZ,
    agent_version                   TEXT,
    agent_machine_name              TEXT,
    settings_version                BIGINT NOT NULL DEFAULT 1,
    is_active                       BOOLEAN NOT NULL DEFAULT TRUE,
    created_at                      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at                      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_tb_shops_vendor_active
    ON public.tb_shops(vendor_id, is_active);

CREATE TABLE IF NOT EXISTS public.tb_shop_printers (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    shop_id                 UUID NOT NULL REFERENCES public.tb_shops(id) ON DELETE CASCADE,
    os_printer_name         TEXT NOT NULL,
    display_name            TEXT NOT NULL,
    priority                INT NOT NULL DEFAULT 1 CHECK (priority >= 1),
    is_color                BOOLEAN NOT NULL DEFAULT FALSE,
    supported_paper_sizes   TEXT[] NOT NULL DEFAULT ARRAY['A4','Letter'],
    supports_duplex         BOOLEAN NOT NULL DEFAULT FALSE,
    max_queue_threshold     INT NOT NULL DEFAULT 5 CHECK (max_queue_threshold >= 1),
    is_enabled              BOOLEAN NOT NULL DEFAULT TRUE,
    is_default_fallback     BOOLEAN NOT NULL DEFAULT FALSE,
    spooler_status          TEXT NOT NULL DEFAULT 'UNKNOWN'
                            CHECK (spooler_status IN ('READY','PRINTING','OFFLINE','PAPER_OUT','ERROR','UNKNOWN')),
    work_offline            BOOLEAN NOT NULL DEFAULT FALSE,
    jobs_in_queue           INT NOT NULL DEFAULT 0 CHECK (jobs_in_queue >= 0),
    last_heartbeat_at       TIMESTAMPTZ,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (shop_id, os_printer_name)
);

-- Optimized index for Multi-Printer Priority Routing Engine
CREATE INDEX IF NOT EXISTS idx_tb_shop_printers_routing
    ON public.tb_shop_printers(shop_id, is_enabled, is_color, priority);

CREATE TABLE IF NOT EXISTS public.tb_agent_sync_logs (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    shop_id                 UUID NOT NULL REFERENCES public.tb_shops(id) ON DELETE CASCADE,
    sync_type               TEXT NOT NULL
                            CHECK (sync_type IN ('HEARTBEAT','SETTINGS_PULL','SUBSCRIPTION_CHECK','PRINTER_DISCOVERY','ERROR')),
    subscription_allowed    BOOLEAN NOT NULL,
    settings_version        BIGINT,
    payload                 JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_tb_agent_sync_logs_shop_time
    ON public.tb_agent_sync_logs(shop_id, created_at DESC);

-- ============================================================================
-- SECTION 3: MULTI-USER RBAC PER VENDOR (MODULE-LEVEL RIGHTS)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.tb_system_modules (
    module_code     TEXT PRIMARY KEY,
    module_name     TEXT NOT NULL,
    category        TEXT NOT NULL,
    description     TEXT,
    sort_order      INT NOT NULL DEFAULT 100
);

CREATE TABLE IF NOT EXISTS public.tb_vendor_roles (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    vendor_id           UUID NOT NULL REFERENCES public.tb_vendors(id) ON DELETE CASCADE,
    role_name           TEXT NOT NULL,
    description         TEXT,
    is_system_default   BOOLEAN NOT NULL DEFAULT FALSE,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (vendor_id, role_name)
);

CREATE TABLE IF NOT EXISTS public.tb_vendor_role_permissions (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    role_id     UUID NOT NULL REFERENCES public.tb_vendor_roles(id) ON DELETE CASCADE,
    module_code TEXT NOT NULL REFERENCES public.tb_system_modules(module_code) ON DELETE CASCADE,
    can_view    BOOLEAN NOT NULL DEFAULT FALSE,
    can_create  BOOLEAN NOT NULL DEFAULT FALSE,
    can_edit    BOOLEAN NOT NULL DEFAULT FALSE,
    can_delete  BOOLEAN NOT NULL DEFAULT FALSE,
    can_approve BOOLEAN NOT NULL DEFAULT FALSE,
    can_reverse BOOLEAN NOT NULL DEFAULT FALSE,
    UNIQUE (role_id, module_code)
);

-- ============================================================================
-- SECTION 4: VENDOR SINGLE-LEVEL COA, ACCOUNT MAPPING, SINGLE VOUCHER & GL
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.tb_vendor_coa (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    vendor_id           UUID NOT NULL REFERENCES public.tb_vendors(id) ON DELETE CASCADE,
    account_code        TEXT NOT NULL,
    account_name        TEXT NOT NULL,
    account_category    TEXT NOT NULL
                        CHECK (account_category IN ('CASH','BANK_WALLET','INCOME','EXPENSE','RECEIVABLE','PAYABLE','EQUITY')),
    normal_balance      TEXT NOT NULL CHECK (normal_balance IN ('DEBIT','CREDIT')),
    opening_balance     NUMERIC(14,2) NOT NULL DEFAULT 0.00,
    is_system_protected BOOLEAN NOT NULL DEFAULT FALSE,
    is_active           BOOLEAN NOT NULL DEFAULT TRUE,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (vendor_id, account_code),
    UNIQUE (vendor_id, account_name)
);

CREATE INDEX IF NOT EXISTS idx_tb_vendor_coa_vendor_cat
    ON public.tb_vendor_coa(vendor_id, account_category, is_active);

CREATE TABLE IF NOT EXISTS public.tb_vendor_account_settings (
    id                              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    vendor_id                       UUID NOT NULL REFERENCES public.tb_vendors(id) ON DELETE CASCADE,
    shop_id                         UUID NULL REFERENCES public.tb_shops(id) ON DELETE CASCADE,
    default_income_account_id       UUID NOT NULL REFERENCES public.tb_vendor_coa(id) ON DELETE RESTRICT,
    default_color_income_account_id UUID NULL REFERENCES public.tb_vendor_coa(id) ON DELETE RESTRICT,
    default_cash_account_id         UUID NOT NULL REFERENCES public.tb_vendor_coa(id) ON DELETE RESTRICT,
    default_bank_account_id         UUID NULL REFERENCES public.tb_vendor_coa(id) ON DELETE RESTRICT,
    default_discount_account_id     UUID NULL REFERENCES public.tb_vendor_coa(id) ON DELETE RESTRICT,
    updated_at                      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE NULLS NOT DISTINCT (vendor_id, shop_id)
);

CREATE TABLE IF NOT EXISTS public.tb_vendor_users (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    vendor_id               UUID NOT NULL REFERENCES public.tb_vendors(id) ON DELETE CASCADE,
    auth_user_id            UUID UNIQUE NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    role_id                 UUID NOT NULL REFERENCES public.tb_vendor_roles(id) ON DELETE RESTRICT,
    default_shop_id         UUID NULL REFERENCES public.tb_shops(id) ON DELETE SET NULL,
    default_cash_account_id UUID NULL REFERENCES public.tb_vendor_coa(id) ON DELETE SET NULL,
    full_name               TEXT NOT NULL,
    email                   TEXT NOT NULL,
    phone                   TEXT,
    is_owner                BOOLEAN NOT NULL DEFAULT FALSE,
    max_discount_percent    NUMERIC(5,2) NOT NULL DEFAULT 100.00 CHECK (max_discount_percent >= 0 AND max_discount_percent <= 100),
    is_active               BOOLEAN NOT NULL DEFAULT TRUE,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_tb_vendor_users_vendor_active
    ON public.tb_vendor_users(vendor_id, is_active);

CREATE TABLE IF NOT EXISTS public.tb_vendor_user_shop_access (
    vendor_user_id  UUID NOT NULL REFERENCES public.tb_vendor_users(id) ON DELETE CASCADE,
    shop_id         UUID NOT NULL REFERENCES public.tb_shops(id) ON DELETE CASCADE,
    PRIMARY KEY (vendor_user_id, shop_id)
);

CREATE TABLE IF NOT EXISTS public.tb_vendor_user_permission_overrides (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    vendor_user_id  UUID NOT NULL REFERENCES public.tb_vendor_users(id) ON DELETE CASCADE,
    module_code     TEXT NOT NULL REFERENCES public.tb_system_modules(module_code) ON DELETE CASCADE,
    can_view        BOOLEAN,
    can_create      BOOLEAN,
    can_edit        BOOLEAN,
    can_delete      BOOLEAN,
    can_approve     BOOLEAN,
    can_reverse     BOOLEAN,
    UNIQUE (vendor_user_id, module_code)
);

-- Single Voucher Table (Print Sales, Manual Receipts, Manual Payments, and Reversals)
CREATE TABLE IF NOT EXISTS public.tb_vendor_vouchers (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    vendor_id               UUID NOT NULL REFERENCES public.tb_vendors(id) ON DELETE CASCADE,
    shop_id                 UUID NOT NULL REFERENCES public.tb_shops(id) ON DELETE CASCADE,
    voucher_no              TEXT NOT NULL,
    voucher_type            TEXT NOT NULL
                            CHECK (voucher_type IN ('RECEIPT','PAYMENT','PRINT_SALE','REVERSAL')),
    voucher_date            DATE NOT NULL DEFAULT CURRENT_DATE,
    voucher_timestamp       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    cash_bank_account_id    UUID NOT NULL REFERENCES public.tb_vendor_coa(id) ON DELETE RESTRICT,
    counter_account_id      UUID NOT NULL REFERENCES public.tb_vendor_coa(id) ON DELETE RESTRICT,
    discount_account_id     UUID NULL REFERENCES public.tb_vendor_coa(id) ON DELETE RESTRICT,
    gross_amount            NUMERIC(14,2) NOT NULL CHECK (gross_amount >= 0),
    discount_amount         NUMERIC(14,2) NOT NULL DEFAULT 0.00 CHECK (discount_amount >= 0),
    net_amount              NUMERIC(14,2) GENERATED ALWAYS AS (GREATEST(gross_amount - discount_amount, 0)) STORED,
    payment_channel         TEXT NOT NULL DEFAULT 'CASH'
                            CHECK (payment_channel IN ('CASH','BANK_TRANSFER','JAZZCASH','EASYPAISA','CARD','OTHER')),
    party_name              TEXT,
    narration               TEXT,
    print_job_id            UUID NULL,
    created_by_user_id      UUID NULL REFERENCES public.tb_vendor_users(id) ON DELETE SET NULL,
    is_reversed             BOOLEAN NOT NULL DEFAULT FALSE,
    reversed_by_voucher_id  UUID NULL REFERENCES public.tb_vendor_vouchers(id) ON DELETE SET NULL,
    reversal_of_voucher_id  UUID NULL REFERENCES public.tb_vendor_vouchers(id) ON DELETE RESTRICT,
    reversal_reason         TEXT,
    reversed_at             TIMESTAMPTZ,
    reversed_by_user_id     UUID NULL REFERENCES public.tb_vendor_users(id) ON DELETE SET NULL,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (vendor_id, voucher_no),
    CHECK (discount_amount <= gross_amount)
);

CREATE INDEX IF NOT EXISTS idx_tb_vendor_vouchers_reporting
    ON public.tb_vendor_vouchers(vendor_id, shop_id, voucher_date DESC, voucher_type);
CREATE INDEX IF NOT EXISTS idx_tb_vendor_vouchers_print_job
    ON public.tb_vendor_vouchers(print_job_id) WHERE print_job_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.tb_vendor_gl_entries (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    vendor_id       UUID NOT NULL REFERENCES public.tb_vendors(id) ON DELETE CASCADE,
    shop_id         UUID NOT NULL REFERENCES public.tb_shops(id) ON DELETE CASCADE,
    voucher_id      UUID NOT NULL REFERENCES public.tb_vendor_vouchers(id) ON DELETE RESTRICT,
    account_id      UUID NOT NULL REFERENCES public.tb_vendor_coa(id) ON DELETE RESTRICT,
    entry_date      DATE NOT NULL,
    entry_timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    debit           NUMERIC(14,2) NOT NULL DEFAULT 0.00 CHECK (debit >= 0),
    credit          NUMERIC(14,2) NOT NULL DEFAULT 0.00 CHECK (credit >= 0),
    description     TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK ((debit > 0 AND credit = 0) OR (credit > 0 AND debit = 0))
);

CREATE INDEX IF NOT EXISTS idx_tb_vendor_gl_account_date
    ON public.tb_vendor_gl_entries(vendor_id, account_id, entry_date DESC);
CREATE INDEX IF NOT EXISTS idx_tb_vendor_gl_shop_date
    ON public.tb_vendor_gl_entries(shop_id, entry_date DESC);
CREATE INDEX IF NOT EXISTS idx_tb_vendor_gl_voucher
    ON public.tb_vendor_gl_entries(voucher_id);

-- ============================================================================
-- SECTION 5: PRINT JOBS, FIFO TOKENS, STORAGE FILES & FUTURE ONLINE PAYMENTS
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.tb_print_job_counters (
    shop_id     UUID NOT NULL REFERENCES public.tb_shops(id) ON DELETE CASCADE,
    token_date  DATE NOT NULL DEFAULT CURRENT_DATE,
    last_token  INT NOT NULL DEFAULT 0,
    PRIMARY KEY (shop_id, token_date)
);

CREATE TABLE IF NOT EXISTS public.tb_print_jobs (
    id                          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    vendor_id                   UUID NOT NULL REFERENCES public.tb_vendors(id) ON DELETE CASCADE,
    shop_id                     UUID NOT NULL REFERENCES public.tb_shops(id) ON DELETE CASCADE,
    token_date                  DATE NOT NULL DEFAULT CURRENT_DATE,
    token_number                INT NOT NULL,
    customer_name               TEXT NULL,
    customer_display_label      TEXT GENERATED ALWAYS AS (
                                    COALESCE(NULLIF(BTRIM(customer_name), ''), 'Guest')
                                    || ' - ' || LPAD(token_number::TEXT, 3, '0')
                                ) STORED,
    customer_tracking_secret    UUID NOT NULL DEFAULT gen_random_uuid(),
    total_pages                 INT NOT NULL CHECK (total_pages > 0),
    color_pages                 INT NOT NULL DEFAULT 0 CHECK (color_pages >= 0),
    bw_pages                    INT GENERATED ALWAYS AS (GREATEST(total_pages - color_pages, 0)) STORED,
    copies                      INT NOT NULL DEFAULT 1 CHECK (copies > 0),
    is_color                    BOOLEAN NOT NULL DEFAULT FALSE,
    is_duplex                   BOOLEAN NOT NULL DEFAULT FALSE,
    paper_size                  TEXT NOT NULL DEFAULT 'A4',
    page_orientation            TEXT NOT NULL DEFAULT 'AUTO'
                                CHECK (page_orientation IN ('AUTO','PORTRAIT','LANDSCAPE')),
    quality_preset              TEXT NOT NULL DEFAULT 'HIGH_PRINT'
                                CHECK (quality_preset IN ('HIGH_PRINT','GRAYSCALE_ENHANCED','BW_SCAN_CONTRAST','ORIGINAL_MAX')),
    gross_amount                NUMERIC(12,2) NOT NULL CHECK (gross_amount >= 0),
    discount_amount             NUMERIC(12,2) NOT NULL DEFAULT 0.00 CHECK (discount_amount >= 0),
    discount_reason             TEXT,
    net_payable                 NUMERIC(12,2) GENERATED ALWAYS AS (GREATEST(gross_amount - discount_amount, 0)) STORED,
    paid_amount                 NUMERIC(12,2) NOT NULL DEFAULT 0.00 CHECK (paid_amount >= 0),
    payment_mode                TEXT NOT NULL DEFAULT 'CASH'
                                CHECK (payment_mode IN ('CASH','ONLINE_GATEWAY')),
    payment_status              TEXT NOT NULL DEFAULT 'UNPAID'
                                CHECK (payment_status IN ('UNPAID','PAID','REVERSED','REFUNDED')),
    collected_account_id        UUID NULL REFERENCES public.tb_vendor_coa(id) ON DELETE SET NULL,
    approved_by_user_id         UUID NULL REFERENCES public.tb_vendor_users(id) ON DELETE SET NULL,
    voucher_id                  UUID NULL REFERENCES public.tb_vendor_vouchers(id) ON DELETE SET NULL,
    status                      TEXT NOT NULL DEFAULT 'PENDING_APPROVAL'
                                CHECK (status IN ('PENDING_APPROVAL','APPROVED','PRINTING','COMPLETED','FAILED','EXPIRED','CANCELLED','REVERSED')),
    assigned_printer_id         UUID NULL REFERENCES public.tb_shop_printers(id) ON DELETE SET NULL,
    assigned_printer_name       TEXT,
    failure_reason              TEXT,
    queue_position_ts           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    approved_at                 TIMESTAMPTZ,
    printing_started_at         TIMESTAMPTZ,
    completed_at                TIMESTAMPTZ,
    expires_at                  TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '15 minutes'),
    created_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (shop_id, token_date, token_number),
    CHECK (color_pages <= total_pages),
    CHECK (discount_amount <= gross_amount)
);

-- Link voucher back to print_job
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'fk_tb_vendor_vouchers_print_job'
    ) THEN
        ALTER TABLE public.tb_vendor_vouchers
            ADD CONSTRAINT fk_tb_vendor_vouchers_print_job
            FOREIGN KEY (print_job_id) REFERENCES public.tb_print_jobs(id) ON DELETE SET NULL;
    END IF;
END $$;

-- High-speed FIFO Queue & Agent Dispatch Indexes
CREATE INDEX IF NOT EXISTS idx_tb_print_jobs_fifo_queue
    ON public.tb_print_jobs(shop_id, status, queue_position_ts ASC)
    WHERE status IN ('PENDING_APPROVAL','APPROVED','PRINTING');
CREATE INDEX IF NOT EXISTS idx_tb_print_jobs_analytics
    ON public.tb_print_jobs(vendor_id, shop_id, completed_at DESC)
    WHERE status = 'COMPLETED';
CREATE INDEX IF NOT EXISTS idx_tb_print_jobs_expiry
    ON public.tb_print_jobs(expires_at)
    WHERE status = 'PENDING_APPROVAL';

CREATE TABLE IF NOT EXISTS public.tb_print_job_files (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    job_id              UUID NOT NULL REFERENCES public.tb_print_jobs(id) ON DELETE CASCADE,
    shop_id             UUID NOT NULL REFERENCES public.tb_shops(id) ON DELETE CASCADE,
    file_order          INT NOT NULL DEFAULT 1 CHECK (file_order >= 1),
    original_filename   TEXT NOT NULL,
    source_format       TEXT NOT NULL
                        CHECK (source_format IN ('PDF','DOCX','DOC','IMAGE_JPEG','IMAGE_PNG','IMAGE_WEBP','OTHER')),
    stored_format       TEXT NOT NULL DEFAULT 'PDF'
                        CHECK (stored_format IN ('PDF','IMAGE_JPEG','IMAGE_PNG','DOCX')),
    mime_type           TEXT NOT NULL,
    file_size_bytes     BIGINT NOT NULL CHECK (file_size_bytes > 0),
    page_count          INT NOT NULL DEFAULT 1 CHECK (page_count >= 1),
    dpi_quality         INT NOT NULL DEFAULT 300 CHECK (dpi_quality BETWEEN 72 AND 1200),
    layout_spec         JSONB NOT NULL DEFAULT '{}'::jsonb,
    storage_bucket      TEXT NOT NULL DEFAULT 'ephemeral-print-jobs',
    storage_path        TEXT NOT NULL,
    storage_status      TEXT NOT NULL DEFAULT 'ACTIVE'
                        CHECK (storage_status IN ('ACTIVE','PURGED','EXPIRED')),
    purged_at           TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_tb_print_job_files_job
    ON public.tb_print_job_files(job_id, file_order);
CREATE INDEX IF NOT EXISTS idx_tb_print_job_files_active_storage
    ON public.tb_print_job_files(storage_status, created_at)
    WHERE storage_status = 'ACTIVE';

-- Future-Ready Customer Online Gateway Transactions (JazzCash / EasyPaisa / Card)
CREATE TABLE IF NOT EXISTS public.tb_customer_online_payments (
    id                          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    job_id                      UUID NOT NULL REFERENCES public.tb_print_jobs(id) ON DELETE CASCADE,
    shop_id                     UUID NOT NULL REFERENCES public.tb_shops(id) ON DELETE CASCADE,
    vendor_id                   UUID NOT NULL REFERENCES public.tb_vendors(id) ON DELETE CASCADE,
    gateway_provider            TEXT NOT NULL
                                CHECK (gateway_provider IN ('JAZZCASH','EASYPAISA','STRIPE','PAYFAST','NAYAPAY','OTHER')),
    gateway_txn_ref             TEXT UNIQUE,
    amount                      NUMERIC(12,2) NOT NULL CHECK (amount > 0),
    platform_fee_amount         NUMERIC(12,2) NOT NULL DEFAULT 0.00 CHECK (platform_fee_amount >= 0),
    vendor_settlement_amount    NUMERIC(12,2) GENERATED ALWAYS AS (GREATEST(amount - platform_fee_amount, 0)) STORED,
    gateway_status              TEXT NOT NULL DEFAULT 'INITIATED'
                                CHECK (gateway_status IN ('INITIATED','VERIFIED','FAILED','REFUNDED')),
    settlement_status           TEXT NOT NULL DEFAULT 'PENDING'
                                CHECK (settlement_status IN ('PENDING','SETTLED','NOT_APPLICABLE')),
    webhook_payload             JSONB NOT NULL DEFAULT '{}'::jsonb,
    verified_at                 TIMESTAMPTZ,
    settled_at                  TIMESTAMPTZ,
    created_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_tb_customer_online_payments_job
    ON public.tb_customer_online_payments(job_id);
CREATE INDEX IF NOT EXISTS idx_tb_customer_online_payments_settlement
    ON public.tb_customer_online_payments(vendor_id, gateway_status, settlement_status);

-- ============================================================================
-- SECTION 6: INITIAL SYSTEM SEED CATALOGS (Idempotent)
-- ============================================================================

INSERT INTO public.tb_platform_plans (
    plan_code, plan_name, description, billing_cycle_days, base_monthly_fee,
    commission_percent, max_shops, max_users_per_shop, monthly_page_limit,
    allow_online_payments, allow_custom_branding
) VALUES
    ('FREE_TRIAL', 'Free Trial (1 Shop)', 'Starter evaluation tier with 1 shop and limited monthly pages.', 30, 0.00, 0.00, 1, 2, 250, FALSE, FALSE),
    ('BASIC_SINGLE', 'Basic Single Shop', 'Standard single-shop monthly plan with multi-printer routing and COA/GL.', 30, 1500.00, 0.00, 1, 5, NULL, TRUE, FALSE),
    ('PRO_SINGLE', 'Pro Single Shop', 'Unlimited single-shop printing with custom header branding and up to 15 users.', 30, 2500.00, 0.00, 1, 15, NULL, TRUE, TRUE),
    ('MULTI_BRANCH', 'Multi-Branch Enterprise', 'Supports up to 10 shop branches under one vendor organization and unified analytics.', 30, 6000.00, 0.00, 10, 25, NULL, TRUE, TRUE)
ON CONFLICT (plan_code) DO NOTHING;

INSERT INTO public.tb_system_modules (module_code, module_name, category, description, sort_order) VALUES
    ('QUEUE_MONITOR', 'Live Print Queue Monitor', 'Operations', 'View incoming FIFO customer print jobs and statuses.', 10),
    ('JOB_APPROVAL', 'Cash Approval & Discounts', 'Operations', 'Verify cash, apply discounts, select cash/bank account, and approve jobs.', 20),
    ('JOB_REJECTION_REVERSAL', 'Job Rejection & Collection Reversal', 'Operations', 'Reject unpaid jobs and reverse mistaken print collections.', 30),
    ('PRINTER_MANAGEMENT', 'Multi-Printer & Priority Config', 'Hardware', 'Enable/disable printers and configure priority order & capabilities.', 40),
    ('PRICING_SETTINGS', 'Rate Card & Job ID Settings', 'Configuration', 'Modify per-page B&W/Color rates, surcharges, and slip/stamp modes.', 50),
    ('COA_MANAGEMENT', 'Chart of Accounts', 'Accounting', 'Add and edit single-level vendor accounts (Cash, Bank, Income, Expense).', 60),
    ('VOUCHER_ENTRY', 'Receipt & Payment Vouchers', 'Accounting', 'Create receipt/payment vouchers and reverse mistaken vouchers.', 70),
    ('ACCOUNT_MAPPING', 'Default Account Mapping', 'Accounting', 'Map default Print Income, Cash Drawer, Bank, and Discount accounts.', 80),
    ('FINANCIAL_REPORTS', 'Financial & Peak-Time Analytics', 'Reporting', 'Access daily/weekly/monthly receipts, payments, GL balances, and peak hours.', 90),
    ('USER_MANAGEMENT', 'Portal Users & Rights', 'Administration', 'Create vendor portal users and assign module roles/overrides.', 100),
    ('SHOP_BRANCH_SETTINGS', 'Shop & Agent Settings', 'Administration', 'Manage shop profile, QR code, branches, and Windows Agent secret keys.', 110)
ON CONFLICT (module_code) DO NOTHING;
