-- ============================================================================
-- SoftScani Database Migration 07: Strict Printer Type Pools (COLOR vs BW)
-- Ensures Colored jobs route ONLY within Color priority pool and B&W jobs
-- route ONLY within B&W priority pool, configured directly by Windows Agent.
-- ============================================================================

-- 1. Add explicit printer_type column ('COLOR' | 'BW') synchronized with is_color
ALTER TABLE public.tb_shop_printers
    ADD COLUMN IF NOT EXISTS printer_type TEXT;

UPDATE public.tb_shop_printers
SET printer_type = CASE WHEN is_color THEN 'COLOR' ELSE 'BW' END
WHERE printer_type IS NULL;

ALTER TABLE public.tb_shop_printers
    ALTER COLUMN printer_type SET DEFAULT 'BW',
    ALTER COLUMN printer_type SET NOT NULL;

DO $$
DECLARE
    v_conname TEXT;
BEGIN
    SELECT conname INTO v_conname
    FROM pg_constraint
    WHERE conrelid = 'public.tb_shop_printers'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%printer_type%';

    IF v_conname IS NULL THEN
        ALTER TABLE public.tb_shop_printers
            ADD CONSTRAINT chk_tb_shop_printers_type
            CHECK (printer_type IN ('COLOR', 'BW'));
    END IF;
END $$;

-- 2. Replace old UNIQUE(shop_id, os_printer_name) with UNIQUE(shop_id, os_printer_name, printer_type)
DO $$
DECLARE
    v_uniq_name TEXT;
BEGIN
    SELECT conname INTO v_uniq_name
    FROM pg_constraint
    WHERE conrelid = 'public.tb_shop_printers'::regclass
      AND contype = 'u'
      AND conname <> 'uq_tb_shop_printers_shop_os_type'
      AND pg_get_constraintdef(oid) LIKE '%(shop_id, os_printer_name)%';

    IF v_uniq_name IS NOT NULL THEN
        EXECUTE format('ALTER TABLE public.tb_shop_printers DROP CONSTRAINT %I', v_uniq_name);
    END IF;
END $$;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conrelid = 'public.tb_shop_printers'::regclass
          AND conname = 'uq_tb_shop_printers_shop_os_type'
    ) THEN
        ALTER TABLE public.tb_shop_printers
            ADD CONSTRAINT uq_tb_shop_printers_shop_os_type
            UNIQUE (shop_id, os_printer_name, printer_type);
    END IF;
END $$;

-- 3. Keep is_color synchronized strictly with printer_type
CREATE OR REPLACE FUNCTION public.pr_trg_sync_printer_type_color()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
    IF NEW.printer_type IS NULL THEN
        NEW.printer_type := CASE WHEN COALESCE(NEW.is_color, FALSE) THEN 'COLOR' ELSE 'BW' END;
    END IF;
    NEW.printer_type := UPPER(NEW.printer_type);
    NEW.is_color := (NEW.printer_type = 'COLOR');
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_tb_shop_printers_sync_color ON public.tb_shop_printers;
CREATE TRIGGER trg_tb_shop_printers_sync_color
    BEFORE INSERT OR UPDATE OF printer_type, is_color ON public.tb_shop_printers
    FOR EACH ROW EXECUTE FUNCTION public.pr_trg_sync_printer_type_color();

-- Bump settings_version when printer_type changes too
DROP TRIGGER IF EXISTS trg_tb_shop_printers_bump_version ON public.tb_shop_printers;
CREATE TRIGGER trg_tb_shop_printers_bump_version
    AFTER INSERT OR UPDATE OF printer_type, priority, is_color, supported_paper_sizes, supports_duplex, max_queue_threshold, is_enabled, is_default_fallback
    OR DELETE ON public.tb_shop_printers
    FOR EACH ROW EXECUTE FUNCTION public.pr_trg_bump_shop_settings_version();

CREATE INDEX IF NOT EXISTS idx_tb_shop_printers_type_priority
    ON public.tb_shop_printers(shop_id, printer_type, is_enabled, priority);

-- 4. Update Heartbeat RPC: NEVER auto-insert unselected OS printers; only refresh live
--    spooler health of already-configured printers and return both pools sorted cleanly.
CREATE OR REPLACE FUNCTION public.pr_agent_sync_and_heartbeat(
    p_shop_id       UUID,
    p_raw_secret    TEXT,
    p_agent_version TEXT DEFAULT NULL,
    p_machine_name  TEXT DEFAULT NULL,
    p_printers      JSONB DEFAULT NULL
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

    -- Refresh live WMI spooler health ONLY for printers already in the configured Priority Lists
    IF p_printers IS NOT NULL AND jsonb_typeof(p_printers) = 'array' THEN
        FOR v_p IN SELECT * FROM jsonb_array_elements(p_printers) LOOP
            UPDATE public.tb_shop_printers
            SET spooler_status = COALESCE(v_p->>'spooler_status', spooler_status),
                work_offline = COALESCE((v_p->>'work_offline')::BOOLEAN, work_offline),
                jobs_in_queue = COALESCE((v_p->>'jobs_in_queue')::INT, jobs_in_queue),
                last_heartbeat_at = NOW()
            WHERE shop_id = p_shop_id
              AND os_printer_name = v_p->>'os_printer_name';
        END LOOP;
    END IF;

    INSERT INTO public.tb_agent_sync_logs (shop_id, sync_type, subscription_allowed, settings_version)
    VALUES (p_shop_id, 'HEARTBEAT', v_sub_allowed, v_shop.settings_version);

    SELECT COALESCE(jsonb_agg(
        jsonb_build_object(
            'id', sp.id,
            'os_printer_name', sp.os_printer_name,
            'display_name', sp.display_name,
            'printer_type', sp.printer_type,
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
        ) ORDER BY sp.printer_type ASC, sp.priority ASC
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

-- 5. Update Claim RPC so assigned_printer_id matches the job's Color vs B&W printer pool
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
    v_job_type TEXT;
    v_updated INT;
BEGIN
    IF NOT public.pr_verify_agent_secret(p_shop_id, p_raw_secret) THEN
        RAISE EXCEPTION 'Unauthorized Windows Print Agent.';
    END IF;

    SELECT CASE WHEN is_color THEN 'COLOR' ELSE 'BW' END
    INTO v_job_type
    FROM public.tb_print_jobs
    WHERE id = p_job_id AND shop_id = p_shop_id;

    SELECT id INTO v_printer_id
    FROM public.tb_shop_printers
    WHERE shop_id = p_shop_id
      AND os_printer_name = p_printer_name
      AND (v_job_type IS NULL OR printer_type = v_job_type)
    ORDER BY priority ASC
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

-- 6. Update vw_agent_shop_sync to include printer_type ordered per pool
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
                    'printer_type', sp.printer_type,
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
                ) ORDER BY sp.printer_type ASC, sp.priority ASC
            )
            FROM public.tb_shop_printers sp
            WHERE sp.shop_id = s.id
        ),
        '[]'::jsonb
    ) AS printers,
    s.rush_hour_mode_enabled
FROM public.tb_shops s;
