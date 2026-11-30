"use server";

import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { clearDesk } from "@/app/admin/data";
import { redirect, unstable_rethrow } from "next/navigation";
import { adminDb, allRows, requireAdmin, requireStaff, UUID, type Profile } from "@/lib/supabase";
import { emailAll } from "@/lib/email";
import { formPhoto, removePhoto, saveProof, uploadPhoto } from "@/lib/photo";
import { accountText, cancelText, CUSTOM_DAYS, customPrice, gymDate, gymDateIn, inr, isStandard, loginEmail, markupOf, OFFER_LENGTHS, owed, planEnd, planName, prettyDay, readMemberDetails, reminderText, trainerFee, TRACKS, UPI_ID, waLink, waNumber, type Plan, type Track } from "@/lib/gym";
import { logAction } from "@/lib/log";
import { notifyAfter } from "@/lib/push";
import { siteOrigin } from "@/lib/pass";
import { allow, SLOW_DOWN } from "@/lib/rate-limit";

/** `wa`: a wa.me link with the member's membership message ready — the desk's browser opens it after a sale or change. */
export type Result = { error?: string; ok?: string; created?: Created; wa?: string } | undefined;
/** What the desk sees after "+ New member": the account, its one-time password and sign-in link, and the plan. */
export type Created = {
  name: string; email: string; phone: string;
  password: string | null; // null: they already had an account
  loginUrl: string | null; // one-time link for the QR: signs them in on their phone, no password typed
  plans: SoldPlan[]; // the membership and/or PT add-on sold with the account (none for "account only")
  planError?: string; // the account was made but the plan wasn't sold (still show the password and QR)
  saveError?: string; // the account was made but its details or photo didn't save (fix them from Edit; never re-create it)
  wa?: string;
};
export type SoldPlan = { label: string; amount: number; due?: number; state: "paid" | "pay"; subId: string; endsOn: string | null; plan: Pick<Plan, "track" | "duration_days"> | null };

/** The member's WhatsApp link, their membership message ready (same layout as the expiry reminder). No phone / no end date: none. */
async function profileWa(userId: string, text: (name: string) => string) {
  const { data } = await adminDb().from("profiles").select("full_name,phone").eq("id", userId).maybeSingle();
  return data?.phone ? waLink(waNumber(data.phone), text(data.full_name ?? "")) : undefined;
}
const memberWa = (userId: string, plan: SoldPlan["plan"], endsOn: string | null | undefined, title: string, note: string, extra = "") =>
  endsOn ? profileWa(userId, (name) => [reminderText(name, plan, endsOn, gymDate(), { title, note }), extra].filter(Boolean).join("\n\n")) : undefined;
/** A cancelled plan / order: its plan, looked up by the subscription. */
const cancelWa = async (subId: string, userId: string, title: string, note: string) => {
  const { data } = await adminDb().from("subscriptions").select("plans(track,duration_days)").eq("id", subId).maybeSingle();
  return profileWa(userId, (name) => cancelText(name, data?.plans as unknown as SoldPlan["plan"], title, note));
};
/** After a sale: the first plan that's paid and running (a QR order isn't — the desk is shown the QR instead). */
const saleWa = (userId: string, sold: SoldPlan[], title: string, note: string, extra = "") => {
  const p = sold.find((x) => x.state === "paid");
  // part payment: the member's message says what was received and what's still owed
  const owing = sold.reduce((n, x) => n + (x.state === "paid" ? x.due ?? 0 : 0), 0);
  if (owing) extra = [`💰 Received: *${inr(sold.reduce((n, x) => n + (x.state === "paid" ? x.amount - (x.due ?? 0) : 0), 0))}*\n⏳ Balance due: *${inr(owing)}*`, extra].filter(Boolean).join("\n\n");
  if (p) return memberWa(userId, p.plan, p.endsOn, title, note, extra); // ponytail: membership + PT sends one message (the membership's), not two
  return extra ? profileWa(userId, (name) => `Hi *${name || "there"}*, welcome to *STARS GYM*! 🏋️\n\n${extra}`) : undefined; // new account, nothing paid yet
};

/** A temporary password nobody can work out from the member's details: 8 random characters, no look-alikes (0/o, 1/l). */
const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
const tempPassword = () => [...randomBytes(8)].map((b) => ALPHABET[b % ALPHABET.length]).join("").replace(/^(.{4})/, "$1-");

/** One-time sign-in link for the member's QR. Generated, never emailed; it lands on /auth/confirm and opens their dashboard,
 *  where the "set your own password" pop-up asks for a new one — no old password needed. Expires with Supabase's link expiry. */
async function loginLink(email: string) {
  const { data, error } = await adminDb().auth.admin.generateLink({ type: "magiclink", email });
  if (error || !data.properties?.hashed_token) return null;
  const q = new URLSearchParams({ token_hash: data.properties.hashed_token, type: data.properties.verification_type ?? "magiclink", next: "/dashboard" });
  return `${await siteOrigin()}/auth/confirm?${q}`;
}
const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const done = (ok: string): Result => (revalidatePath("/admin", "layout"), { ok });
/** done(), for saves the public site shows too (branches, prices, offers, admission, holidays) and the cached desk data: every desk page re-reads it, and the home page rebuilds. */
const doneDesk = <T,>(r: T): T => (clearDesk(), revalidatePath("/"), r);
/** done(), after a line in the staff log. */
const logged = async (me: Profile, action: string, ok: string, opts?: Parameters<typeof logAction>[2]): Promise<Result> => {
  await logAction(me, action, opts);
  return done(ok);
};
type Db = Awaited<ReturnType<typeof requireStaff>>["supabase"];
// Staff act only on their branch. The signed-in client can't see other branches' members or orders (RLS, 0011), so
// "can I see it?" is the check — needed before database functions that run with elevated rights.
// The branch is checked here too (service key), so a gap in the database policies can't let staff reach another branch.
const sees = async (supabase: Db, table: "profiles" | "subscriptions", id: string, branchId: string | null) => {
  if (!UUID.test(id) || !(await supabase.from(table).select("id").eq("id", id).maybeSingle()).data) return false;
  if (!branchId) return true; // the owner and both-branch staff
  if (table === "profiles") return (await adminDb().from("profiles").select("home_branch_id").eq("id", id).maybeSingle()).data?.home_branch_id === branchId;
  const { data } = await adminDb().from("subscriptions").select("branch_id,profiles!subscriptions_user_id_fkey(home_branch_id)").eq("id", id).maybeSingle();
  const member = data?.profiles as unknown as { home_branch_id: string | null } | null;
  return data?.branch_id === branchId || member?.home_branch_id === branchId;
};
const NOT_YOURS = { error: "That member belongs to another branch." };
/** The staff-log line, written after the reply is sent (it never changes what the desk sees). */
const logSoon = (...args: Parameters<typeof logAction>) => after(() => logAction(...args));

/**
 * A desk save never takes the page down. Anything unexpected (Supabase storage down, a timeout, a bad row) is logged
 * for Vercel → Logs (search "[desk]") and comes back as a message in the form, with everything the desk typed still there.
 * redirect() and Next's other internal throws pass straight through.
 */
async function guard(name: string, run: () => Promise<Result>): Promise<Result> {
  try {
    return await run();
  } catch (e) {
    unstable_rethrow(e);
    console.error(`[desk] ${name} failed:`, e);
    const why = e instanceof Error && e.message ? ` (${e.message.slice(0, 160)})` : "";
    return { error: `Couldn't save${why}. Check the member list before trying again — part of it may have saved.` };
  }
}

