begin;

create table public.recharge_accounts (
  owner_id uuid primary key references public.profiles(id) on delete cascade,
  bank text,
  number text,
  holder text,
  constraint recharge_accounts_valid_details check (
    (bank is null and number is null and holder is null) or
    (bank is not null and number is not null and holder is not null and
      char_length(bank) between 1 and 40 and bank ~ '[^[:space:]]' and
      char_length(number) between 1 and 40 and number ~ '^[0-9 -]+$' and number ~ '[0-9]' and
      char_length(holder) between 1 and 40 and holder ~ '[^[:space:]]')
  )
);

alter table public.recharge_accounts enable row level security;
revoke all on public.recharge_accounts from public, anon, authenticated;
grant select, insert, update on public.recharge_accounts to authenticated;

create policy recharge_accounts_select_own on public.recharge_accounts
  for select to authenticated using ((select auth.uid()) = owner_id);

create policy recharge_accounts_insert_own on public.recharge_accounts
  for insert to authenticated with check ((select auth.uid()) = owner_id);

create policy recharge_accounts_update_own on public.recharge_accounts
  for update to authenticated
  using ((select auth.uid()) = owner_id)
  with check ((select auth.uid()) = owner_id);

commit;
