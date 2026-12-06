# SoftScani — Supabase Database Architecture & Complete Documentation

> **Supabase Project Ref:** `qzpdohgtpnzmicljcevj`  
> **Project URL:** `https://qzpdohgtpnzmicljcevj.supabase.co`  
> **PostgreSQL Version:** 17.12 (Verified Live)  
> **Root Directory:** `SupabaseStructureLayout/`

---

## 1. Architecture Overview & Design Principles

This database serves as the **single source of truth** for the entire SoftScani platform—connecting four distinct surfaces securely inside a multi-tenant, multi-branch, role-scoped PostgreSQL architecture:

1. **Super-Admin Portal (Platform Owner):** Manages subscription plans, vendor accounts, manual subscription start/end dates, partial/multi-payment subscription receipts, vendor receivable balances, and an **isolated Platform Receiving General Ledger**.
2. **Vendor Web Portal (Multi-User RBAC + Financial Accounting):** Manages one or more print shops (governed by subscription plan), module-level staff permissions, live FIFO print queue (`Name - Code`), discounts, collection reversals, Single-Level Chart of Accounts (`COA`), Account Mapping settings, Single Voucher entry (`RECEIPT` / `PAYMENT` / `PRINT_SALE` / `REVERSAL`), and Double-Entry Vendor GL + Daily/Weekly/Monthly/Peak-Time analytics.
3. **Customer Mobile Web Kiosk (Unauthenticated Public QR Entry):** Validates active vendor subscription status, captures optional customer name, uploads print-ready documents (PDF, DOCX/DOC, High-Quality Images) to private ephemeral storage, computes authoritative server-side quotes, and tracks job progress via a secret UUID token.
4. **Windows Desktop Print Agent (.NET 8):** Authenticates via per-shop secret key, syncs subscription entitlement & shop configuration (`settings_version`), reports connected Windows printers and WMI health, claims approved jobs atomically (`APPROVED → PRINTING`), executes silent printing, and triggers immediate cloud file purge on completion.

### Strict Naming Conventions
| Prefix | Object Type | Verified Count |
| :--- | :--- | :---: |
| `tb_` | PostgreSQL Tables | **23** |
| `vw_` | Analytical & Operational Views (`security_invoker = true`) | **10** |
| `trg_` | Database Triggers | **20** |
| `pr_` | Stored Functions & Security Helpers | **37** |

---

## 2. Deployment Layout & Connection Notes

```text
SupabaseStructureLayout/
├── README.md                                  # This complete database documentation
├── .gitignore                                 # Excludes scratch/node_modules and local .env secrets
├── migrations/
│   ├── 01_schema_tables_and_indexes.sql       # 23 tb_* tables, constraints, indexes, seed catalogs
│   ├── 02_functions_triggers_and_views.sql    # 37 pr_* functions, 20 trg_* triggers, 10 vw_* views
│   └── 03_rls_storage_and_realtime.sql        # RLS policies, 2 storage buckets, Realtime & cleanup cron
└── scratch/                                   # Temporary connection & verification scripts
    ├── check_conn.js                          # Pooler/direct connection diagnostic
    ├── run_sql.js                             # SQL migration runner
    └── verify_db.js                           # Live structural + rolled-back E2E transaction test
```

### Important Connection & Security Notes
* **IPv4 vs IPv6:** Direct DB host `db.qzpdohgtpnzmicljcevj.supabase.co:5432` resolves to IPv6 (`AAAA`) only. From standard IPv4 networks (including Windows dev PCs and many CI/cloud runners), connect through the verified **Supabase Session Pooler**:
  * **Host:** `aws-1-ap-northeast-1.pooler.supabase.com`
  * **Port:** `5432`
  * **User:** `postgres.qzpdohgtpnzmicljcevj`
  * **SSL:** Required (`rejectUnauthorized: false` or Supabase CA)
* **Credential Hygiene:** Never commit database passwords or `service_role` keys to Git or documentation files. Pass `SUPABASE_DB_PASSWORD` via environment variables (or gitignored `.env`). Frontend clients must ONLY use the publishable key (`sb_publishable_...`), relying on RLS and `SECURITY DEFINER` RPCs.

---

## 3. Complete Table Reference (`tb_*` — 23 Tables)

