export type NoticeVariant = 'info' | 'success' | 'warning' | 'error';

export interface AppNoticePayload {
  id: string;
  title?: string;
  message: string;
  variant: NoticeVariant;
}

export interface AppConfirmOptions {
  title?: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
}

export interface PendingConfirmRequest extends AppConfirmOptions {
  resolve: (confirmed: boolean) => void;
}

type DialogBridge = {
  notify: (notice: AppNoticePayload) => void;
  confirm: (req: PendingConfirmRequest) => void;
};

let activeBridge: DialogBridge | null = null;

export function registerDialogBridge(bridge: DialogBridge): () => void {
  activeBridge = bridge;
  return () => {
    if (activeBridge === bridge) {
      activeBridge = null;
    }
  };
}

export function showAppNotice(
  message: string,
  variant: NoticeVariant = 'warning',
  title?: string
): void {
  const payload: AppNoticePayload = {
    id: `notice-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    title,
    message,
    variant,
  };

  if (activeBridge) {
    activeBridge.notify(payload);
    return;
  }

  console.warn('[AppNotice]', title ? `${title}: ${message}` : message);
}

export function requestAppConfirm(
  options: string | AppConfirmOptions
): Promise<boolean> {
  const normalized: AppConfirmOptions =
    typeof options === 'string'
      ? { message: options }
      : options;

  if (!activeBridge) {
    return Promise.resolve(false);
  }

  return new Promise<boolean>((resolve) => {
    activeBridge?.confirm({
      ...normalized,
      resolve,
    });
  });
}
