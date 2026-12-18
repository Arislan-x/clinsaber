import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { AlertTriangle, LoaderCircle, RotateCw, X } from 'lucide-react';
import { staleDeliveryItems, type StaleDeliveryItem } from './api';
import { useI18n } from './i18n';

/** Extra request fields that a caller adds when the user chose to deliver despite stale items. */
export type StaleOverride = { allowStale: true; staleReason: string };
/** One delivery attempt (export / mail send). Must throw on failure so the hook can inspect the error. */
export type StaleRun = (override?: StaleOverride) => Promise<void>;

const kindLabels: Record<string, [string, string]> = {
  analysis: ['统计结果', 'Analysis'],
  table: ['数据表', 'Table'],
  document: ['文稿', 'Manuscript'],
  file: ['项目文件', 'File'],
  literature: ['文献', 'Reference'],
  paper: ['文献', 'Reference'],
  source: ['原始数据库', 'Raw database']
};

export function StaleDeliveryDialog({
  items,
  action = 'export',
  busy,
  notice,
  onCancel,
  onRetry,
  onForce
}: {
  items: StaleDeliveryItem[];
  action?: 'export' | 'send';
  busy: boolean;
  notice?: string;
  onCancel: () => void;
  onRetry: () => void | Promise<void>;
  onForce: (reason: string) => void | Promise<void>;
}) {
  const { t } = useI18n();
  const [forcing, setForcing] = useState(false);
  const [reason, setReason] = useState('');
  const trimmed = reason.trim();
  const sending = action === 'send';
  const anywayLabel = sending ? t('仍然发送', 'Send anyway') : t('仍然导出', 'Export anyway');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) onCancel(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onCancel]);

  const heading = sending
    ? t('部分附件内容已过期，发送前请确认', 'Some attachments are out of date. Confirm before sending')
    : t('部分内容已过期，导出前请确认', 'Some content is out of date. Confirm before exporting');

  return (
    <div className="modal-backdrop stale-delivery-backdrop" onClick={e => { e.stopPropagation(); if (!busy) onCancel(); }}>
      <section
        className="modal stale-delivery-modal"
        role="alertdialog"
        aria-modal="true"
        aria-label={heading}
        onClick={e => e.stopPropagation()}
      >
        <div className="modal-title">
          <h2><AlertTriangle size={18} />{heading}</h2>
          <button type="button" className="icon-button" onClick={onCancel} disabled={busy} aria-label={t('关闭', 'Close')}><X size={18} /></button>
        </div>

        <p className="stale-delivery-lead">
          {t(
            '下列内容晚于最新的数据或统计结果，直接交付可能让接收方看到过期数值。',
            'The items below are older than the latest data or analyses. Delivering them as-is may show recipients outdated numbers.'
          )}
        </p>

        {items.length > 0 ? (
          <ul className="stale-delivery-list">
            {items.map((item, index) => {
              const label = item.kind ? kindLabels[item.kind] : undefined;
              return (
                <li key={`${item.kind || 'item'}:${item.id || index}`} className="stale-delivery-item">
                  <div className="stale-delivery-head">
                    {item.kind && <span className="stale-delivery-kind">{label ? t(label[0], label[1]) : item.kind}</span>}
                    <strong className="stale-delivery-name">{item.name || item.id || t('未命名条目', 'Unnamed item')}</strong>
                  </div>
                  {item.reason && <p className="stale-delivery-reason">{item.reason}</p>}
                  {item.fix && (
                    <p className="stale-delivery-fix"><b>{t('建议操作：', 'Suggested fix: ')}</b>{item.fix}</p>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="quiet-hint">{t('服务器未列出具体条目。', 'The server did not list the specific items.')}</p>
        )}

        <p className="stale-delivery-hint">
          {t(
            '建议先按「建议操作」更新上述内容（不会自动重算），再点「更新后重试」。',
            'Update the items above first using the suggested fixes (nothing reruns automatically), then choose Retry after updating.'
          )}
        </p>

        {notice && <div className="stale-delivery-error" role="alert">{notice}</div>}

        {forcing && (
          <div className="stale-delivery-force">
            <label>
              {t(`${anywayLabel}的原因（必填）`, `Reason for choosing "${anywayLabel}" (required)`)}
              <textarea
                className="wide-input"
                rows={2}
                maxLength={300}
                autoFocus
                value={reason}
                disabled={busy}
                placeholder={t('例如：接收方只需要上一版数值，已与导师确认。', 'e.g. The recipient only needs the previous numbers; confirmed with the PI.')}
                onChange={e => setReason(e.target.value)}
              />
            </label>
            <small>{t('原因会随本次请求一并提交。', 'The reason is submitted together with this request.')}</small>
          </div>
        )}

        <div className="modal-actions">
          {forcing ? (
            <>
              <button type="button" className="button" disabled={busy} onClick={() => setForcing(false)}>{t('返回', 'Back')}</button>
              <button type="button" className="button danger" disabled={busy || !trimmed} onClick={() => void onForce(trimmed)}>
                {busy && <LoaderCircle size={14} className="spin" />}{t(`确认${anywayLabel}`, `Confirm: ${anywayLabel}`)}
              </button>
            </>
          ) : (
            <>
              <button type="button" className="button" disabled={busy} onClick={onCancel}>{t('取消', 'Cancel')}</button>
              <button type="button" className="button danger-outline" disabled={busy} onClick={() => setForcing(true)}>{anywayLabel}…</button>
              <button type="button" className="button primary" disabled={busy} onClick={() => void onRetry()}>
                {busy ? <LoaderCircle size={14} className="spin" /> : <RotateCw size={14} />}{t('更新后重试', 'Retry after updating')}
              </button>
            </>
          )}
        </div>
      </section>
    </div>
  );
}

/**
 * Wraps a delivery action (export / mail send). If the server answers 409 STALE_DELIVERY the shared dialog opens;
 * "Retry after updating" repeats the identical request, "Export anyway" repeats it with { allowStale: true, staleReason }.
 * Any other failure is forwarded to onError.
 *
 *   const stale = useStaleDelivery(onError);
 *   void stale.guard(override => doExport(override));   // doExport(override?) must throw on failure
 *   return <>{...}{stale.dialog}</>;
 */
export function useStaleDelivery(onError: (message: string) => void, action: 'export' | 'send' = 'export') {
  const [state, setState] = useState<{ items: StaleDeliveryItem[]; run: StaleRun; notice: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const attempt = useCallback(async (run: StaleRun, override?: StaleOverride): Promise<boolean> => {
    try {
      await run(override);
      setState(null);
      return true;
    } catch (e) {
      const items = staleDeliveryItems(e);
      if (items) {
        setState({ items, run, notice: override ? (e as Error).message : '' });
        return false;
      }
      setState(null);
      onError((e as Error).message);
      return false;
    }
  }, [onError]);

  const guard = useCallback((run: StaleRun) => attempt(run), [attempt]);

  const close = useCallback(() => setState(null), []);

  const dialog: ReactNode = state ? (
    <StaleDeliveryDialog
      items={state.items}
      action={action}
      busy={busy}
      notice={state.notice}
      onCancel={close}
      onRetry={async () => {
        setBusy(true);
        try { await attempt(state.run); } finally { setBusy(false); }
      }}
      onForce={async reason => {
        setBusy(true);
        try { await attempt(state.run, { allowStale: true, staleReason: reason }); } finally { setBusy(false); }
      }}
    />
  ) : null;

  return { guard, dialog };
}