### 3.1 Platform Super-Admin, Plans & Isolated Receiving Ledger
| Table | Purpose & Key Design Rules |
| :--- | :--- |
| **`tb_platform_admins`** | Maps Supabase `auth.users` IDs to authorized platform Super-Admins (`is_active`). |
| **`tb_platform_plans`** | Defines subscription tiers (`FREE_TRIAL`, `BASIC_SINGLE`, `PRO_SINGLE`, `MULTI_BRANCH`). Controls `base_monthly_fee`, `commission_percent`, `max_shops` (**default `1`**, higher plans unlock multi-branch shops), `max_users_per_shop`, `monthly_page_limit`, `allow_online_payments`, and `allow_custom_branding`. |
| **`tb_vendors`** | Vendor tenant organizations (`vendor_code`, `business_name`, `owner_auth_user_id`, `current_plan_id`, optional `custom_max_shops` override). Inserting a vendor fires `trg_tb_vendors_seed_defaults`, automatically creating starter COA, Account Mapping, and 4 default roles. |
| **`tb_vendor_subscriptions`** | Tracks each billing cycle (`billing_cycle_label`, `agreed_amount`, `discount_amount`, generated `net_payable`, `paid_amount`, generated `balance_amount`, `start_date`, `end_date`, `grace_until`, `status`). **Crucial Rule:** `start_date`, `end_date`, and `status` are updated **manually** by Super-Admin via `pr_admin_update_subscription_dates(...)`. Recording payments NEVER automatically alters dates. |
| **`tb_platform_payments`** | Tracks **partial payments and multiple installments** received by the platform from vendors (`CASH`, `BANK_TRANSFER`, `JAZZCASH`, `EASYPAISA`, `CARD`, `ADJUSTMENT`, `REVERSAL`). Supports clean immutable payment reversals (`reversed_payment_id`, `is_reversed`). Trigger `trg_tb_platform_payments_rollup` recalculates `tb_vendor_subscriptions.paid_amount` and updates `balance_amount` automatically. |
| **`tb_platform_gl_entries`** | **Completely isolated Platform Receiving General Ledger.** Automatically records `Vendor Subscription Receivable (Dr) / Platform Subscription Revenue (Cr)` when a subscription cycle is created, and `Platform Cash/Receiving (Dr) / Vendor Subscription Receivable (Cr)` (or mirror on reversal) when payments arrive. Protected by `trg_tb_platform_gl_entries_immutable`. |

### 3.2 Shops, Windows Desktop Agent Sync & Multi-Printer Engine
| Table | Purpose & Key Design Rules |
| :--- | :--- |
| **`tb_shops`** | Physical print shop / branch records linked to `vendor_id`. Trigger `trg_tb_shops_enforce_plan_limit` guarantees a vendor cannot exceed `COALESCE(custom_max_shops, plan.max_shops, 1)` active shops. Stores SHA-256 `agent_secret_hash`, rate card (`per_page_bw`, `per_page_color`, `duplex_discount_percent`, `legal_surcharge_per_page`, `photo_paper_per_page`, `supported_paper_sizes`), `job_id_mode` (`SCREEN_ONLY`, `HEADER_STAMP`, `BANNER_SLIP`), future online payment toggles (`online_payment_enabled`, `auto_print_on_online_pay`), optional customer name flag, and auto-incrementing `settings_version`. |
| **`tb_shop_printers`** | Connected local hardware printers synced by the Windows Desktop Agent (`os_printer_name`, `display_name`, `priority` `1..N`, `is_color`, `supported_paper_sizes`, `supports_duplex`, `max_queue_threshold`, `is_enabled`, `is_default_fallback`, live WMI fields `spooler_status`, `work_offline`, `jobs_in_queue`). Indexed on `(shop_id, is_enabled, is_color, priority)` for instant 3-stage priority failover routing. |
| **`tb_agent_sync_logs`** | Audit & telemetry log of Windows Agent sync checks (`HEARTBEAT`, `SETTINGS_PULL`, `SUBSCRIPTION_CHECK`, `PRINTER_DISCOVERY`, `ERROR`), recording `subscription_allowed` and `settings_version`. |

