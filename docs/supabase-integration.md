# Supabase integration

Project: `downloader` (Singapore)

Migrations:
- `202612250001_create_downloader_history.sql` creates `public.download_jobs`.
- `202612250002_secure_download_history_rpc.sql` adds a token-gated RPC.

## Security model

- RLS is enabled on `public.download_jobs`.
- No direct table policies are granted to `anon` or `authenticated`.
- The gateway calls `record_download_job` through PostgREST using the legacy anon key and a separate high-entropy logging token.
- The logging token is stored only as a SHA-256 hash in the non-exposed `private.downloader_config` schema.
- Never put a service-role key in the iOS Shortcut or commit secrets to GitHub.

## Vercel gateway environment

Configure these on `universal-media-downloader-private` for production, preview, and development:
- `SUPABASE_URL`: project URL.
- `SUPABASE_ANON_KEY`: public legacy anon key.
- `SUPABASE_LOG_TOKEN`: secret token used only by the server-side gateway.

The gateway writes a history row after a successful extraction or an extractor failure. History logging is best-effort and does not interrupt a media request.

## Fields

`source_url`, `platform`, `media_type`, `quality`, `status`, `file_name`,
`error_code`, `created_at`, and `updated_at`.

Allowed platforms: TikTok, Facebook, Instagram, YouTube.
Allowed statuses: received, processing, completed, failed.

The extractor and resolver remain separate services. This table records audit metadata only;
it does not store media files or bypass platform access restrictions.
