import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info, ShieldAlert, X } from 'lucide-react';
import {
  AppNoticePayload,
  PendingConfirmRequest,
  registerDialogBridge,
} from '../utils/appDialog';

export default function AppDialogHost() {
  const [notices, setNotices] = useState<AppNoticePayload[]>([]);
  const [confirmQueue, setConfirmQueue] = useState<PendingConfirmRequest[]>([]);

  const activeConfirm = confirmQueue[0] ?? null;

  useEffect(() => {
    const unregister = registerDialogBridge({
      notify: (notice) => {
        setNotices((prev) => [...prev.slice(-3), notice]);
        window.setTimeout(() => {
          setNotices((prev) => prev.filter((item) => item.id !== notice.id));
        }, 5500);
      },
      confirm: (req) => {
        setConfirmQueue((prev) => [...prev, req]);
      },
    });

    return unregister;
  }, []);

  const handleResolveConfirm = (result: boolean) => {
    if (!activeConfirm) return;
    const current = activeConfirm;
    setConfirmQueue((prev) => prev.slice(1));
    current.resolve(result);
  };

  useEffect(() => {
    if (!activeConfirm) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        handleResolveConfirm(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeConfirm]);

  return (
    <>
      {/* In-App Toast / Notice Stack */}
      {notices.length > 0 && (
        <div
          className="fixed top-4 right-4 z-[130] flex flex-col gap-2.5 max-w-sm w-[calc(100vw-2rem)] pointer-events-none print:hidden"
          role="region"
          aria-live="polite"
        >
          {notices.map((notice) => {
            const palette =
              notice.variant === 'error'
                ? 'bg-red-950/95 border-red-500/60 text-red-50'
                : notice.variant === 'success'
                  ? 'bg-emerald-950/95 border-emerald-500/60 text-emerald-50'
                  : notice.variant === 'info'
                    ? 'bg-slate-900/95 border-sky-500/60 text-slate-50'
                    : 'bg-amber-950/95 border-amber-500/60 text-amber-50';

            const iconColor =
              notice.variant === 'error'
                ? 'text-red-400'
                : notice.variant === 'success'
                  ? 'text-emerald-400'
                  : notice.variant === 'info'
                    ? 'text-sky-400'
                    : 'text-amber-400';

            const defaultTitle =
              notice.variant === 'error'
                ? 'Action Blocked'
                : notice.variant === 'success'
                  ? 'Success'
                  : notice.variant === 'info'
                    ? 'Notice'
                    : 'Attention Required';

            return (
              <div
                key={notice.id}
                className={`pointer-events-auto rounded-2xl border shadow-2xl p-3.5 backdrop-blur-md flex items-start gap-3 animate-in fade-in slide-in-from-top-2 duration-200 ${palette}`}
              >
                {notice.variant === 'success' ? (
                  <CheckCircle2 className={`w-5 h-5 shrink-0 mt-0.5 ${iconColor}`} />
                ) : notice.variant === 'info' ? (
                  <Info className={`w-5 h-5 shrink-0 mt-0.5 ${iconColor}`} />
                ) : (
                  <AlertTriangle className={`w-5 h-5 shrink-0 mt-0.5 ${iconColor}`} />
                )}
                <div className="flex-1 min-w-0 text-xs">
                  <p className="font-black uppercase tracking-wider text-[10px] opacity-90">
                    {notice.title || defaultTitle}
                  </p>
                  <p className="mt-0.5 font-medium leading-relaxed break-words">
                    {notice.message}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setNotices((prev) => prev.filter((item) => item.id !== notice.id))
                  }
                  className="p-1 rounded-lg opacity-70 hover:opacity-100 hover:bg-white/10 transition cursor-pointer shrink-0"
                  aria-label="Dismiss notification"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* In-App Confirmation Modal */}
      {activeConfirm && (
        <div
          className="fixed inset-0 z-[120] flex items-center justify-center p-4 bg-slate-950/75 backdrop-blur-xs print:hidden"
          onClick={() => handleResolveConfirm(false)}
          role="dialog"
          aria-modal="true"
        >
          <div
            className="bg-white rounded-3xl max-w-md w-full border border-slate-200 shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-150"
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className={`px-6 py-4 flex items-center justify-between border-b ${
                activeConfirm.destructive !== false
                  ? 'bg-red-50 border-red-100'
                  : 'bg-amber-50 border-amber-100'
              }`}
            >
              <div className="flex items-center gap-3">
                <div
                  className={`p-2 rounded-xl ${
                    activeConfirm.destructive !== false
                      ? 'bg-red-100 text-red-700'
                      : 'bg-amber-100 text-amber-800'
                  }`}
                >
                  <ShieldAlert className="w-5 h-5" />
                </div>
                <h3 className="font-display font-black text-sm uppercase tracking-tight text-slate-900">
                  {activeConfirm.title || 'Confirm Action'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => handleResolveConfirm(false)}
                className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-white/80 rounded-lg transition cursor-pointer"
                aria-label="Close confirmation dialog"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-5">
              <p className="text-xs sm:text-sm text-slate-700 font-medium leading-relaxed">
                {activeConfirm.message}
              </p>

              <div className="flex items-center justify-end gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => handleResolveConfirm(false)}
                  className="px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold rounded-xl text-xs transition cursor-pointer"
                >
                  {activeConfirm.cancelLabel || 'Cancel'}
                </button>
                <button
                  type="button"
                  onClick={() => handleResolveConfirm(true)}
                  className={`px-5 py-2.5 font-black rounded-xl text-xs text-white transition shadow-sm cursor-pointer ${
                    activeConfirm.destructive !== false
                      ? 'bg-red-600 hover:bg-red-700'
                      : 'bg-amber-600 hover:bg-amber-700'
                  }`}
                >
                  {activeConfirm.confirmLabel || 'Confirm Delete'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
