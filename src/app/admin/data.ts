import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { adminDb, allRows } from "@/lib/supabase";
import { unstable_cache, revalidateTag } from "next/cache";
import { branchUpi, gymDate, inr, markupOf, owed, planName, type Branch, type Offer, type Plan } from "@/lib/gym";

type PendingSub = { branches: { upi_id?: string | null } | null; trainer_id: string | null; id: string; amount_paise: number; method: string; created_at: string; approval: string | null; standard_paise: number | null; plans: Plan; profiles: { full_name: string; email: string | null }; requester: { full_name: string } | null };

/** Orders waiting for payment (or, with onlyApprovals, for the owner to approve a staff discount), shaped for <PendingRow>. */
export async function getPending(supabase: SupabaseClient, limit = 100, branchId: string | null = null, onlyApprovals = false) {
  const q = supabase
    .from("subscriptions")
    .select("id,amount_paise,method,created_at,approval,standard_paise,trainer_id,plans(*),profiles!subscriptions_user_id_fkey(full_name,email),requester:profiles!subscriptions_requested_by_fkey(full_name),branches(*)", { count: "exact" })
    .eq("status", "pending")
    .order("created_at", { ascending: false })
    .limit(limit);
  const scoped = onlyApprovals ? q.eq("approval", "pending") : q;
  const { data, count } = await (branchId ? scoped.eq("branch_id", branchId) : scoped);
  const rows = ((data ?? []) as unknown as PendingSub[]).map((s) => ({
    id: s.id,
    title: `${s.profiles.full_name || s.profiles.email} · ${planName(s.plans)}`,
    approval: s.approval,
    method: s.method,
    amountPaise: s.amount_paise,
    upiId: branchUpi(s.branches),
    createdAt: s.created_at,
    ask: s.approval === "pending" ? `${s.requester?.full_name || "Staff"} asked for ${inr(s.amount_paise)} · standard ${inr(s.standard_paise ?? s.amount_paise)}` : null,
    meta: `${inr(s.amount_paise)} · ${s.method === "razorpay" ? "online (unconfirmed)" : s.method === "upi_qr" ? "UPI at desk" : s.method} · REF ${s.id.slice(0, 8).toUpperCase()} · ${new Date(s.created_at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" })}`,
  }));
  return { rows, count: count ?? rows.length };
}

/** [id, name, their PT fee per month in paise — null = the standard PT price] */
export type Trainer = [id: string, name: string, feePaise: number | null];

/**
 * What every desk page reads but only the owner's settings change: branches, active plans and offers, the admission fee
 * and the trainers. Cached across requests and users (tag "desk"); every admin save expires it (clearDesk), and it
 * refreshes itself every 5 minutes anyway. Service key: nothing here is per-user — pages scope it to their branch.
 */
export const deskRef = unstable_cache(
  async () => {
    const db = adminDb();
    const [branches, plans, offers, settings, trainers] = await Promise.all([
      db.from("branches").select("*").order("created_at"),
      db.from("plans").select("*").eq("active", true).order("track").order("duration_days"),
      db.from("offers").select("*").eq("active", true),
      db.from("site_settings").select("*").eq("id", 1).maybeSingle(), // *: still works before custom_markup_pct exists
      // ponytail: * so the picker still works before the pt_fee_paise column is added
      db.from("site_items").select("*").eq("kind", "trainer").order("sort"),
    ]);
    return {
      branches: (branches.data ?? []) as Branch[],
      plans: (plans.data ?? []) as Plan[],
      offers: (offers.data ?? []) as Offer[],
      admissionPaise: (settings.data?.admission_fee_paise as number | undefined) ?? 0,
      markupPct: markupOf(settings.data),
      trainers: (trainers.data ?? []).map((t) => ({ id: t.id as string, name: (t.title as string) || "Trainer", fee: (t.pt_fee_paise as number | null) ?? null, branchId: (t.branch_id as string | null) ?? null })),
    };
  },
  ["desk-ref"],
  { tags: ["desk"], revalidate: 300 },
);

/** After any admin save: the next page load reads fresh prices, offers, branches and trainers. */
export const clearDesk = () => revalidateTag("desk", { expire: 0 });

/** Trainers for the PT picker: this branch's plus both-branch ones. */
export const trainersFor = (all: Awaited<ReturnType<typeof deskRef>>["trainers"], branchId: string | null): Trainer[] =>
  all.filter((t) => !branchId || !t.branchId || t.branchId === branchId).map((t) => [t.id, t.name, t.fee]);

/** A correction to the money of a day: `delta` paise (negative: taken off a sale; positive: a balance collected). */
export type MoneyFix = { subId: string; day: string; delta: number; track: string | null; days: number | null; method: string; branchId: string | null };

type SubRow = { id: string; amount_paise: number; paid_paise: number | null; paid_at: string; method: string; branch_id: string | null; plans: { track: string; duration_days: number } | null };
type LedgerRow = { sub_id: string; amount_paise: number; method: string; branch_id: string | null; at: string };