/** Confirm a desk payment. A photo of the payment (UPI screenshot or cash receipt) is optional. */
export async function markPaid(prev: Result, form: FormData): Promise<Result> {
  return guard("markPaid", () => markPaidRun(prev, form));
}
async function markPaidRun(_: Result, form: FormData): Promise<Result> {
  const { supabase, profile: me, branchId } = await requireStaff();
  const subId = s(form, "id");
  if (!UUID.test(subId)) return { error: "Reload and try again." };
  const { data: sub } = await supabase.from("subscriptions").select("user_id,amount_paise,approval,branch_id,method,starts_on").eq("id", subId).maybeSingle();
  if (!sub || !(await sees(supabase, "subscriptions", subId, branchId))) return NOT_YOURS;
  if (sub.approval === "pending") return { error: "The owner hasn't approved this price yet." };
  const proof = formPhoto(form, "proof");
  if (proof.error) return { error: proof.error };
  if (proof.file) {
    try {
      await saveProof(subId, proof.file);
    } catch (e) {
      return { error: `Couldn't save the payment photo: ${(e as Error).message}` };
    }
  }
  const { error } = await supabase.rpc("activate_subscription", { p_sub: subId });
  if (error) return { error: error.message };
  // its dates: the start the desk picked when it made the order, else after their current plan (see placeDates)
  const dates = await placeDates(subId, sub.user_id, (sub.starts_on as string | null) ?? null);
  if (dates.error) return { error: `Marked paid, but the dates didn't save: ${dates.error}` };
  await logAction(me, "Marked paid", { memberId: sub.user_id, branchId: sub.branch_id, detail: inr(sub.amount_paise) });
  notifyAfter([sub.user_id], { title: "Payment confirmed", body: `${inr(sub.amount_paise)} received — your pass is ready.`, url: `/pass/${subId}`, tag: `paid-${subId}` });
  const { data: plan } = await adminDb().from("subscriptions").select("plans(track,duration_days)").eq("id", subId).maybeSingle();
  const wa = await memberWa(sub.user_id, (plan?.plans ?? null) as unknown as SoldPlan["plan"], dates.ends, "Membership Confirmed", "Payment received — your membership is active. 💪");
  return { ...done("Marked paid"), wa };
}

/** Desk: stop (delete) a paid plan — a mistaken sale, a refund. Staff only for their branch's members; every one is in
 *  the staff log. The payment record stays, as cancelled. */
export async function cancelPlan(subId: string): Promise<Result> {
  const { supabase, profile: me, branchId } = await requireStaff();
  if (!UUID.test(subId) || !(await sees(supabase, "subscriptions", subId, branchId))) return NOT_YOURS;
  const { data, error } = await adminDb().from("subscriptions").update({ status: "cancelled" }).eq("id", subId).eq("status", "active").select("user_id,amount_paise").maybeSingle();
  if (error) return { error: error.message };
  if (data) await logAction(me, "Cancelled plan", { memberId: data.user_id, detail: inr(data.amount_paise) });
  return { ...done("Plan deleted"), wa: data ? await cancelWa(subId, data.user_id, "Membership Cancelled", "Your membership has been cancelled.") : undefined };
}

/** Desk: drop an unpaid order (staff: their branch's). */
export async function cancelSub(subId: string): Promise<Result> {
  const { supabase, profile: me, branchId } = await requireStaff();
  if (!UUID.test(subId) || !(await sees(supabase, "subscriptions", subId, branchId))) return NOT_YOURS;
  const { data, error } = await adminDb().from("subscriptions").update({ status: "cancelled" }).eq("id", subId).eq("status", "pending").select("user_id,amount_paise").maybeSingle();
  if (error) return { error: error.message };
  if (data) await logAction(me, "Cancelled order", { memberId: data.user_id, detail: inr(data.amount_paise) });
  return { ...done("Cancelled"), wa: data ? await cancelWa(subId, data.user_id, "Order Cancelled", "Your membership order has been cancelled — no payment is due.") : undefined };
}

/** Desk: take some or all of a part-paid plan's balance. Paying it all off clears it (paid_paise back to null = paid in full);
 *  paying some leaves the rest owed, optionally with a new due date. Logged. */
export async function collectBalance(_: Result, form: FormData): Promise<Result> {
  return guard("collectBalance", async () => {
    const { supabase, profile: me, branchId } = await requireStaff();
    const subId = s(form, "id");
    if (!UUID.test(subId) || !(await sees(supabase, "subscriptions", subId, branchId))) return NOT_YOURS;
    const db = adminDb();
    const { data: sub } = await db.from("subscriptions").select("user_id,branch_id,amount_paise,paid_paise,balance_due_on").eq("id", subId).eq("status", "active").maybeSingle();
    const due = sub ? owed(sub) : 0;
    if (!sub || due <= 0) return { error: "Nothing is owed on this plan." };
    const method = s(form, "method");
    if (method !== "cash" && method !== "upi_qr") return { error: "Pick cash or UPI." };
    const via = method === "cash" ? "cash" : "UPI";
    const got = Math.round(Number(s(form, "amount")) * 100);
    if (!(got > 0) || got > due) return { error: `Enter an amount up to ${inr(due)}.` };
    const left = due - got;
    const nextDue = s(form, "balance_due_on");
    if (left > 0 && nextDue && (!/^\d{4}-\d{2}-\d{2}$/.test(nextDue) || nextDue < gymDate() || nextDue > gymDateIn(365))) return { error: "Pick a due date from today up to a year ahead." };
    const { data: updated, error } = await db.from("subscriptions").update(left > 0
      ? { paid_paise: sub.amount_paise - left, ...(nextDue && { balance_due_on: nextDue }) }
      : { paid_paise: null, balance_due_on: null }).eq("id", subId).eq("paid_paise", sub.paid_paise).select("id");
    if (error) return { error: error.message };
    if (!updated?.length) return { error: "This balance just changed — reload and check before collecting again." };
    // ledger row: how it came in and who took it. If it can't be written, put the plan back as it was.
    const { error: ledgerError } = await db.from("balance_payments").insert({ sub_id: subId, amount_paise: got, method, branch_id: sub.branch_id, actor_id: me.id });
    if (ledgerError) {
      const { error: restoreError } = await db.from("subscriptions").update({ paid_paise: sub.paid_paise, balance_due_on: sub.balance_due_on }).eq("id", subId);
      if (restoreError) console.error("[desk] collectBalance restore failed:", restoreError);
      return { error: `Couldn't record the payment: ${ledgerError.message}` };
    }
    await logAction(me, "Balance received", { memberId: sub.user_id, branchId: sub.branch_id, detail: `${inr(got)} ${via}${left > 0 ? ` · ${inr(left)} still due` : " · paid in full"}` });
    return done(left > 0 ? `${inr(got)} received · ${inr(left)} still due` : "Paid in full");
  });
}

/** The start date the desk picked: blank = automatic (today, or the day after their current plan ends). Up to 3 months
 *  back (a member entered late) or up to 60 days ahead (a plan that begins next month). */
function pickedStart(form: FormData): { start: string | null; error?: string } {
  const start = s(form, "start_on");
  if (!start) return { start: null };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || start < gymDateIn(-92) || start > gymDateIn(60)) return { start: null, error: "Pick a start date within the last 3 months or up to 60 days ahead." };
  return { start };
}

/** The end date the desk typed over the automatic one: blank = follow the plan's length. Must be on/after `start`. */
function pickedEnd(form: FormData, start: string): { end: string | null; error?: string } {
  const end = s(form, "end_on");
  if (!end) return { end: null };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(end) || end < start || end > gymDateIn(800)) return { end: null, error: "The end date must be on or after the start date." };
  return { end };
}

