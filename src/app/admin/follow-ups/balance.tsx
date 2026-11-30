import Link from "next/link";
import { balanceText, gymDate, inr, owed, planName, prettyDay } from "@/lib/gym";
import { Avatar } from "../kit";
import { CollectBalance } from "../ui";
import { FollowUpQueue, type FollowItem } from "./queue";
import type { Balance, Note } from "./data";

/** What the desk reads on a balance: overdue / due today / due on a day / no date, and the follow-up item for it. */
export function balanceItem(b: Balance, note: Note | null | undefined, today = gymDate()): FollowItem {
  const days = b.balance_due_on ? Math.round((Date.parse(b.balance_due_on) - Date.parse(today)) / 864e5) : null;
  const badge = days === null ? `${inr(owed(b))} due` : days < 0 ? `Overdue ${-days}d` : days === 0 ? "Due today" : `Due ${prettyDay(b.balance_due_on!)}`;
  return {
    memberId: b.user_id, name: b.profiles?.full_name ?? "Member", phone: b.profiles?.phone ?? null, badge, kind: "balance",
    sub: `${planName(b.plans)} · ${inr(b.paid_paise)} of ${inr(b.amount_paise)} paid · ${inr(owed(b))} due`,
    last: note && `${note.detail} — ${note.actor_name ?? "Desk"}`,
    text: balanceText(b.profiles?.full_name ?? "", b.plans, owed(b), b.balance_due_on),
  };
}

/** Part-paid plans with money owed: who, how much, when it's due, Follow up (WhatsApp / call) and Collect. Rows only — wrap in a Panel. */
export function BalanceRows({ rows, photos, notes, today = gymDate() }: { rows: Balance[]; photos: Map<string, string | null | undefined>; notes: Map<string, Note>; today?: string }) {
  return (
    <ul className="divide-y divide-line">
      {rows.map((b) => {
        const item = balanceItem(b, notes.get(b.user_id), today);
        const late = !!b.balance_due_on && b.balance_due_on < today;
        return (
          <li key={b.id} className="flex flex-wrap items-center gap-2 px-3 py-3 sm:px-5">
            <Link href={`/admin/members/${b.user_id}`} className="flex min-w-0 flex-1 basis-60 items-center gap-3">
              <Avatar src={photos.get(b.profiles?.photo_path ?? "")} name={item.name || "?"} size="size-10" />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-bold">{item.name || "—"}</span>
                <span className="block truncate text-sm text-ash">{item.sub}</span>
                {item.last && <span className="block truncate text-xs text-ash">Last: {item.last}</span>}
              </span>
            </Link>
            <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-bold tracking-wider uppercase ${late ? "border-red bg-redwash text-chalk" : "border-red text-redtext"}`}>{item.badge}</span>
            <FollowUpQueue items={[item]} label="Follow up" className="btn-ghost min-h-9 shrink-0 px-3 text-xs" />
            <CollectBalance id={b.id} due={owed(b)} />
          </li>
        );
      })}
    </ul>
  );
}
