begin;

create table if not exists public.recharge_push_devices (
  endpoint text primary key check (char_length(endpoint) between 1 and 4096),
  owner_id uuid not null references auth.users(id) on delete cascade,
  p256dh text not null check (p256dh ~ '^[A-Za-z0-9_-]{87}$'),
  auth_secret text not null check (auth_secret ~ '^[A-Za-z0-9_-]{22}$'),
  cycle_days integer not null check (cycle_days between 1 and 366),
  last_sent_on date,
  lease_until timestamptz
);
alter table public.recharge_push_devices
  add column if not exists lead_days integer[] not null default array[3]
  check (cardinality(lead_days) between 1 and 3
    and array_position(lead_days, null) is null
    and lead_days <@ array[1, 2, 3]);
alter table public.recharge_push_devices add column if not exists last_test_at timestamptz;
alter table public.recharge_push_devices enable row level security;
revoke all on public.recharge_push_devices from public, anon, authenticated;
grant select (endpoint, owner_id, p256dh, auth_secret, cycle_days, lead_days),
  insert (endpoint, owner_id, p256dh, auth_secret, cycle_days, lead_days),
  update (endpoint, owner_id, p256dh, auth_secret, cycle_days, lead_days), delete
  on public.recharge_push_devices to authenticated;
grant all on public.recharge_push_devices to service_role;
grant select (id, owner_id, activation_date, status) on public.customers to service_role;

drop policy if exists recharge_device_owner on public.recharge_push_devices;
create policy recharge_device_owner on public.recharge_push_devices
for all to authenticated using ((select auth.uid()) = owner_id)
with check ((select auth.uid()) = owner_id);

drop function if exists public.claim_recharge_push_devices();
drop function if exists public.claim_recharge_push_devices(uuid, text);
create function public.claim_recharge_push_devices(
  target_owner uuid default null,
  target_endpoint text default null
)
returns table(endpoint text, p256dh text, auth_secret text, send_on date, due_count bigint, due_days jsonb)
language sql security invoker set search_path = ''
as $$
  with local_date as (
    select (now() at time zone 'Asia/Seoul')::date as today
  ), pending as (
    select d.endpoint, local_date.today
    from public.recharge_push_devices d cross join local_date
    where (target_owner is null or d.owner_id = target_owner)
      and (target_endpoint is null or d.endpoint = target_endpoint)
      and d.last_sent_on is distinct from local_date.today
      and (d.lease_until is null or d.lease_until <= now())
      and exists (
        select from public.customers c cross join unnest(d.lead_days) as lead(day)
        where c.owner_id = d.owner_id and c.status is distinct from '해지'
          and (
            local_date.today + lead.day - c.activation_date = d.cycle_days
            or (d.cycle_days > lead.day
              and local_date.today + lead.day - c.activation_date > d.cycle_days
              and mod(local_date.today + lead.day - c.activation_date, d.cycle_days) = 0)
          )
      )
    order by d.endpoint
    limit 20
    for update of d skip locked
  ), claimed as (
    update public.recharge_push_devices d set lease_until = now() + interval '10 minutes'
    from pending where d.endpoint = pending.endpoint
    returning d.*, pending.today
  ), grouped as (
    select d.endpoint, d.p256dh, d.auth_secret, d.today, lead.day, count(c.id) as count
    from claimed d
    cross join lateral (select distinct unnest(d.lead_days) as day) lead
    join public.customers c on c.owner_id = d.owner_id
      and c.status is distinct from '해지'
      and (
        d.today + lead.day - c.activation_date = d.cycle_days
        or (d.cycle_days > lead.day
          and d.today + lead.day - c.activation_date > d.cycle_days
          and mod(d.today + lead.day - c.activation_date, d.cycle_days) = 0)
      )
    group by d.endpoint, d.p256dh, d.auth_secret, d.today, lead.day
  )
  select endpoint, p256dh, auth_secret, today, sum(count)::bigint, jsonb_object_agg(day, count)
  from grouped
  group by endpoint, p256dh, auth_secret, today;
$$;

revoke all on function public.claim_recharge_push_devices(uuid, text) from public, anon, authenticated;
grant execute on function public.claim_recharge_push_devices(uuid, text) to service_role;

commit;