/** Desk sign-up: creates the member and optionally sells their first plan — paid now, or shown as a UPI QR. */
export async function addMember(prev: Result, form: FormData): Promise<Result> {
  return guard("addMember", () => addMemberRun(prev, form));
}
async function addMemberRun(_: Result, form: FormData): Promise<Result> {
  const { supabase, branchId, profile: me } = await requireStaff();
  const branch = branchId ?? s(form, "branch_id"); // staff sign people up at their own branch
  const email = s(form, "email").toLowerCase(); // optional: they sign in with their phone either way
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return { error: "Check the email — or leave it blank." };
  const read = readMemberDetails(form);
  if ("error" in read) return read;
  const photo = formPhoto(form);
  if (photo.error) return { error: photo.error };
  // the plan's own mistakes are checked here too, before an account exists (sellPlan checks again; these are cheap)
  if (s(form, "plan_id") || s(form, "pt_plan_id")) {
    const start = pickedStart(form);
    if (start.error) return { error: start.error };
    if (["price", "admission", "pt_price"].some((k) => s(form, k) !== "" && !(Number(s(form, k)) >= 0))) return { error: "Prices must be zero or more." };
    if (s(form, "payment") === "qr" && s(form, "plan_id") && s(form, "pt_plan_id")) return { error: "With personal training, take the payment at the desk (cash or UPI) — a QR covers one plan." };
  }

  const { data: existing } = email ? await supabase.from("profiles").select("id,photo_path,role").eq("email", email).maybeSingle() : { data: null };
  // a desk or owner account is never "updated" from here (its details, photo and plans would be overwritten)
  if (existing && existing.role !== "member") return { error: "That email belongs to a staff account — use another email." };
  if (!photo.file && !existing?.photo_path) return { error: "Take or upload the member's photo — staff check it when they scan the pass." };
  // a new account's id is picked here, not by Supabase: the photo uploads (to <id>/…) while the account is being made,
  // and a phone-only member gets their hidden sign-in address (it contains the id) in the same call
  const id = (existing?.id as string | undefined) ?? crypto.randomUUID();
  const upload = photo.file ? uploadPhoto(id, photo.file).then((path) => ({ path }), (e: Error) => ({ error: e.message })) : Promise.resolve(null);
  let password: string | null = null;
  let signInAs = email;
  if (!existing) {
    // a random temporary password, shown to the desk once; they're asked to set their own when they first sign in
    password = tempPassword();
    signInAs = email || loginEmail(id); // no email: the hidden one, swapped in when they type their phone (like the GymPro imports)
    const { error } = await adminDb().auth.admin.createUser({
      id,
      email: signInAs,
      email_confirm: true,
      password,
      app_metadata: { temp_password: true, temp_kind: "random" },
      user_metadata: { full_name: s(form, "full_name"), ...read.details },
    });
    if (error) {
      // no account, so the photo that went up alongside has nowhere to belong
      after(async () => {
        const u = await upload;
        if (u && "path" in u) await removePhoto(u.path);
      });
      return { error: branchId && /already/i.test(error.message) ? "That email belongs to a member of another branch — ask the owner." : error.message };
    }
  }
  // From here the account exists, so nothing below returns a bare error: a retry would make a second account. Problems
  // come back as saveError / planError next to the password and QR, to fix from Edit or Renew.
  const problems: string[] = [];
  const [profileSave, hidden, uploaded] = await Promise.all([
    supabase.from("profiles").update({ ...read.details, ...(branch && { home_branch_id: branch }) }).eq("id", id),
    // the hidden sign-in address is never their email on file: nothing is ever mailed to it
    !existing && !email ? adminDb().from("profiles").update({ email: null }).eq("id", id) : null,
    upload,
  ]);
  if (profileSave.error) problems.push(`details didn't save (${profileSave.error.message})`);
  if (hidden?.error) problems.push(`sign-in details didn't save (${hidden.error.message})`);
  if (uploaded && "error" in uploaded) problems.push(`photo didn't upload (${uploaded.error})`);
  logSoon(me, existing ? "Updated member" : "Added member", { memberId: id, memberName: s(form, "full_name"), branchId: branch || null });

  // the photo, the plan and the sign-in link don't depend on each other: all at once
  const [photoSet, sold, loginUrl] = await Promise.all([
    // photo taken at the desk: staff can set or replace it any time, without using up the member's own changes
    uploaded && "path" in uploaded ? supabase.rpc("admin_set_photo", { p_user: id, p_path: uploaded.path }) : null,
    s(form, "plan_id") || s(form, "custom_days") || s(form, "pt_plan_id") ? sellPlans(supabase, me, id, branch || null, form).catch((e: Error) => ({ error: e.message })) : null,
    password ? loginLink(signInAs).catch(() => null) : null,
  ]);
  if (photoSet?.error) {
    problems.push(`photo didn't save (${photoSet.error.message})`);
    if (uploaded && "path" in uploaded) after(() => removePhoto(uploaded.path));
  } else if (photoSet?.data) after(() => removePhoto(photoSet.data as string)); // the photo it replaced
  const planError = sold && "error" in sold ? sold.error : undefined;
  const plans = sold && !("error" in sold) ? sold : [];
  // a new account's sign-in details go in this message (the desk screen no longer shows the password or a QR)
  const account = password ? accountText({ phone: read.details.phone, email, password, loginUrl }) : "";
  const wa = await saleWa(id, plans, "Membership Confirmed", "Welcome to the family — your membership is active. 💪", account);
  // no revalidatePath here: re-rendering the whole member list made the desk wait for it. The form refreshes the list
  // in the background once the password screen is showing.
  return {
    ok: existing ? "Member already exists — updated." : "Account created",
    created: {
      name: s(form, "full_name"), email, phone: read.details.phone, password, loginUrl,
      plans, planError, wa,
      saveError: problems.length ? `The account was made, but its ${problems.join(" and ")}. Open the member → Edit to fix it — don't add them again.` : undefined,
    },
  };
}

/** Sell an existing member their next plan (from the members list). Queued after their current plan if one is running.
 *  The desk can set any price; a discount is noted in the staff log. */
export async function renewMember(prev: Result, form: FormData): Promise<Result> {
  return guard("renewMember", () => renewMemberRun(prev, form));
}
async function renewMemberRun(_: Result, form: FormData): Promise<Result> {
  const { supabase, profile: me, branchId } = await requireStaff();
  const userId = s(form, "user_id");
  if (!(await sees(supabase, "profiles", userId, branchId))) return NOT_YOURS;
  const sold = await sellPlans(supabase, me, userId, branchId ?? (s(form, "branch_id") || null), form);
  if ("error" in sold) return sold;
  // a QR still has to be shown to the member; a paid renewal just confirms — the pass is the member's, not the desk's
  const qr = sold.find((x) => x.state === "pay");
  if (qr) {
    revalidatePath("/admin", "layout");
    redirect(`/pay/${qr.subId}`);
  }
  // the form refreshes the page; `wa` opens WhatsApp with the renewal message ready
  return { ok: `Renewed · ${sold.map((x) => `${x.label}${x.endsOn ? ` till ${prettyDay(x.endsOn)}` : ""}`).join(" + ")}`, wa: await saleWa(userId, sold, "Membership Renewed", "Thank you for renewing — your membership is active. 💪") };
}

export type EditableSub = { id: string; starts_on: string; ends_on: string; amount_paise: number; paid_paise: number | null; balance_due_on: string | null; trainer_id: string | null; plans: Plan };
/** The member's paid plans that are running or booked (what the desk's "Edit plan" lists). RLS keeps staff to their branch. */
export async function editablePlans(userId: string): Promise<EditableSub[]> {
  const { supabase } = await requireStaff();
  if (!UUID.test(userId)) return [];
  const { data } = await supabase.from("subscriptions").select("id,starts_on,ends_on,amount_paise,paid_paise,balance_due_on,trainer_id,plans(*)")
    .eq("user_id", userId).eq("status", "active").gte("ends_on", gymDate()).not("starts_on", "is", null).order("starts_on");
  return ((data ?? []) as unknown as EditableSub[]).filter((s) => s.plans?.duration_days > 1); // day passes / trials: nothing to edit
}

/** Desk: fix a paid plan after the sale — which plan (track / length), its start date, the price paid, the PT trainer.
 *  The end follows the plan's full length (planEnd). Every change is noted in the staff log.
 *  ponytail: plans queued after this one keep their dates; shift those too if the desk asks. */
