# Supabase integration

Project: `downloader` (Singapore)

The migration `supabase/migrations/202612250001_create_downloader_history.sql`
creates `public.download_jobs` for server-side download request history.

## Security model

- RLS is enabled.
- No policies are granted to `anon` or `authenticated`.
- Only trusted server-side code using the Supabase service-role key may insert/read rows.
- Never put the service-role key in the iOS Shortcut or commit it to GitHub.
- Configure `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` as encrypted Vercel environment variables on the private gateway project.

## Fields

`source_url`, `platform`, `media_type`, `quality`, `status`, `file_name`,
`error_code`, `created_at`, and `updated_at`.

Allowed platforms: TikTok, Facebook, Instagram, YouTube.
Allowed statuses: received, processing, completed, failed.

The extractor and resolver remain separate services. This table records audit metadata only;
it does not store media files or bypass platform access restrictions.
