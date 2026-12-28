import { useEffect, useState } from 'react';
import { Clock, ExternalLink, LoaderCircle, Lock, X } from 'lucide-react';
import { apiRequest } from './api';
import { formatTimeTooltip, formatUpdatedLabel, useI18n } from './i18n';
import FilePreview from './FilePreview';
import MarkdownView from './MarkdownView';
import ResearchBrowser from './ResearchBrowser';
import type { Analysis, Bookmark, CatalogItem, Dataset, Paper, ProjectFile } from './types';

type Preview =
  | { kind: 'table'; data: Dataset }
  | { kind: 'paper'; paper: Paper }
  | ({ kind: 'analysis' } & Pick<Analysis, 'n' | 'rows' | 'chart' | 'stale' | 'runId' | 'output' | 'code' | 'tableName'>)
  | { kind: 'document'; markdown: string; secondary?: string }
  | { kind: 'file'; file: ProjectFile }
  | { kind: 'bookmark'; bookmark: Bookmark };

function PreviewTable({ columns, rows, title }: {
  columns: { name: string; label: string }[];
  rows: Record<string, unknown>[];
  title: string;
}) {
  const { t } = useI18n();
  return (
    <div className="sheet-scroll">
      <table className="project-grid" aria-label={title}>
        <thead><tr>{columns.map(c => <th scope="col" key={c.name}>{c.label}</th>)}</tr></thead>
        <tbody>
          {rows.map((r, i) => <tr key={i}>{columns.map(c => <td key={c.name}>{String(r[c.name] ?? '')}</td>)}</tr>)}
          {!rows.length && <tr><td colSpan={columns.length}>{t('此表暂无记录。', 'This table has no records yet.')}</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

export default function CrossProjectPreview({ item, projectName, currentScope, onClose, onError }: {
  item: CatalogItem;
  projectName: string;
  currentScope: string;
  onClose: () => void;
  onError: (message: string) => void;
}) {
  const { lang, t } = useI18n();
  const [result, setResult] = useState<Preview | null>(null);
  const [error, setError] = useState('');
  const scope = '/workspace/' + encodeURIComponent(item.projectId);
  const id = encodeURIComponent(item.id);
  const title = item.fullTitle || item.name;
  const closeLabel = t('关闭预览', 'Close preview');
  const close = <button type="button" className="icon-button" title={closeLabel} aria-label={closeLabel} onClick={onClose}><X size={16} /></button>;
  const source = <span className="preview-source"><Lock size={12} />{t('只读预览', 'Read-only preview')} · {projectName}</span>;

  useEffect(() => {
    const controller = new AbortController();
    const init = { signal: controller.signal };
    const read = async (): Promise<Preview> => item.kind === 'table'
      ? { kind: 'table', data: await apiRequest<Dataset>(scope + '/data?table=' + id, init) }
      : apiRequest<Preview>(scope + '/preview/' + item.kind + '/' + id, init);
    void read().then(data => {
      if (!controller.signal.aborted) setResult(data);
    }).catch(err => {
      if (!controller.signal.aborted) setError(err.message);
    });
    return () => controller.abort();
  }, [scope, id, item.kind]);

  return (
    <section className="asset-content cross-project-preview" id="workspace-canvas" aria-label={t('跨项目只读预览', 'Cross-project preview')}>
      {result?.kind !== 'file' && (
        <div className="asset-head">
          <div>
            <div className="asset-meta">
              {source}
              {item.updated && <time className="meta-timestamp" dateTime={item.updated} title={formatTimeTooltip(item, lang)}>
                <Clock size={11} />{formatUpdatedLabel(item.updated, lang)}
              </time>}
            </div>
            {result?.kind !== 'document' && <h2>{title}</h2>}
          </div>
          <div className="asset-actions">{close}</div>
        </div>
      )}
      {error ? <div className="asset-empty" role="alert">{error}</div>
        : !result && <div className="asset-empty" role="status"><LoaderCircle className="spin" size={24} /></div>}
      {result?.kind === 'table' && (
        <>
          <PreviewTable columns={result.data.fields} rows={result.data.rows} title={title} />
          <div className="sheet-bottom">{t(`${result.data.rows.length} 行`, `${result.data.rows.length} rows`)} · v{result.data.version}</div>
        </>
      )}
      {result?.kind === 'paper' && (
        <article className="preview-article">
          <p>{[result.paper.authors, result.paper.journal, result.paper.year].filter(Boolean).join(' · ')}</p>
          {result.paper.doi && <p>DOI: {result.paper.doi}</p>}
          {result.paper.pmid && <p>PMID: {result.paper.pmid}</p>}
          {/^https?:\/\//i.test(result.paper.url) && <a href={result.paper.url} target="_blank" rel="noreferrer">{t('打开原文', 'Open article')} <ExternalLink size={13} /></a>}
          {result.paper.abstract && <p>{result.paper.abstract}</p>}
          {result.paper.notes && <p>{result.paper.notes}</p>}
          {result.paper.claims?.map(c => <p key={c.id}>{c.statement}</p>)}
        </article>
      )}
      {result?.kind === 'analysis' && (
        <article className="preview-article">
          <p>{result.tableName && result.tableName + ' · '}N = {result.n} {result.stale && <strong>{t('待更新', 'Stale')}</strong>}</p>
          {result.chart && <img alt={title} src={`/api${scope}/analyses/${id}/figure.svg?v=${encodeURIComponent(result.runId || item.updated || '')}`} />}
          {!!result.rows?.length && <PreviewTable title={title} columns={Object.keys(result.rows[0]).map(name => ({ name, label: name }))} rows={result.rows} />}
          {result.output && <pre>{result.output}</pre>}
          {result.code && <details><summary>{t('分析代码', 'Analysis code')}</summary><pre>{result.code}</pre></details>}
        </article>
      )}
      {result?.kind === 'document' && (
        <article className="preview-article markdown-doc-preview">
          <MarkdownView text={result.markdown} />
          {result.secondary && <details><summary>{t('对照译文', 'Translation')}</summary><MarkdownView text={result.secondary} /></details>}
        </article>
      )}
      {result?.kind === 'file' && (
        <FilePreview file={result.file} url={`/api${scope}/files/${id}`} preview={{ source, close }} onError={onError} />
      )}
      {result?.kind === 'bookmark' && (
        <ResearchBrowser scope={currentScope} initialBookmark={result.bookmark} bookmarks={[]} folderId={null} readOnly onError={onError} />
      )}
    </section>
  );
}