export async function editPlan(_: Result, form: FormData): Promise<Result> {
  const { supabase, profile: me, branchId } = await requireStaff();
  const subId = s(form, "id");
  if (!UUID.test(subId) || !(await sees(supabase, "subscriptions", subId, branchId))) return NOT_YOURS;
  const picked = pickedStart(form);
  if (picked.error || !picked.start) return { error: picked.error ?? "Pick a start date." };
  const planId = s(form, "plan_id");
  const price = Number(s(form, "price"));
  if (s(form, "price") === "" || !(Number.isFinite(price) && price >= 0)) return { error: "Prices must be zero or more." };
  const trainerId = s(form, "trainer_id") || null;
  if (trainerId && !UUID.test(trainerId)) return { error: "Pick a trainer from the list." };
  const db = adminDb();
  const { data: sub } = await db.from("subscriptions").select("user_id,branch_id,starts_on,ends_on,amount_paise,cash_paise,paid_paise,balance_due_on,plans(*)").eq("id", subId).eq("status", "active").maybeSingle();
  if (!sub) return { error: "Only a paid plan can be edited." };
  const { data: plan } = UUID.test(planId) ? await db.from("plans").select("*").eq("id", planId).maybeSingle<Plan>() : { data: null };
  if (!plan) return { error: "Pick a plan." };
  const old = sub.plans as unknown as Plan;
  const isPt = plan.track === "personal_training";
  if (isPt !== (old.track === "personal_training")) return { error: "Membership and personal training can't be swapped — sell the other one with Renew." };
  const end = pickedEnd(form, picked.start);
  if (end.error) return { error: end.error };
  const ends = end.end ?? planEnd(picked.start, plan.duration_days);
  const amount = Math.round(price * 100);
  // part payment: "received so far" blank, or the full price (or more), means paid in full
  const gotRaw = s(form, "received");
  if (gotRaw !== "" && !(Number(gotRaw) >= 0)) return { error: "Received must be zero or more." };
  const dueRaw = s(form, "balance_due_on");
  if (dueRaw && !/^\d{4}-\d{2}-\d{2}$/.test(dueRaw)) return { error: "Check the balance due date." };
  let got: number | null = gotRaw === "" ? null : Math.round(Number(gotRaw) * 100);
  if (got !== null && got >= amount) got = null;
  // a cash + UPI split records its cash part against the full price: owing on top of it would make the UPI part wrong
  if (got !== null && sub.cash_paise) return { error: "A cash + UPI payment can't be made a part payment — delete the plan and sell it again." };
  // can't go below the balance payments already in the ledger (a missing table counts as 0)
  const { data: ledger, error: ledgerError } = await db.from("balance_payments").select("amount_paise").eq("sub_id", subId);
  const ledgerSum = ledgerError ? 0 : (ledger ?? []).reduce((t, r) => t + Number(r.amount_paise), 0);
  if (amount < ledgerSum) return { error: `The price can't be less than the ${inr(ledgerSum)} already collected as balance payments.` };
  if (got !== null && got < ledgerSum) return { error: `Received can't be less than the ${inr(ledgerSum)} already collected as balance payments.` };
  const due = got === null ? null : dueRaw || null;
  const partChanged = got !== (sub.paid_paise ?? null) || due !== (sub.balance_due_on ?? null);
  const { error } = await db
    .from("subscriptions")
    .update({ plan_id: plan.id, starts_on: picked.start, ends_on: ends, amount_paise: amount, ...(partChanged && { paid_paise: got, balance_due_on: due }), ...(isPt && { trainer_id: trainerId }) })
    .eq("id", subId);
  if (error) return { error: error.message };
  const changes = [
    old.id !== plan.id && `${planName(old)} → ${planName(plan)}`,
    sub.starts_on !== picked.start && `start ${sub.starts_on ? prettyDay(sub.starts_on) : "—"} → ${prettyDay(picked.start)}`,
    sub.ends_on !== ends && `end ${sub.ends_on ? prettyDay(sub.ends_on) : "—"} → ${prettyDay(ends)}`,
    sub.amount_paise !== amount && `${inr(sub.amount_paise)} → ${inr(amount)}`,
    partChanged && (got === null ? "paid in full" : `received ${inr(got)}, ${inr(amount - got)} due${due ? ` by ${prettyDay(due)}` : ""}`),
  ].filter(Boolean).join(" · ");
  await logAction(me, "Edited plan", { memberId: sub.user_id, branchId: sub.branch_id, detail: changes || "trainer" });
  // the member's message carries the money as it now stands (amount, received, balance), not just the dates
  const money = [`💰 Amount: *${inr(amount)}*`, ...(got !== null ? [`✅ Received: *${inr(got)}*`, `⏳ Balance due: *${inr(amount - got)}*${due ? ` by *${due.split("-").reverse().join("/")}*` : ""}`] : [])].join("\n");
  const wa = await memberWa(sub.user_id, plan, ends, "Membership Updated", `Your membership details have been updated. 💪${changes ? `\n✏️ ${changes}` : ""}`, money);
  return { ...done(`Plan saved · ${prettyDay(picked.start)} – ${prettyDay(ends)}${changes ? ` · ${changes}` : ""}`), wa };
}

/** Owner only. Deletes the member's account, plans, visits and photo. Staff and admin accounts can't be deleted here. */
export async function deleteMember(id: string): Promise<Result> {
  const { supabase, profile: me } = await requireAdmin();
  const { data: m } = await supabase.from("profiles").select("role,photo_path,full_name,phone").eq("id", id).maybeSingle();
  if (!m) return { error: "Member not found." };
  if (m.role !== "member") return { error: "Remove their desk access on the Team page first." };
  const { error } = await adminDb().auth.admin.deleteUser(id); // cascades to profile, plans, check-ins
  if (error) return { error: error.message };
  await removePhoto(m.photo_path);
  await logAction(me, "Deleted member", { memberName: m.full_name });
  return { ...done("Member deleted"), wa: m.phone ? waLink(waNumber(m.phone), cancelText(m.full_name ?? "", null, "Account Removed", "Your Stars Gym account and membership have been removed.")) : undefined };
}

type SaleItem = { planId: string; price: number | null; admission: number | null; trainerId: string | null; addOn: boolean };

/** What's being sold, off the form: a membership (plan_id) and/or a personal-training add-on (pt_plan_id). */
function saleItems(form: FormData): { error: string } | SaleItem[] {
  const num = (k: string) => (s(form, k) === "" ? null : Number(s(form, k)));
  const items: SaleItem[] = [];
  if (s(form, "plan_id")) items.push({ planId: s(form, "plan_id"), price: num("price"), admission: num("admission"), trainerId: s(form, "pt_plan_id") ? null : s(form, "trainer_id") || null, addOn: false });
  if (s(form, "pt_plan_id")) items.push({ planId: s(form, "pt_plan_id"), price: num("pt_price"), admission: null, trainerId: s(form, "trainer_id") || null, addOn: true });
  if (!items.length || !items.every((i) => UUID.test(i.planId))) return { error: "Pick a plan." };
  if (items.some((i) => [i.price, i.admission].some((v) => v !== null && !(Number.isFinite(v) && v >= 0)))) return { error: "Prices must be zero or more." };
  return items;
}

/**
 * The plans row for a custom length (Strength × 20 days): made the first time the desk sells it, its price re-set to
 * today's formula each sale so the order's standard matches what the desk saw. getPlans / checkout skip these rows,
 * so it never shows on the website. Service key: staff can't write plans, and only this desk-only path does.
 * ponytail: two desks selling the same new length at the same moment can make twin rows; both work.
 */
async function customPlanId(track: string, days: number): Promise<{ id: string } | { error: string }> {
  if (!["strength", "strength_cardio", "couples"].includes(track)) return { error: "Custom lengths are for gym memberships." };
  if (!Number.isInteger(days) || days < CUSTOM_DAYS.min || days > CUSTOM_DAYS.max) return { error: `Custom length: ${CUSTOM_DAYS.min}–${CUSTOM_DAYS.max} days.` };
  const db = adminDb();
  const [{ data: rows }, { data: settings }] = await Promise.all([db.from("plans").select("*").eq("track", track), db.from("site_settings").select("*").eq("id", 1).maybeSingle()]);
  const all = (rows ?? []) as Plan[];
  const row = all.find((p) => p.duration_days === days);
  if (isStandard({ duration_days: days })) return row?.active ? { id: row.id } : { error: "That plan isn't on sale." };
  const price = customPrice(all.filter((p) => p.active), track as Track, days, markupOf(settings));
  if (price === null) return { error: `Set the ${TRACKS[track as Track]} prices on the Pricing page first.` };
  const { data, error } = row
    ? await db.from("plans").update({ price_paise: price, active: true }).eq("id", row.id).select("id").single()
    : await db.from("plans").insert({ track, duration_days: days, price_paise: price, active: true }).select("id").single();
  if (error) return { error: `Couldn't set up the ${days}-day plan: ${error.message}` };
  if (!row) clearDesk(); // the desk's plan list (renewals, member list) picks the new row up
  return { id: data.id as string };
}

const dayAfter = (iso: string, n = 1) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

/**
 * Puts a just-activated plan on the calendar (the app decides, not the database's activation, which can't tell a
 * PT add-on from a gym plan): the start the desk picked; else a membership the day after their current membership
 * ends (today if none), a PT add-on the day after their current PT — or alongside the membership it goes with —
 * and a day pass or trial today. It then runs its full length (see planEnd): a 1-month plan from 19 Oct ends 18 Nov.
 */
