import Link from "next/link";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { adminDb, requireStaff, UUID, type Profile } from "@/lib/supabase";
import { ageOf, GENDERS, inr, LOGIN_EMAIL_DOMAIN, owed, payMethod, planName, recentGymDates, reminderText, type Plan } from "@/lib/gym";
import { photoUrl } from "@/lib/photo";
import { Attendance } from "@/components/attendance";
import { Avatar, Empty, Panel, SESSION_LABEL } from "../../kit";
import { FollowUpQueue } from "../../follow-ups/queue";
import { CollectBalance, Desk, DeletePlanButton, MemberPhotoForm, MemberTools, EditPlanForm, RenewButton, WhatsAppButton } from "../../ui";
import { deskRef, trainersFor } from "../../data";

export const metadata = { title: "Member — Stars Gym admin" };
// saves on this page (new member, renew, edit, photo) talk to Supabase many times in a row: give them a minute, not 10 s
export const maxDuration = 60;


type Sub = { id: string; status: string; method: string; cash_paise: number | null; paid_paise: number | null; balance_due_on: string | null; starts_on: string | null; ends_on: string | null; amount_paise: number; trainer_id: string | null; created_at: string; paid_at: string | null; plans: Plan };
type Visit = { day: string; session: string; created_at: string };
type LogRow = { at: string; actor_name: string | null; action: string; detail: string | null };
type Balance = { amount_paise: number; method: "cash" | "upi_qr"; at: string; sub_id: string };
type Event = { at: string; kind: "paid" | "visit" | "desk"; title: string; sub?: string };
// plan dates can be years apart, so they carry the year
const fullDay = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });

