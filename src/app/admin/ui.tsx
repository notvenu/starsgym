"use client";

import Link from "next/link";
import { Sheet } from "@/components/sheet";
export { Sheet };
import { useRouter } from "next/navigation";
import { createContext, startTransition, useActionState, useContext, useEffect, useRef, useState, useTransition } from "react";
import { Field, MemberDetailsFields, PhoneField } from "@/components/client";
import { confirmDialog, ResultToast, toastResult, keepFields, withUndo } from "@/components/feedback";
import { PhotoCapture } from "@/components/photo";
import { ProofCheck, ProofInput } from "@/components/receipt";
import type { Profile } from "@/lib/supabase";
import type { Trainer } from "./data";
import { waNumber } from "./kit";
import { ageOf, GENDERS, LOGIN_EMAIL_DOMAIN, offerLabel, OFFER_LENGTHS, bestOffer, CUSTOM_DAYS, CUSTOM_MONTHS, customPrice, DAY_NAMES, DEFAULT_MARKUP, discounted, DURATIONS, isStandard, gymDate, gymDateIn, hhmm, inr, planEnd, planName, prettyDay, reminderText, trainerFee, TRACKS, type Branch, type Holiday, type Offer, type Plan, type Track, waLink } from "@/lib/gym";
import { addHoliday, addMember, collectBalance, adminChangePhoto, adminSaveMember, assignTrainer, decideDiscount, resetPassword, cancelPlan, cancelSub, decideRequest, switchBranch, deleteHoliday, deleteMember, markPaid, renewMember, replaceDoorKey, editPlan, editablePlans, setOrderPrice, saveAdmission, saveMarkup, saveBranch, saveOffer, savePrices, setOfferActive, type Created, type EditableSub, type Result } from "./actions";

const Status = ResultToast; // results show as toasts

/** Opens WhatsApp (new tab / the app) with the member's message ready, after a sale, plan change or cancellation. A
 *  browser that blocks the tab (it opens after the server replied, or 10 s after "Delete") gets one tap to open it. */
const openWa = async (wa?: string) => {
  if (!wa) return;
  if (window.open(wa, "_blank")) return;
  if (await confirmDialog({ title: "Send the WhatsApp message?", body: "Your browser blocked it from opening by itself.", confirm: "Open WhatsApp" })) window.open(wa, "_blank", "noopener");
};
/** toastResult, then the result's WhatsApp message (if it has one). */
const toastWa = (r: Result) => {
  toastResult(r);
  if (!r?.error) void openWa(r?.wa);
};

/** A button that opens its content in a pop-up (a sheet from the bottom on phones). `startOpen` for deep links like ?new=1. */
export function AdminModal({ label, title, className = "btn-red", children }: { label: React.ReactNode; title: string; className?: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  // the form mounts on first open, then stays (closing by mistake keeps what was typed). Mounted up front, the
  // new-member form's photo picker fetched the 13 MB face checker on every Overview / Members visit.
  const [opened, setOpened] = useState(false);
  return (
    <>
      <button type="button" onClick={() => { setOpened(true); setOpen(true); }} className={className}>{label}</button>
      <Sheet title={title} open={open} onClose={() => setOpen(false)}>{opened && children}</Sheet>
    </>
  );
}

/** An unpaid order. Staff take the money; the owner can also reprice, cancel, and settle staff discount requests. */
export function PendingRow({ id, title, meta, method, approval, ask, owner, proof, amountPaise, createdAt, upiId }: { id: string; title: string; meta: string; method: string; approval: string | null; ask: string | null; owner: boolean; proof: string | null; amountPaise: number; createdAt: string; upiId: string }) {
  const [pending, start] = useTransition();
  const [state, setState] = useState<Result>();
  const [editing, setEditing] = useState(false);
  const [paying, setPaying] = useState(false);
  const waiting = approval === "pending";
  return (
    <div className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center">
      <div className="min-w-0 flex-1">
        <p className="font-bold">{title}</p>
        <p className="text-sm text-ash">{meta}</p>
        {ask && <p className="mt-1 text-sm font-semibold text-redtext">Discount request · {ask}</p>}
        {proof && !paying && (
          <a href={proof} target="_blank" rel="noopener noreferrer" className="mt-2 flex w-fit items-center gap-3 text-sm font-bold text-chalk hover:text-redtext">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={proof} alt="" className="size-11 shrink-0 rounded-md border border-red object-cover" />
            Payment screenshot sent · check it
          </a>
        )}
        {owner && (editing ? (
          // agreed a different price at the desk (admission, if any, stays on top)
          <form
            className="mt-2 flex flex-wrap items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const rupees = Number(new FormData(e.currentTarget).get("rupees"));
              start(async () => {
                const r = await setOrderPrice(id, rupees);
                setState(r);
                if (!r?.error) setEditing(false);
              });
            }}
          >
            <span className="flex items-center rounded border border-line bg-ink focus-within:border-red">
              <span className="pl-3 text-ash">₹</span>
              <input name="rupees" type="number" inputMode="decimal" min="0" step="any" required autoFocus placeholder="Plan price" className="min-h-10 w-32 bg-transparent px-2 font-bold text-chalk outline-none" />
            </span>
            <button disabled={pending} className="btn-red min-h-10 px-4 text-xs">Save</button>
            <button type="button" onClick={() => setEditing(false)} className="btn-ghost min-h-10 px-3 text-xs">Close</button>
          </form>
        ) : (
          <button type="button" onClick={() => setEditing(true)} className="mt-1 cursor-pointer text-sm font-bold text-redtext hover:text-chalk">Change price</button>
        ))}
        <Status state={state} />
        {paying && <MarkPaidForm id={id} cash={method === "cash"} sent={proof} amountPaise={amountPaise} createdAt={createdAt} upiId={upiId} onClose={() => setPaying(false)} />}
      </div>
      {!paying && <div className="flex shrink-0 flex-wrap gap-2 [&>*]:whitespace-nowrap max-sm:[&>*]:flex-1">
        {owner && waiting ? (
          <>
            <button disabled={pending} onClick={() => start(async () => toastResult(await decideDiscount(id, false)))} className="btn-ghost min-h-10 px-3.5 text-xs">Turn down</button>
            <button disabled={pending} onClick={() => start(async () => toastResult(await decideDiscount(id, true)))} className="btn-red min-h-10 px-4 text-xs">Approve</button>
          </>
        ) : waiting ? (
          <span className="flex min-h-10 items-center text-sm text-ash">Waiting for the owner</span>
        ) : (
          <>
            <a href={`/pay/${id}`} className="btn-ghost min-h-10 px-3.5 text-xs">QR</a>
            {owner && <button disabled={pending} onClick={async () => (await confirmDialog({ title: "Cancel this order?", body: meta, confirm: "Cancel order", danger: true })) && start(async () => toastWa(await cancelSub(id)))} className="btn-ghost min-h-10 px-3.5 text-xs">Cancel</button>}
            <button disabled={pending} onClick={() => setPaying(true)} className="btn-red min-h-10 px-4 text-xs">{proof ? "Verify & mark paid" : "Mark paid"}</button>
          </>
        )}
      </div>}
    </div>
  );
}

/** "Mark paid" on an order: an optional payment photo (UPI screenshot), then confirm.
 *  A screenshot the member already sent counts — the desk checks it against their UPI app first. */
function MarkPaidForm({ id, cash, sent, amountPaise, createdAt, upiId, onClose }: { id: string; cash: boolean; sent: string | null; amountPaise: number; createdAt: string; upiId: string; onClose: () => void }) {
  const [state, action, pending] = useActionState(async (prev: Result, form: FormData) => {
    const r = await markPaid(prev, form);
    if (r?.ok) {
      void openWa(r.wa);
      toastResult(r);
    } // the paid row leaves the list with the refresh, taking its own toast with it
    return r?.ok ? undefined : r;
  }, undefined);
  return (
    <form noValidate onSubmit={keepFields(action)} className="mt-3 flex flex-col gap-3 rounded-md border border-line bg-panel p-3">
      <input type="hidden" name="id" value={id} />
      {sent && (
        <a href={sent} target="_blank" rel="noopener noreferrer" className="flex flex-col gap-2">
          <span className="label">Member&apos;s screenshot</span>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={sent} alt="Payment screenshot the member sent" className="max-h-80 w-full rounded-md border border-line bg-ink object-contain" />
          <span className="text-xs text-ash">Tap to open full size.</span>
        </a>
      )}
      {sent && <ProofCheck src={sent} amountPaise={amountPaise} createdAt={createdAt} upiId={upiId} />}
      {!cash && <ProofInput hint={sent ? "Only if you want to replace theirs." : "Screenshot of the UPI payment."} />}
      <div className="flex flex-wrap items-center gap-2">
        <button disabled={pending} className="btn-red min-h-11 px-5 text-xs whitespace-nowrap max-sm:flex-1">{pending ? "Saving…" : "Confirm paid"}</button>
        <button type="button" onClick={onClose} className="btn-ghost min-h-11 px-4 text-xs max-sm:flex-1">Cancel</button>
        <Status state={state} />
      </div>
    </form>
  );
}

type Kind = "membership" | "day_pass" | "trial" | "none" | "pt";
const KINDS: [Kind, string, string][] = [
  ["membership", "Membership", "Monthly to yearly"],
  ["day_pass", "Day pass", "One day"],
  ["trial", "Trial day", "First visit"],
  ["none", "Account only", "Sell later"],
];
const MEMBERSHIPS: Track[] = ["strength", "strength_cardio", "couples", "personal_training"];
// personal training is sold as an add-on on top of one of these, with its own fee
const GYM_TRACKS: Track[] = ["strength", "strength_cardio", "couples"];
const PT_ONLY: [Kind, string, string] = ["pt", "PT only", "Add-on to their plan"];

/** Desk onboarding: details → pass → payment, then straight to the member's ticket. */
type NewMemberProps = { branches: Branch[]; plans: Plan[]; offers: Offer[]; trainers: Trainer[]; admissionPaise?: number; markup?: number };

/** "+ New member": the form, then the account-created screen. "Add another" starts a fresh, empty form. */
export function AddMemberForm(props: NewMemberProps) {
  const [round, setRound] = useState(0);
  return <NewMemberForm key={round} {...props} onAnother={() => setRound((n) => n + 1)} />;
}

function NewMemberForm({ branches, plans, offers, trainers, admissionPaise = 0, markup, onAnother }: NewMemberProps & { onAnother: () => void }) {
  const [state, action, pending] = useActionState(async (prev: Result, form: FormData) => {
    const r = await addMember(prev, form);
    void openWa(r?.created?.wa);
    return r;
  }, undefined);
  if (state?.created) return <AccountCreated c={state.created} onAnother={onAnother} />;
  return (
    <form noValidate onSubmit={keepFields(action)} className="flex flex-col gap-8">
      <Step n="01" title="Member details">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {/* phone first: it's how they sign in, and what the desk asks for first. No autofill: it's someone else's
              number, and the browser would fill in the staff member's own */}
          <PhoneField autoComplete="off" />
          <Field label="Full name" name="full_name" required />
          <Field label="Email (optional)" name="email" type="email" inputMode="email" autoComplete="off" placeholder="They can sign in with their phone" />
          <Select label="Branch" name="branch_id" options={branches.map((b) => [b.id, b.name])} />
          <MemberDetailsFields phone={false} closedEmergency />
          <div className="sm:col-span-2">
            <PhotoCapture label="Member photo · staff check it when they scan the pass" required back />
          </div>
        </div>
      </Step>
      <PlanSteps plans={plans} offers={offers} trainers={trainers} markup={markup} admissionPaise={admissionPaise} kinds={KINDS} first={2} verb="Create" pending={pending} state={state} />
    </form>
  );
}

