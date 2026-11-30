"use client";

import { useEffect, useRef } from "react";

let undo: { mark: string; timer: ReturnType<typeof setTimeout> } | null = null;

/** The pop-up itself, opened by `open`. Escape, ✕ and tapping outside all call onClose. */
export function Sheet({ title, open, onClose, children }: { title: string; open: boolean; onClose: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (open && !ref.current?.open) ref.current?.showModal();
    if (!open) ref.current?.close();
  }, [open]);
  // phone back closes the sheet instead of leaving the page: open = one history entry, popped by back or by closing
  useEffect(() => {
    if (!open) return;
    // a Strict Mode remount (dev) runs this effect, its cleanup and this effect again in one go: the cleanup's history.back() is
    // deferred a tick so the remount can keep the entry already pushed — an immediate back() fired popstate and shut the sheet
    let mark: string;
    if (undo) {
      clearTimeout(undo.timer);
      mark = undo.mark;
      undo = null;
    } else {
      mark = `sheet-${Date.now()}`;
      window.history.pushState({ ...window.history.state, sheet: mark }, "");
    }
    let popped = false;
    const onPop = () => {
      popped = true;
      ref.current?.close();
    };
    window.addEventListener("popstate", onPop);
    return () => {
      window.removeEventListener("popstate", onPop);
      if (popped) return;
      // closed with ✕ / outside tap: drop our entry
      undo = { mark, timer: setTimeout(() => { undo = null; if (window.history.state?.sheet === mark) window.history.back(); }, 0) };
    };
  }, [open]);
  return (
    <>
      {/* the dialog sits in the DOM beside the button that opens it, so a button row's child styles (PageHeader's phone
          `[&>*]:whitespace-nowrap text-xs px-3`) landed on it too: no text wrapped and it ran off the screen. The ! resets win */}
      <dialog
        ref={ref}
        aria-label={title}
        onClose={onClose}
        onClick={(e) => e.target === e.currentTarget && ref.current?.close()} // tap outside to close
        className="w-full max-w-2xl overflow-hidden rounded-2xl border border-line bg-carbon p-0! text-base! whitespace-normal! text-chalk backdrop:bg-black/75 backdrop:backdrop-blur-sm max-sm:mt-auto max-sm:mb-0 max-sm:max-w-none max-sm:rounded-b-none sm:m-auto"
      >
        <div className="flex max-h-[90dvh] flex-col">
          <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-3.5">
            <h2 className="font-display text-2xl uppercase">{title}</h2>
            <button type="button" onClick={() => ref.current?.close()} aria-label="Close" className="flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-full border border-line hover:border-red">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
            </button>
          </div>
          <div className="overflow-x-hidden overflow-y-auto overscroll-contain p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))]">{children}</div>
        </div>
      </dialog>
    </>
  );
}