/** One member, desk-first: are they paid up, renew in one tap, reach them, their plans, and how often they come. */
export default async function MemberPage({ params }: PageProps<"/admin/members/[id]">) {
  const { id } = await params;
  const { supabase, branchId, view, isOwner } = await requireStaff();
  const days = recentGymDates(30);
  const today = days.at(-1)!;

  const [{ data: member }, subs, visits, streak, ref, log] = await Promise.all([
    supabase.from("profiles").select("*").eq("id", id).maybeSingle<Profile>(),
    supabase.from("subscriptions").select("id,status,method,cash_paise,paid_paise,balance_due_on,starts_on,ends_on,amount_paise,trainer_id,created_at,paid_at,plans(*)").eq("user_id", id).order("created_at", { ascending: false }),
    supabase.from("checkins").select("day,session,created_at").eq("user_id", id).gte("day", days[0]),
    supabase.rpc("current_streak", { uid: id }),
    deskRef(),
    // what the desk did for them (follow-ups, edits…) — the owner's log, read with the service key for the timeline
    UUID.test(id) ? adminDb().from("staff_log").select("at,actor_name,action,detail").eq("member_id", id).order("at", { ascending: false }).limit(40) : null,
  ]);
  if (!member) notFound();
  // back to the list as they left it (saved by the list's filters); only ever a query string
  const back = (await cookies()).get("members_view")?.value ?? "";
  const photo = await photoUrl(member.photo_path);

  const plans = ((subs.data ?? []) as unknown as Sub[]).filter((p) => p.status !== "cancelled"); // old cancelled rows (before plans were deleted for good)
  // balances collected at the desk (service key only; until the table exists the query errors and the staff log stands in)
  const subIds = plans.map((p) => p.id);
  const ledger = subIds.length ? await adminDb().from("balance_payments").select("amount_paise,method,at,sub_id").in("sub_id", subIds).order("at", { ascending: false }).limit(40) : null;
  const ledgerOk = !!ledger && !ledger.error;
  const balances = ledgerOk ? ((ledger!.data ?? []) as Balance[]) : [];
  const v = (visits.data ?? []) as Visit[];
  const b = ref.branches;
  const paid = plans.filter((p) => p.status === "active" && p.ends_on);
  const current = paid.find((p) => p.starts_on && p.starts_on <= today && p.ends_on! >= today);
  const upcoming = paid.filter((p) => p.starts_on && p.starts_on > today).sort((a, b) => a.starts_on!.localeCompare(b.starts_on!))[0];
  // back-to-back plans count as one run: days left go to the last end date
  const lastEnd = paid.reduce<string | null>((max, p) => (!max || p.ends_on! > max ? p.ends_on! : max), null);
  const daysLeft = current && lastEnd ? Math.round((Date.parse(lastEnd) - Date.parse(today)) / 864e5) + 1 : 0;
  const firstStart = paid.reduce<string | null>((min, p) => (p.starts_on && (!min || p.starts_on < min) ? p.starts_on : min), null);
  const totalPaid = paid.reduce((sum, p) => sum + p.amount_paise - owed(p), 0);
  const totalOwed = paid.reduce((sum, p) => sum + owed(p), 0);
  const lastGym = paid.find((p) => p.plans.track !== "personal_training" && p.plans.duration_days > 1);
  const age = ageOf(member);
  const facts = [b.find((x) => x.id === member.home_branch_id)?.name, GENDERS.find(([g]) => g === member.gender)?.[1], age != null && `${age} yrs`].filter(Boolean).join(" · ");
  const status = current
    ? { text: `Active · ${daysLeft} day${daysLeft === 1 ? "" : "s"} left`, cls: daysLeft <= 7 ? "border-red bg-redwash text-chalk" : "border-red text-redtext" }
    : lastEnd
      ? { text: `Expired ${fullDay(lastEnd)}`, cls: "border-red bg-red text-white" }
      : { text: "No plan yet", cls: "border-line text-ash" };
  const streakDays = (streak.data as number) ?? 0;
  // one story, newest first: payments, visits, and what the desk did (sales are already in as payments)
  const timeline: Event[] = [
    ...paid.filter((p) => p.paid_at).map((p) => ({ at: p.paid_at!, kind: "paid" as const, title: `Paid ${inr(p.amount_paise - owed(p))}${owed(p) ? ` of ${inr(p.amount_paise)}` : ""} · ${planName(p.plans)}`, sub: payMethod(p) })),
    ...balances.map((x) => ({ at: x.at, kind: "paid" as const, title: `Balance ${inr(x.amount_paise)} · ${planName(plans.find((p) => p.id === x.sub_id)!.plans)}`, sub: x.method === "upi_qr" ? "UPI" : "Cash" })),
    ...v.map((x) => ({ at: x.created_at, kind: "visit" as const, title: `Checked in · ${SESSION_LABEL[x.session] ?? x.session}` })),
    ...((log?.data ?? []) as LogRow[]).filter((l) => !["Sold plan", "Created order", ...(ledgerOk ? ["Balance received"] : [])].includes(l.action))
      .map((l) => ({ at: l.at, kind: "desk" as const, title: l.detail ? `${l.action}: ${l.detail}` : l.action, sub: l.actor_name ?? undefined })),
  ].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 25);
  const stamp = (iso: string) => new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
  const lastVisit = v.reduce<string | null>((max, x) => (!max || x.day > max ? x.day : max), null);
  const email = member.email && !member.email.endsWith(`@${LOGIN_EMAIL_DOMAIN}`) ? member.email : null; // not the hidden sign-in one
  // the numbers the desk asks about, in one strip
  const glance: [string, string][] = [
    ["Plan", current ? planName(current.plans) : lastGym ? planName(lastGym.plans) : "None yet"],
    ...(current?.starts_on ? [["Started", fullDay(current.starts_on)] as [string, string]] : []),
    [current ? "Valid till" : "Ended", lastEnd ? fullDay(lastEnd) : "—"],
    ...(totalOwed ? [["Balance due", inr(totalOwed)] as [string, string]] : []),
    ["Visits · 30 days", String(new Set(v.map((x) => x.day)).size)],
    ["Last visit", lastVisit ? (lastVisit === today ? "Today" : ((n) => (n === 1 ? "Yesterday" : `${n} days ago`))(Math.round((Date.parse(today) - Date.parse(lastVisit)) / 864e5))) : "Not in 30 days"],
    ["Streak", `${streakDays} day${streakDays === 1 ? "" : "s"}`],
    ...(member.emergency_contact ? [["Emergency", member.emergency_contact] as [string, string]] : []),
    ...(email ? [["Email", email] as [string, string]] : []),
  ];

  return (
    <Desk owner={isOwner} branches={b.filter((x) => x.active && (!branchId || x.id === branchId))} plans={ref.plans} offers={ref.offers} trainers={trainersFor(ref.trainers, view)} markup={ref.markupPct}>
      <Link href={`/admin/members${back.startsWith("?") ? back : ""}`} className="-mb-2 self-start text-sm font-bold text-ash hover:text-chalk">← Members</Link>

      {/* who, are they paid up, the numbers at a glance, and the things the desk does next */}
      <section className="flex flex-col gap-4 rounded-lg border border-line bg-carbon p-4 sm:p-5">
        <div className="flex min-w-0 items-center gap-4">
          <Avatar src={photo} name={member.full_name || "?"} size="size-16 sm:size-20" zoom />
          <div className="flex min-w-0 flex-col gap-1.5">
            <h1 className="font-display text-[clamp(26px,4vw,40px)] leading-none break-words uppercase">{member.full_name || "Member"}</h1>
            {(member.phone || facts) && <p className="text-sm text-ash">{[member.phone, facts].filter(Boolean).join(" · ")}</p>}
            <span className={`self-start rounded-full border px-3 py-1 text-xs font-bold tracking-wider uppercase ${status.cls}`}>{status.text}</span>
          </div>
        </div>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 border-y border-line py-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
          {glance.map(([label, value]) => (
            <div key={label} className="min-w-0">
              <dt className="text-xs text-ash">{label}</dt>
              <dd className="truncate font-semibold">{value}</dd>
            </div>
          ))}
        </dl>
        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
          <RenewButton member={member} renew={!!lastGym} lastPlanId={lastGym?.plans.id} currentEnd={lastEnd} admissionPaise={paid.length ? null : ref.admissionPaise} className="btn-red min-h-10 px-6 max-sm:basis-full" />
          <WhatsAppButton member={member} endsOn={lastEnd} expired={!current && !!lastEnd} plan={current?.plans ?? lastGym?.plans} />
          <MemberTools member={member} passId={current?.id ?? upcoming?.id ?? null} cancelSubId={current?.id ?? upcoming?.id ?? null}
            editExtra={<MemberPhotoForm id={member.id} url={photo} />} />
        </div>
      </section>

      <Panel title="Membership history" intro={paid.length ? `${firstStart ? `Member since ${fullDay(firstStart)} · ` : ""}${paid.length} plan${paid.length === 1 ? "" : "s"} · ${inr(totalPaid)} paid` : undefined} flush>
        {plans.length ? (
          <ul className="divide-y divide-line">
            {plans.map((p) => {
              const state = p.status === "pending" ? "Awaiting payment" : p.ends_on && p.ends_on < today ? "Ended" : p.starts_on && p.starts_on > today ? "Upcoming" : "Active";
              return (
                <li key={p.id} className="flex flex-wrap items-center gap-x-3 gap-y-2.5 px-4 py-3 sm:px-5">
                  <span className="min-w-0 basis-full sm:flex-1 sm:basis-0">
                    <span className="block font-bold">{planName(p.plans)} · {inr(p.amount_paise)}</span>
                    {p.status === "active" && owed(p) > 0 && <span className="block text-sm font-semibold text-redtext">{inr(p.amount_paise - owed(p))} paid · {inr(owed(p))} due{p.balance_due_on ? ` by ${fullDay(p.balance_due_on)}` : ""}</span>}
                    <span className="block text-sm text-ash">{p.starts_on ? `${fullDay(p.starts_on)} – ${fullDay(p.ends_on!)}` : "Not started"} · {payMethod(p)}</span>
                  </span>
                  <span className={`rounded-full border px-3 py-1 text-xs font-bold tracking-wider uppercase ${state === "Active" ? "border-red text-redtext" : state === "Awaiting payment" ? "border-red bg-redwash" : "border-line text-ash"}`}>{state}</span>
                  {p.status === "active" && owed(p) > 0 && <CollectBalance id={p.id} due={owed(p)} />}
                  {p.status === "pending" && <Link href={`/pay/${p.id}`} className="text-sm font-bold text-redtext hover:text-chalk">Take payment</Link>}
                  <DeletePlanButton sub={p} unpaid={p.status === "pending"} />
                  {p.status === "active" && p.starts_on && p.plans.duration_days > 1 && state !== "Ended" && (
                    <EditPlanForm key={`${p.plans.id}-${p.starts_on}-${p.ends_on}-${p.amount_paise}-${p.paid_paise}-${p.balance_due_on}-${p.trainer_id}`} sub={{ ...p, starts_on: p.starts_on }} />
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <Empty>No plans yet.</Empty>
        )}
      </Panel>

      <Panel title="Timeline" intro="Payments, visits and what the desk did — newest first." flush>
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-5 py-3">
          <span className="flex-1 text-sm text-ash">Reach out: add a note, then WhatsApp or call — it shows here.</span>
          <FollowUpQueue items={[{
            memberId: member.id, name: member.full_name, phone: member.phone, sub: lastGym && lastEnd ? `${planName(lastGym.plans)} · ${lastEnd >= today ? "ends" : "ended"} ${fullDay(lastEnd)}` : "No plan yet",
            text: lastEnd ? reminderText(member.full_name, lastGym?.plans, lastEnd, today) : `Hi ${member.full_name.split(" ")[0] || "there"}!`,
          }]} label="Follow up" />
        </div>
        {timeline.length ? (
          <ol className="divide-y divide-line">
            {timeline.map((e, i) => (
              <li key={i} className="flex items-start gap-3 px-5 py-2.5 text-sm">
                <span className={`mt-1.5 size-2 shrink-0 rounded-full ${e.kind === "paid" ? "bg-red" : e.kind === "desk" ? "bg-chalk" : "bg-strong"}`} aria-hidden="true" />
                <span className="min-w-0 flex-1">
                  <span className={`block ${e.kind === "visit" ? "text-ash" : "font-semibold"}`}>{e.title}</span>
                  {e.sub && <span className="block text-xs text-ash">{e.sub}</span>}
                </span>
                <time dateTime={e.at} className="shrink-0 text-xs text-ash tabular-nums">{stamp(e.at)}</time>
              </li>
            ))}
          </ol>
        ) : (
          <Empty>Nothing yet.</Empty>
        )}
      </Panel>

      <Panel title="Attendance" intro="Last 30 days.">
        <Attendance days={days} visits={v} streak={(streak.data as number) ?? 0} />
      </Panel>

    </Desk>
  );
}
