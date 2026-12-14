-- CostSnap database: request limits and the reading budget (part 1), receipt files, proofs, the activity log,
-- sign-in, Telegram delivery and identity checks (part 2), which wallets hold which receipt file and the uploads
-- still being checked (part 3), whether a wallet confirmed the file it holds (part 4), and the two private storage
-- buckets.
--
-- Part 1 stores, per request, its kind, its time and salted hashes of the device id, the IP network and the
-- wallet; per paid reading, its time and its cost in USD. The server derives the salt from its own secret.
-- Part 2 stores what a dispute about a proof needs: the receipt file itself (in the private bucket), what was
-- read from it, what the person changed, which payments were offered and which one was signed, with salted
-- hashes of the device and the network. See the privacy page for what is kept and for how long; the daily
-- clean-up (GET /api/cron/purge) deletes what is due.
--
-- Every table and function starts with costsnap_, so the database can be shared with another project.
-- Apply with `node scripts/migrate.mjs <env file>` (or paste into the SQL editor); running it again changes nothing.
-- Row level security is on with no policies: only the service_role (the server's key) reaches the tables.

create table if not exists public.costsnap_limit_events (
  id bigint generated always as identity primary key,
  kind text not null,
  device_hash text,
  network_hash text,
  wallet_hash text,
  at timestamptz not null default now()
);
-- The kinds, set apart so that running this file again also updates the list on an existing table.
alter table public.costsnap_limit_events drop constraint if exists costsnap_limit_events_kind_check;
alter table public.costsnap_limit_events add constraint costsnap_limit_events_kind_check
  check (kind in ('read', 'match', 'sample_match', 'attest', 'sample_attest', 'upload'));

create index if not exists costsnap_limit_events_kind_at
  on public.costsnap_limit_events (kind, at desc);
create index if not exists costsnap_limit_events_device
  on public.costsnap_limit_events (kind, device_hash, at desc) where device_hash is not null;
create index if not exists costsnap_limit_events_network
  on public.costsnap_limit_events (kind, network_hash, at desc) where network_hash is not null;
create index if not exists costsnap_limit_events_wallet
  on public.costsnap_limit_events (kind, wallet_hash, at desc) where wallet_hash is not null;

create table if not exists public.costsnap_spend (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  usd numeric(12, 6) not null check (usd >= 0)
);
create index if not exists costsnap_spend_at on public.costsnap_spend (at desc);

alter table public.costsnap_limit_events enable row level security;
alter table public.costsnap_spend enable row level security;
revoke all on table public.costsnap_limit_events, public.costsnap_spend from public, anon, authenticated;
grant select, insert, delete on table public.costsnap_limit_events, public.costsnap_spend to service_role;

-- Check one request against the rules and count it when it breaks none.
-- p_rules: [{"scope": "device"|"network"|"wallet"|"total", "max": n, "window_s": seconds | "utc_day": true}, ...],
-- checked in order. Returns {"allowed": true}, or {"allowed": false, "rule": <index of the first rule reached>}.
-- A rule whose subject is null is skipped. A refused request is counted nowhere.
create or replace function public.costsnap_take_limit(
  p_kind text,
  p_device text,
  p_network text,
  p_wallet text,
  p_rules jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_rule jsonb;
  v_scope text;
  v_max bigint;
  v_day boolean;
  v_since timestamptz;
  v_count bigint;
begin
  if p_kind is null or p_kind not in ('read', 'match', 'sample_match', 'attest', 'sample_attest', 'upload') then
    raise exception 'costsnap_take_limit: unknown kind';
  end if;
  if p_rules is null or jsonb_typeof(p_rules) <> 'array' then
    raise exception 'costsnap_take_limit: rules must be an array';
  end if;

  -- One decision at a time per kind: two server instances can never both take the last place.
  perform pg_advisory_xact_lock(hashtext('costsnap_take_limit'), hashtext(p_kind));

  for i in 0 .. jsonb_array_length(p_rules) - 1 loop
    v_rule := p_rules -> i;
    v_scope := v_rule ->> 'scope';
    v_max := (v_rule ->> 'max')::bigint;
    v_day := coalesce((v_rule ->> 'utc_day')::boolean, false);
    if v_scope is null or v_scope not in ('device', 'network', 'wallet', 'total') or v_max is null
       or (not v_day and (v_rule ->> 'window_s') is null) then
      raise exception 'costsnap_take_limit: malformed rule %', i;
    end if;
    -- A subject the request does not have (no wallet, no address) has nothing to count.
    continue when (v_scope = 'device' and p_device is null)
      or (v_scope = 'network' and p_network is null)
      or (v_scope = 'wallet' and p_wallet is null);

    -- Since 00:00 UTC, or within the rolling window.
    v_since := case
      when v_day then date_trunc('day', now() at time zone 'utc') at time zone 'utc'
      else now() - make_interval(secs => (v_rule ->> 'window_s')::double precision)
    end;

    if v_scope = 'total' then
      select count(*) into v_count from public.costsnap_limit_events e
        where e.kind = p_kind and e.at >= v_since;
    elsif v_scope = 'device' then
      select count(*) into v_count from public.costsnap_limit_events e
        where e.kind = p_kind and e.device_hash = p_device and e.at >= v_since;
    elsif v_scope = 'network' then
      select count(*) into v_count from public.costsnap_limit_events e
        where e.kind = p_kind and e.network_hash = p_network and e.at >= v_since;
    else
      select count(*) into v_count from public.costsnap_limit_events e
        where e.kind = p_kind and e.wallet_hash = p_wallet and e.at >= v_since;
    end if;

    if v_count >= v_max then
      return jsonb_build_object('allowed', false, 'rule', i);
    end if;
  end loop;

  insert into public.costsnap_limit_events (kind, device_hash, network_hash, wallet_hash)
    values (p_kind, p_device, p_network, p_wallet);
  return jsonb_build_object('allowed', true);
end $$;

-- Dollars spent on reading receipts since 00:00 UTC today.
create or replace function public.costsnap_spend_today()
returns numeric
language sql stable security definer set search_path = '' as $$
  select coalesce(sum(s.usd), 0)
  from public.costsnap_spend s
  where s.at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc';
$$;

-- Record what one reading cost; returns the total spent today.
create or replace function public.costsnap_record_spend(p_usd numeric)
returns numeric
language plpgsql security definer set search_path = '' as $$
begin
  if p_usd is null or p_usd < 0 or p_usd > 10 then
    raise exception 'costsnap_record_spend: amount out of range';
  end if;
  insert into public.costsnap_spend (usd) values (p_usd);
  return public.costsnap_spend_today();
end $$;

-- Delete counters and spend records older than 30 days; returns how many rows went.
-- The daily clean-up (GET /api/cron/purge, called by Vercel's cron) runs it.
create or replace function public.costsnap_purge_old_events()
returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  v_events bigint;
  v_spend bigint;
begin
  delete from public.costsnap_limit_events where at < now() - interval '30 days';
  get diagnostics v_events = row_count;
  delete from public.costsnap_spend where at < now() - interval '30 days';
  get diagnostics v_spend = row_count;
  return v_events + v_spend;
end $$;

revoke execute on function public.costsnap_take_limit(text, text, text, text, jsonb) from public, anon, authenticated;
revoke execute on function public.costsnap_spend_today() from public, anon, authenticated;
revoke execute on function public.costsnap_record_spend(numeric) from public, anon, authenticated;
revoke execute on function public.costsnap_purge_old_events() from public, anon, authenticated;
grant execute on function public.costsnap_take_limit(text, text, text, text, jsonb) to service_role;
grant execute on function public.costsnap_spend_today() to service_role;
grant execute on function public.costsnap_record_spend(numeric) to service_role;
grant execute on function public.costsnap_purge_old_events() to service_role;

-- ---------------------------------------------------------------------------------------------------------------
-- Part 2 (v2, 13 Dec 2026)
-- ---------------------------------------------------------------------------------------------------------------

-- Receipt files the server holds, one row per file, written only after the server checked the uploaded bytes and
-- stored them itself in the bucket costsnap-receipts under their SHA-256. Which wallets may see a file is in
-- costsnap_receipt_holders (part 3): never the hash alone.
create table if not exists public.costsnap_receipt_files (
  sha256 text primary key check (sha256 ~ '^[0-9a-f]{64}$'),
  bytes bigint not null check (bytes > 0),
  content_type text not null,
  first_wallet text not null,
  stored_at timestamptz not null default now()
);

-- Texts prepared by /api/match, by the SHA-256 of the text: the fields and the valuation behind each option, so a
-- written proof can be filed with its merchant and numbers.
create table if not exists public.costsnap_prepared (
  text_sha256 text primary key check (text_sha256 ~ '^[0-9a-f]{64}$'),
  wallet text not null,
  receipt_sha256 text,
  fields jsonb not null,
  valuation jsonb,
  created_at timestamptz not null default now()
);
create index if not exists costsnap_prepared_created on public.costsnap_prepared (created_at);

-- Proofs written through this server. The chain holds the text; this is the index for history, export and delivery.
create table if not exists public.costsnap_proofs (
  signature text primary key,
  kind text not null default 'receipt',
  signer text not null,
  receipt_sha256 text,
  payment_signature text,
  sample boolean not null default false,
  network text not null default 'mainnet',
  text text not null,
  fields jsonb,
  valuation jsonb,
  written_at timestamptz not null default now(),
  telegram_sent_at timestamptz
);
create index if not exists costsnap_proofs_signer on public.costsnap_proofs (signer, written_at desc);
create index if not exists costsnap_proofs_receipt on public.costsnap_proofs (receipt_sha256);

-- The activity log: one row per event (read, match, upload, attest, sign_in, export, telegram_*, identity_*...).
-- The subjects are salted hashes, as in part 1; `app` is what the phone says about itself.
create table if not exists public.costsnap_audit (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  kind text not null,
  wallet text,
  receipt_sha256 text,
  proof_signature text,
  device_hash text,
  network_hash text,
  country text,
  app text,
  data jsonb not null default '{}'::jsonb
);
create index if not exists costsnap_audit_wallet on public.costsnap_audit (wallet, at desc) where wallet is not null;
create index if not exists costsnap_audit_receipt on public.costsnap_audit (receipt_sha256, at desc) where receipt_sha256 is not null;
create index if not exists costsnap_audit_proof on public.costsnap_audit (proof_signature) where proof_signature is not null;
create index if not exists costsnap_audit_kind_at on public.costsnap_audit (kind, at desc);

-- Sign-in texts already used: a signed sign-in text works once.
create table if not exists public.costsnap_sign_in_nonces (
  nonce text primary key,
  wallet text not null,
  used_at timestamptz not null default now()
);

-- Telegram chats that receive a wallet's proofs, and the one-time codes that link them (t.me/<bot>?start=<code>).
create table if not exists public.costsnap_telegram_links (
  wallet text primary key,
  chat_id bigint not null,
  username text,
  linked_at timestamptz not null default now(),
  auto_send boolean not null default true
);
create index if not exists costsnap_telegram_links_chat on public.costsnap_telegram_links (chat_id);

create table if not exists public.costsnap_telegram_codes (
  code text primary key,
  wallet text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz
);

-- Identity checks: only the outside service's session id, status and dates. Never the document or the person's data.
create table if not exists public.costsnap_identity (
  wallet text primary key,
  provider text not null default 'didit',
  session_id text not null,
  status text not null,
  environment text,
  updated_at timestamptz not null default now(),
  approved_at timestamptz,
  event_at timestamptz
);

alter table public.costsnap_receipt_files enable row level security;
alter table public.costsnap_prepared enable row level security;
alter table public.costsnap_proofs enable row level security;
alter table public.costsnap_audit enable row level security;
alter table public.costsnap_sign_in_nonces enable row level security;
alter table public.costsnap_telegram_links enable row level security;
alter table public.costsnap_telegram_codes enable row level security;
alter table public.costsnap_identity enable row level security;
revoke all on table public.costsnap_receipt_files, public.costsnap_prepared, public.costsnap_proofs,
  public.costsnap_audit, public.costsnap_sign_in_nonces, public.costsnap_telegram_links,
  public.costsnap_telegram_codes, public.costsnap_identity from public, anon, authenticated;
grant select, insert, update, delete on table public.costsnap_receipt_files, public.costsnap_prepared,
  public.costsnap_proofs, public.costsnap_audit, public.costsnap_sign_in_nonces, public.costsnap_telegram_links,
  public.costsnap_telegram_codes, public.costsnap_identity to service_role;

-- Use up a one-time Telegram code: returns the wallet it was made for, or null when it is unknown, used or expired.
create or replace function public.costsnap_take_telegram_code(p_code text)
returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_wallet text;
begin
  update public.costsnap_telegram_codes c
    set used_at = now()
    where c.code = p_code and c.used_at is null and c.expires_at > now()
    returning c.wallet into v_wallet;
  return v_wallet;
end $$;
revoke execute on function public.costsnap_take_telegram_code(text) from public, anon, authenticated;
grant execute on function public.costsnap_take_telegram_code(text) to service_role;

-- Housekeeping for part 2: link codes and sign-in nonces older than a day, prepared texts older than 30 days, the
-- activity log after five years. The daily clean-up runs it, and deletes receipt files, holders and proofs itself.
create or replace function public.costsnap_purge_part2()
returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  v_total bigint := 0;
  v_rows bigint;
begin
  delete from public.costsnap_telegram_codes where created_at < now() - interval '1 day';
  get diagnostics v_rows = row_count; v_total := v_total + v_rows;
  delete from public.costsnap_sign_in_nonces where used_at < now() - interval '1 day';
  get diagnostics v_rows = row_count; v_total := v_total + v_rows;
  delete from public.costsnap_prepared where created_at < now() - interval '30 days';
  get diagnostics v_rows = row_count; v_total := v_total + v_rows;
  delete from public.costsnap_audit where at < now() - interval '5 years';
  get diagnostics v_rows = row_count; v_total := v_total + v_rows;
  return v_total;
end $$;
revoke execute on function public.costsnap_purge_part2() from public, anon, authenticated;
grant execute on function public.costsnap_purge_part2() to service_role;

-- Private buckets: receipt files under their SHA-256 (and uploads still being checked under incoming/), and export
-- ZIPs (deleted by the server after an hour). text/plain is a receipt typed by hand: the exact text the app hashed.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('costsnap-receipts', 'costsnap-receipts', false, 26214400,
        array['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'application/pdf', 'text/plain'])
on conflict (id) do update
  set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('costsnap-exports', 'costsnap-exports', false, 209715200, array['application/zip'])
on conflict (id) do update
  set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- ---------------------------------------------------------------------------------------------------------------
-- Part 3 (v3 fixes, 14 Dec 2026)
-- ---------------------------------------------------------------------------------------------------------------

-- Who holds a receipt file: one row per wallet for which an upload of that file was read back and checked.
-- A file is served for a proof only when the proof's signer holds it (and confirmed it, part 4); knowing its SHA-256,
-- which every proof makes public, is not enough. verified_at is when the upload for that wallet was checked.
create table if not exists public.costsnap_receipt_holders (
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  wallet text not null,
  verified_at timestamptz not null default now(),
  primary key (sha256, wallet)
);
create index if not exists costsnap_receipt_holders_wallet on public.costsnap_receipt_holders (wallet);
create index if not exists costsnap_receipt_holders_verified on public.costsnap_receipt_holders (verified_at);

-- Files held before this table existed: their first uploader holds them. Done once, in part 4, so running this file
-- again never brings back a holder the daily clean-up deleted.

-- Upload links handed out: the phone may only write incoming/<wallet>/<SHA-256>, never the path a checked file is
-- kept under. A checked upload's object goes at once; the daily clean-up deletes the path, and whatever was put there
-- since, with its row three hours after the latest link (links last two).
create table if not exists public.costsnap_staging (
  path text primary key,
  wallet text not null,
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now()
);
create index if not exists costsnap_staging_created on public.costsnap_staging (created_at);

-- For the clean-up: files and proofs by age.
create index if not exists costsnap_receipt_files_stored on public.costsnap_receipt_files (stored_at);
create index if not exists costsnap_proofs_written on public.costsnap_proofs (written_at);

alter table public.costsnap_receipt_holders enable row level security;
alter table public.costsnap_staging enable row level security;
revoke all on table public.costsnap_receipt_holders, public.costsnap_staging from public, anon, authenticated;
grant select, insert, update, delete on table public.costsnap_receipt_holders, public.costsnap_staging to service_role;

-- ---------------------------------------------------------------------------------------------------------------
-- Part 4 (v3 fixes, round 2, 14 Dec 2026)
-- ---------------------------------------------------------------------------------------------------------------

-- Anyone who has a text prepared for a wallet can upload its receipt for that wallet, so a holder row starts
-- unconfirmed; the wallet's own signature on a proof text naming the file confirms it, and only a confirmed holder is
-- served the file. Run once, when the column is added: the part-3 backfill, then the column, with every row there so
-- far confirmed (they were made before uploads needed confirming); rows added later start unconfirmed.
do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'costsnap_receipt_holders' and column_name = 'confirmed'
  ) then
    insert into public.costsnap_receipt_holders (sha256, wallet, verified_at)
      select sha256, first_wallet, stored_at from public.costsnap_receipt_files
      on conflict do nothing;
    alter table public.costsnap_receipt_holders add column confirmed boolean not null default true;
    alter table public.costsnap_receipt_holders alter column confirmed set default false;
  end if;
end $$;