/**
 * Refresh the page behind a desk form once its save has finished showing. Called from inside the save (a form action),
 * a router.refresh() would join the save's transition, and the button would stay on "Saving…" until the whole page —
 * every member on the list — had re-rendered. Here the refresh starts after the save's result is on screen.
 */
function useRefreshAfterSave() {
  const router = useRouter();
  const [saves, setSaves] = useState(0);
  useEffect(() => {
    if (saves) startTransition(() => router.refresh());
  }, [saves, router]);
  return () => setSaves((n) => n + 1);
}

/** After "+ New member": who was created, the temporary password (shown once), a QR that signs the member in on their
 *  own phone so they can set their own password, and where the plan stands. */
function AccountCreated({ c, onAnother }: { c: Created; onAnother: () => void }) {
  const router = useRouter();
  // the list behind the pop-up picks up the new member in the background — the save itself doesn't wait for it
  useEffect(() => startTransition(() => router.refresh()), [router]);
  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center gap-3">
        <span aria-hidden="true" className="flex size-11 shrink-0 items-center justify-center rounded-full bg-red text-xl font-bold text-white">✓</span>
        <div className="min-w-0">
          <p className="font-display text-3xl leading-none uppercase">{c.password ? "Account created" : "Member updated"}</p>
          <p className="truncate text-ash">{c.name}</p>
        </div>
      </div>

      <dl className="grid grid-cols-1 gap-3 rounded-lg border border-line bg-panel p-4 text-sm sm:grid-cols-2">
        <div className="min-w-0"><dt className="label">Email</dt><dd className={`mt-0.5 truncate font-semibold ${c.email ? "" : "text-ash"}`}>{c.email || "None — added later"}</dd></div>
        <div><dt className="label">Phone</dt><dd className="mt-0.5 font-semibold">{c.phone}</dd></div>
      </dl>

      {c.password ? (
        // the password and sign-in link are in the WhatsApp message only — not on this screen
        <div className="flex flex-col gap-3 rounded-lg border border-redline bg-redwash p-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm text-body">Their sign-in details (temporary password{c.loginUrl ? " and one-tap link" : ""}) are in the WhatsApp message to {c.phone}. They set their own password when they sign in.</p>
          {c.wa && <button type="button" onClick={() => void openWa(c.wa)} className="btn-red min-h-11 shrink-0 px-4 text-xs">Send on WhatsApp</button>}
        </div>
      ) : (
        <p className="rounded-lg border border-line px-4 py-3 text-sm text-ash">They already had an account, so their password hasn&apos;t changed.</p>
      )}

      {c.saveError && (
        <p role="alert" className="rounded-lg border border-redline bg-redwash px-4 py-3 text-sm font-semibold">{c.saveError}</p>
      )}
      {c.planError && (
        <p role="alert" className="rounded-lg border border-redline bg-redwash px-4 py-3 text-sm font-semibold">
          The plan wasn&apos;t sold: {c.planError} Sell it from the member&apos;s ⋯ menu → Renew.
        </p>
      )}
      {c.plans.map((plan) => (
        <div key={plan.subId} className="flex flex-col gap-3 rounded-lg border border-line p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <p className="font-bold">{plan.label} · {inr(plan.amount)}</p>
            <p className="text-sm text-ash">
              {plan.state === "paid" ? `Paid · active${plan.endsOn ? ` till ${prettyDay(plan.endsOn)}` : ""}` : "Waiting for payment"}
            </p>
          </div>
          {plan.state === "pay" && <Link href={`/pay/${plan.subId}`} className="btn-red min-h-11 shrink-0 px-4 text-xs">Show UPI QR</Link>}
          {plan.state === "paid" && <a href={`/pass/${plan.subId}/receipt`} download className="btn-red min-h-11 shrink-0 px-4 text-xs">Download receipt</a>}
        </div>
      ))}

      <button type="button" onClick={onAnother} className="btn-ghost min-h-12">Add another member</button>
    </div>
  );
}

type DeskData = { owner: boolean; branches: Branch[]; plans: Plan[]; offers: Offer[]; trainers: Trainer[]; markup?: number };
const DeskContext = createContext<DeskData>({ owner: false, branches: [], plans: [], offers: [], trainers: [] });
/** What every row's Renew / Edit needs (prices, offers, trainers, branches), sent once per page instead of once per row. */
export function Desk({ children, ...value }: DeskData & { children: React.ReactNode }) {
  return <DeskContext value={value}>{children}</DeskContext>;
}

/** Renew / sell in one tap: opens the plan form with their last plan already picked. Cash is the default, so a plain
 *  renewal is this button, then "Renew & issue pass". */
export function RenewButton({ member, renew, lastPlanId, currentEnd, admissionPaise, className }: {
  member: Pick<Profile, "id" | "full_name" | "home_branch_id">; renew: boolean; lastPlanId?: string | null; currentEnd?: string | null; admissionPaise: number | null; className?: string;
}) {
  const [open, setOpen] = useState(false);
  const verb = renew ? "Renew" : "Sell plan";
  const refresh = useRefreshAfterSave();
  return (
    <>
      {className ? (
        <button type="button" onClick={() => setOpen(true)} className={className}>{verb}</button>
      ) : (
        // list rows: a big red icon on phones (the thumb target), the word on wider screens
        <>
          <button type="button" onClick={() => setOpen(true)} aria-label={`${verb} ${member.full_name}`} title={verb}
            className="flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-full bg-red text-white transition-transform active:scale-95 sm:hidden">
            <Icon size={20} d={renew ? "M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7" : "M12 5v14M5 12h14"} />
          </button>
          <button type="button" onClick={() => setOpen(true)} className="btn-ghost min-h-9 shrink-0 px-3 text-xs max-sm:hidden">{verb}</button>
        </>
      )}
      {open && (
        <Sheet title={`${verb} · ${member.full_name}`} open onClose={() => setOpen(false)}>
          <RenewForm userId={member.id} branchId={member.home_branch_id} lastPlanId={lastPlanId} currentEnd={currentEnd} admissionPaise={admissionPaise} onDone={() => { setOpen(false); refresh(); }} />
        </Sheet>
      )}
    </>
  );
}

/** Sell an existing member their next plan. Starts the day after their current one ends. */
function RenewForm({ userId, branchId, lastPlanId, currentEnd, admissionPaise, onDone }: { userId: string; branchId: string | null; lastPlanId?: string | null; currentEnd?: string | null; admissionPaise: number | null; onDone?: () => void }) {
  const { plans, offers, trainers, markup } = useContext(DeskContext);
  // the day after their current plan (or run of plans) ends; today when nothing is running
  const today = gymDate();
  const startOn = currentEnd && currentEnd >= today ? new Date(Date.parse(`${currentEnd}T12:00:00Z`) + 864e5).toISOString().slice(0, 10) : today;
  const [state, action, pending] = useActionState(async (prev: Result, form: FormData) => {
    const r = await renewMember(prev, form);
    if (r?.ok) {
      void openWa(r.wa);
      toastResult(r); // the sheet closes, so the confirmation can't live inside it
      onDone?.(); // RenewButton refreshes the list once the sheet has closed
    }
    return r?.ok ? undefined : r;
  }, undefined);
  return (
    <form noValidate onSubmit={keepFields(action)} className="flex flex-col gap-8">
      <input type="hidden" name="user_id" value={userId} />
      <input type="hidden" name="branch_id" value={branchId ?? ""} />
      <PlanSteps plans={plans} offers={offers} trainers={trainers} markup={markup} admissionPaise={admissionPaise} kinds={[...KINDS.filter(([k]) => k === "membership" || k === "day_pass"), PT_ONLY]} first={1} verb="Renew" pending={pending} state={state} start={plans.find((p) => p.id === lastPlanId)} startOn={startOn} extendsFrom={currentEnd && currentEnd >= today ? currentEnd : null} />
    </form>
  );
}

/** Pass → payment → submit. admissionPaise null = they've had a membership, so no admission field. `start` pre-picks
 *  the track and length (their last plan). */
