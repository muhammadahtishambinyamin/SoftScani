-- ============================================================================
-- SoftScani Migration 08:
--   1. HOLD_FOR_EDIT workflow (download, hold single row, re-upload, collect & print)
--   2. Slides (PPT/PPTX) & Original Format support in tb_print_job_files + tb_shops
--   3. Separate B&W Duplex & Color Duplex pricing columns + Server RPC pricing
-- ============================================================================

-- 1. Shop duplex pricing & default download format preferences
ALTER TABLE public.tb_shops
    ADD COLUMN IF NOT EXISTS per_page_bw_duplex NUMERIC(10,2) DEFAULT NULL,
    ADD COLUMN IF NOT EXISTS per_page_color_duplex NUMERIC(10,2) DEFAULT NULL,
    ADD COLUMN IF NOT EXISTS default_download_format TEXT NOT NULL DEFAULT 'ORIGINAL';

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_tb_shops_bw_duplex') THEN
        ALTER TABLE public.tb_shops
            ADD CONSTRAINT chk_tb_shops_bw_duplex CHECK (per_page_bw_duplex IS NULL OR per_page_bw_duplex >= 0);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_tb_shops_color_duplex') THEN
        ALTER TABLE public.tb_shops
            ADD CONSTRAINT chk_tb_shops_color_duplex CHECK (per_page_color_duplex IS NULL OR per_page_color_duplex >= 0);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_tb_shops_default_dl_fmt') THEN
        ALTER TABLE public.tb_shops
            ADD CONSTRAINT chk_tb_shops_default_dl_fmt CHECK (default_download_format IN ('ORIGINAL','PDF','DOCX','PPTX'));
    END IF;
END $$;

-- 2. Extend tb_print_jobs.status to support HOLD_FOR_EDIT
DO $$
DECLARE
    v_con RECORD;
BEGIN
    FOR v_con IN
        SELECT conname
        FROM pg_constraint
        WHERE conrelid = 'public.tb_print_jobs'::regclass
          AND contype = 'c'
          AND pg_get_constraintdef(oid) ILIKE '%status%'
          AND pg_get_constraintdef(oid) ILIKE '%PENDING_APPROVAL%'
    LOOP
        EXECUTE format('ALTER TABLE public.tb_print_jobs DROP CONSTRAINT %I', v_con.conname);
    END LOOP;

    ALTER TABLE public.tb_print_jobs
        ADD CONSTRAINT tb_print_jobs_status_check
        CHECK (status IN ('PENDING_APPROVAL','HOLD_FOR_EDIT','APPROVED','PRINTING','COMPLETED','FAILED','EXPIRED','CANCELLED','REVERSED'));
END $$;

DROP INDEX IF EXISTS public.idx_tb_print_jobs_fifo_queue;
CREATE INDEX idx_tb_print_jobs_fifo_queue
    ON public.tb_print_jobs(shop_id, status, queue_position_ts ASC)
    WHERE status IN ('PENDING_APPROVAL','HOLD_FOR_EDIT','APPROVED','PRINTING');

-- 3. Extend tb_print_job_files source_format & stored_format for Slides (PPT/PPTX) & DOC
DO $$
DECLARE
    v_con RECORD;
BEGIN
    FOR v_con IN
        SELECT conname
        FROM pg_constraint
        WHERE conrelid = 'public.tb_print_job_files'::regclass
          AND contype = 'c'
          AND (pg_get_constraintdef(oid) ILIKE '%source_format%' OR pg_get_constraintdef(oid) ILIKE '%stored_format%')
    LOOP
        EXECUTE format('ALTER TABLE public.tb_print_job_files DROP CONSTRAINT %I', v_con.conname);
    END LOOP;

    ALTER TABLE public.tb_print_job_files
        ADD CONSTRAINT tb_print_job_files_source_format_check
        CHECK (source_format IN ('PDF','DOCX','DOC','PPTX','PPT','IMAGE_JPEG','IMAGE_PNG','IMAGE_WEBP','OTHER'));

    ALTER TABLE public.tb_print_job_files
        ADD CONSTRAINT tb_print_job_files_stored_format_check
        CHECK (stored_format IN ('PDF','IMAGE_JPEG','IMAGE_PNG','DOCX','DOC','PPTX','PPT'));
