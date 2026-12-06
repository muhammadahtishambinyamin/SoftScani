-- Schedule 5-minute cron job to purge expired 15-minute jobs and completed files
-- from the ephemeral-print-jobs bucket via public.pr_cleanup_stale_print_files().

create extension if not exists pg_cron;

select
  cron.schedule(
    'cleanup-stale-print-files',
    '*/5 * * * *',
    $$select public.pr_cleanup_stale_print_files();$$
  );
