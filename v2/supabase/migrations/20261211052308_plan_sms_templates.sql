begin;

create table public.plan_sms_templates (
  owner_id uuid primary key references public.profiles(id) on delete cascade,
  body text not null check (body ~ '[^[:space:]]')
);

alter table public.plan_sms_templates enable row level security;
revoke all on public.plan_sms_templates from public, anon, authenticated;
grant select, insert, update on public.plan_sms_templates to authenticated;

create policy plan_sms_templates_select_own on public.plan_sms_templates
  for select to authenticated using ((select auth.uid()) = owner_id);

create policy plan_sms_templates_insert_own on public.plan_sms_templates
  for insert to authenticated with check ((select auth.uid()) = owner_id);

create policy plan_sms_templates_update_own on public.plan_sms_templates
  for update to authenticated
  using ((select auth.uid()) = owner_id)
  with check ((select auth.uid()) = owner_id);

commit;
