import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Power } from 'lucide-react';
import { useI18n } from './i18n';

type Reason = 'window' | 'quit';
interface Desktop {
  platform: string;
  ownsBackend: boolean;
  configure: (dark: boolean, show: string, quit: string) => void;
  onClose: (listener: (reason: Reason) => void) => () => void;
  hide: () => void;
  quit: () => Promise<'busy' | 'failed' | undefined>;
}
declare global { interface Window { clinSaberDesktop?: Desktop } }

export const desktop = typeof window !== 'undefined' ? window.clinSaberDesktop : undefined;
const preference = 'clinsaber-close-action';
const closeAction = () => localStorage.getItem(preference) || 'tray';
const drafts = new Set<symbol>();

export function useDesktopDraft(dirty: boolean) {
  useLayoutEffect(() => {
    if (!desktop || !dirty) return;
    const draft = Symbol();
    drafts.add(draft);
    return () => { drafts.delete(draft); };
  }, [dirty]);
}

export function DesktopSetting() {
  const { t } = useI18n();
  if (!desktop) return null;
  const label = t('关闭窗口时', 'When closing the window');
  return (
    <label className="cgpt-row">
      <span className="cgpt-row-info"><strong>{label}</strong></span>
      <select className="cgpt-inline-select" aria-label={label} defaultValue={closeAction()}
        onChange={e => localStorage.setItem(preference, e.target.value)}>
        <option value="tray">{t('最小化到托盘', 'Minimize to tray')}</option>
        <option value="quit">{t('完全退出', 'Quit')}</option>
        <option value="ask">{t('每次询问', 'Ask every time')}</option>
      </select>
    </label>
  );
}

type Prompt = 'ask' | 'confirm' | 'unsaved' | 'busy' | 'stopping' | 'failed';

export function DesktopControls({ theme, clients }: { theme: string; clients: number }) {
  const { t } = useI18n();
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const modal = useRef<HTMLDialogElement>(null);
  const title = t('退出 ClinSaber', 'Quit ClinSaber');
  const showLabel = t('显示 ClinSaber', 'Show ClinSaber');
  const disconnecting = desktop?.ownsBackend && clients > 0;

  useEffect(() => { desktop?.configure(theme === 'dark', showLabel, title); }, [theme, title, showLabel]);

  async function quit() {
    if (!desktop || prompt === 'stopping') return;
    if (drafts.size && prompt !== 'unsaved') { setPrompt('unsaved'); return; }
    setPrompt('stopping');
    const result = await desktop.quit().catch(() => 'failed' as const);
    if (result) setPrompt(result);
  }

  useEffect(() => desktop?.onClose(reason => {
    if (prompt) return;
    const action = reason === 'window' ? closeAction() : 'confirm';
    if (action === 'tray') desktop?.hide();
    else if (action === 'quit' && !disconnecting) void quit();
    else setPrompt(action === 'ask' ? 'ask' : 'confirm');
  }), [prompt, disconnecting]);

  useEffect(() => {
    if (prompt && !modal.current?.open) modal.current?.showModal();
  }, [prompt]);

  if (!desktop) return null;
  const stopping = prompt === 'stopping';
  const ask = prompt === 'ask';
  const issue = prompt === 'unsaved' || prompt === 'busy' || prompt === 'failed';
  return <>
    <button className="icon-button desktop-power" type="button" title={title} aria-label={title} onClick={() => setPrompt('confirm')}>
      <Power size={16} />
    </button>
    {prompt && createPortal(
      <dialog className="modal desktop-exit" ref={modal} aria-labelledby="desktop-exit-title"
        onCancel={e => { e.preventDefault(); if (!stopping) setPrompt(null); }}>
        <div className="modal-title">
          <strong id="desktop-exit-title">{ask ? t('关闭窗口', 'Close window') : title}</strong>
        </div>
        {prompt === 'busy' && <p role="alert">{t('任务仍在进行中，工作站未退出。请等待完成后重试。', 'A task is still running. Try again when it finishes.')}</p>}
        {prompt === 'unsaved' && <p role="alert">{t('仍有更改尚未保存。现在退出将丢失这些更改。', 'Unsaved changes will be lost if you quit now.')}</p>}
        {prompt === 'failed' && <p role="alert">{t('未能退出工作站，请重试。', 'Could not quit the workstation. Try again.')}</p>}
        {stopping && <p role="status">{t('正在退出…', 'Quitting…')}</p>}
        {!issue && !stopping && <>
          <p>{desktop.ownsBackend
            ? t('退出将关闭桌面客户端及其启动的本地服务。', 'Quitting will close the app and stop its local service.')
            : t('桌面客户端将关闭，已独立启动的本地服务会继续运行。', 'The desktop app will close. The independently started service will keep running.')}</p>
          {disconnecting && <p>{t(`将断开 ${clients} 个 MCP 客户端的连接。`, `${clients} MCP client(s) will be disconnected.`)}</p>}
        </>}
        {!stopping && <div className="modal-actions">
          <button className="button" type="button" autoFocus onClick={() => setPrompt(null)}>{t('取消', 'Cancel')}</button>
          {ask && <button type="button" className="button" onClick={() => { setPrompt(null); desktop.hide(); }}>{t('最小化到托盘', 'Minimize to tray')}</button>}
          <button className="button danger-outline" type="button" onClick={() => void quit()}>
            {prompt === 'unsaved' ? t('放弃更改并退出', 'Discard and quit') : issue ? t('重试', 'Retry') : t('退出', 'Quit')}
          </button>
        </div>}
      </dialog>, document.body)}
  </>;
}