async function placeDates(subId: string, userId: string, picked: string | null, endOn: string | null = null): Promise<{ ends?: string; error?: string }> {
  const db = adminDb();
  const today = gymDate();
  const { data } = await db.from("subscriptions").select("id,starts_on,ends_on,created_at,plans(track,duration_days)").eq("user_id", userId).eq("status", "active");
  const rows = (data ?? []) as unknown as { id: string; starts_on: string | null; ends_on: string | null; created_at: string; plans: Pick<Plan, "track" | "duration_days"> | null }[];
  const mine = rows.find((r) => r.id === subId);
  if (!mine?.plans) return {};
  const days = mine.plans.duration_days;
  const isPt = mine.plans.track === "personal_training";
  const running = rows.filter((r) => r.id !== subId && r.plans && r.plans.duration_days > 1 && r.ends_on && r.ends_on >= today);
  let start = picked;
  if (!start) {
    const last = running.filter((r) => (r.plans!.track === "personal_training") === isPt).map((r) => r.ends_on!).sort().at(-1);
    if (days <= 1) start = today;
    else if (last) start = dayAfter(last);
    else if (isPt) {
      // a PT add-on starts with the membership it was sold alongside (the newest one), not after it
      const gym = running.filter((r) => r.plans!.track !== "personal_training").sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
      start = gym?.starts_on && gym.starts_on > today ? gym.starts_on : today;
    } else start = today;
  }
  const ends = endOn && endOn >= start ? endOn : planEnd(start, days); // the desk's end date, else the plan's length
  const { error } = await db.from("subscriptions").update({ starts_on: start, ends_on: ends }).eq("id", subId).eq("status", "active");
  return error ? { error: error.message } : { ends };
}

/**
 * Sells the membership and/or PT add-on on the form, from one payment: creates each order (the database prices it,
 * live offer applied, admission only on a first membership — never on PT), then activates it (cash / UPI received)
 * or leaves it for the QR. The desk (owner or staff) can set any price — no approval; the staff log notes the standard.
 * A cash part covers the membership first, then the PT.
 */
async function sellPlans(supabase: Db, me: Profile, userId: string, branchId: string | null, form: FormData): Promise<{ error: string } | SoldPlan[]> {
  if (s(form, "custom_days")) {
    const custom = await customPlanId(s(form, "custom_track"), Number(s(form, "custom_days")));
    if ("error" in custom) return custom;
    form.set("plan_id", custom.id);
  }
  const items = saleItems(form);
  if ("error" in items) return items;
  const pay = s(form, "payment"); // "cash" | "upi_paid" | "split" (part cash, rest UPI) | "qr"
  if (!["cash", "upi_paid", "split", "qr"].includes(pay)) return { error: "Pick how they paid." };
  if (pay === "qr" && items.length > 1) return { error: "With personal training, take the payment at the desk (cash or UPI) — a QR covers one plan." };
  const cash = pay === "split" ? Math.round(Number(s(form, "cash")) * 100) : null;
  if (cash !== null && !(cash > 0)) return { error: "Enter the cash part of the payment." };
  // part payment: only some of the total received now (cash or UPI), the rest owed — see paid_paise
  const partPaid = s(form, "part_paid") === "" ? null : Math.round(Number(s(form, "part_paid")) * 100);
  if (partPaid !== null && (!(partPaid > 0) || !["cash", "upi_paid"].includes(pay))) return { error: "Enter the amount received now (cash or UPI) for a part payment." };
  const dueOn = s(form, "balance_due_on");
  if (partPaid !== null && dueOn && (!/^\d{4}-\d{2}-\d{2}$/.test(dueOn) || dueOn < gymDate() || dueOn > gymDateIn(365))) return { error: "Pick a balance due date from today up to a year ahead." };
  const picked = pickedStart(form);
  if (picked.error) return { error: picked.error };
  const end = pickedEnd(form, picked.start ?? gymDate()); // the desk's end date: the first item (membership, or PT alone)
  if (end.error) return { error: end.error };
  const trainerFees = new Map<string, number | null>(); // a trainer's own PT fee per month (Team page), null = standard
  for (const i of items) {
    if (!i.trainerId) continue;
    // * (not pt_fee_paise): still works before that column is added
    const { data: t } = UUID.test(i.trainerId) ? await supabase.from("site_items").select("*").eq("id", i.trainerId).eq("kind", "trainer").maybeSingle() : { data: null };
    if (!t) return { error: "Pick a trainer from the list." };
    trainerFees.set(i.trainerId, (t.pt_fee_paise as number | null) ?? null);
  }
  const proof = formPhoto(form, "proof");
  if (proof.error) return { error: proof.error };

  // 1. the orders, unpaid
  type Made = { plan: SoldPlan["plan"]; id: string; item: SaleItem; fee: number; adm: number; standard: number; total: number; discounted: boolean; label: string; method?: string; cashPart?: number | null; got?: number | null };
  const made: Made[] = [];
  const dropAll = () => Promise.all(made.map((m) => adminDb().from("subscriptions").update({ status: "cancelled" }).eq("id", m.id).eq("status", "pending")));
  for (const i of items) {
    const [{ data: sub, error }, { data: plan }] = await Promise.all([
      supabase.rpc("create_pending_subscription", { p_plan: i.planId, p_branch: branchId, p_method: pay === "cash" ? "cash" : "upi_qr", p_user: userId }),
      supabase.from("plans").select("track,duration_days").eq("id", i.planId).maybeSingle(),
    ]);
    if (error) {
      await dropAll();
      return { error: error.message };
    }
    const dbFee = (sub.admission_paise as number | undefined) ?? 0;
    const fee = i.addOn ? 0 : dbFee; // an add-on never carries admission
    const own = i.addOn && i.trainerId ? trainerFees.get(i.trainerId) : null;
    // plan at today's offer (+ admission on a first membership); PT with a trainer who has their own fee: that fee
    const standard = own && plan ? trainerFee(own, plan.duration_days as number) : (sub.amount_paise as number) - (dbFee - fee);
    const planPart = i.price !== null ? Math.round(i.price * 100) : standard - fee;
    const adm = fee > 0 ? (i.admission !== null ? Math.round(i.admission * 100) : fee) : 0;
    const total = planPart + adm;
    const discounted = total !== standard || adm !== fee;
    made.push({ plan: plan as SoldPlan["plan"], id: sub.id as string, item: i, fee, adm, standard, total, discounted, label: plan ? `${planName(plan as Plan)}${i.addOn ? " (add-on)" : ""}` : "Plan" });
  }

  // 2. who pays what
  const grand = made.reduce((n, m) => n + m.total, 0);
  if (cash !== null && cash >= grand) {
    await dropAll();
    return { error: "The cash part must be less than the total — otherwise pick Cash received." };
  }
  if (partPaid !== null && partPaid >= grand) {
    await dropAll();
    return { error: "The amount received must be less than the total — otherwise it's a full payment." };
  }
  let left = cash ?? 0;
  let gotLeft = partPaid ?? 0;
  for (const m of made) {
    if (partPaid !== null) { // the received money covers the membership first, then the PT
      const g = Math.min(gotLeft, m.total);
      gotLeft -= g;
      m.got = g < m.total ? g : null;
    }
    const part = pay === "split" ? Math.min(left, m.total) : pay === "cash" ? m.total : 0;
    if (pay === "split") left -= part;
    m.method = pay === "cash" || (pay === "split" && part >= m.total) ? "cash" : "upi_qr";
    m.cashPart = pay === "split" && part > 0 && part < m.total ? part : null;
  }
  // 3. each order's agreed price, how it was paid, trainer and picked start (service key: desk-only path, checked above)
  for (const m of made) {
    const { error } = await adminDb()
      .from("subscriptions")
      .update({
        amount_paise: m.total,
        admission_paise: m.adm,
        method: m.method,
        cash_paise: m.cashPart ?? null,
        ...(m.got != null && { paid_paise: m.got, balance_due_on: dueOn || null }), // only on a part payment: sales work before the columns exist
        ...(m.item.trainerId && { trainer_id: m.item.trainerId }),
        ...(picked.start && { starts_on: picked.start }), // paid later: Mark paid keeps it
      })
      .eq("id", m.id);
    if (error) {
      await dropAll();
      return { error: error.message };
    }
  }

  // 4. logged, then activated now or left for the QR
  const out: SoldPlan[] = [];
  for (const m of made) {
    const what = `${m.label} · ${inr(m.total)}${m.discounted ? ` (standard ${inr(m.standard)})` : ""}`;
    const sold = { label: m.label, amount: m.total, due: m.got != null ? m.total - m.got : 0, subId: m.id, endsOn: null, plan: m.plan };
    logSoon(me, pay === "qr" ? "Created order" : "Sold plan", { memberId: userId, branchId, detail: `${what} · ${m.method === "cash" ? "cash" : m.cashPart ? "cash + UPI" : "UPI"}${m.got != null ? ` · part paid ${inr(m.got)}, ${inr(m.total - m.got)} due` : ""}` });
    if (pay === "qr") {
      out.push({ ...sold, state: "pay" });
      continue;
    }
    // the payment photo and the activation don't depend on each other: both at once
    const [saved, act] = await Promise.all([
      proof.file ? saveProof(m.id, proof.file).then(() => null, (e: Error) => e.message) : null,
      supabase.rpc("activate_subscription", { p_sub: m.id }),
    ]);
    if (act.error) return { error: act.error.message };
    if (saved) console.error(`[desk] payment photo for ${m.id} didn't save:`, saved); // optional: the sale stands without it
    const dates = await placeDates(m.id, userId, picked.start, m === made[0] ? end.end : null);
    if (dates.error) return { error: `Sold, but the dates didn't save: ${dates.error}` };
    out.push({ ...sold, state: "paid", endsOn: dates.ends ?? null });
  }
  const paid = out.filter((x) => x.state === "paid");
  if (paid.length) notifyAfter([userId], { title: "Payment confirmed", body: `${paid.map((x) => x.label).join(" + ")} · ${inr(paid.reduce((n, x) => n + x.amount - (x.due ?? 0), 0))} received${paid.some((x) => x.due) ? `, ${inr(paid.reduce((n, x) => n + (x.due ?? 0), 0))} due` : ""} — your pass is ready.`, url: `/pass/${paid[0].subId}`, tag: `paid-${paid[0].subId}` });
  return out;
}