function PlanSteps({ plans, offers, trainers, markup = DEFAULT_MARKUP, admissionPaise, kinds, first, verb, pending, state, start, startOn, extendsFrom }: {
  plans: Plan[]; offers: Offer[]; trainers: Trainer[]; markup?: number; admissionPaise: number | null; kinds: typeof KINDS; first: number; verb: string; pending: boolean; state: Result; start?: Plan; startOn?: string; extendsFrom?: string | null;
}) {
  const pre = start && GYM_TRACKS.includes(start.track) ? start : undefined;
  const [kind, setKind] = useState<Kind>("membership");
  const [picking, setPicking] = useState(!pre); // a renewal starts on their last plan; "Change" opens the full chooser
  const [track, setTrack] = useState<Track>(pre?.track ?? "strength");
  const [days, setDays] = useState(pre?.duration_days ?? 30);
  // custom length (20 days, 45 days…): priced off the standard plans, the row is made when it's sold (sellPlans)
  const [customOn, setCustomOn] = useState(!!pre && !isStandard(pre));
  // custom in months (2, 4, 5…) = 30 × months, run by calendar months; a past custom multiple of 30 reopens as months
  const [inMonths, setInMonths] = useState(!!pre && !isStandard(pre) && pre.duration_days % 30 === 0);
  const [customText, setCustomText] = useState(String(pre && !isStandard(pre) ? (pre.duration_days % 30 ? pre.duration_days : pre.duration_days / 30) : 20));
  const range = inMonths ? CUSTOM_MONTHS : CUSTOM_DAYS;
  const customN = Number(customText);
  const customDays = inMonths ? customN * 30 : customN;
  const customOk = Number.isInteger(customN) && customN >= range.min && customN <= range.max;
  const custom = kind === "membership" && customOn;
  const customPlan = (): Plan | undefined => {
    if (!customOk) return undefined;
    const row = plans.find((p) => p.track === track && p.duration_days === customDays);
    if (isStandard({ duration_days: customDays })) return row; // typed 30 → just the monthly plan
    const price = customPrice(plans, track, customDays, markup);
    return price === null ? undefined : { id: row?.id ?? "", track, duration_days: customDays, price_paise: price, active: true };
  };
  const confirmed = useRef(false); // the "extend" confirmation was accepted: let this submit through
  const [startVal, setStartVal] = useState(startOn ?? ""); // "" = today
  const [payment, setPayment] = useState("cash");
  const [partOn, setPartOn] = useState(false); // part payment: some now, the balance later
  const [partText, setPartText] = useState("");
  const [withPt, setWithPt] = useState(false); // membership + personal training add-on
  const [ptDays, setPtDays] = useState(pre?.duration_days ?? 30);
  const [trainerId, setTrainerId] = useState("");
  const [gymTotal, setGymTotal] = useState(0);
  const [ptTotal, setPtTotal] = useState(0);
  const plan =
    kind === "none" || kind === "pt" ? undefined : custom ? customPlan() : plans.find((p) => (kind === "membership" ? p.track === track && p.duration_days === days : p.track === kind));
  // a custom length the desk hasn't sold before has no row yet: the server makes it from these two fields
  const sendCustom = custom && !!plan && !isStandard(plan);
  const ptPlans = plans.filter((p) => p.track === "personal_training");
  const ptPlan = kind === "pt" || (kind === "membership" && withPt) ? ptPlans.find((p) => p.duration_days === ptDays) : undefined;
  const fee = trainers.find(([id]) => id === trainerId)?.[2];
  const selling = !!plan || !!ptPlan;
  // only the fees on screen: NegotiatedPrice / PtFee unmount with their rows, so their totals go stale when hidden
  const toCollect = (plan ? gymTotal : 0) + (ptPlan && (kind === "pt" || !!plan) ? ptTotal : 0);
  const endDays = plan?.duration_days ?? ptPlan?.duration_days ?? 0; // the end date is the membership's (or PT alone)
  // a QR covers one plan: with PT, the money is taken at the desk (a QR picked earlier reads as cash)
  const pay = plan && ptPlan && payment === "qr" ? "cash" : payment;
  const n = (i: number) => String(first + i).padStart(2, "0");

  return (
    <>
      <Step n={n(0)} title="Pass">
        {!picking && plan && (
          <div className="flex items-center justify-between gap-3 rounded-md border border-red bg-redwash px-4 py-3">
            <span className="min-w-0">
              <span className="block font-bold">{planName(plan)}</span>
              <span className="block text-xs text-ash">Same as last time</span>
            </span>
            <button type="button" onClick={() => setPicking(true)} className="btn-ghost min-h-10 shrink-0 px-4 text-xs">Change</button>
          </div>
        )}
        {picking && <div className={`grid grid-cols-2 gap-2 ${kinds.length > 2 ? "sm:grid-cols-4" : ""}`}>
          {kinds.map(([k, label, sub]) => (
            <Choice key={k} name="kind" value={k} checked={kind === k} onChange={() => setKind(k)} label={label} sub={sub} />
          ))}
        </div>}
        {picking && kind === "membership" && (
          <div className="flex flex-col gap-2">
            <Segmented label="Track" options={GYM_TRACKS.map((t) => [t, TRACKS[t]])} value={track} onChange={(v) => setTrack(v as Track)} />
            <Segmented label="Length" options={[...DURATIONS.map((d) => [String(d.days), d.label] as [string, string]), ["custom", "Custom days"], ["months", "Custom months"]]} value={customOn ? (inMonths ? "months" : "custom") : String(days)}
              onChange={(v) => {
                if (v === "custom" || v === "months") {
                  if ((v === "months") !== inMonths) setCustomText(v === "months" ? "2" : "20");
                  setInMonths(v === "months");
                  return setCustomOn(true);
                }
                setCustomOn(false);
                setDays(Number(v));
                if (!withPt) setPtDays(Number(v));
              }} />
            {customOn && (
              <label className="flex flex-col gap-1.5 sm:w-64">
                <span className="label">Number of {inMonths ? "months" : "days"}</span>
                <input type="number" inputMode="numeric" min={range.min} max={range.max} step="1" value={customText} onChange={(e) => setCustomText(e.target.value)} className="field font-bold" />
                <span className={`text-xs ${customOk ? "text-ash" : "text-redtext"}`}>
                  {customOk ? (inMonths ? `${TRACKS[track]} monthly price × ${customN} months.` : `Priced from the ${TRACKS[track]} plans + ${markup}% short-stay markup, never above the next full plan.`) : `${range.min}–${range.max} ${inMonths ? "months" : "days"}.`}
                </span>
              </label>
            )}
          </div>
        )}
        {sendCustom && plan && (
          <>
            <input type="hidden" name="custom_track" value={plan.track} />
            <input type="hidden" name="custom_days" value={plan.duration_days} />
          </>
        )}
        {plan && (
          <NegotiatedPrice
            key={plan.id || `custom-${plan.track}-${plan.duration_days}-${plan.price_paise}`}
            standard={discounted(plan.price_paise, bestOffer(offers, plan.track, plan.duration_days), plan.duration_days)}
            list={plan.price_paise}
            admission={MEMBERSHIPS.includes(plan.track) ? admissionPaise : null}
            onTotal={setGymTotal}
          />
        )}
        {kind === "membership" && plan && ptPlans.length > 0 && (
          // only the switch takes the tap: the whole card used to, and scrolling the form toggled it by accident
          <div className={`flex min-h-12 items-center justify-between gap-3 rounded-md border px-4 py-2 ${withPt ? "border-red bg-redwash" : "border-line"}`}>
            <span id="pt-addon" className="min-w-0"><span className="block font-bold">Add personal training</span><span className="block text-xs text-ash">A trainer, with its own fee on top of the plan</span></span>
            <button type="button" role="switch" aria-checked={withPt} aria-labelledby="pt-addon" onClick={() => { setWithPt(!withPt); setPtDays(days); }}
              className={`relative h-6 w-11 shrink-0 cursor-pointer rounded-full transition-colors ${withPt ? "bg-red" : "bg-strong"}`}>
              <span className={`absolute top-0.5 left-0.5 size-5 rounded-full bg-white transition-transform duration-200 ease-lift ${withPt ? "translate-x-5" : ""}`} />
            </button>
          </div>
        )}
        {(kind === "pt" || (kind === "membership" && withPt && !!plan)) && (
          <div className="flex flex-col gap-3 rounded-md border border-redline bg-redwash/40 p-4">
            <p className="label text-chalk">Personal training</p>
            <Segmented label="PT length" options={DURATIONS.filter((d) => ptPlans.some((p) => p.duration_days === d.days)).map((d) => [String(d.days), d.label])} value={String(ptDays)} onChange={(v) => setPtDays(Number(v))} />
            {trainers.length > 0 && (
              <label className="flex flex-col gap-1.5">
                <span className="label">Trainer</span>
                <select name="trainer_id" value={trainerId} onChange={(e) => setTrainerId(e.target.value)} className="field">
                  <option value="">Not assigned yet</option>
                  {trainers.map(([id, name, fee]) => <option key={id} value={id}>{fee ? `${name} · ${inr(fee)}/month` : name}</option>)}
                </select>
              </label>
            )}
            {ptPlan ? (
              // a trainer with their own fee (Team page) prices it; otherwise the standard PT price, offer applied
              <PtFee key={`${ptPlan.id}-${trainerId}`} standard={fee ? trainerFee(fee, ptPlan.duration_days) : discounted(ptPlan.price_paise, bestOffer(offers, ptPlan.track, ptPlan.duration_days), ptPlan.duration_days)} onTotal={setPtTotal} />
            ) : (
              <p className="text-redtext">No personal training price for that length — set it on the Pricing page.</p>
            )}
            <input type="hidden" name="pt_plan_id" value={ptPlan?.id ?? ""} />
          </div>
        )}
        {plan && ptPlan && (
          <p className="flex items-baseline justify-between rounded-md border border-line bg-panel px-4 py-3">
            <span className="label">Total to collect · plan + PT</span>
            <span className="font-display text-3xl">{inr(gymTotal + ptTotal)}</span>
          </p>
        )}
        {selling && (
          // renewals come filled in (today, or the day after their current plan ends); any past date backdates, up to 60 days ahead starts later.
          // New members: blank = today
          <StartDate initial={startOn} value={startVal} setValue={setStartVal} />
        )}
        {selling && endDays > 1 && <EndDate start={startVal || gymDate()} days={endDays} />}
        {kind !== "none" && kind !== "pt" && !plan && <p className="text-redtext">That plan isn&apos;t available.</p>}
        <input type="hidden" name="plan_id" value={plan?.id ?? ""} />
      </Step>

      {selling && (
        <Step n={n(1)} title="Payment">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {[
              ["cash", "Cash received", "Activates now"],
              ["upi_paid", "UPI received", "Activates now"],
              ["split", "Cash + UPI", "Part of each"],
              ...(plan && ptPlan ? [] : [["qr", "Show UPI QR", "Mark paid after"]]),
            ].map(([v, label, sub]) => (
              <Choice key={v} name="payment" value={v} checked={pay === v} onChange={() => setPayment(v)} label={label} sub={sub} />
            ))}
          </div>
          {pay === "split" && (
            <label className="flex flex-col gap-1.5 sm:w-64">
              <span className="label">Cash part</span>
              <span className="flex items-center rounded border border-line bg-ink focus-within:border-red">
                <span className="pl-3 text-ash">₹</span>
                <input name="cash" type="number" inputMode="decimal" min="1" step="any" required className="min-h-11 w-full min-w-0 bg-transparent px-2 font-bold text-chalk outline-none" />
              </span>
              <span className="text-xs text-ash">The rest is recorded as UPI.</span>
            </label>
          )}
          {(pay === "cash" || pay === "upi_paid") && (
            <div className="flex flex-col gap-3">
              <label className="flex min-h-11 cursor-pointer items-center gap-3 font-semibold">
                <input type="checkbox" checked={partOn} onChange={(e) => setPartOn(e.target.checked)} className="size-5 accent-red" />
                Part payment — balance later
              </label>
              {partOn && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className="flex flex-col gap-1.5">
                    <span className="label">Received now</span>
                    <span className="flex items-center rounded border border-line bg-ink focus-within:border-red">
                      <span className="pl-3 text-ash">₹</span>
                      <input name="part_paid" type="number" inputMode="decimal" min="1" step="any" required value={partText} onChange={(e) => setPartText(e.target.value)} className="min-h-11 w-full min-w-0 bg-transparent px-2 font-bold text-chalk outline-none" />
                    </span>
                    <span className="text-xs text-ash">
                      {(() => {
                        const left = toCollect - Math.round(Number(partText) * 100);
                        return toCollect > 0 && Number(partText) > 0 ? (left > 0 ? `Balance ${inr(left)} stays due.` : "Must be less than the total.") : "The plan starts now; the rest is collected later.";
                      })()}
                    </span>
                  </label>
                  <label className="flex flex-col gap-1.5">
                    <span className="label">Balance due by (optional)</span>
                    <input type="date" name="balance_due_on" min={gymDate()} max={gymDateIn(365)} className="field" />
                  </label>
                </div>
              )}
            </div>
          )}
          {/* optional: the paper receipt for cash, the UPI screenshot otherwise — kept with the payment. A QR (or an owner
              approval) is paid later */}
          {pay !== "qr" && (
            <ProofInput hint={pay === "cash" ? "Photo of the paper receipt, if you gave one." : "Screenshot of the UPI payment, or the paper receipt."} />
          )}
        </Step>
      )}

      <div className="flex flex-wrap items-center gap-4">
        <button disabled={pending || (kind !== "none" && !selling)} className="btn-red min-h-14 px-8 text-base max-sm:w-full"
          onClick={async (e) => {
            // a membership sold on top of a running one lengthens it: say to when, before any money is recorded
            if (!extendsFrom || !plan || plan.duration_days <= 1 || confirmed.current) return confirmed.current = false;
            e.preventDefault();
            const form = e.currentTarget.form;
            const ends = planEnd(startVal || gymDate(), plan.duration_days);
            if (!(await confirmDialog({ title: "Extend this membership?", body: `They already have an active membership, ending ${prettyDay(extendsFrom)}. This ${planName(plan)} will extend it till ${prettyDay(ends)}.`, confirm: "Extend membership" }))) return;
            confirmed.current = true;
            form?.requestSubmit();
          }}>
          {pending ? "Saving…" : !selling ? "Create account" : pay === "qr" ? `${verb} & show QR` : `${verb} & issue pass`}
        </button>
        <Status state={state} />
      </div>
    </>
  );
}

