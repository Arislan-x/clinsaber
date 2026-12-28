import { useMemo, useState } from 'react';
import { Play, LoaderCircle } from 'lucide-react';
import { useI18n } from './i18n';
import { useCodeWordWrap, WordWrapToggleButton } from './CodeStudioBody';

export default function RCodeEditor({
  code,
  autoSync = false,
  onRun
}: {
  code: string;
  autoSync?: boolean;
  onRun: (code: string, keepSync: boolean) => Promise<void>;
}) {
  const { t } = useI18n();
  const [value, setValue] = useState(code);
  const [keepSync, setKeepSync] = useState(autoSync);
  const [running, setRunning] = useState(false);
  const [wrap, toggleWrap] = useCodeWordWrap('clinsaber-r-word-wrap', false);
  const initialRows = useMemo(
    () => Math.min(34, Math.max(18, code.split(/\r?\n/).length + 2)),
    [code]
  );

  return (
    <div className="r-editor">
      <div className="r-editor-heading">
        <span>{t('可编辑 R 分析脚本', 'Editable R Script')}</span>
        <div className="r-editor-actions">
          <WordWrapToggleButton wrap={wrap} onToggle={toggleWrap} light />
          <label className="sync-toggle" title={t('开启后，当来源项目表记录或纳入筛选条件改变时自动重新执行此 R 脚本', 'Automatically re-execute this R script when source cohort rows or filter rules change')}>
            <input type="checkbox" checked={keepSync} onChange={e => setKeepSync(e.target.checked)} />
            <span>{t('随来源表变更自动重算', 'Auto-recompute on cohort change')}</span>
          </label>
          <button
            className="button primary compact"
            disabled={running || !value.trim()}
            onClick={() => {
              setRunning(true);
              void onRun(value, keepSync).finally(() => setRunning(false));
            }}
          >
            {running ? <LoaderCircle size={13} className="spin" /> : <Play size={13} />}{t('运行此脚本', 'Run Script')}
          </button>
        </div>
      </div>
      <textarea
        aria-label={t('可编辑 R 脚本', 'Editable R script')}
        spellCheck={false}
        wrap={wrap ? 'soft' : 'off'}
        style={{ whiteSpace: wrap ? 'pre-wrap' : 'pre', overflowX: wrap ? 'hidden' : 'auto' }}
        rows={initialRows}
        value={value}
        onChange={e => setValue(e.target.value)}
        onKeyDown={e => {
          if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'z') {
            e.preventDefault();
            toggleWrap();
          }
        }}
      />
      <small>{t('脚本在本机内置 R 4.6.2 中执行；变量 d 为当前队列快照（cohort.csv），输出 summary.csv / pvalue.txt / figure.svg 即可联动工作区与研究文稿。', 'Executed locally in built-in R 4.6.2; variable d holds the active cohort snapshot (cohort.csv). Write summary.csv / pvalue.txt / figure.svg to sync with Workspace & Manuscript.')}</small>
    </div>
  );
}