/**
 * Part payments, by the day the money came in. A sale counts only what was received at the sale: amount_paise minus
 * what's still owed minus every balance paid since (balance_payments). So a sale gets -(owed + all its balances) on its
 * own day, and each balance gets +amount on the day it was paid, by its own method. Only active subscriptions count.
 * Corrections to add on top of sums that use the agreed price (the SQL rpcs). A failed query counts as no rows.
 */
export async function partPayFixes(from: string, to: string, branch: string | null): Promise<MoneyFix[]> {
  const db = adminDb();
  const SUB = "id,amount_paise,paid_paise,paid_at,method,branch_id,plans(track,duration_days)";
  const { data: ledgerRows, error: ledgerErr } = await allRows<LedgerRow>(() => db.from("balance_payments").select("sub_id,amount_paise,method,branch_id,at").order("id"));
  const ledger = ledgerErr ? [] : ledgerRows; // table not there yet: no balances
  const laterPaid = new Map<string, number>(); // balances collected per sub, any date
  for (const r of ledger) laterPaid.set(r.sub_id, (laterPaid.get(r.sub_id) ?? 0) + r.amount_paise);
  const out: MoneyFix[] = [];
  const fix = (s: SubRow, day: string, delta: number, method: string, branchId: string | null): MoneyFix =>
    ({ subId: s.id, day, delta, track: s.plans?.track ?? null, days: s.plans?.duration_days ?? null, method, branchId });

  // sales made in the range: the part not received at the sale comes off that day
  const sales = await allRows<SubRow>(() => {
    const q = db.from("subscriptions").select(SUB).eq("status", "active").gte("paid_at", from).lt("paid_at", to).order("id");
    return branch ? q.eq("branch_id", branch) : q;
  });
  if (!sales.error) {
    for (const s of sales.data) {
      const d = owed(s) + (laterPaid.get(s.id) ?? 0);
      if (d > 0) out.push(fix(s, gymDate(new Date(s.paid_at)), -d, s.method, s.branch_id));
    }
  }

  // balances collected in the range: each on its own day, by its own method, for its sale's plan and branch
  const t0 = Date.parse(from), t1 = Date.parse(to);
  const inRange = ledger.filter((r) => Date.parse(r.at) >= t0 && Date.parse(r.at) < t1 && (!branch || r.branch_id === branch));
  const ids = [...new Set(inRange.map((r) => r.sub_id))];
  const subs = new Map<string, SubRow>();
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await db.from("subscriptions").select(SUB).eq("status", "active").in("id", ids.slice(i, i + 200));
    if (error) return out;
    for (const s of (data ?? []) as unknown as SubRow[]) subs.set(s.id, s);
  }
  for (const r of inRange) {
    const s = subs.get(r.sub_id);
    if (s) out.push(fix(s, gymDate(new Date(r.at)), r.amount_paise, r.method, r.branch_id));
  }
  return out;
}

/** One branch's day. Money fields are for the owner's eyes only (the page hides them from staff). */
export type BranchDay = { name: string; checkins: number; sales: number; renewed: number; newMembers: number; ended: number; expiringWeek: number; collected: number; cash: number; upi: number; online: number };

/** One plan sold that day, for the summary's lists. */
export type DaySale = { id: string; userId: string; name: string; plan: string; amount: number; branch: string; kind: "new" | "renewal" | "pass" };

export type DaySummary = {
  people: DaySale[];
  day: string; collected: number; cash: number; upi: number; online: number; sales: number; newMembers: number;
  renewed: number; checkins: number; byBranch: BranchDay[]; ended: number; expiringWeek: number;
  approvals: number; staffActions: number;
};

/** One gym day at a glance, for the owner: money in (by method), sales, sign-ups, visits, plans running out, and what's
 *  waiting on them. Gym days are Asia/Kolkata. */