/** Owner: a staff member asked to sell below the standard price. Approve it, or put the order back at the standard price. */
export async function decideDiscount(subId: string, approve: boolean): Promise<Result> {
  const { profile: me } = await requireAdmin();
  if (!UUID.test(subId)) return { error: "Reload and try again." };
  const db = adminDb();
  const { data: sub } = await db.from("subscriptions").select("user_id,amount_paise,standard_paise,branch_id,requested_by").eq("id", subId).eq("approval", "pending").maybeSingle();
  if (!sub) return { error: "That request was already handled." };
  const standard = (sub.standard_paise as number | null) ?? sub.amount_paise;
  const { error } = await db.from("subscriptions").update(approve ? { approval: "approved" } : { approval: "rejected", amount_paise: standard }).eq("id", subId);
  if (error) return { error: error.message };
  await logAction(me, approve ? "Approved discount" : "Turned down discount", { memberId: sub.user_id, branchId: sub.branch_id, detail: `${inr(sub.amount_paise)} (standard ${inr(standard)})` });
  notifyAfter([sub.requested_by as string | null], approve
    ? { title: "Discount approved", body: `${inr(sub.amount_paise)} is fine — take the money and mark it paid.`, url: "/admin/payments", tag: `discount-${subId}` }
    : { title: "Discount turned down", body: `The order is back at the standard ${inr(standard)}.`, url: "/admin/payments", tag: `discount-${subId}` });
  return done(approve ? "Approved — the desk can take the money now" : "Turned down — the order is back at the standard price");
}

/** A Google Maps place link's pin (`!3d<lat>!4d<lng>`, else `@lat,lng`), following maps.app.goo.gl short links. */
async function mapsPin(url: string): Promise<{ lat?: number; lng?: number }> {
  try {
    const res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(5000) });
    const m = res.url.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/) ?? res.url.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/);
    return m ? { lat: Number(m[1]), lng: Number(m[2]) } : {};
  } catch {
    return {}; // ponytail: Maps unreachable or not a place link — saved without coordinates, no location check
  }
}

export async function saveBranch(_: Result, form: FormData): Promise<Result> {
  const { supabase, profile: me } = await requireAdmin();
  const num = (k: string) => (s(form, k) === "" ? null : Number(s(form, k)));
  const row = {
    name: s(form, "name"),
    address: s(form, "address"),
    maps_url: s(form, "maps_url") || null,
    image_url: s(form, "image_url") || null,
    google_place_id: s(form, "google_place_id") || null,
    lat: num("lat"),
    lng: num("lng"),
    radius_m: num("radius_m") ?? 150,
    require_location: false, // set below: coordinates set = dashboard check-ins need to be within the radius
    door_location: form.get("door_location") === "on", // the entrance QR checks it too (default off)
    morning_open: s(form, "morning_open") || "05:00",
    morning_close: s(form, "morning_close") || "11:00",
    // leave both evening fields blank for a branch with one session
    evening_open: s(form, "evening_open") || null,
    evening_close: s(form, "evening_close") || null,
    closed_days: form.getAll("closed_days").map(Number),
    grace_minutes: Math.min(120, Math.max(0, num("grace_minutes") ?? 20)),
    active: form.get("active") === "on",
    // ladies' timings: up to two women-only windows (blank = none)
    ladies_morning_open: s(form, "ladies_morning_open") || null,
    ladies_morning_close: s(form, "ladies_morning_close") || null,
    ladies_evening_open: s(form, "ladies_evening_open") || null,
    ladies_evening_close: s(form, "ladies_evening_close") || null,
    upi_id: s(form, "upi_id").toLowerCase() || null, // this branch's own UPI ID (blank = the gym-wide one)
  };
  if (row.upi_id && !UPI_ID.test(row.upi_id)) return { error: "That UPI ID doesn't look right — like stargym@okaxis." };
  if (!row.name) return { error: "Branch name is required." };
  if (![row.maps_url, row.image_url].every((u) => !u || u.startsWith("https://"))) return { error: "Links must start with https://" };
  if (!row.evening_open !== !row.evening_close) return { error: "Set both evening times, or leave both blank." };
  if (!row.ladies_morning_open !== !row.ladies_morning_close || !row.ladies_evening_open !== !row.ladies_evening_close)
    return { error: "Set both times for a ladies' window, or leave both blank." };
  if ((row.lat == null) !== (row.lng == null)) return { error: "Set both latitude and longitude, or leave both blank." };
  if (row.lat == null && row.maps_url) Object.assign(row, await mapsPin(row.maps_url)); // blank: read them off the Maps link
  if (row.lat != null && row.lng != null && !(Math.abs(row.lat) <= 90 && Math.abs(row.lng) <= 180))
    return { error: "Those coordinates aren't valid — latitude is first and between -90 and 90 (around 16.47 here). Leave both blank to take them from the Maps link." };
  row.require_location = row.lat != null && row.lng != null;
  const id = s(form, "id");
  const save = (r: Partial<typeof row>) => (id ? supabase.from("branches").update(r).eq("id", id) : supabase.from("branches").insert(r));
  let { error } = await save(row);
  if (error && /upi_id/.test(error.message)) {
    // 0022 not run yet: save everything else, and say why the UPI ID didn't stick
    ({ error } = await save({ ...row, upi_id: undefined }));
    if (!error) return { error: "Saved — but run 0022 in Supabase to store a UPI ID per branch." };
  }
  if (error && /door_location/.test(error.message)) {
    // 0024 not run yet: save everything else, and say why the toggle didn't stick
    ({ error } = await save({ ...row, door_location: undefined }));
    if (!error) return { error: "Saved — but add the column first for the entrance toggle: alter table branches add column door_location boolean not null default false;" };
  }
  return error ? { error: error.message } : doneDesk(await logged(me, id ? "Edited branch" : "Added branch", id ? "Branch saved" : "Branch added", { detail: row.name }));
}

/** Saves every plan's price and on/off switch from the pricing grid. */
/** Staff retake a member's photo any time (members themselves set it once, then request a change). */
export async function adminChangePhoto(prev: Result, form: FormData): Promise<Result> {
  return guard("adminChangePhoto", () => adminChangePhotoRun(prev, form));
}
async function adminChangePhotoRun(_: Result, form: FormData): Promise<Result> {
  const { supabase, profile: me, branchId } = await requireStaff();
  const userId = s(form, "id");
  if (!(await sees(supabase, "profiles", userId, branchId))) return NOT_YOURS;
  const photo = formPhoto(form);
  if (photo.error) return { error: photo.error };
  if (!photo.file) return { error: "Take or upload a photo first." };
  const path = await uploadPhoto(userId, photo.file);
  const { data: old, error } = await supabase.rpc("admin_set_photo", { p_user: userId, p_path: path });
  if (error) {
    await removePhoto(path);
    return { error: error.message };
  }
  if (old) after(() => removePhoto(old as string));
  logSoon(me, "Changed photo", { memberId: userId });
  revalidatePath(`/admin/members/${userId}`);
  return { ok: "Photo updated" };
}