### 3.3 Multi-User RBAC Per Vendor (Module-Level Rights)
| Table | Purpose & Key Design Rules |
| :--- | :--- |
| **`tb_system_modules`** | Seeded catalog of 11 portal modules (`QUEUE_MONITOR`, `JOB_APPROVAL`, `JOB_REJECTION_REVERSAL`, `PRINTER_MANAGEMENT`, `PRICING_SETTINGS`, `COA_MANAGEMENT`, `VOUCHER_ENTRY`, `ACCOUNT_MAPPING`, `FINANCIAL_REPORTS`, `USER_MANAGEMENT`, `SHOP_BRANCH_SETTINGS`). |
| **`tb_vendor_roles`** | Vendor-specific role templates (auto-seeded per vendor: `Owner`, `Manager`, `Cashier`, `Accountant`, plus custom roles). |
| **`tb_vendor_role_permissions`** | Granular module flags per role: `can_view`, `can_create`, `can_edit`, `can_delete`, `can_approve`, `can_reverse`. |
| **`tb_vendor_users`** | Staff users belonging to a vendor (`auth_user_id`, `role_id`, optional `default_shop_id`, optional **`default_cash_account_id`** for automatic drawer debiting, `max_discount_percent` guardrail, `is_owner`, `is_active`). |
| **`tb_vendor_user_shop_access`** | Optional per-user branch whitelist when a multi-branch vendor restricts a staff member to specific shop(s). |
| **`tb_vendor_user_permission_overrides`** | Per-user module flag overrides (`NULL` inherits role permission; `TRUE`/`FALSE` overrides). |

### 3.4 Vendor Single-Level COA, Account Mapping, Single Voucher & Vendor GL
| Table | Purpose & Key Design Rules |
| :--- | :--- |
| **`tb_vendor_coa`** | **Single-level Chart of Accounts** per vendor (flat structure, no nested trees). Categories: `CASH`, `BANK_WALLET`, `INCOME`, `EXPENSE`, `RECEIVABLE`, `PAYABLE`, `EQUITY`, with `normal_balance` (`DEBIT`/`CREDIT`) auto-assigned by trigger `trg_tb_vendor_coa_defaults` and `opening_balance`. Auto-seeded with 8 practical starter accounts when a vendor is created. |
| **`tb_vendor_account_settings`** | Per-vendor / per-shop **Account Mapping** (`UNIQUE NULLS NOT DISTINCT (vendor_id, shop_id)`): maps `default_income_account_id` (Main Print Income), optional `default_color_income_account_id`, `default_cash_account_id`, `default_bank_account_id`, and optional `default_discount_account_id`. |
| **`tb_vendor_vouchers`** | **Single Unified Voucher Table** supporting `RECEIPT` (`RV`), `PAYMENT` (`PV`), `PRINT_SALE` (`PS`), and `REVERSAL` (`REV`). Stores `cash_bank_account_id` (switchable by cashier/vendor per collection/payment), `counter_account_id`, optional `discount_account_id`, `gross_amount`, `discount_amount`, generated `net_amount`, `payment_channel`, `print_job_id`, and full reversal linkage (`is_reversed`, `reversed_by_voucher_id`, `reversal_of_voucher_id`, `reversal_reason`). |
| **`tb_vendor_gl_entries`** | **Immutable Balanced Double-Entry Vendor General Ledger.** Every voucher posts balanced `debit`/`credit` rows (`SUM(debit) = SUM(credit)`). Protected against `UPDATE`/`DELETE` by `trg_tb_vendor_gl_entries_immutable`. |

