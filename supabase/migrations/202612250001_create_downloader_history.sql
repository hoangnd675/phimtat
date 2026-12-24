create table if not exists public.download_jobs (
  id uuid primary key default gen_random_uuid(),
  source_url text not null,
  platform text not null check (platform in ('tiktok','facebook','instagram','youtube')),
  media_type text not null default 'unknown' check (media_type in ('video','audio','image','unknown')),
  quality text,
  status text not null default 'received' check (status in ('received','processing','completed','failed')),
  file_name text,
  error_code text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists download_jobs_created_at_idx
  on public.download_jobs (created_at desc);
create index if not exists download_jobs_platform_status_idx
  on public.download_jobs (platform, status);

alter table public.download_jobs enable row level security;

comment on table public.download_jobs is
  'Server-side audit history for Downloader requests. No public client policies; service role only.';