/**
 * The plan's start date. Picking a date in the calendar changes nothing until "Save date"; "Cancel" keeps the date it
 * had — so opening it by mistake (wrong member, can't find the day) never moves anyone's plan. `initial` blank = today.
 */
function StartDate({ initial, value, setValue }: { initial?: string; value: string; setValue: (v: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null); // null = not changing it
  const min = gymDateIn(-92);
  const max = gymDateIn(60);
  const ok = !!draft && draft >= min && draft <= max;
  const save = () => {
    if (!ok) return;
    setValue(draft === initial || (!initial && draft === gymDate()) ? initial ?? "" : draft);
    setDraft(null);
  };
  const changed = value !== (initial ?? "");
  return (
    <div data-field className="flex flex-col gap-1.5 sm:max-w-sm">
      <span className="label">{initial ? "Starts on" : "Start date"}</span>
      <input type="hidden" name="start_on" value={value} />
      {draft === null ? (
        <div className={`flex items-center justify-between gap-3 rounded-md border px-4 py-2 ${changed ? "border-red bg-redwash" : "border-line"}`}>
          <span className="min-w-0">
            <span className="block font-bold">{value ? prettyDay(value) : "Today"}</span>
            {changed && <span className="block text-xs text-ash">Was {initial ? prettyDay(initial) : "today"}</span>}
          </span>
          <span className="flex shrink-0 gap-2">
            {changed && <button type="button" onClick={() => setValue(initial ?? "")} className="btn-ghost min-h-10 px-3 text-xs">Undo</button>}
            <button type="button" onClick={() => setDraft(value || gymDate())} className="btn-ghost min-h-10 px-4 text-xs">Change</button>
          </span>
        </div>
      ) : (
        <div className="flex flex-col gap-3 rounded-md border border-red p-3">
          <input
            type="date"
            value={draft}
            min={min}
            max={max}
            onChange={(e) => setDraft(e.target.value)}
            // Enter would submit the whole form; here it means "save this date", Escape means cancel
            onKeyDown={(e) => {
              if (e.key !== "Enter" && e.key !== "Escape") return;
              e.preventDefault();
              if (e.key === "Enter") save();
              else setDraft(null);
            }}
            aria-label="New start date"
            className="field"
          />
          {draft && !ok && <p className="text-xs text-redtext">Pick a day within the last 3 months or up to 60 days ahead.</p>}
          <div className="flex gap-2">
            <button type="button" onClick={save} disabled={!ok} className="btn-red min-h-10 flex-1 px-4 text-xs">Save date</button>
            <button type="button" onClick={() => setDraft(null)} className="btn-ghost min-h-10 flex-1 px-4 text-xs">Cancel</button>
          </div>
          <p className="text-xs text-ash">Until you tap Save date, it stays {value ? prettyDay(value) : "today"}.</p>
        </div>
      )}
      {draft === null && <span className="text-xs text-ash">{initial ? "Change it to backdate or start later." : "Starts today unless you change it."}</span>}
    </div>
  );
}

/** The plan's end date, under the start. Follows the start and the length until the desk picks another day; a new
 *  start or length puts it back on the automatic one. Sends end_on only when it isn't the automatic date. */
function EndDate({ start, days, initial }: { start: string; days: number; initial?: string | null }) {
  const auto = planEnd(start, days);
  const [edit, setEdit] = useState<{ for: string; value: string } | null>(initial && initial !== auto ? { for: auto, value: initial } : null);
  const value = edit?.for === auto ? edit.value : auto;
  const changed = value !== auto;
  return (
    <label data-field className="flex flex-col gap-1.5 sm:max-w-sm">
      <span className="label">Ends on</span>
      <input type="date" value={value} min={start} onChange={(e) => setEdit({ for: auto, value: e.target.value || auto })} className={`field ${changed ? "border-red bg-redwash" : ""}`} />
      <input type="hidden" name="end_on" value={changed ? value : ""} />
      <span className="text-xs text-ash">
        {changed ? <>Plan length says {prettyDay(auto)}. <button type="button" onClick={() => setEdit(null)} className="underline">Reset</button></> : "Set from the start date and plan length — change it if needed."}
      </span>
    </label>
  );
}

/** Desk pricing: starts at the standard price (offer applied) and admission; staff can change either after negotiating. */
function NegotiatedPrice({ standard, list, admission, onTotal }: { standard: number; list: number; admission: number | null; onTotal?: (paise: number) => void }) {
  const [price, setPrice] = useState(String(standard / 100));
  const [fee, setFee] = useState(admission !== null ? String(admission / 100) : "0");
  const changed = Math.round(Number(price) * 100) !== standard;
  const total = (Number(price) || 0) + (admission !== null ? Number(fee) || 0 : 0);
  useEffect(() => onTotal?.(Math.round(total * 100)), [total, onTotal]);
  const money = (label: string, name: string, value: string, set: (v: string) => void, hint: React.ReactNode) => (
    <label className="flex min-w-0 flex-col gap-1.5">
      <span className="label">{label}</span>
      <span className="flex items-center rounded border border-line bg-ink focus-within:border-red">
        <span className="pl-3 text-ash">₹</span>
        <input name={name} type="number" inputMode="decimal" min="0" step="any" value={value} onChange={(e) => set(e.target.value)} className="min-h-11 w-full min-w-0 bg-transparent px-2 font-bold text-chalk outline-none" />
      </span>
      <span className="text-xs text-ash">{hint}</span>
    </label>
  );
  return (
    <div className="flex flex-col gap-3 rounded-md border border-line bg-panel p-4">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {money("Plan price", "price", price, setPrice, changed ? <span className="text-redtext">Negotiated · standard {inr(standard)}</span> : standard < list ? <>Offer applied · list {inr(list)}</> : "Change it if you've agreed a different price")}
        {admission !== null && money("Admission", "admission", fee, setFee, "Only charged on their first membership · 0 = waived")}
      </div>
      <p className="flex items-baseline justify-between border-t border-line pt-3">
        <span className="label">To collect</span>
        <span className="font-display text-3xl">{inr(Math.round(total * 100))}</span>
      </p>
      {admission !== null && <p className="-mt-2 text-xs text-ash">If they&apos;ve had a membership before, admission is skipped automatically.</p>}
    </div>
  );
}

/** The PT add-on's fee: starts at the standard (offer applied); the desk can change it. */
function PtFee({ standard, onTotal }: { standard: number; onTotal: (paise: number) => void }) {
  const [price, setPrice] = useState(String(standard / 100));
  const paise = Math.round((Number(price) || 0) * 100);
  useEffect(() => onTotal(paise), [paise, onTotal]);
  return (
    <label className="flex min-w-0 flex-col gap-1.5 sm:max-w-64">
      <span className="label">Trainer fee</span>
      <span className="flex items-center rounded border border-line bg-ink focus-within:border-red">
        <span className="pl-3 text-ash">₹</span>
        <input name="pt_price" type="number" inputMode="decimal" min="0" step="any" value={price} onChange={(e) => setPrice(e.target.value)} className="min-h-11 w-full min-w-0 bg-transparent px-2 font-bold text-chalk outline-none" />
      </span>
      <span className="text-xs text-ash">{paise !== standard ? <span className="text-redtext">Negotiated · standard {inr(standard)}</span> : "On top of the plan · no admission on PT"}</span>
    </label>
  );
}

function Step({ n, title, children }: { n: string; title: string; children: React.ReactNode }) {
  return (
    <fieldset className="flex flex-col gap-4">
      <legend className="mb-4 flex items-center gap-3">
        <span className="font-display text-2xl text-redtext">{n}</span>
        <span className="label text-chalk">{title}</span>
      </legend>
      {children}
    </fieldset>
  );
}

function Choice({ label, sub, checked, ...input }: { label: string; sub: string; checked: boolean } & React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className={`flex cursor-pointer flex-col gap-0.5 rounded border p-3 transition-colors has-focus-visible:outline-2 has-focus-visible:outline-red ${checked ? "border-red bg-redwash" : "border-line hover:border-strong"}`}>
      <input type="radio" className="sr-only" checked={checked} {...input} />
      <span className="font-bold">{label}</span>
      <span className="text-xs text-ash">{sub}</span>
    </label>
  );
}

export function Segmented({ label, options, value, onChange }: { label: string; options: [string, string][]; value: string; onChange: (v: string) => void }) {
  return (
    // phones: an even 2-column grid (an odd last option spans both) instead of ragged wrapping
    <div role="group" aria-label={label} className="grid grid-cols-2 gap-1 rounded-md border border-line bg-panel p-1 sm:flex sm:flex-wrap [&>*:last-child:nth-child(odd)]:col-span-2">
      {options.map(([v, l]) => (
        <button
          key={v}
          type="button"
          aria-pressed={v === value}
          onClick={() => onChange(v)}
          className={`min-h-11 flex-1 cursor-pointer rounded px-2 font-label text-xs font-bold uppercase tracking-[0.08em] sm:px-3 sm:text-sm sm:tracking-[0.1em] ${v === value ? "bg-red text-white" : "text-ash hover:text-chalk"}`}
        >
          {l}
        </button>
      ))}
    </div>
  );
}

/** Upcoming holidays → "+ Add holiday": the form in a pop-up. Opens straight away from /admin/branches?holiday=1. */
export function HolidayModal({ branches, emailEnabled, canEmail, startOpen }: { branches: Branch[]; emailEnabled: boolean; canEmail: boolean; startOpen?: boolean }) {
  const [open, setOpen] = useState(!!startOpen);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="btn-red min-h-10 px-4 text-xs">+ Add holiday</button>
      <Sheet title="Add a holiday" open={open} onClose={() => setOpen(false)}>
        {open && <HolidayForm branches={branches} emailEnabled={emailEnabled} canEmail={canEmail} onDone={() => setOpen(false)} />}
      </Sheet>
    </>
  );
}

function HolidayForm({ branches, emailEnabled, canEmail, onDone }: { branches: Branch[]; emailEnabled: boolean; canEmail: boolean; onDone: () => void }) {
  const [state, action, pending] = useActionState(async (prev: Result, form: FormData) => {
    const res = await addHoliday(prev, form);
    if (res?.ok) {
      toastResult(res); // shown here: a form that closes on success takes its own message with it
      onDone();
    }
    return res?.ok ? undefined : res;
  }, undefined);
  return (
    <form noValidate onSubmit={keepFields(action)} className="flex flex-col gap-4">
      <p className="-mt-1 text-sm text-ash">Members see it on the site and dashboard. Check-in is blocked that day; streaks are safe.</p>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Date" name="day" type="date" min={gymDate()} required />
        <Select label="Branch" name="branch_id" options={[...(branches.length > 1 ? [["", "All branches"] as [string, string]] : []), ...branches.map((b) => [b.id, b.name] as [string, string])]} />
      </div>
      <Field label="Reason (shown to members)" name="note" placeholder="Diwali" />
      {canEmail && (
        <label className={`flex min-h-11 items-center gap-2 ${emailEnabled ? "" : "text-ash"}`}>
          <input type="checkbox" name="email" defaultChecked={emailEnabled} disabled={!emailEnabled} className="size-5 accent-red" />
          Also email all members {!emailEnabled && "(set RESEND_API_KEY + EMAIL_FROM to enable)"}
        </label>
      )}
      <div className="flex items-center gap-4">
        <button disabled={pending} className="btn-red">{pending ? "Saving…" : "Add holiday"}</button>
        <Status state={state} />
      </div>
    </form>
  );
}

