begin;
alter table public.closing_sales add column if not exists rank_close_sub1 text, add column if not exists rank_close_sub2 text;
alter table public.commissions add column if not exists code_allowances jsonb;
notify pgrst,'reload schema';
commit;
