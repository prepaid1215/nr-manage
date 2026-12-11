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
alter table public.recharge_push_devices enable row level security;
revoke all on public.recharge_push_devices from public, anon, authenticated;
grant select (endpoint, owner_id), insert (endpoint, owner_id, p256dh, auth_secret, cycle_days),
  update (endpoint, owner_id, p256dh, auth_secret, cycle_days), delete
  on public.recharge_push_devices to authenticated;
grant all on public.recharge_push_devices to service_role;

drop policy if exists recharge_device_owner on public.recharge_push_devices;
create policy recharge_device_owner on public.recharge_push_devices
for all to authenticated using ((select auth.uid()) = owner_id)
with check ((select auth.uid()) = owner_id);

create or replace function public.claim_recharge_push_devices()
returns table(endpoint text, p256dh text, auth_secret text, send_on date, due_count bigint)
language sql security invoker set search_path = ''
as $$
  with local_date as (
    select (now() at time zone 'Asia/Seoul')::date as today
  ), pending as (
    select d.endpoint, local_date.today
    from public.recharge_push_devices d cross join local_date
    where d.last_sent_on is distinct from local_date.today
      and (d.lease_until is null or d.lease_until <= now())
      and exists (
        select from public.customers c
        where c.owner_id = d.owner_id and c.status is distinct from '해지'
          and local_date.today + 3 - c.activation_date >= d.cycle_days
          and mod(local_date.today + 3 - c.activation_date, d.cycle_days) = 0
      )
    order by d.endpoint
    limit 20
    for update of d skip locked
  ), claimed as (
    update public.recharge_push_devices d set lease_until = now() + interval '10 minutes'
    from pending where d.endpoint = pending.endpoint
    returning d.*, pending.today
  )
  select d.endpoint, d.p256dh, d.auth_secret, d.today, count(c.id)
  from claimed d join public.customers c on c.owner_id = d.owner_id
    and c.status is distinct from '해지'
    and d.today + 3 - c.activation_date >= d.cycle_days
    and mod(d.today + 3 - c.activation_date, d.cycle_days) = 0
  group by d.endpoint, d.p256dh, d.auth_secret, d.today;
$$;

revoke all on function public.claim_recharge_push_devices() from public, anon, authenticated;
grant execute on function public.claim_recharge_push_devices() to service_role;

commit;