END $$;

-- 4. Public Kiosk shop info with optional B&W/Color Duplex explicit rates
DROP FUNCTION IF EXISTS public.pr_get_public_kiosk_shop(TEXT);
CREATE OR REPLACE FUNCTION public.pr_get_public_kiosk_shop(p_shop_identifier TEXT)
RETURNS TABLE (
    shop_id                      UUID,
    shop_code                    TEXT,
    shop_name                    TEXT,
    per_page_bw                  NUMERIC,
    per_page_color               NUMERIC,
    per_page_bw_duplex           NUMERIC,
    per_page_color_duplex        NUMERIC,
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
        v_shop.per_page_bw_duplex,
        v_shop.per_page_color_duplex,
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

-- 5. Authoritative job price calculator honoring explicit duplex rates when configured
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
    p_files            JSONB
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
    v_bw_rate NUMERIC(10,2);
    v_color_rate NUMERIC(10,2);
    v_unit_total NUMERIC(12,2);
    v_gross NUMERIC(12,2);
    v_job_id UUID;
    v_tok INT;
    v_label TEXT;
    v_secret UUID;
    v_exp TIMESTAMPTZ;
    v_file JSONB;
    v_idx INT := 0;
    v_used_explicit_duplex BOOLEAN := FALSE;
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

    IF p_is_duplex AND v_shop.per_page_bw_duplex IS NOT NULL THEN
        v_bw_rate := v_shop.per_page_bw_duplex;
        v_used_explicit_duplex := TRUE;
    ELSE
        v_bw_rate := v_shop.per_page_bw;
    END IF;

    IF p_is_duplex AND v_shop.per_page_color_duplex IS NOT NULL THEN
        v_color_rate := v_shop.per_page_color_duplex;
        v_used_explicit_duplex := TRUE;
    ELSE
        v_color_rate := v_shop.per_page_color;
    END IF;

    IF UPPER(p_paper_size) = 'PHOTO' THEN
        v_unit_total := p_total_pages * v_shop.photo_paper_per_page;
    ELSE
        v_unit_total := (v_bw_pages * v_bw_rate) + (v_effective_color_pages * v_color_rate);
        IF UPPER(p_paper_size) = 'LEGAL' THEN
            v_unit_total := v_unit_total + (p_total_pages * v_shop.legal_surcharge_per_page);
        END IF;
    END IF;

    IF p_is_duplex AND NOT v_used_explicit_duplex AND v_shop.duplex_discount_percent > 0 THEN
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

-- 6. Live queue view includes HOLD_FOR_EDIT and stored formats
DROP VIEW IF EXISTS public.vw_vendor_queue_fifo;
CREATE VIEW public.vw_vendor_queue_fifo AS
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
    (SELECT STRING_AGG(DISTINCT f.stored_format, ', ') FROM public.tb_print_job_files f WHERE f.job_id = j.id) AS stored_formats,
    j.created_at
FROM public.tb_print_jobs j
JOIN public.tb_shops s ON s.id = j.shop_id
WHERE j.status IN ('PENDING_APPROVAL','HOLD_FOR_EDIT','APPROVED','PRINTING','FAILED')
ORDER BY j.queue_position_ts ASC;

ALTER VIEW public.vw_vendor_queue_fifo SET (security_invoker = true);

GRANT SELECT ON public.vw_vendor_queue_fifo TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.pr_get_public_kiosk_shop(TEXT) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.pr_submit_print_job(UUID, TEXT, INT, INT, INT, BOOLEAN, BOOLEAN, TEXT, TEXT, TEXT, JSONB) TO anon, authenticated, service_role;