/** Staff edit a member's details and home branch. */
export async function adminSaveMember(prev: Result, form: FormData): Promise<Result> {
  return guard("adminSaveMember", () => adminSaveMemberRun(prev, form));
}
async function adminSaveMemberRun(_: Result, form: FormData): Promise<Result> {
  const { supabase, branchId, profile: me } = await requireStaff();
  const read = readMemberDetails(form);
  if ("error" in read) return read;
  const full_name = s(form, "full_name");
  if (!full_name) return { error: "Name is required." };
  const userId = s(form, "id");
  const age = Number(s(form, "age")) || null;
  if (age !== null && !(Number.isInteger(age) && age >= 1 && age <= 120)) return { error: "Check the age." };
  // through the desk's own session, so branch rules hold (RLS: staff only change their branch's members)
  const { data: before } = await supabase.from("profiles").select("*").eq("id", userId).maybeSingle();
  const next = { full_name, ...read.details, home_branch_id: branchId ?? (s(form, "home_branch_id") || null) };
  const { data: saved, error } = await supabase
    .from("profiles")
    .update(next) // staff can't move members away
    .eq("id", userId)
    .select("id");
  if (error) return { error: error.message };
  if (!saved?.length) return NOT_YOURS;
  // age: the live database never got 0013's column grant, so desk sessions can't write it — set it with the service
  // key, only after the update above proved this desk may edit this member
  const ageSave = await adminDb().from("profiles").update({ age }).eq("id", userId);
  if (ageSave.error) return { error: ageSave.error.message };
  // what actually changed, as the desk reads it: "Phone 9999 → 8888 · Name …" (branch is an id, so just named)
  const label = (k: string) => (k === "home_branch_id" ? "Branch" : k === "full_name" ? "Name" : k === "date_of_birth" ? "Date of birth" : k.charAt(0).toUpperCase() + k.slice(1).replace(/_/g, " "));
  const changed = Object.entries(next).filter(([k, v]) => before && String(before[k] ?? "") !== String(v ?? ""))
    .map(([k, v]) => (k === "home_branch_id" ? "Branch changed" : `${label(k)} ${before?.[k] ? `${before[k]} → ` : ""}${v || "—"}`));
  if (before && (before.age ?? null) !== age) changed.push(`Age ${before.age ? `${before.age} → ` : ""}${age ?? "—"}`);
  logSoon(me, "Edited member details", { memberId: userId, memberName: full_name, detail: changed.join(" · ") || undefined });
  return { ok: changed.length ? `Saved · ${changed.join(" · ")}` : "Saved — nothing changed" }; // the form refreshes the page in the background (re-rendering every member here made Save slow)
}

/** New entrance QR for a branch — the old printed code stops working (use if a photo of it gets shared). */
export async function replaceDoorKey(branchId: string): Promise<Result> {
  const { supabase, profile: me } = await requireAdmin();
  const { error } = await supabase.from("branch_door_keys").update({ key: crypto.randomUUID() }).eq("branch_id", branchId);
  if (error) return { error: error.message };
  await logAction(me, "Replaced entrance QR", { branchId });
  revalidatePath("/admin/branches");
  return { ok: "New code ready — print it and replace the old one" };
}

export async function savePrices(_: Result, form: FormData): Promise<Result> {
  const { supabase, profile: me } = await requireAdmin();
  const rows = form.getAll("id").map(String).map((id) => ({ id, rupees: Number(form.get(`price_${id}`)), active: form.get(`active_${id}`) === "on" }));
  if (rows.some((r) => !Number.isFinite(r.rupees) || r.rupees < 0)) return { error: "Prices must be zero or more." };
  const results = await Promise.all(
    rows.map((r) => supabase.from("plans").update({ price_paise: Math.round(r.rupees * 100), active: r.active }).eq("id", r.id)),
  );
  const failed = results.find((r) => r.error);
  return failed?.error ? { error: failed.error.message } : doneDesk(await logged(me, "Changed prices", "Prices saved — live on the website now."));
}

/** Owner: change what a pending order will cost (a price agreed at the desk). Admission stays as it was. */
export async function setOrderPrice(id: string, rupees: number): Promise<Result> {
  const { supabase, profile: me } = await requireAdmin();
  if (!Number.isFinite(rupees) || rupees < 0) return { error: "Enter 0 or more." };
  const { data: sub } = await supabase.from("subscriptions").select("*").eq("id", id).eq("status", "pending").maybeSingle();
  if (!sub) return { error: "That order isn't awaiting payment any more." };
  const amount = Math.round(rupees * 100) + (sub.admission_paise ?? 0);
  // the owner's price stands, so any staff discount request on this order is settled too
  const { error } = await adminDb().from("subscriptions").update({ amount_paise: amount, ...(sub.approval === "pending" && { approval: "approved" }) }).eq("id", id).eq("status", "pending");
  return error ? { error: error.message } : logged(me, "Changed order price", "Price updated", { memberId: sub.user_id, detail: `${inr(sub.amount_paise)} → ${inr(amount)}` });
}

export async function saveAdmission(_: Result, form: FormData): Promise<Result> {
  const { supabase, profile: me } = await requireAdmin();
  const rupees = Number(s(form, "admission"));
  if (!Number.isFinite(rupees) || rupees < 0) return { error: "Enter 0 or more." };
  const { error } = await supabase.from("site_settings").update({ admission_fee_paise: Math.round(rupees * 100) }).eq("id", 1);
  return error ? { error: error.message } : doneDesk(await logged(me, "Changed admission fee", rupees ? "Admission fee saved" : "Admission fee switched off", { detail: inr(Math.round(rupees * 100)) }));
}

/** Owner: the short-stay markup on custom lengths (the desk's "Custom days"). Needs site_settings.custom_markup_pct. */
export async function saveMarkup(_: Result, form: FormData): Promise<Result> {
  const { supabase, profile: me } = await requireAdmin();
  const pct = Number(s(form, "markup"));
  if (!Number.isInteger(pct) || pct < 0 || pct > 200) return { error: "Enter a whole number from 0 to 200." };
  const { error } = await supabase.from("site_settings").update({ custom_markup_pct: pct }).eq("id", 1);
  if (error) return { error: /custom_markup_pct/.test(error.message) ? "Run the custom-days SQL in Supabase first (it adds the markup setting)." : error.message };
  return doneDesk(await logged(me, "Changed custom-length markup", "Markup saved", { detail: `${pct}%` }));
}

/** Closes one branch (or all) on a date. Members see it on the site and dashboard. Staff can add one for their own
 *  branch (written with the service key: the database keeps holidays owner-only, 0011); only the owner emails everyone. */
export async function addHoliday(_: Result, form: FormData): Promise<Result> {
  const { supabase, profile: me, isOwner, branchId: myBranch } = await requireStaff();
  const day = s(form, "day");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return { error: "Pick a date." };
  if (day < gymDate()) return { error: "Pick today or a later date." };
  const branchId = myBranch ?? (s(form, "branch_id") || null); // single-branch staff: always their branch
  if (branchId && !UUID.test(branchId)) return { error: "Pick a branch." };
  const note = s(form, "note").slice(0, 120);
  const { error } = await adminDb().from("holidays").insert({ day, branch_id: branchId, note });
  if (error) return { error: error.message };

  let emailed = 0;
  if (isOwner && form.get("email") === "on") {
    const { data: branch } = branchId ? await supabase.from("branches").select("name").eq("id", branchId).single() : { data: null };
    const { data: members } = await allRows(() => supabase.from("profiles").select("email").not("email", "is", null).order("id"));
    emailed = await emailAll(
      (members ?? []).map((m) => m.email as string),
      `Stars Gym closed ${prettyDay(day)}`,
      `${branch ? branch.name : "All Stars Gym branches"} will be closed on ${prettyDay(day)}${note ? ` — ${note}` : ""}.

Your streak is safe: holidays never break it.

— Stars Gym`,
    );
  }
  notifyAfter(async () => {
    const q = () => adminDb().from("profiles").select("id").eq("role", "member").order("id");
    return (await allRows(() => (branchId ? q().eq("home_branch_id", branchId) : q()))).data.map((p) => p.id as string);
  }, { title: `Closed ${prettyDay(day)}`, body: `${note ? `${note} · ` : ""}Your streak is safe — holidays never break it.`, url: "/dashboard", tag: `holiday-${day}` });
  return doneDesk(await logged(me, "Declared holiday", emailed ? `Holiday added · emailed ${emailed} members` : "Holiday added · members see it on the site", { branchId, detail: `${prettyDay(day)}${note ? ` · ${note}` : ""}` }));
}

