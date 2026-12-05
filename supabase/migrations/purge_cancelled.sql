-- Cancelled plans are now deleted outright (the app no longer writes status = 'cancelled'). Run once in the Supabase SQL editor
-- to clear the old ones. balance_payments rows go with them (on delete cascade). The staff log keeps its "Cancelled plan" lines.
delete from public.subscriptions where status = 'cancelled';
