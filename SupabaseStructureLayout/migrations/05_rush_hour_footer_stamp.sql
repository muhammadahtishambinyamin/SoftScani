-- ============================================================================
-- SoftScani Database Migration 05: Rush-Hour End-of-Task Footer Stamp Mode
-- ============================================================================

ALTER TABLE public.tb_shops
    ADD COLUMN IF NOT EXISTS rush_hour_mode_enabled BOOLEAN NOT NULL DEFAULT FALSE;

-- Update job_id_mode constraint to include FOOTER_TASK_END (bottom of last page end-of-task marker)
DO $$
DECLARE
    v_conname TEXT;
BEGIN
    SELECT conname INTO v_conname
    FROM pg_constraint
    WHERE conrelid = 'public.tb_shops'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%job_id_mode%';

    IF v_conname IS NOT NULL THEN
        EXECUTE format('ALTER TABLE public.tb_shops DROP CONSTRAINT %I', v_conname);
    END IF;
END $$;

ALTER TABLE public.tb_shops
    ADD CONSTRAINT chk_tb_shops_job_id_mode
    CHECK (job_id_mode IN ('SCREEN_ONLY', 'HEADER_STAMP', 'FOOTER_TASK_END', 'BANNER_SLIP'));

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
    ) AS printers,
    s.rush_hour_mode_enabled
FROM public.tb_shops s;
