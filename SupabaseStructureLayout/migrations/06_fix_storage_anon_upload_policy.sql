-- ============================================================================
-- SoftScani Database Migration 06: Fix Storage RLS for Anon Kiosk Uploads
-- Issue: pol_storage_ephemeral_anon_upload queried tb_shops directly as anon,
--        which failed because tb_shops has RLS blocking anon SELECT.
-- Fix  : Validate <shop_id> folder eligibility inside a SECURITY DEFINER helper.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.pr_can_upload_to_shop_folder(p_object_name TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, storage
AS $$
DECLARE
    v_folder TEXT;
    v_shop_id UUID;
    v_vendor_id UUID;
    v_is_active BOOLEAN;
BEGIN
    v_folder := (storage.foldername(p_object_name))[1];
    IF v_folder IS NULL OR v_folder !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
        RETURN FALSE;
    END IF;

    v_shop_id := v_folder::UUID;

    SELECT s.vendor_id, s.is_active
    INTO v_vendor_id, v_is_active
    FROM public.tb_shops s
    WHERE s.id = v_shop_id;

    IF v_vendor_id IS NULL OR v_is_active IS DISTINCT FROM TRUE THEN
        RETURN FALSE;
    END IF;

    RETURN public.pr_is_vendor_subscription_active(v_vendor_id);
END;
$$;

GRANT EXECUTE ON FUNCTION public.pr_can_upload_to_shop_folder(TEXT) TO anon, authenticated;

DROP POLICY IF EXISTS pol_storage_ephemeral_anon_upload ON storage.objects;
CREATE POLICY pol_storage_ephemeral_anon_upload ON storage.objects
    FOR INSERT TO anon, authenticated
    WITH CHECK (
        bucket_id = 'ephemeral-print-jobs'
        AND public.pr_can_upload_to_shop_folder(name)
    );
