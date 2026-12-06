-- ============================================================================
-- SoftScani Database Migration 04: Per-Vendor Custom Subscription Price Setting
-- ============================================================================

ALTER TABLE public.tb_vendors
    ADD COLUMN IF NOT EXISTS custom_monthly_fee NUMERIC(12,2) NULL
    CHECK (custom_monthly_fee IS NULL OR custom_monthly_fee >= 0);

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
    public.pr_is_vendor_subscription_active(v.id) AS is_service_allowed,
    v.custom_monthly_fee,
    COALESCE(v.custom_monthly_fee, p.base_monthly_fee, 0.00) AS effective_monthly_fee
FROM public.tb_vendors v
LEFT JOIN public.tb_platform_plans p ON p.id = v.current_plan_id
LEFT JOIN LATERAL (
    SELECT s.*
    FROM public.tb_vendor_subscriptions s
    WHERE s.vendor_id = v.id
    ORDER BY s.end_date DESC, s.created_at DESC
    LIMIT 1
) sub ON TRUE;