### 3.5 Print Jobs, Customer `Name - Code`, File Formats & Future Online Payments
| Table | Purpose & Key Design Rules |
| :--- | :--- |
| **`tb_print_job_counters`** | High-concurrency daily per-shop token counter `(shop_id, token_date, last_token)`. |
| **`tb_print_jobs`** | Core FIFO queue & job lifecycle table (`PENDING_APPROVAL` → `APPROVED` → `PRINTING` → `COMPLETED` / `FAILED` / `EXPIRED` / `CANCELLED` / `REVERSED`). Generates `token_number` via `trg_tb_print_jobs_assign_token` and stored column **`customer_display_label`** formatted as **`Name - Code`** (e.g., `Ali - 001` or `Guest - 002`). Tracks full print specs, `gross_amount`, cashier `discount_amount`, generated `net_payable`, `paid_amount`, `payment_mode` (`CASH` or `ONLINE_GATEWAY`), `collected_account_id`, `voucher_id`, `queue_position_ts` (FIFO), and `expires_at` (`NOW() + 15 minutes`). |
| **`tb_print_job_files`** | Stores per-file storage & quality metadata: `source_format` (`PDF`, `DOCX`, `DOC`, `IMAGE_JPEG`, `IMAGE_PNG`, `IMAGE_WEBP`, `OTHER`), `stored_format` (`PDF`, `IMAGE_JPEG`, `IMAGE_PNG`, `DOCX`), `mime_type`, `file_size_bytes`, `page_count`, `dpi_quality` (`72..1200`, default `300`), `layout_spec` JSONB (paper size, orientation, crop/filter specs), `storage_bucket`, `storage_path`, `storage_status` (`ACTIVE`, `PURGED`, `EXPIRED`). |
| **`tb_customer_online_payments`** | **Future-Ready Online Gateway Table** (`JAZZCASH`, `EASYPAISA`, `STRIPE`, `PAYFAST`, `NAYAPAY`, `OTHER`). Captures `gateway_txn_ref`, `amount`, `platform_fee_amount`, generated `vendor_settlement_amount`, `gateway_status`, `settlement_status`, and raw `webhook_payload`. Calling `pr_confirm_online_print_payment(...)` automatically marks the job `PAID` + `APPROVED` so the Windows Agent prints directly with zero manual vendor action. |

---

## 4. Vendor Double-Entry Accounting & Reversal Logic

### Standard Posting Rules (Automatically Executed in `pr_post_voucher_to_gl`)
1. **Print Sale (`PRINT_SALE`) / Manual Receipt (`RECEIPT`):**
   * **Without Discount (or no discount account mapped):**
     * **Debit (Dr):** Selected Cash / Bank / Wallet Account (`net_amount`) — *defaults to cashier's `default_cash_account_id` or shop mapping, switchable at checkout*
     * **Credit (Cr):** Mapped Main Print Income Account (`net_amount`)
   * **With Simple Cashier Discount & Mapped `default_discount_account_id`:**
     * **Debit (Dr):** Selected Cash / Bank Account (`net_amount`)
     * **Debit (Dr):** Print Discounts Allowed Account (`discount_amount`)
     * **Credit (Cr):** Mapped Main Print Income Account (`gross_amount`)
2. **Manual Payment Voucher (`PAYMENT`):**
   * **Debit (Dr):** Target Expense / Supplier / Payable Account (`net_amount`)
   * **Credit (Cr):** Selected Cash / Bank / Wallet Account (`net_amount`)
3. **Mistake Correction / Transaction Reversal (`REVERSAL` via `pr_reverse_vendor_voucher`):**
   * GL entries are **never edited or deleted** (`trg_tb_vendor_gl_entries_immutable`).
   * Calling `pr_reverse_vendor_voucher(voucher_id, reason, reopen_job)`:
     * Marks original voucher `is_reversed = TRUE`.
     * Creates an equal-and-opposite `REVERSAL` voucher and swaps `debit ↔ credit` on every GL line.
     * If `p_reopen_job = TRUE` on a mistaken print collection, resets the print job cleanly back to `PENDING_APPROVAL` + `UNPAID` so the cashier can immediately re-collect using the correct Cash/Bank account or discount without asking the customer to re-upload.

---

## 5. Views Reference (`vw_*` — 10 Views)

All views run with `security_invoker = true` so RLS policies apply automatically for the logged-in user:

1. **`vw_vendor_queue_fifo`:** Active counter queue sorted strictly by `queue_position_ts ASC`, showing `customer_display_label` (`Ali - 001`), page/color/duplex specs, amounts, file formats, waiting seconds, and assigned printer.
2. **`vw_vendor_coa_balances`:** Live single-level Chart of Accounts summary showing `opening_balance`, `total_debits`, `total_credits`, and `current_balance` respecting normal Dr/Cr direction.
3. **`vw_vendor_voucher_ledger`:** Complete Receipts (`RV`), Payments (`PV`), Print Sales (`PS`), and Reversals (`REV`) audit trail with Cash/Bank account, Counter account, cashier name, and customer `Name - Code`.
4. **`vw_vendor_daily_financials`:** Daily financial & print summary (completed jobs, B&W/Color pages, discounts, cash vs. online sales, GL receipts, GL payments, net cashflow, cash drawer vs. bank/wallet change).
5. **`vw_vendor_weekly_financials`:** Weekly aggregated receipts, payments, sales, discounts, and page volume.
6. **`vw_vendor_monthly_financials`:** Monthly (`YYYY-MM`) aggregated receipts, payments, sales, discounts, and page volume.
7. **`vw_vendor_peak_hours`:** Groups print submissions, completions, pages, and revenue by `day_of_week (0..6)` and `hour_of_day (0..23)` for peak-hour staffing & paper planning.
8. **`vw_platform_vendor_subscription_status`:** Live subscription validity (`is_service_allowed`), plan shop limits (`max_shops_allowed` vs. `active_shops_count`), manual `start_date`/`end_date`, and balances.
9. **`vw_platform_receiving_ledger`:** **Super-Admin Platform-Only Receiving Ledger** displaying per-subscription `net_payable`, `paid_amount`, `subscription_balance_due`, and cumulative `vendor_total_balance_due` across partial/multi-payments.
10. **`vw_agent_shop_sync`:** Optimized snapshot for the Windows Desktop Agent (`settings_version`, subscription lock flag, `job_id_mode`, rate card, and priority-ordered printers array).

---

## 6. Triggers (`trg_*` — 20) & Functions (`pr_*` — 37)

### Triggers (`trg_*`)
* **Timestamps:** `trg_tb_platform_admins_updated_at`, `trg_tb_platform_plans_updated_at`, `trg_tb_vendors_updated_at`, `trg_tb_vendor_subscriptions_updated_at`, `trg_tb_shops_updated_at`, `trg_tb_shop_printers_updated_at`, `trg_tb_vendor_roles_updated_at`, `trg_tb_vendor_coa_updated_at`, `trg_tb_vendor_users_updated_at`, `trg_tb_print_jobs_updated_at`
* **Automation & Business Guards:**
  * `trg_tb_vendors_seed_defaults`: Auto-seeds COA, Account Mapping, and Roles on new vendor creation.
  * `trg_tb_vendor_coa_defaults`: Auto-sets `normal_balance` from `account_category`.
  * `trg_tb_shops_enforce_plan_limit`: Blocks creating extra shops beyond plan `max_shops` (default `1`).
  * `trg_tb_shops_bump_version` & `trg_tb_shop_printers_bump_version`: Increments `tb_shops.settings_version` whenever pricing, job ID mode, or printer priorities change.
  * `trg_tb_print_jobs_assign_token`: Atomically assigns daily resetting `token_number` per shop before insert.
  * `trg_tb_vendor_subscriptions_post_gl`: Posts platform receivable/revenue to `tb_platform_gl_entries`.
  * `trg_tb_platform_payments_rollup`: Rolls partial/multi-payments and reversals into `paid_amount` + `tb_platform_gl_entries` without changing `start_date`/`end_date`.
  * `trg_tb_vendor_gl_entries_immutable` & `trg_tb_platform_gl_entries_immutable`: Blocks `UPDATE`/`DELETE` on GL tables.

### Key Stored Functions (`pr_*`)
* **Auth & RBAC Helpers:** `pr_is_platform_admin`, `pr_current_vendor_id`, `pr_current_vendor_user_id`, `pr_has_vendor_permission`, `pr_has_shop_access`, `pr_hash_agent_secret`, `pr_verify_agent_secret`, `pr_is_vendor_subscription_active`.
* **Platform Super-Admin:** `pr_record_platform_subscription_payment`, `pr_reverse_platform_payment`, `pr_admin_update_subscription_dates`.
* **Customer Kiosk (Anon-Safe RPCs):** `pr_get_public_kiosk_shop`, `pr_submit_print_job`, `pr_get_customer_job_status`.
* **Cashier / Vendor Operations & Accounting:** `pr_seed_vendor_defaults`, `pr_next_voucher_no`, `pr_post_voucher_to_gl`, `pr_create_vendor_voucher`, `pr_reverse_vendor_voucher`, `pr_approve_cash_print_job`, `pr_reject_print_job`, `pr_confirm_online_print_payment` *(future webhook)*.
* **Windows Desktop Agent & Storage Purge:** `pr_agent_sync_and_heartbeat`, `pr_agent_fetch_approved_jobs`, `pr_claim_print_job_for_agent`, `pr_complete_print_job_from_agent`, `pr_fail_print_job_from_agent`, `pr_cleanup_stale_print_files`.