export async function deleteHoliday(id: string): Promise<Result> {
  const { supabase, profile: me } = await requireAdmin();
  const { error } = await supabase.from("holidays").delete().eq("id", id);
  return error ? { error: error.message } : doneDesk(await logged(me, "Removed holiday", "Holiday removed"));
}

export async function saveOffer(_: Result, form: FormData): Promise<Result> {
  const { supabase, profile: me } = await requireAdmin();
  // one % for every plan, or a % per plan length (10% monthly … 25% yearly; blank = no discount on that length)
  const byLength = s(form, "mode") === "length";
  const pct = (k: string) => (s(form, k) === "" ? 0 : Number(s(form, k)));
  const perDays: Record<string, number> | null = byLength ? Object.fromEntries(OFFER_LENGTHS.map(([d]) => [String(d), pct(`pct_${d}`)] as const).filter(([, v]) => v !== 0)) : null;
  const values = perDays ? Object.values(perDays) : [pct("percent_off")];
  if (!values.length || values.some((v) => !Number.isInteger(v) || v < 1 || v > 100)) return { error: byLength ? "Give at least one plan length a discount of 1–100%." : "Discount must be 1–100%." };
  const percent = Math.max(...values);
  const tracks = form.getAll("tracks").map(String) as Track[];
  const row = {
    title: s(form, "title"),
    description: s(form, "description"),
    percent_off: percent,
    percent_by_days: perDays,
    tracks: tracks.length ? tracks : null,
    starts_on: s(form, "starts_on"),
    ends_on: s(form, "ends_on"),
  };
  if (!row.title || !row.starts_on || !row.ends_on) return { error: "Title and dates are required." };
  if (row.ends_on < row.starts_on) return { error: "End date is before the start date." };
  const { error } = await supabase.from("offers").insert(row);
  if (!error) {
    notifyAfter(async () => (await allRows(() => adminDb().from("profiles").select("id").eq("role", "member").order("id"))).data.map((p) => p.id as string),
      { title: `${row.title} · ${percent}% off`, body: `${row.description || "A new offer on memberships"} · till ${prettyDay(row.ends_on)}.`, url: "/#plans", tag: "offer" });
  }
  return error ? { error: error.message } : doneDesk(await logged(me, "Added offer", "Offer live", { detail: `${row.title} · ${perDays ? Object.entries(perDays).map(([d, v]) => `${v}% ${d}d`).join(", ") : `${percent}%`} · ${row.starts_on} → ${row.ends_on}` }));
}

export async function setOfferActive(id: string, active: boolean): Promise<Result> {
  const { supabase, profile: me } = await requireAdmin();
  const { error } = await supabase.from("offers").update({ active }).eq("id", id);
  return error ? { error: error.message } : doneDesk(await logged(me, active ? "Resumed offer" : "Paused offer", active ? "Offer resumed" : "Offer paused"));
}

/**
 * Approve or reject a member's change request (name, gender, home branch, phone, email, photo). Approving applies it through the
 * desk's own session, so branch rules hold: single-branch staff can't move someone to the other branch.
 */
export async function decideRequest(id: string, approve: boolean): Promise<Result> {
  const { supabase, profile: me } = await requireStaff();
  if (!UUID.test(id)) return { error: "Reload and try again." };
  const { data: r } = await supabase.from("profile_requests").select("*").eq("id", id).eq("status", "pending").maybeSingle();
  if (!r) return { error: "That request was already handled." };

  if (approve) {
    const change = {
      ...(r.full_name && { full_name: r.full_name }),
      ...(r.gender && { gender: r.gender }),
      ...(r.home_branch_id && { home_branch_id: r.home_branch_id }),
      ...(r.phone && { phone: r.phone }),
    };
    if (Object.keys(change).length) {
      const { data: done, error } = await supabase.from("profiles").update(change).eq("id", r.user_id).select("id");
      if (error || !done?.length) return { error: r.home_branch_id ? "Only the owner can move a member to another branch." : error?.message ?? "Couldn't update that member." };
    }
    if (r.email) {
      // the sign-in address too, so service key (the request itself was only visible to this desk through RLS)
      const admin = adminDb();
      const { data: taken } = await admin.from("profiles").select("id").eq("email", r.email).neq("id", r.user_id).maybeSingle();
      if (taken) return { error: "That email is already on another account." };
      const { error } = await admin.auth.admin.updateUserById(r.user_id, { email: r.email, email_confirm: true });
      if (error) return { error: /already|registered|exists/i.test(error.message) ? "That email is already on another account." : error.message };
      await admin.from("profiles").update({ email: r.email }).eq("id", r.user_id);
    }
    if (r.photo_path) {
      const { data: old, error } = await supabase.rpc("admin_set_photo", { p_user: r.user_id, p_path: r.photo_path });
      if (error) return { error: error.message };
      await removePhoto(old as string | null);
    }
  } else {
    await removePhoto(r.photo_path);
  }
  const { error } = await supabase.from("profile_requests").update({ status: approve ? "approved" : "rejected", decided_at: new Date().toISOString(), decided_by: me.id }).eq("id", id);
  if (error) return { error: error.message };
  revalidatePath(`/admin/members/${r.user_id}`);
  notifyAfter([r.user_id], approve
    ? { title: "Profile change approved", body: "The desk updated your details.", url: "/dashboard", tag: "request" }
    : { title: "Profile change declined", body: "Ask at the desk if something still needs fixing.", url: "/dashboard", tag: "request" });
  return logged(me, approve ? "Approved change request" : "Declined change request", approve ? "Change approved" : "Request declined", { memberId: r.user_id });
}

/** Owner: who coaches a personal-training client (empty = not assigned). */
export async function assignTrainer(subId: string, trainerId: string): Promise<Result> {
  const { supabase, profile: me } = await requireAdmin();
  if (!UUID.test(subId) || (trainerId && !UUID.test(trainerId))) return { error: "Reload and try again." };
  if (trainerId && !(await supabase.from("site_items").select("id").eq("id", trainerId).eq("kind", "trainer").maybeSingle()).data) return { error: "That trainer is gone." };
  const { data: sub, error } = await adminDb().from("subscriptions").update({ trainer_id: trainerId || null }).eq("id", subId).select("user_id").maybeSingle();
  if (error) return { error: error.message };
  await logAction(me, "Assigned PT trainer", { memberId: sub?.user_id ?? null });
  revalidatePath("/admin/personal-training");
  return { ok: "Trainer updated" };
}


/** Owner: a member forgot their password. A random temporary one, shown once — never one worked out from their name and
 *  phone, which anyone who knows both could use first. They're asked to set their own when they sign in. */
export async function resetPassword(userId: string): Promise<Result> {
  const { supabase, profile: me } = await requireAdmin();
  if (!UUID.test(userId)) return { error: "Reload and try again." };
  if (!(await allow([`reset:${me.id}`], 30, 3600))) return { error: SLOW_DOWN };
  const { data: m } = await supabase.from("profiles").select("full_name,role").eq("id", userId).maybeSingle();
  if (!m) return NOT_YOURS;
  if (m.role !== "member") return { error: "Staff passwords are reset on the Team page." };
  const password = tempPassword();
  const { error } = await adminDb().auth.admin.updateUserById(userId, { password, app_metadata: { temp_password: true, temp_kind: "random" } });
  if (error) return { error: error.message };
  await logAction(me, "Reset password", { memberId: userId, memberName: m.full_name });
  return { ok: `Password reset to ${password} — tell them, they'll be asked to change it.` };
}

/** Sidebar branch switch: one branch or (empty) both. Owner and both-branch staff only. */
export async function switchBranch(branchId: string) {
  const { canSwitch } = await requireStaff();
  if (!canSwitch || (branchId && !UUID.test(branchId))) return;
  (await cookies()).set("admin_branch", branchId, { path: "/admin", maxAge: 31536000, httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production" });
  revalidatePath("/admin", "layout");
}
