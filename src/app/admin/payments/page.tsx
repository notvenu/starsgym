import Link from "next/link";
import { adminDb, requireStaff } from "@/lib/supabase";
import { inr, owed, payMethod, planName, type Plan } from "@/lib/gym";
import { proofUrls } from "@/lib/photo";
import { getPending } from "../data";
import { Empty, PageHeader, Panel } from "../kit";
import { PendingRow } from "../ui";

export const metadata = { title: "Payments — Stars Gym admin" };

type Paid = { id: string; amount_paise: number; paid_paise: number | null; cash_paise: number | null; method: string; paid_at: string; plans: Plan; profiles: { full_name: string; email: string | null } };
type Balance = { id: string; amount_paise: number; method: string; at: string; subscriptions: { user_id: string; plans: Plan; profiles: { full_name: string | null } } };

export default async function PaymentsPage() {
  const { supabase, view, branchId, isOwner } = await requireStaff();
  const recent = supabase
    .from("subscriptions")
    .select("id,amount_paise,paid_paise,cash_paise,method,paid_at,plans(*),profiles!subscriptions_user_id_fkey(full_name,email)")
    .eq("status", "active")
    .not("paid_at", "is", null)
    .order("paid_at", { ascending: false })
    .limit(30);
  // balances the desk collected (service key: no RLS, so scope by branch here); only active plans. Error (table not there yet) = no panel.
  const scope = view ?? branchId;
  const balanceQ = adminDb().from("balance_payments").select("id,amount_paise,method,at,subscriptions!inner(user_id,status,plans(track,duration_days),profiles!subscriptions_user_id_fkey(full_name))").eq("subscriptions.status", "active").order("at", { ascending: false }).limit(30);
  const [pending, asks, paid, balanceRes] = await Promise.all([
    getPending(supabase, 100, view),
    isOwner ? getPending(supabase, 100, view, true) : null,
    view ? recent.eq("branch_id", view) : recent,
    scope ? balanceQ.eq("branch_id", scope) : balanceQ,
  ]);
  const rows = (paid.data ?? []) as unknown as Paid[];
  const balances = balanceRes.error ? [] : (balanceRes.data ?? []) as unknown as Balance[];
  const when = (iso: string) => new Date(iso).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
  // UPI screenshots / receipt photos: taken at the desk, or sent by members who paid a website order
  const proofs = await proofUrls([...rows.map((p) => p.id), ...pending.rows.map((p) => p.id), ...(asks?.rows ?? []).map((p) => p.id)]);

  return (
    <>
      <PageHeader title="Payments" intro="A member's plan only starts once you confirm their payment here. Check the money first, then mark it paid." />

      {asks && asks.count > 0 && (
        <Panel title={`Discount requests · ${asks.count}`} intro="Staff want to sell below the standard price." flush>
          <div className="divide-y divide-line">{asks.rows.map((r) => <PendingRow key={r.id} {...r} proof={proofs.get(r.id) ?? null} owner />)}</div>
        </Panel>
      )}

      <Panel title={`Awaiting payment · ${pending.count}`} intro="Check the money (or the UPI screenshot against your UPI app), then mark it paid." flush>
        {pending.rows.length ? <div className="divide-y divide-line">{pending.rows.map((r) => <PendingRow key={r.id} {...r} proof={proofs.get(r.id) ?? null} owner={isOwner} />)}</div> : <Empty>Nothing to confirm right now.</Empty>}
      </Panel>

      <Panel title="Recently paid" flush>
        {rows.length ? (
          // rows, not a table: they stack on phones and line up as columns from md up
          <ul className="divide-y divide-line text-sm">
            <li aria-hidden="true" className="hidden px-5 py-3 font-label text-xs tracking-[0.16em] text-ash uppercase md:grid md:grid-cols-[1.3fr_1.5fr_9rem_6rem_10rem_8rem] md:gap-4">
              <span>Member</span><span>Plan</span><span>Method</span><span className="text-right">Amount</span><span>Paid</span><span />
            </li>
            {rows.map((p) => (
              <li key={p.id} className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-0.5 px-4 py-3 hover:bg-steel/50 sm:px-5 md:grid-cols-[1.3fr_1.5fr_9rem_6rem_10rem_8rem] md:items-center">
                <span className="truncate font-bold">{p.profiles.full_name || p.profiles.email}</span>
                <span className="text-right font-bold md:order-4">{inr(p.amount_paise)}</span>
                <span className="truncate text-body md:order-2">{planName(p.plans)}</span>
                <span className="flex justify-end gap-3 font-bold md:order-6">
                  {proofs.has(p.id) && <a href={proofs.get(p.id)} target="_blank" rel="noopener noreferrer" className="text-ash hover:text-chalk">Proof</a>}
                  <a href={`/pass/${p.id}/receipt`} download className="text-ash hover:text-chalk">Receipt</a>
                  <Link href={`/pass/${p.id}`} className="text-redtext hover:text-chalk">Pass</Link>
                </span>
                <span className="col-span-2 text-xs text-ash md:col-span-1 md:order-3 md:text-sm">
                  {payMethod(p)}{owed(p) > 0 && <b className="text-redtext"> · {inr(owed(p))} due</b>}
                  <span className="md:hidden"> · {new Date(p.paid_at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" })}</span>
                </span>
                <span className="hidden text-ash md:order-5 md:block">{new Date(p.paid_at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" })}</span>
              </li>
            ))}
          </ul>
        ) : (
          <Empty>No payments yet.</Empty>
        )}
      </Panel>

      {balances.length > 0 && (
        <Panel title="Balances collected" intro="Part payments the desk took, newest first." flush>
          <ul className="divide-y divide-line text-sm">
            {balances.map((b) => (
              <li key={b.id} className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-0.5 px-4 py-3 hover:bg-steel/50 sm:px-5 md:grid-cols-[1.3fr_1.5fr_9rem_6rem_10rem] md:items-center">
                <Link href={`/admin/members/${b.subscriptions.user_id}`} className="truncate font-bold hover:text-chalk">{b.subscriptions.profiles.full_name || "Member"}</Link>
                <span className="text-right font-bold md:order-4">{inr(b.amount_paise)}</span>
                <span className="truncate text-body md:order-2">{planName(b.subscriptions.plans)}</span>
                <span className="col-span-2 text-xs text-ash md:col-span-1 md:order-3 md:text-sm">
                  {b.method === "upi_qr" ? "UPI" : "Cash"}
                  <span className="md:hidden"> · {when(b.at)}</span>
                </span>
                <span className="hidden text-ash md:order-5 md:block">{when(b.at)}</span>
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </>
  );
}
