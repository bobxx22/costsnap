-- CostSnap: shared counters for request limits and the daily spend cap on reading receipts.
--
-- Stored: per request, its kind, its time and salted hashes of the device id, the IP network and the wallet;
-- per paid reading, its time and its cost in USD. Never a raw device id, address or wallet, never a receipt
-- or anything read from one. The server derives the salt from its own secret.
--
-- The database is shared with another project: every table and function here starts with costsnap_.
-- Run once in the Supabase SQL editor; running it again changes nothing.
-- Row level security is on with no policies, and the tables are reached only through the functions below,
-- which only the service_role (the server's key) may run.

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
  check (kind in ('read', 'match', 'sample_match', 'attest', 'sample_attest'));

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
  if p_kind is null or p_kind not in ('read', 'match', 'sample_match', 'attest', 'sample_attest') then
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
-- Run it by hand, or every night where the pg_cron extension is enabled:
--   select cron.schedule('costsnap-purge', '17 3 * * *', 'select public.costsnap_purge_old_events()');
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
