import { getSupabaseAdmin } from '../config/supabase.js';

const TWELVE_HOURS_MS = 12 * 60 * 60 * 1000;

/**
 * Enforces 12-hour maximum retention in Supabase Storage for any unprinted,
 * cancelled, failed, held, or expired print job files, and expires stale pending/held jobs.
 */
export async function purgeExpiredPrintFiles12h(): Promise<{ removedFiles: number; expiredJobs: number }> {
  const supabase = getSupabaseAdmin();
  const cutoffIso = new Date(Date.now() - TWELVE_HOURS_MS).toISOString();

  const { data: oldFiles, error: fetchErr } = await supabase
    .from('tb_print_job_files')
    .select('id, job_id, storage_bucket, storage_path')
    .eq('storage_status', 'ACTIVE')
    .lt('created_at', cutoffIso)
    .limit(500);

  if (fetchErr) {
    console.error('[12h-cleanup] Failed to query expired print files:', fetchErr.message);
    return { removedFiles: 0, expiredJobs: 0 };
  }

  const rows = (oldFiles ?? []).filter((r) => Boolean(r.storage_bucket && r.storage_path));
  const pathsByBucket = new Map<string, string[]>();
  const fileIds: string[] = [];

  for (const row of rows) {
    const bucket = String(row.storage_bucket);
    const path = String(row.storage_path);
    const list = pathsByBucket.get(bucket) ?? [];
    list.push(path);
    pathsByBucket.set(bucket, list);
    fileIds.push(String(row.id));
  }

  let removedFiles = 0;
  for (const [bucket, paths] of pathsByBucket.entries()) {
    const { error: rmErr } = await supabase.storage.from(bucket).remove(paths);
    if (rmErr) {
      console.error(`[12h-cleanup] Storage delete error for ${bucket}:`, rmErr.message);
    } else {
      removedFiles += paths.length;
    }
  }

  if (fileIds.length > 0) {
    const { error: updFileErr } = await supabase
      .from('tb_print_job_files')
      .update({ storage_status: 'EXPIRED', purged_at: new Date().toISOString() })
      .in('id', fileIds);
    if (updFileErr) {
      console.error('[12h-cleanup] Failed to mark purged files as EXPIRED:', updFileErr.message);
    }
  }

  const { data: expiredData, error: expErr } = await supabase
    .from('tb_print_jobs')
    .update({ status: 'EXPIRED' })
    .in('status', ['PENDING_APPROVAL', 'HOLD_FOR_EDIT'])
    .lt('created_at', cutoffIso)
    .select('id');

  if (expErr) {
    console.error('[12h-cleanup] Failed to expire stale pending/held jobs:', expErr.message);
  }

  const expiredJobs = expiredData?.length ?? 0;
  if (removedFiles > 0 || expiredJobs > 0) {
    console.log(`[12h-cleanup] Purged ${removedFiles} file(s) from Supabase Storage and expired ${expiredJobs} job(s).`);
  }

  return { removedFiles, expiredJobs };
}
