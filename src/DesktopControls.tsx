import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { FileText, FolderOpen, FolderSync, Power, RefreshCw } from 'lucide-react';
import type { Catalog, CatalogItem } from './types';
import { useI18n } from './i18n';

type Reason = 'window' | 'quit';
type NativeFile = { title: string; markdown: string; id: string; projectId: string };
type Command = 'updates' | 'download' | 'folder' | 'log' | 'switch';
interface Desktop {
  platform: string;
  ownsBackend: boolean;
  configure: (dark: boolean, show: string, quit: string) => void;
  onClose: (listener: (reason: Reason) => void) => () => void;
  hide: () => void;
  fixedDirectory: boolean;
  service: (command: Command) => Promise<string | undefined>;
  onManuscript: (listener: (file: NativeFile) => void) => () => void;
  quit: (cancel: boolean) => Promise<'busy' | 'failed' | undefined>;
}
declare global { interface Window { clinSaberDesktop?: Desktop } }

export const desktop = typeof window !== 'undefined' ? window.clinSaberDesktop : undefined;
const preference = 'clinsaber-close-action';
const closeAction = () => localStorage.getItem(preference) || 'tray';
const drafts = new Set<symbol>();

export function NativeFiles({ catalog, open }: { catalog: Catalog; open: (id: string, file: CatalogItem) => void }) {
  const { t } = useI18n();
  const [file, setFile] = useState<NativeFile>();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => desktop?.onManuscript(setFile), []);
  const item = catalog.areas.document.find(group => group.id === file?.projectId)?.items.find(i => i.kind === 'document' && i.assetId === file?.id);
  useEffect(() => {
    if (file && !ref.current?.open) ref.current?.showModal();
  }, [file]);
  if (!file) return null;
  return createPortal(<dialog ref={ref} className="modal desktop-exit native-file-preview" onClose={() => setFile(undefined)}>
    <strong>{file.title} · {t('只读预览', 'Read-only preview')}</strong>
    <pre>{file.markdown}</pre>
    <div className="modal-actions">
      <button className="button" onClick={() => ref.current?.close()}>{t('关闭', 'Close')}</button>
      {item && <button className="button primary" onClick={() => {
        if (drafts.size && !confirm(t('仍有未保存的修改，继续打开？', 'Unsaved changes remain. Continue?'))) return;
        ref.current?.close();
        open(item.projectId, item);
      }}>{t('打开项目中的文稿', 'Open project manuscript')}</button>}
    </div>
  </dialog>, document.body);
}

export function DesktopServices() {
  const { t } = useI18n();
  const [status, setStatus] = useState('');
  const [release, setRelease] = useState('');
  const [auto, setAuto] = useState(() => localStorage.getItem('clinsaber-auto-check') === '1');
  if (!desktop) return null;
  async function run(command: Command) {
    setStatus(command === 'updates' ? t('正在检查…', 'Checking…') : '');
    try {
      const result = await desktop!.service(command);
      if (result === 'invalid') setStatus(t('请选择含 ClinSaber 数据库的目录。', 'Choose a folder containing a ClinSaber database.'));
      if (result === 'selected') setStatus(t('已选择，完全退出后重新启动生效。', 'Selection saved. Quit and relaunch to switch.'));
      if (command === 'updates') {
        setRelease(result === 'current' ? '' : result || '');
        setStatus(result === 'current' ? t('已是最新版本', 'Up to date') : '');
      }
    } catch { setStatus(t('操作未完成，请重试。', 'Could not complete the request. Try again.')); }
  }
  return <>
    {desktop.ownsBackend && <div className="cgpt-row desktop-services">
      <div className="cgpt-row-info"><strong>{t('本机工作站', 'Local workstation')}</strong></div>
      <div className="desktop-service-actions">
        <button className="button compact" onClick={() => void run('log')}><FileText size={14}/>{t('查看日志', 'Logs')}</button>
        <button className="button compact" onClick={() => void run('folder')}><FolderOpen size={14}/>{t('资料目录', 'Data folder')}</button>
        {!desktop.fixedDirectory && <button className="button compact" onClick={() => void run('switch')}><FolderSync size={14}/>{t('切换资料目录', 'Switch folder')}</button>}
      </div>
    </div>}
    <div className="cgpt-row desktop-services">
      <div className="cgpt-row-info">
        <label><input type="checkbox" checked={auto} onChange={e => {
          setAuto(e.target.checked);
          localStorage.setItem('clinsaber-auto-check', e.target.checked ? '1' : '0');
        }}/> {t('启动时检查更新', 'Check for updates on startup')}</label>
      </div>
      <button className="button compact" onClick={() => void run(release ? 'download' : 'updates')}><RefreshCw size={14}/>
        {release ? t('下载', 'Download') + ' v' + release : t('检查更新', 'Check for updates')}</button>
    </div>
    {status && <small role="status">{status}</small>}
  </>;
}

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
  useEffect(() => {
    if (!desktop || localStorage.getItem('clinsaber-auto-check') !== '1') return;
    void desktop.service('updates').then(version => {
      if (version && version !== 'current' && confirm(t(`ClinSaber v${version} 已发布。查看下载页面？`, `ClinSaber v${version} is available. Open downloads?`))) {
        void desktop.service('download');
      }
    }).catch(() => { /* Startup must also work offline. */ });
  }, []);
  const disconnecting = desktop?.ownsBackend && clients > 0;

  useEffect(() => { desktop?.configure(theme === 'dark', showLabel, title); }, [theme, title, showLabel]);

  async function quit(cancel = false) {
    if (!desktop || prompt === 'stopping') return;
    if (drafts.size && prompt !== 'unsaved') { setPrompt('unsaved'); return; }
    setPrompt('stopping');
    const result = await desktop.quit(cancel).catch(() => 'failed' as const);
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
          {prompt === 'busy' && <button type="button" className="button danger-outline" onClick={() => {
            if (confirm(t('停止正在运行的智能体、R 分析和模型下载？正在写入的数据将等待完成。', 'Stop the agent, R analyses and model downloads? Pending writes must finish.'))) void quit(true);
          }}>{t('停止任务并退出', 'Stop tasks and quit')}</button>}
          <button className="button danger-outline" type="button" onClick={() => void quit()}>
            {prompt === 'unsaved' ? t('放弃更改并退出', 'Discard and quit') : issue ? t('重试', 'Retry') : t('退出', 'Quit')}
          </button>
        </div>}
      </dialog>, document.body)}
  </>;
}
