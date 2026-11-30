/** What a lapsed member said when the desk reached out. The first two close the follow-up; the rest keep it open. */
export const OUTCOMES = ["Will renew", "Not interested", "No answer", "Call back later"] as const;
export const CLOSED: readonly string[] = OUTCOMES.slice(0, 2);
/** What a member with a part-paid balance said when the desk followed up. Saved as "Balance follow-up". */
export const BALANCE_OUTCOMES = ["Will pay", "Paid already", "No answer", "Call back later"] as const;