export function HolidayRow({ holiday, where, canRemove }: { holiday: Holiday; where: string; canRemove: boolean }) {
  const [pending, start] = useTransition();
  const title = `${prettyDay(holiday.day)}${holiday.note ? ` — ${holiday.note}` : ""}`;
  return (
    <li className="flex items-center justify-between gap-3 py-3">
      <span className="min-w-0">
        <span className="block font-bold">{title}</span>
        <span className="text-sm text-ash">{where}</span>
      </span>
      {canRemove && <button disabled={pending} onClick={async () => (await confirmDialog({ title: "Remove this holiday?", body: `${title} · ${where}. The gym counts as open that day again.`, confirm: "Remove", danger: true })) && start(async () => toastResult((await deleteHoliday(holiday.id)) ?? { ok: "Holiday removed" }))} className="btn-ghost">
        Remove
      </button>}
    </li>
  );
}

/** Women-only windows for one branch. Blank pair = no window. */
/** Member page: staff retake the photo with the camera (or upload). */
export function MemberPhotoForm({ id, url }: { id: string; url: string | null }) {
  const [state, action, pending] = useActionState(adminChangePhoto, undefined);
  return (
    <form noValidate onSubmit={keepFields(action)} className="flex flex-col gap-3">
      <input type="hidden" name="id" value={id} />
      <PhotoCapture current={url} label="Retake photo" back />
      <div className="flex items-center gap-3">
        <button disabled={pending} className="btn-ghost min-h-10 px-4 text-sm">{pending ? "Saving…" : "Save photo"}</button>
        <ResultToast state={state} />
      </div>
    </form>
  );
}

/** Delete a plan (staff and owner): paid or unpaid, the row is removed from the database (the staff log keeps a line).
 *  Confirmed first, with 10 s to undo. */
export function DeletePlanButton({ sub, unpaid, onDeleted }: {
  sub: { id: string; plans: Plan; starts_on: string | null; ends_on: string | null; amount_paise: number }; unpaid?: boolean; onDeleted?: () => void;
}) {
  const router = useRouter();
  const remove = async () => {
    const when = sub.starts_on && sub.ends_on ? `${prettyDay(sub.starts_on)} – ${prettyDay(sub.ends_on)} · ` : "";
    const ok = await confirmDialog({ title: `Delete ${planName(sub.plans)}?`, body: `${when}${inr(sub.amount_paise)}. ${unpaid ? "The unpaid order is dropped." : "The plan and its payment record are removed for good."} You'll have 10 seconds to undo.`, confirm: "Delete plan", danger: true });
    if (!ok) return;
    withUndo("Deleting the plan…", async () => {
      const r = await (unpaid ? cancelSub : cancelPlan)(sub.id);
      toastWa(r);
      if (!r?.error) {
        onDeleted?.();
        startTransition(() => router.refresh());
      }
    });
  };
  return <button type="button" onClick={remove} className="btn-ghost min-h-10 shrink-0 px-4 text-sm text-redtext">Delete plan</button>;
}

/** The "Edit plan" sheet from a member's actions: each running or booked plan, loaded when it opens. */
function EditPlansSheet({ member, onClose, onSaved }: { member: Profile; onClose: () => void; onSaved: () => void }) {
  const [subs, setSubs] = useState<EditableSub[] | null>(null);
  const load = () => void editablePlans(member.id).then(setSubs);
  useEffect(load, [member.id]);
  return (
    <Sheet title={`${member.full_name || "Member"} · plans`} open onClose={onClose}>
      {!subs ? <p className="text-ash">Loading…</p>
        : !subs.length ? <p className="text-ash">No running or upcoming plan to edit. Sell one with Renew.</p>
        : (
          <div className="flex flex-col divide-y divide-line">
            {subs.map((s) => (
              <div key={`${s.id}-${s.plans.id}-${s.starts_on}-${s.ends_on}-${s.amount_paise}-${s.paid_paise}-${s.balance_due_on}-${s.trainer_id}`} className="flex flex-col gap-3 py-4 first:pt-0">
                <div className="flex items-start justify-between gap-3">
                  <p><span className="font-bold">{planName(s.plans)}</span> <span className="text-sm text-ash">· {prettyDay(s.starts_on)} – {prettyDay(s.ends_on)} · {inr(s.amount_paise)}</span></p>
                  <DeletePlanButton sub={s} onDeleted={load} />
                </div>
                <EditPlanForm sub={s} inline onSaved={onSaved} />
              </div>
            ))}
          </div>
        )}
    </Sheet>
  );
}

/** Take the balance on a part-paid plan: the amount (all of it by default) and, if some stays due, a new due date. */
export function CollectBalance({ id, due, className = "btn-red min-h-9 shrink-0 px-3 text-xs" }: { id: string; due: number; className?: string }) {
  const refresh = useRefreshAfterSave();
  const [open, setOpen] = useState(false);
  const [method, setMethod] = useState<"cash" | "upi_qr">("cash");
  const [state, action, pending] = useActionState(async (prev: Result, form: FormData) => {
    const r = await collectBalance(prev, form);
    if (r?.ok) {
      refresh();
      setOpen(false);
    }
    return r;
  }, undefined);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={className}>Collect</button>
      <Sheet title={`Collect balance · ${inr(due)}`} open={open} onClose={() => setOpen(false)}>
        <form key={due} noValidate onSubmit={keepFields(action)} className="flex flex-col gap-3">
          <input type="hidden" name="id" value={id} />
          <Field label="Amount received (₹)" name="amount" type="number" min="1" step="any" inputMode="decimal" defaultValue={due / 100} required />
          <input type="hidden" name="method" value={method} />
          <Segmented label="Paid by" options={[["cash", "Cash"], ["upi_qr", "UPI"]]} value={method} onChange={(v) => setMethod(v as "cash" | "upi_qr")} />
          <label className="flex flex-col gap-1.5">
            <span className="label">If some stays due — new due date</span>
            <input type="date" name="balance_due_on" min={gymDate()} max={gymDateIn(365)} className="field" />
          </label>
          <div className="flex items-center gap-3">
            <button disabled={pending} className="btn-red min-h-11 px-5 text-sm">{pending ? "Saving…" : "Save payment"}</button>
            <ResultToast state={state} />
          </div>
        </form>
      </Sheet>
    </>
  );
}

/** Fix a paid plan — plan (track / length), start date, price, PT trainer. The end date follows. `inline`: the form
 *  without its "Edit plan" toggle (inside the sheet above). */
