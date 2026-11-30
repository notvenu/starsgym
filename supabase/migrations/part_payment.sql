-- Part payment: the desk takes some money now and the rest later. Run once in the Supabase SQL editor, BEFORE deploying.
-- paid_paise: what's been received so far. NULL = paid in full (every existing row), so nothing else changes.
-- balance_due_on: the day the member promised the rest (optional).
alter table subscriptions
  add column if not exists paid_paise integer check (paid_paise >= 0),
  add column if not exists balance_due_on date;

-- Ledger: one row per balance the desk takes later (the money behind paid_paise). Server-only, like the rest of the admin data.
-- branch_id / actor_id: the plan's branch and the staff member who took it. Null if that row is removed later.
create table if not exists public.balance_payments (
  id bigint generated always as identity primary key,
  sub_id uuid not null references public.subscriptions(id) on delete cascade,
  amount_paise integer not null check (amount_paise > 0),
  method text not null check (method in ('cash', 'upi_qr')),
  branch_id uuid null references public.branches(id) on delete set null,
  actor_id uuid null references public.profiles(id) on delete set null,
  at timestamptz not null default now()
);
create index if not exists balance_payments_at_idx on public.balance_payments (at);
create index if not exists balance_payments_sub_idx on public.balance_payments (sub_id);
-- RLS on with no policies: anon and signed-in users can't touch it; only the service key (adminDb) can.
alter table public.balance_payments enable row level security;
revoke all on public.balance_payments from anon, authenticated;