export async function daySummary(supabase: SupabaseClient, day: string): Promise<DaySummary> {
  const next = new Date(Date.parse(`${day}T00:00:00+05:30`) + 864e5).toISOString();
  const from = `${day}T00:00:00+05:30`;
  const weekOut = new Date(Date.parse(`${day}T12:00:00+05:30`) + 8 * 864e5).toISOString().slice(0, 10);
  const [paid, visits, joined, ended, expiring, approvals, log, branches, fixes] = await Promise.all([
    supabase.from("subscriptions").select("id,user_id,created_at,amount_paise,paid_paise,cash_paise,method,branch_id,plans(track,duration_days),profiles!subscriptions_user_id_fkey(full_name)").eq("status", "active").gte("paid_at", from).lt("paid_at", next).limit(5000),
    supabase.from("checkins").select("branch_id").eq("day", day).limit(5000),
    supabase.from("profiles").select("home_branch_id").eq("role", "member").gte("created_at", from).lt("created_at", next).limit(5000),
    supabase.from("subscriptions").select("user_id,branch_id").eq("status", "active").eq("ends_on", day).limit(2000),
    supabase.from("subscriptions").select("branch_id").eq("status", "active").gt("ends_on", day).lte("ends_on", weekOut).limit(5000),
    supabase.from("subscriptions").select("id", { count: "exact", head: true }).eq("status", "pending").eq("approval", "pending"),
    supabase.from("staff_log").select("id", { count: "exact", head: true }).gte("at", from).lt("at", next),
    supabase.from("branches").select("id,name").eq("active", true).order("created_at"),
    partPayFixes(from, next, null),
  ]);
  const sales = (paid.data ?? []) as unknown as { id: string; user_id: string; created_at: string; amount_paise: number; paid_paise: number | null; cash_paise: number | null; method: string; branch_id: string | null; plans: Pick<Plan, "track" | "duration_days"> | null; profiles: { full_name: string } | null }[];
  // renewed = a membership (not a day pass) sold to someone who already had an earlier plan; the rest are first memberships
  const { data: before } = sales.length ? await supabase.from("subscriptions").select("id,user_id,created_at").eq("status", "active").in("user_id", [...new Set(sales.map((s) => s.user_id))]) : { data: [] };
  const earlier = (before ?? []) as { id: string; user_id: string; created_at: string }[];
  const renewal = (s: (typeof sales)[number]) => (s.plans?.duration_days ?? 0) > 1 && earlier.some((e) => e.user_id === s.user_id && e.id !== s.id && e.created_at < s.created_at);
  // money by method: sales at the agreed price, then part-payment corrections (partPayFixes) by their method
  const tally = (rows: typeof sales, fx: MoneyFix[]) => {
    const t = { collected: 0, cash: 0, upi: 0, online: 0 };
    for (const s of rows) {
      t.collected += s.amount_paise;
      t.cash += s.method === "cash" ? s.amount_paise : s.cash_paise ?? 0;
      t.upi += s.method === "upi_qr" ? s.amount_paise - (s.cash_paise ?? 0) : 0;
      t.online += s.method === "razorpay" ? s.amount_paise : 0;
    }
    for (const f of fx) {
      t.collected += f.delta;
      if (f.method === "cash") t.cash += f.delta;
      else if (f.method === "upi_qr") t.upi += f.delta;
      else if (f.method === "razorpay") t.online += f.delta;
    }
    return t;
  };
  // plans that ended that day whose member hasn't bought another since
  const endedRows = (ended.data ?? []) as { user_id: string; branch_id: string | null }[];
  const endedIds = [...new Set(endedRows.map((r) => r.user_id))];
  const { data: renewed } = endedIds.length
    ? await supabase.from("subscriptions").select("user_id").eq("status", "active").gt("ends_on", day).in("user_id", endedIds)
    : { data: [] };
  const back = new Set((renewed ?? []).map((r) => r.user_id as string));
  const v = (visits.data ?? []) as { branch_id: string }[];
  return {
    day,
    ...tally(sales, fixes),
    sales: sales.length,
    renewed: sales.filter(renewal).length,
    // who bought what: first memberships, renewals, and day passes / trials
    people: sales.map((s) => ({
      id: s.id,
      userId: s.user_id,
      name: s.profiles?.full_name || "Member",
      plan: s.plans ? planName(s.plans) : "Plan",
      // what came in at the sale: the agreed price less its correction (still owed + balances paid since)
      amount: s.amount_paise + fixes.filter((f) => f.subId === s.id && f.delta < 0).reduce((n, f) => n + f.delta, 0),
      branch: ((branches.data ?? []) as { id: string; name: string }[]).find((b) => b.id === s.branch_id)?.name ?? "",
      kind: (s.plans?.duration_days ?? 0) <= 1 ? "pass" : renewal(s) ? "renewal" : "new",
    })),
    newMembers: (joined.data ?? []).length,
    checkins: v.length,
    byBranch: ((branches.data ?? []) as { id: string; name: string }[]).map((b) => {
      const mine = sales.filter((s) => s.branch_id === b.id);
      return {
        name: b.name,
        checkins: v.filter((x) => x.branch_id === b.id).length,
        sales: mine.length,
        renewed: mine.filter(renewal).length,
        newMembers: ((joined.data ?? []) as { home_branch_id: string | null }[]).filter((m) => m.home_branch_id === b.id).length,
        ended: new Set(endedRows.filter((r) => r.branch_id === b.id && !back.has(r.user_id)).map((r) => r.user_id)).size,
        expiringWeek: ((expiring.data ?? []) as { branch_id: string | null }[]).filter((x) => x.branch_id === b.id).length,
        ...tally(mine, fixes.filter((f) => f.branchId === b.id)),
      };
    }),
    ended: endedIds.filter((id) => !back.has(id)).length,
    expiringWeek: (expiring.data ?? []).length,
    approvals: approvals.count ?? 0,
    staffActions: log.count ?? 0,
  };
}

/** Open enquiries a desk can see (count): a single-branch staff member gets their branch's plus the "any branch" ones; the
 *  owner and both-branch staff get all, or the switched-to branch's. Service key — enquiries are owner-only in the
 *  database — so call it only after requireStaff. */
export async function openEnquiries(branchId: string | null, view: string | null) {
  const scope = branchId ?? view;
  const q = adminDb().from("enquiries").select("id", { count: "exact", head: true }).eq("handled", false);
  return scope ? q.or(`branch_id.is.null,branch_id.eq.${scope}`) : q;
}
