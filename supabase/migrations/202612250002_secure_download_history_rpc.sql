create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create table if not exists private.downloader_config (
  key text primary key,
  value text not null
);
revoke all on private.downloader_config from public, anon, authenticated;

insert into private.downloader_config (key, value)
values ('log_token_sha256', '944eb1d239b831670ea624f6a95ff41919c49f37f3ac29ee0e73365f42d5c60c')
on conflict (key) do update set value = excluded.value;

create or replace function public.record_download_job(
  p_token text,
  p_source_url text,
  p_platform text,
  p_media_type text default 'unknown',
  p_quality text default null,
  p_status text default 'completed',
  p_file_name text default null,
  p_error_code text default null
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public, extensions
as $$
declare
  expected_hash text;
  new_id uuid;
begin
  if p_token is null or length(p_token) < 40 then
    raise exception 'unauthorized' using errcode = '42501';
  end if;

  select value into expected_hash
  from private.downloader_config
  where key = 'log_token_sha256';

  if expected_hash is null
     or encode(extensions.digest(p_token, 'sha256'), 'hex') <> expected_hash then
    raise exception 'unauthorized' using errcode = '42501';
  end if;

  if p_platform not in ('tiktok', 'facebook', 'instagram', 'youtube') then
    raise exception 'unsupported platform' using errcode = '22023';
  end if;
  if p_media_type not in ('video', 'audio', 'image', 'unknown') then
    raise exception 'unsupported media type' using errcode = '22023';
  end if;
  if p_status not in ('received', 'processing', 'completed', 'failed') then
    raise exception 'unsupported status' using errcode = '22023';
  end if;

  insert into public.download_jobs (
    source_url, platform, media_type, quality, status, file_name, error_code
  ) values (
    p_source_url, p_platform, p_media_type, p_quality, p_status, p_file_name, p_error_code
  )
  returning id into new_id;
  return new_id;
end;
$$;

revoke all on function public.record_download_job(text,text,text,text,text,text,text,text) from public;
grant execute on function public.record_download_job(text,text,text,text,text,text,text,text) to anon, authenticated;

comment on function public.record_download_job(text,text,text,text,text,text,text,text)
is 'Token-gated server-side audit insert for Downloader; raw table remains inaccessible to client roles.';