export function EditPlanForm({ sub, inline, onSaved }: { sub: Omit<EditableSub, "ends_on"> & { ends_on?: string | null }; inline?: boolean; onSaved?: () => void }) {
  const { plans, trainers } = useContext(DeskContext);
  const refresh = useRefreshAfterSave();
  const box = useRef<HTMLDetailsElement>(null);
  const [state, action, pending] = useActionState(async (prev: Result, form: FormData) => {
    const r = await editPlan(prev, form);
    if (r?.ok) {
      void openWa(r.wa);
      toastResult(r); // the form closes, so the confirmation (with what changed) can't live inside it
      refresh();
      box.current?.removeAttribute("open"); // the collapsed "Edit plan" row
      onSaved?.();
    }
    return r?.ok ? undefined : r;
  }, undefined);
  const isPt = sub.plans.track === "personal_training";
  // same kind only (membership ↔ membership, PT ↔ PT); the current plan stays listed even if it's switched off
  // custom lengths (20 days…) aren't listed for switching to — only the one this plan already is
  const choices = plans.filter((p) => (p.track === "personal_training") === isPt && p.duration_days > 1 && isStandard(p));
  if (!choices.some((p) => p.id === sub.plans.id)) choices.unshift(sub.plans);
  const [planId, setPlanId] = useState(sub.plans.id);
  const [start, setStart] = useState(sub.starts_on ?? gymDate());
  const days = choices.find((p) => p.id === planId)?.duration_days ?? sub.plans.duration_days;
  const form = (
      <form noValidate onSubmit={keepFields(action)} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <input type="hidden" name="id" value={sub.id} />
        <label className="flex flex-col gap-1.5">
          <span className="label">Plan</span>
          <select name="plan_id" value={planId} onChange={(e) => setPlanId(e.target.value)} required className="field">
            {choices.map((p) => <option key={p.id} value={p.id}>{planName(p)}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="label">Starts on</span>
          <input type="date" name="start_on" value={start} onChange={(e) => e.target.value && setStart(e.target.value)} min={gymDateIn(-92)} max={gymDateIn(60)} required className="field" />
        </label>
        <EndDate start={start} days={days} initial={sub.ends_on} />
        <Field label="Price paid (₹)" name="price" type="number" min="0" step="1" inputMode="numeric" defaultValue={sub.amount_paise / 100} required />
        <Field label="Received so far (₹)" name="received" type="number" min="0" step="any" inputMode="decimal" defaultValue={sub.paid_paise != null ? sub.paid_paise / 100 : ""} placeholder="Blank = paid in full" />
        <label className="flex flex-col gap-1.5">
          <span className="label">Balance due by</span>
          <input type="date" name="balance_due_on" defaultValue={sub.balance_due_on ?? ""} className="field" />
        </label>
        {isPt && trainers.length > 0 && (
          <label className="flex flex-col gap-1.5">
            <span className="label">Trainer</span>
            <select name="trainer_id" defaultValue={sub.trainer_id ?? ""} className="field">
              <option value="">Not assigned yet</option>
              {trainers.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>
        )}
        <div className="flex items-center gap-3 sm:col-span-2">
          <button disabled={pending} className="btn-red min-h-11 px-5 text-sm">{pending ? "Saving…" : "Save plan"}</button>
          <ResultToast state={state} />
        </div>
      </form>
  );
  if (inline) return form;
  return (
    <details ref={box} className="basis-full">
      <summary className="btn-ghost inline-flex min-h-10 cursor-pointer list-none items-center px-4 text-sm [&::-webkit-details-marker]:hidden">Edit plan · dates · price</summary>
      <div className="mt-2">{form}</div>
    </details>
  );
}

/** Member page: edit details and home branch. */
export function MemberEditForm({ member, branches, onSaved }: { member: Profile; branches: Branch[]; onSaved?: () => void }) {
  const [state, action, pending] = useActionState(async (prev: Result, form: FormData) => {
    const r = await adminSaveMember(prev, form);
    if (r?.ok) {
      toastResult(r); // the sheet closes, so the confirmation (with what changed) can't live inside it
      onSaved?.(); // MemberTools closes the sheet and refreshes the page (this form unmounts before a refresh here would run)
    }
    return r?.ok ? undefined : r;
  }, undefined);
  return (
    <form noValidate onSubmit={keepFields(action)} className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <input type="hidden" name="id" value={member.id} />
      <Field label="Full name" name="full_name" defaultValue={member.full_name} required />
      <label className="flex flex-col gap-1.5">
        <span className="label">Home branch</span>
        <select name="home_branch_id" defaultValue={member.home_branch_id ?? ""} className="field">
          <option value="">—</option>
          {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </select>
      </label>
      <MemberDetailsFields d={member} />
      <Field label="Age (if no date of birth)" name="age" type="number" min="1" max="120" defaultValue={member.age ?? ""} />
      <div className="flex items-center gap-4 sm:col-span-2">
        <button disabled={pending} className="btn-red">{pending ? "Saving…" : "Save details"}</button>
        <ResultToast state={state} />
      </div>
    </form>
  );
}

const Icon = ({ d, size = 18 }: { d: string; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
);
const CHIP = "inline-flex min-h-9 cursor-pointer items-center justify-center rounded-full border border-line px-3 text-xs font-semibold hover:border-red hover:text-chalk sm:min-h-10 sm:px-4 sm:text-sm";
// phones: these are a round icon, the word only from sm up (aria-label keeps the name for screen readers)
const ICON_CHIP = `${CHIP} max-sm:size-9 max-sm:px-0`;
const chipLabel = (icon: string, label: string) => (
  <>
    <span className="sm:hidden"><Icon d={icon} size={16} /></span>
    <span className="max-sm:hidden">{label}</span>
  </>
);

/** A member row's actions: Renew / Sell right on the row; the arrow opens the row below it with their details and every
 *  other action. Needs a <Desk> around the list, and a row that wraps (flex-wrap) so the details get a line of their own. */
export function MemberActions({ member, passId, cancelSubId, admissionPaise, lastPlanId, currentEnd }: {
  member: Profile; passId: string | null; cancelSubId?: string | null; admissionPaise: number | null; lastPlanId?: string | null; currentEnd?: string | null;
}) {
  const { branches } = useContext(DeskContext);
  const [open, setOpen] = useState(false);
  const age = ageOf(member);
  const details: [string, string | null | undefined][] = [
    // the phone is already on the row
    ["Plan", currentEnd ? `${currentEnd < gymDate() ? "ended" : "ends"} ${prettyDay(currentEnd)}` : null],
    ["", [GENDERS.find(([g]) => g === member.gender)?.[1], age != null && `${age} yrs`].filter(Boolean).join(", ")],
    ["Branch", branches.find((b) => b.id === member.home_branch_id)?.name],
    ["Emergency", member.emergency_contact],
    ["", member.email?.endsWith(`@${LOGIN_EMAIL_DOMAIN}`) ? null : member.email], // the hidden sign-in address isn't theirs
  ];

  return (
    <>
      <RenewButton member={member} renew={!!passId || lastPlanId != null} lastPlanId={lastPlanId} currentEnd={currentEnd} admissionPaise={admissionPaise} />
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} aria-label={`${open ? "Hide" : "Show"} details for ${member.full_name}`}
        className={`flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-full border transition-colors ${open ? "border-red text-chalk" : "border-line text-ash hover:border-red hover:text-chalk"}`}>
        <span className={`transition-transform duration-300 ease-lift ${open ? "rotate-180" : ""}`}><Icon d="M6 9l6 6 6-6" /></span>
      </button>
      {open && (
        // one compact block under the name (lined up with it from sm up): a line of details, then the buttons
        <div className="basis-full pb-3 pl-3 sm:pl-[4.5rem] [animation:stagger-in_0.3s_var(--ease-lift)_both]">
          <p className="flex flex-wrap gap-x-4 gap-y-0.5 text-sm">
            {details.filter(([, v]) => v).map(([label, value], i) => (
              <span key={i} className="min-w-0 truncate">{label && <span className="text-ash">{label} </span>}<span className="font-semibold">{value}</span></span>
            ))}
          </p>
          <MemberTools member={member} passId={passId} cancelSubId={cancelSubId} className="mt-2" />
        </div>
      )}
    </>
  );
}

/** Everything the desk does to one member besides selling and WhatsApp (the green button): edit, pass, call, cancel plan,
 *  and (owner) reset password and delete — each risky one confirmed first, cancel and delete with 10 s to undo. Icons on phones, words
 *  from sm up. Used under a member row and on their profile; `editExtra` adds to the edit pop-up (the profile's photo). */
export function MemberTools({ member, passId, cancelSubId, editExtra, className = "" }: {
  member: Profile; passId: string | null; cancelSubId?: string | null; editExtra?: React.ReactNode; className?: string;
}) {
  const { owner, branches } = useContext(DeskContext);
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [editingPlan, setEditingPlan] = useState(false);
  const refresh = useRefreshAfterSave(); // here, not in the forms: they unmount when their sheet closes on save
  const [pending, start] = useTransition();
  const remove = async () => {
    const ok = await confirmDialog({
      title: `Delete ${member.full_name}?`,
      body: "Their account, plans, payments, visit history and photo are deleted. You'll have 10 seconds to undo.",
      confirm: "Delete member",
      danger: true,
    });
    if (!ok) return;
    withUndo(`Deleting ${member.full_name}…`, () => start(async () => {
      const r = await deleteMember(member.id);
      toastWa(r);
      if (!r?.error && location.pathname === `/admin/members/${member.id}`) router.push("/admin/members"); // their profile is gone
    }));
  };

  return (
    <div className={`flex flex-wrap gap-1.5 sm:gap-2 ${pending ? "opacity-50" : ""} ${className}`}>
      <button type="button" onClick={() => setEditing(true)} aria-label="Edit details" className={ICON_CHIP}>{chipLabel("M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z", "Edit")}</button>
      {passId && <button type="button" onClick={() => setEditingPlan(true)} aria-label="Edit plan" className={ICON_CHIP}>{chipLabel("M3 5h18v16H3zM3 10h18M8 3v4M16 3v4", "Edit plan")}</button>}
      {passId && <Link href={`/pass/${passId}`} aria-label="Show pass" className={ICON_CHIP}>{chipLabel("M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h3v3h-3zM20 14v.01M14 20v.01M17 20h4v-3", "Show pass")}</Link>}
      {member.phone && <a href={`tel:${member.phone}`} aria-label="Call" className={ICON_CHIP}>{chipLabel("M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2", "Call")}</a>}
      {owner && member.role === "member" && (
        <button type="button" disabled={pending} aria-label="Reset password" className={ICON_CHIP}
          onClick={async () => (await confirmDialog({ title: `Reset ${member.full_name}'s password?`, body: "They get a new random temporary password — you'll see it next, once. They'll be asked to set their own when they sign in.", confirm: "Reset password" })) && start(async () => toastResult(await resetPassword(member.id)))}>
          {chipLabel("M7 15a4 4 0 1 1 3.9-5H21v3h-3v3h-3v-3h-4.1A4 4 0 0 1 7 15z", "Reset password")}
        </button>
      )}
      {cancelSubId && (
        <button type="button" disabled={pending} aria-label="Cancel plan" className={`${ICON_CHIP} text-redtext`}
          onClick={async () => (await confirmDialog({ title: `Cancel ${member.full_name}'s plan?`, body: "The plan stops. Payment records stay. You'll have 10 seconds to undo.", confirm: "Cancel plan", danger: true })) && withUndo("Cancelling the plan…", () => start(async () => toastWa(await cancelPlan(cancelSubId))))}>
          {chipLabel("M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM5.6 5.6l12.8 12.8", "Cancel plan")}
        </button>
      )}
      {owner && member.role === "member" && <button type="button" disabled={pending} onClick={remove} aria-label="Delete member" className={`${ICON_CHIP} text-redtext`}>{chipLabel("M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6", "Delete")}</button>}
      {editingPlan && <EditPlansSheet member={member} onClose={() => setEditingPlan(false)} onSaved={() => { setEditingPlan(false); refresh(); }} />}
      {editing && (
        <Sheet title={member.full_name || "Edit member"} open onClose={() => setEditing(false)}>
          <div className="flex flex-col gap-6">
            <MemberEditForm member={member} branches={branches} onSaved={() => { setEditing(false); refresh(); }} />
            {editExtra && <div className="border-t border-line pt-5">{editExtra}</div>}
          </div>
        </Sheet>
      )}
    </div>
  );
}

/** The green button on a member row and their profile: opens WhatsApp with a message ready — a renewal reminder when
 *  their plan ends within a week or has ended, else a hello. `endsOn`: their plan's (last) end date. */
export function WhatsAppButton({ member, endsOn, expired, plan }: { member: Profile; endsOn: string | null; expired: boolean; plan?: Pick<Plan, "track" | "duration_days"> | null }) {
  if (!member.phone) return null;
  const text = endsOn && (expired || endsOn <= gymDateIn(7)) ? reminderText(member.full_name, plan, endsOn) : `Hi ${member.full_name.split(" ")[0] || "there"}!`;
  return (
    <a href={waLink(waNumber(member.phone), text)} target="_blank" rel="noopener noreferrer" aria-label={`WhatsApp ${member.full_name}`} title="WhatsApp"
      className="flex size-9 shrink-0 items-center justify-center rounded-full bg-[#25d366] text-ink transition-transform hover:scale-105">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3.5 20.5l1.3-4.2A8.5 8.5 0 1 1 8 19.4z" /><path d="M9 8.5c0 3.5 3 6.5 6.5 6.5l1-1.5-2-1-1 .8a5 5 0 0 1-2.8-2.8l.8-1-1-2z" /></svg>
    </a>
  );
}

/** Members list: the sort order. Changing it reloads the list from page 1; the first option is the default. */
export function SortSelect({ value, options }: { value: string; options: readonly (readonly [string, string])[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const pick = (v: string) => {
    const p = new URLSearchParams(location.search);
    p.delete("page");
    if (v === options[0][0]) p.delete("sort");
    else p.set("sort", v);
    start(() => router.push(`/admin/members${p.size ? `?${p}` : ""}`, { scroll: false }));
  };
  // phones: a round sort icon; the real select sits invisibly on top of it, so a tap opens the native picker
  return (
    <label className={`relative flex shrink-0 ${pending ? "opacity-50" : ""}`}>
      <span aria-hidden="true" className={`flex size-10 items-center justify-center rounded-full border sm:hidden ${value === options[0][0] ? "border-line text-ash" : "border-red bg-redwash text-chalk"}`}>
        <Icon d="M7 4v16m0 0-3-3m3 3 3-3M17 20V4m0 0-3 3m3-3 3 3" />
      </span>
      <select key={value} aria-label="Sort members" defaultValue={value} disabled={pending} onChange={(e) => pick(e.target.value)}
        className="field min-h-9 w-auto cursor-pointer py-1 text-sm max-sm:absolute max-sm:inset-0 max-sm:size-full max-sm:opacity-0">
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </label>
  );
}

/** Owner and both-branch staff: which branch the desk shows. A compact pill in the top bar / sidebar. */
export function BranchSwitch({ branches, value }: { branches: [string, string][]; value: string }) {
  const [pending, start] = useTransition();
  // while the page reloads for the new branch: a progress bar and a dimmed, untappable page (globals.css [data-busy])
  useEffect(() => {
    document.documentElement.toggleAttribute("data-busy", pending);
    return () => document.documentElement.removeAttribute("data-busy");
  }, [pending]);
  return (
    <label className={`relative flex min-w-0 shrink items-center text-chalk ${pending ? "opacity-60" : ""}`}>
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="pointer-events-none absolute left-3 text-redtext">
        <path d="M12 22s7-6.5 7-12a7 7 0 0 0-14 0c0 5.5 7 12 7 12z" /><circle cx="12" cy="10" r="2.5" />
      </svg>
      <select aria-label="Branch" defaultValue={value} disabled={pending} onChange={(e) => start(() => switchBranch(e.target.value))}
        className="h-9 w-full min-w-0 cursor-pointer appearance-none truncate rounded-full border border-line bg-steel pr-8 pl-8 text-sm font-semibold outline-none hover:border-strong focus-visible:border-red">
        <option value="">Both branches</option>
        {branches.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select>
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true" className="pointer-events-none absolute right-3 text-ash"><path d="M6 9l6 6 6-6" /></svg>
    </label>
  );
}

/** A member's change request: what they have now beside what they asked for. */
export function RequestRow({ id, name, href, photo, newPhoto, changes, note }: {
  id: string; name: string; href: string; photo: string | null; newPhoto: string | null; changes: [string, string, string][]; note: string | null;
}) {
  const [pending, start] = useTransition();
  const decide = (approve: boolean) => start(async () => toastResult(await decideRequest(id, approve)));
  const face = (src: string | null, label: string, red?: boolean) =>
    src ? (
      // eslint-disable-next-line @next/next/no-img-element
      <img src={src} alt={label} loading="lazy" className={`size-14 shrink-0 rounded-full border-2 object-cover ${red ? "border-red" : "border-line"}`} />
    ) : (
      <span className={`flex size-14 shrink-0 items-center justify-center rounded-full border-2 bg-steel font-display text-xl text-ash uppercase ${red ? "border-red" : "border-line"}`}>{name[0]}</span>
    );
  return (
    <li className={`flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:px-5 ${pending ? "opacity-50" : ""}`}>
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <div className="flex shrink-0 items-center gap-1.5">
          {face(photo, `${name} now`)}
          {newPhoto && (
            <>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true" className="text-redtext"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
              {face(newPhoto, `${name}'s new photo`, true)}
            </>
          )}
        </div>
        <div className="min-w-0">
          <Link href={href} className="block truncate font-bold hover:text-redtext">{name}</Link>
          <ul className="text-sm text-ash">
            {changes.map(([field, from, to]) => <li key={field} className="truncate">{field}: <s className="text-faint">{from}</s> → <b className="text-chalk">{to}</b></li>)}
            {newPhoto && <li>New photo</li>}
            {note && <li className="truncate italic">“{note}”</li>}
          </ul>
        </div>
      </div>
      <div className="flex gap-2 max-sm:[&>*]:flex-1">
        <button type="button" disabled={pending} onClick={() => decide(true)} className="btn-red min-h-11 px-5">Approve</button>
        <button type="button" disabled={pending} onClick={() => decide(false)} className="btn-ghost min-h-11 px-4">Decline</button>
      </div>
    </li>
  );
}

/** Members list search: results update as you type (a short pause, then the list reloads), and the server matches
 *  fuzzily — typos, initials, part of a phone number. Keeps the current tab; back to page 1. */
export function MemberSearch({ initial }: { initial: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [value, setValue] = useState(initial);
  const timer = useRef(0);
  // remember the list as it's set up (tab, search, page) so "← Members" on a profile comes back to it
  useEffect(() => {
    document.cookie = `members_view=${location.search}; path=/admin; max-age=43200; samesite=lax`; // query strings are already cookie-safe
  });
  const go = (q: string) => {
    const p = new URLSearchParams(location.search);
    if (q.trim()) p.set("q", q.trim());
    else p.delete("q");
    p.delete("page");
    start(() => router.replace(`/admin/members${p.size ? `?${p}` : ""}`, { scroll: false }));
  };
  return (
    <form role="search" className="relative flex w-full sm:w-72" onSubmit={(e) => { e.preventDefault(); clearTimeout(timer.current); go(value); }}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ash">
        <circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" />
      </svg>
      <input
        type="search"
        value={value}
        onChange={(e) => {
          const q = e.target.value;
          setValue(q);
          clearTimeout(timer.current);
          timer.current = window.setTimeout(() => go(q), 250);
        }}
        placeholder="Search name, email or phone"
        aria-label="Search members"
        className="field min-h-10 w-full pr-9 pl-9"
      />
      {pending && <span aria-hidden="true" className="absolute top-1/2 right-3 size-4 -translate-y-1/2 animate-spin rounded-full border-2 border-ash border-t-transparent" />}
    </form>
  );
}

export function ReplaceDoorKey({ branchId }: { branchId: string }) {
  const [pending, start] = useTransition();
  const [state, setState] = useState<Result>();
  return (
    <div className="flex flex-col gap-1">
      <button disabled={pending} onClick={async () => (await confirmDialog({ title: "Replace the entrance code?", body: "The printed QR at the entrance stops working until you put up the new one.", confirm: "Replace code", danger: true })) && start(async () => setState(await replaceDoorKey(branchId)))} className="btn-ghost min-h-11 w-full px-3 text-xs whitespace-nowrap">
        {pending ? "…" : "Replace code"}
      </button>
      <ResultToast state={state} />
    </div>
  );
}

const SHORT_LENGTH: Record<number, string> = { 30: "Monthly", 90: "Quarterly", 180: "6 months", 365: "Yearly", 1: "Day pass" };

export function OfferForm() {
  const [state, action, pending] = useActionState(saveOffer, undefined);
  const [mode, setMode] = useState<"same" | "length">("same");
  return (
    <form noValidate onSubmit={keepFields(action)} className="flex flex-col gap-4">
      <input type="hidden" name="mode" value={mode} />
      <Field label="Reason — shown big on the site" name="title" placeholder="Dussehra offer" required maxLength={60} />
      <Field label="Details (optional)" name="description" placeholder="On new memberships and renewals" maxLength={140} />
      <div className="flex flex-col gap-3">
        <span className="label">Discount</span>
        <Segmented label="Discount" options={[["same", "Same for every plan"], ["length", "Different per length"]]} value={mode} onChange={(v) => setMode(v as "same" | "length")} />
        {mode === "same" ? (
          <div className="sm:w-40"><Field label="% off" name="percent_off" type="number" inputMode="numeric" min="1" max="100" required /></div>
        ) : (
          <>
            {/* one line per label, the % inside the box: the five boxes line up at any width */}
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
              {OFFER_LENGTHS.map(([d]) => (
                <label key={d} className="flex min-w-0 flex-col gap-1.5">
                  <span className="label truncate">{SHORT_LENGTH[d] ?? `${d} days`}</span>
                  <span className="flex items-center rounded border border-line bg-ink focus-within:border-red">
                    <input name={`pct_${d}`} type="number" inputMode="numeric" min="0" max="100" placeholder="0" className="min-h-11 w-full min-w-0 bg-transparent pl-3 font-bold text-chalk outline-none" />
                    <span className="pr-3 text-ash">%</span>
                  </span>
                </label>
              ))}
            </div>
            <p className="-mt-1 text-xs text-ash">e.g. 10 · 15 · 20 · 25 for monthly to yearly. Leave a length blank for no discount on it.</p>
          </>
        )}
      </div>
      <fieldset className="flex flex-wrap gap-x-4 gap-y-1">
        <legend className="label mb-2">Applies to (none ticked = every plan)</legend>
        {(Object.keys(TRACKS) as Track[]).map((t) => (
          <label key={t} className="flex min-h-11 items-center gap-2">
            <input type="checkbox" name="tracks" value={t} className="size-5 accent-red" /> {TRACKS[t]}
          </label>
        ))}
      </fieldset>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Starts" name="starts_on" type="date" defaultValue={gymDate()} required />
        <Field label="Ends" name="ends_on" type="date" min={gymDate()} required />
      </div>
      <div className="flex items-center gap-4">
        <button disabled={pending} className="btn-red">{pending ? "Saving…" : "Launch offer"}</button>
        <Status state={state} />
      </div>
    </form>
  );
}

export function OfferRow({ offer, canEdit }: { offer: Offer; canEdit: boolean }) {
  const [pending, start] = useTransition();
  const today = gymDate();
  const status = !offer.active ? "Paused" : offer.ends_on < today ? "Ended" : offer.starts_on > today ? "Scheduled" : "Live";
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 py-3">
      <span>
        <span className="block font-bold">{offer.title}</span>
        <span className="block text-sm font-semibold text-redtext">{offerLabel(offer)}</span>
        <span className="text-sm text-ash">
          {offer.tracks ? offer.tracks.map((t) => TRACKS[t]).join(", ") : "All plans"} · {prettyDay(offer.starts_on)} → {prettyDay(offer.ends_on)}
        </span>
      </span>
      <span className="flex items-center gap-3">
        <span className={`font-label text-sm font-bold uppercase tracking-widest ${status === "Live" ? "text-redtext" : "text-ash"}`}>{status}</span>
        {canEdit && status !== "Ended" && (
          <button disabled={pending} onClick={() => start(async () => toastResult(await setOfferActive(offer.id, !offer.active)))} className="btn-ghost">
            {offer.active ? "Pause" : "Resume"}
          </button>
        )}
      </span>
    </li>
  );
}

const GRID_TRACKS: Track[] = ["strength", "strength_cardio", "couples", "personal_training"];

/** Pricing grid: tracks × plan lengths, plus trial and day pass. Each price has an on/off switch. */
/** One-time admission fee, added automatically to a member's first membership. */
export function AdmissionForm({ paise }: { paise: number }) {
  const [state, action, pending] = useActionState(saveAdmission, undefined);
  return (
    <form noValidate onSubmit={keepFields(action)} className="flex flex-wrap items-end gap-3">
      <label className="flex flex-col gap-1.5">
        <span className="label">Admission fee (₹)</span>
        <span className="flex items-center rounded border border-line bg-ink focus-within:border-red">
          <span className="pl-3 text-ash">₹</span>
          <input name="admission" type="number" inputMode="numeric" min="0" step="1" defaultValue={paise / 100} className="min-h-11 w-32 bg-transparent px-2 font-bold text-chalk outline-none" />
        </span>
      </label>
      <button disabled={pending} className="btn-red min-h-11">{pending ? "Saving…" : "Save"}</button>
      <Status state={state} />
    </form>
  );
}

/** Short-stay markup on the desk's custom lengths, with what it makes 20 days of Strength cost. */
export function MarkupForm({ pct, plans }: { pct: number; plans: Plan[] }) {
  const [state, action, pending] = useActionState(saveMarkup, undefined);
  const [value, setValue] = useState(String(pct));
  const example = customPrice(plans.filter((p) => p.active), "strength", 20, Number(value) || 0);
  return (
    <form noValidate onSubmit={keepFields(action)} className="flex flex-wrap items-end gap-3">
      <label className="flex flex-col gap-1.5">
        <span className="label">Markup (%)</span>
        <input name="markup" type="number" inputMode="numeric" min="0" max="200" step="1" value={value} onChange={(e) => setValue(e.target.value)} className="field w-32 font-bold" />
      </label>
      <button disabled={pending} className="btn-red min-h-11">{pending ? "Saving…" : "Save"}</button>
      <Status state={state} />
      {example !== null && <p className="w-full text-sm text-ash">e.g. 20 days of Strength = {inr(example)}</p>}
    </form>
  );
}

export function PriceForm({ plans }: { plans: Plan[] }) {
  const [state, action, pending] = useActionState(savePrices, undefined);
  const initial = Object.fromEntries(plans.map((p) => [p.id, { rupees: String(p.price_paise / 100), active: p.active }]));
  const [values, setValues] = useState(initial);
  const dirty = plans.some((p) => values[p.id].rupees !== initial[p.id].rupees || values[p.id].active !== initial[p.id].active);
  const set = (id: string, patch: Partial<{ rupees: string; active: boolean }>) => setValues((v) => ({ ...v, [id]: { ...v[id], ...patch } }));
  const find = (track: Track, days: number) => plans.find((p) => p.track === track && p.duration_days === days);

  // a render function, not a component: a component declared here would remount the inputs on every keystroke
  const cell = (plan?: Plan, monthly?: number) => {
    if (!plan) return <span className="text-ash">—</span>;
    const v = values[plan.id];
    const rupees = Number(v.rupees) || 0;
    const months = plan.duration_days / 30;
    const perMonth = months > 1 ? rupees / months : 0;
    const saving = monthly && months > 1 && rupees ? Math.round((1 - rupees / (monthly * months)) * 100) : 0;
    return (
      <div className={`flex flex-col gap-1.5 ${v.active ? "" : "opacity-45"}`}>
        <input type="hidden" name="id" value={plan.id} />
        <label className="flex items-center rounded border border-line bg-ink focus-within:border-red">
          <span className="pl-3 text-ash">₹</span>
          <input
            name={`price_${plan.id}`}
            type="number"
            inputMode="numeric"
            min="0"
            step="1"
            value={v.rupees}
            onChange={(e) => set(plan.id, { rupees: e.target.value })}
            aria-label={`${planName(plan)} price in rupees`}
            className="min-h-11 w-full min-w-0 bg-transparent px-2 font-bold text-chalk outline-none"
          />
        </label>
        <span className="min-h-4 text-xs text-ash">
          {perMonth > 0 && `${inr(perMonth * 100)}/mo`}
          {saving > 0 && <span className="text-chalk"> · save {saving}%</span>}
          {saving < 0 && <span className="text-redtext"> · {-saving}% above monthly</span>}
        </span>
        <label className="flex min-h-8 cursor-pointer items-center gap-2 text-xs text-ash">
          <input type="checkbox" name={`active_${plan.id}`} checked={v.active} onChange={(e) => set(plan.id, { active: e.target.checked })} className="peer sr-only" />
          <span className="relative h-5 w-9 rounded-full bg-strong transition-colors peer-checked:bg-red peer-focus-visible:outline-2 peer-focus-visible:outline-red after:absolute after:top-0.5 after:left-0.5 after:size-4 after:rounded-full after:bg-chalk after:transition-transform peer-checked:after:translate-x-4" />
          {v.active ? "On sale" : "Hidden"}
        </label>
      </div>
    );
  };

  return (
    <form noValidate onSubmit={keepFields(action)} className="flex flex-col gap-6">
      {/* one set of inputs, laid out by CSS: a row per track on desktop, a 2×2 card per track on phones */}
      <div>
        <div className="hidden gap-3 pb-3 md:grid md:grid-cols-[11rem_repeat(4,minmax(0,1fr))]">
          <span />
          {DURATIONS.map((d) => (
            <span key={d.days} className="font-label text-sm font-bold tracking-[0.14em] text-ash uppercase">{d.label}</span>
          ))}
        </div>
        {GRID_TRACKS.map((t) => {
          const monthly = Number(values[find(t, 30)?.id ?? ""]?.rupees) || undefined;
          return (
            <div key={t} className="grid grid-cols-2 gap-x-3 gap-y-4 border-t border-line py-4 md:grid-cols-[11rem_repeat(4,minmax(0,1fr))]">
              <p className="col-span-2 font-display text-2xl leading-none uppercase md:col-span-1">
                {TRACKS[t]}
                {t === "personal_training" && <span className="mt-1 block font-sans text-xs font-normal tracking-normal normal-case text-ash">Trainer fee only — added on top of a membership</span>}
              </p>
              {DURATIONS.map((d) => (
                <div key={d.days} className="min-w-0">
                  <p className="label mb-1.5 md:hidden">{d.label}</p>
                  {cell(find(t, d.days), d.days === 30 ? undefined : monthly)}
                </div>
              ))}
            </div>
          );
        })}
      </div>

      <div className="grid grid-cols-1 gap-4 border-t border-line pt-5 sm:grid-cols-2">
        {(["trial", "day_pass"] as Track[]).map((t) => (
          <div key={t} className="flex items-start justify-between gap-4 rounded-md border border-line bg-ink/50 p-4">
            <div className="min-w-0">
              <p className="font-display text-2xl uppercase">{TRACKS[t]}</p>
              <p className="text-xs text-ash">{t === "trial" ? "First visit, once per person" : "One day, any branch"}</p>
            </div>
            <div className="w-32 shrink-0 sm:w-40">{cell(find(t, 1))}</div>
          </div>
        ))}
      </div>

      {/* sits above the phone tab bar */}
      <div className={`sticky bottom-20 z-10 flex flex-wrap items-center justify-between gap-3 rounded-md border p-3 transition-colors lg:bottom-4 ${dirty ? "border-red bg-redwash" : "border-line bg-carbon"}`}>
        <span className="text-sm">{dirty ? "You have unsaved price changes." : "All prices saved."}</span>
        <Status state={state} />
        <div className="flex gap-2">
          {dirty && <button type="button" onClick={() => setValues(initial)} className="btn-ghost min-h-10">Reset</button>}
          <button disabled={pending || !dirty} className="btn-red min-h-10">{pending ? "Saving…" : "Save prices"}</button>
        </div>
      </div>
    </form>
  );
}

/** Branches → Edit / + New branch: every branch setting, ladies' timings included, in a pop-up. */
export function BranchModal({ branch, label, className }: { branch?: Branch; label: string; className: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={className}>{label}</button>
      <Sheet title={branch ? `Edit ${branch.name}` : "New branch"} open={open} onClose={() => setOpen(false)}>
        {open && <BranchForm branch={branch} onDone={() => setOpen(false)} />}
      </Sheet>
    </>
  );
}

function BranchForm({ branch: b, onDone }: { branch?: Branch; onDone: () => void }) {
  const [state, action, pending] = useActionState(async (prev: Result, form: FormData) => {
    const res = await saveBranch(prev, form);
    if (res?.ok) {
      toastResult(res); // shown here: a form that closes on success takes its own message with it
      onDone();
    }
    return res?.ok ? undefined : res;
  }, undefined);
  const t = (v: string | null | undefined) => (v ? hhmm(v) : "");
  return (
    <form noValidate onSubmit={keepFields(action)} className="flex flex-col gap-6">
      {b && <input type="hidden" name="id" value={b.id} />}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Name" name="name" defaultValue={b?.name} required />
        <Field label="Address" name="address" defaultValue={b?.address} />
        <Field label="UPI ID for this branch (optional)" name="upi_id" defaultValue={b?.upi_id ?? ""} placeholder={process.env.NEXT_PUBLIC_UPI_ID || "stargym@okaxis"} autoComplete="off" spellCheck={false} />
      </div>

      <fieldset className="flex flex-col gap-4">
        <legend className="label mb-3 text-chalk">Opening hours</legend>
        <div className="grid grid-cols-2 gap-4">
          <Field label="Morning opens" name="morning_open" type="time" defaultValue={b ? hhmm(b.morning_open) : "05:00"} required />
          <Field label="Morning closes" name="morning_close" type="time" defaultValue={b ? hhmm(b.morning_close) : "11:00"} required />
          <Field label="Evening opens" name="evening_open" type="time" defaultValue={b ? t(b.evening_open) : "16:00"} />
          <Field label="Evening closes" name="evening_close" type="time" defaultValue={b ? t(b.evening_close) : "22:00"} />
        </div>
        <p className="-mt-2 text-xs text-ash">Leave both evening times blank for a branch with one session.</p>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          <span className="label w-full">Weekly off</span>
          {DAY_NAMES.map((d, i) => (
            <label key={d} className="flex min-h-11 items-center gap-2">
              <input type="checkbox" name="closed_days" value={i} defaultChecked={b ? b.closed_days.includes(i) : i === 0} className="size-5 accent-red" /> {d}
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className="flex flex-col gap-4">
        <legend className="label mb-3 text-chalk">Ladies&apos; timings</legend>
        <div className="grid grid-cols-2 gap-4">
          <Field label="Morning from" name="ladies_morning_open" type="time" defaultValue={t(b?.ladies_morning_open)} />
          <Field label="Morning till" name="ladies_morning_close" type="time" defaultValue={t(b?.ladies_morning_close)} />
          <Field label="Evening from" name="ladies_evening_open" type="time" defaultValue={t(b?.ladies_evening_open)} />
          <Field label="Evening till" name="ladies_evening_close" type="time" defaultValue={t(b?.ladies_evening_close)} />
        </div>
        <p className="-mt-2 text-xs text-ash">Women-only windows. Women can also check in during general hours; men can&apos;t during these. Leave a window blank if there isn&apos;t one.</p>
      </fieldset>

      <details className="group rounded-lg border border-line">
        <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between px-4 text-sm font-semibold text-ash">
          Location, check-in and website <span className="transition-transform group-open:rotate-180" aria-hidden="true">▾</span>
        </summary>
        <div className="grid grid-cols-1 gap-4 border-t border-line p-4 sm:grid-cols-2">
          <Field label="Google Maps link" name="maps_url" type="url" defaultValue={b?.maps_url ?? ""} />
          <Field label="Photo URL" name="image_url" type="url" defaultValue={b?.image_url ?? ""} />
          <Field label="Google place ID (reviews)" name="google_place_id" defaultValue={b?.google_place_id ?? ""} />
          <Field label="Check-in grace after closing (min)" name="grace_minutes" type="number" min="0" max="120" defaultValue={b?.grace_minutes ?? 20} />
          <Field label="Latitude" name="lat" type="number" step="any" defaultValue={b?.lat ?? ""} />
          <Field label="Longitude" name="lng" type="number" step="any" defaultValue={b?.lng ?? ""} />
          <Field label="Check-in radius (m)" name="radius_m" type="number" min="20" defaultValue={b?.radius_m ?? 150} />
          <p className="self-end text-xs text-ash sm:col-span-2">With coordinates set, members checking in from their dashboard must be within the radius. Leave them blank and they&apos;re read off the Google Maps link when you save (no link = no location check).</p>
          <label className="flex min-h-11 items-center gap-2 text-sm sm:col-span-2">
            <input type="checkbox" name="door_location" defaultChecked={b?.door_location ?? false} className="size-5 accent-red" />
            <span>Also require location on the entrance QR <span className="text-ash">(off: scanning the poster just works, nothing to allow)</span></span>
          </label>
        </div>
      </details>

      <label className="flex min-h-11 items-center gap-2"><input type="checkbox" name="active" defaultChecked={b?.active ?? true} className="size-5 accent-red" /> Active (shown on the site, members can check in)</label>
      <div className="flex items-center gap-4">
        <button disabled={pending} className="btn-red">{pending ? "Saving…" : b ? "Save branch" : "Add branch"}</button>
        <Status state={state} />
      </div>
    </form>
  );
}

/** Team → Personal training: move a client to another trainer, saved as soon as it changes. */
export function TrainerPick({ subId, value, trainers }: { subId: string; value: string; trainers: [string, string][] }) {
  const [pending, start] = useTransition();
  return (
    <select aria-label="Trainer" defaultValue={value} disabled={pending} className="field min-h-10 w-full sm:w-44"
      onChange={(e) => { const v = e.target.value; start(async () => toastResult(await assignTrainer(subId, v))); }}>
      <option value="">Not assigned</option>
      {trainers.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
    </select>
  );
}

function Select({ label, name, options }: { label: string; name: string; options: [string, string][] }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="label">{label}</span>
      <select name={name} className="field">
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </label>
  );
}