---

## 7. Security, RLS & Storage Buckets

### Row Level Security (RLS)
* **Enabled on all 23 `tb_*` tables.**
* **Customer Kiosk (`anon`):** Zero direct `SELECT` access on `tb_print_jobs`, `tb_print_job_files`, `tb_shops`, or financial tables. All kiosk reads/writes go through `pr_get_public_kiosk_shop`, `pr_submit_print_job`, and `pr_get_customer_job_status` (verified via random `customer_tracking_secret`).
* **Vendor Staff (`authenticated`):** Isolated by `vendor_id = pr_current_vendor_id()`, branch-checked via `pr_has_shop_access`, and action-checked via `pr_has_vendor_permission(vendor_id, module_code, action)`.
* **Platform Super-Admin:** Verified via `pr_is_platform_admin()`. Only Super-Admins can write `tb_platform_plans`, `tb_vendors`, `tb_vendor_subscriptions`, `tb_platform_payments`, and `tb_platform_gl_entries`.

### Storage Buckets & Ephemeral Lifecycle
1. **`ephemeral-print-jobs` (`public = false`, 50 MB limit):**
   * Allowed MIME types: `application/pdf`, `image/jpeg`, `image/png`, `image/webp`, `application/vnd.openxmlformats-officedocument.wordprocessingml.document`, `application/msword`.
   * Path convention: `<shop_id>/<job_id>/<filename>`.
   * `anon` can `INSERT` ONLY into an active, subscription-valid `<shop_id>` folder, and has **zero `SELECT`/list permissions**.
   * `authenticated` vendor users can read/delete objects only for shops they have access to.
   * **Windows Agent Download:** For headless Windows Agent downloads without logging in a vendor user, deploy a small Supabase Edge Function that validates `pr_verify_agent_secret(shop_id, secret)` and mints a 60-second Signed URL using `SUPABASE_SERVICE_ROLE_KEY`.
   * **Cleanup:** `pr_cleanup_stale_print_files()` expires `PENDING_APPROVAL` jobs past `expires_at` (15 min) and removes `storage.objects` rows for `COMPLETED`/`EXPIRED`/`FAILED`/`CANCELLED`/`REVERSED` jobs. *(If `pg_cron` is not enabled at the project tier, schedule an Edge Function cron every 5 minutes calling `pr_cleanup_stale_print_files()`).*
2. **`shop-assets` (`public = true`, 5 MB limit):** Public read for shop logos/branding images; write restricted to authorized shop owners/staff.

---

## 8. Realtime Channels

`supabase_realtime` publication includes:
* `public.tb_print_jobs` — Powers live queue updates on the Vendor Dashboard and real-time job tracking updates.
* `public.tb_shop_printers` — Powers live printer online/offline/paper-out status and queue depth alerts.

---

## 9. Live Verification Status

All 3 migrations (`01`, `02`, `03`) were executed and verified against live PostgreSQL 17.12 (`qzpdohgtpnzmicljcevj`) using [scratch/verify_db.js](./scratch/verify_db.js), confirming:
* **23** `tb_*` tables (all with RLS enabled), **10** `vw_*` views, **20** `trg_*` triggers, **37** `pr_*` functions.
* **2** storage buckets (`ephemeral-print-jobs` private, `shop-assets` public) and **2** Realtime publication tables.
* End-to-end rolled-back transactional verification passing: starter COA/Roles auto-seeding, partial & multi-payment subscription balances with manual dates, payment reversal, plan-based shop count limits, `Name - Code` daily tokens, cash approval with discount & switchable Cash/Bank account, strictly balanced Vendor & Platform GLs, voucher reversal with job reopen, future online payment auto-approval, and atomic Windows Agent claim & completion purge.
