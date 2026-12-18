import { useEffect, useState } from 'react';
import {
  Check, Code2, Eye, GitBranch, GitCommitHorizontal, LoaderCircle,
  Plus, RotateCcw, Split, Tag, X
} from 'lucide-react';
import { api } from './api';
import type { GitAssetKind, GitCommitDetail, GitHistoryState } from './types';
import MarkdownView from './MarkdownView';
import { useI18n, type UILang } from './i18n';

function formatGitTime(iso: string, lang: UILang) {
  try {
    return new Intl.DateTimeFormat(lang === 'en' ? 'en-US' : 'zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export default function GitVersionModal({
  scope,
  assetKind,
  assetId,
  assetTitle,
  readOnly = false,
  onClose,
  onApplied,
  onError
}: {
  scope: string;
  assetKind: GitAssetKind;
  assetId: string;
  assetTitle: string;
  readOnly?: boolean;
  onClose: () => void;
  onApplied: () => Promise<void> | void;
  onError: (s: string) => void;
}) {
  const { lang, t } = useI18n();
  const [history, setHistory] = useState<GitHistoryState | null>(null);
  const [selectedSha, setSelectedSha] = useState<string>('');
  const [compareTo, setCompareTo] = useState<'parent' | 'head'>('parent');
  const [viewTab, setViewTab] = useState<'visual' | 'unified' | 'snapshot'>('visual');
  const [detail, setDetail] = useState<GitCommitDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  const [commitMsg, setCommitMsg] = useState('');
  const [commitTag, setCommitTag] = useState('');
  const [branchFormOpen, setBranchFormOpen] = useState(false);
  const [newBranchName, setNewBranchName] = useState('');
  const [branchFromSha, setBranchFromSha] = useState<string | null>(null);
  const [tagInputOpen, setTagInputOpen] = useState(false);
  const [newTagName, setNewTagName] = useState('');
  const [busy, setBusy] = useState(false);

  const qs = `?kind=${encodeURIComponent(assetKind)}&id=${encodeURIComponent(assetId)}`;

  async function loadHistory(preferSha?: string) {
    const h = await api<GitHistoryState>(`${scope}/vcs${qs}`);
    setHistory(h);
    const nextSha = preferSha && h.commits.some(c => c.sha === preferSha)
      ? preferSha
      : selectedSha && h.commits.some(c => c.sha === selectedSha)
        ? selectedSha
        : h.headSha || h.commits[0]?.sha || '';
    setSelectedSha(nextSha);
  }

  useEffect(() => {
    void loadHistory().catch(e => onError((e as Error).message));
  }, [scope, assetKind, assetId]);

  useEffect(() => {
    if (!selectedSha) return;
    let live = true;
    setLoadingDetail(true);
    api<GitCommitDetail>(`${scope}/vcs/diff${qs}&sha=${encodeURIComponent(selectedSha)}&compareTo=${compareTo}`)
      .then(d => { if (live) setDetail(d); })
      .catch(e => { if (live) onError((e as Error).message); })
      .finally(() => { if (live) setLoadingDetail(false); });
    return () => { live = false; };
  }, [scope, qs, selectedSha, compareTo, history?.headSha]);

  async function handleManualCommit(e: React.FormEvent) {
    e.preventDefault();
    if (!commitMsg.trim() || busy) return;
    setBusy(true);
    try {
      const next = await api<GitHistoryState>(`${scope}/vcs/commit`, 'POST', {
        kind: assetKind,
        id: assetId,
        message: commitMsg.trim(),
        tag: commitTag.trim() || undefined
      });
      setHistory(next);
      setSelectedSha(next.headSha);
      setCommitMsg('');
      setCommitTag('');
      await onApplied();
    } catch (err) { onError((err as Error).message); }
    finally { setBusy(false); }
  }

  async function handleSwitchBranch(branchName: string) {
    if (!branchName || branchName === history?.activeBranch || busy) return;
    setBusy(true);
    try {
      const next = await api<GitHistoryState>(`${scope}/vcs/checkout`, 'POST', {
        kind: assetKind,
        id: assetId,
        branch: branchName
      });
      setHistory(next);
      setSelectedSha(next.headSha);
      setCompareTo('parent');
      await onApplied();
    } catch (err) { onError((err as Error).message); }
    finally { setBusy(false); }
  }

  async function handleCreateBranch(e: React.FormEvent) {
    e.preventDefault();
    if (!newBranchName.trim() || busy) return;
    setBusy(true);
    try {
      const next = await api<GitHistoryState>(`${scope}/vcs/branch`, 'POST', {
        kind: assetKind,
        id: assetId,
        name: newBranchName.trim(),
        fromSha: branchFromSha || undefined,
        checkout: !readOnly
      });
      setHistory(next);
      setSelectedSha(next.headSha);
      setNewBranchName('');
      setBranchFromSha(null);
      setBranchFormOpen(false);
      await onApplied();
    } catch (err) { onError((err as Error).message); }
    finally { setBusy(false); }
  }

  async function handleAddTag(e: React.FormEvent) {
    e.preventDefault();
    if (!newTagName.trim() || !selectedSha || busy) return;
    setBusy(true);
    try {
      const next = await api<GitHistoryState>(`${scope}/vcs/tag`, 'POST', {
        kind: assetKind,
        id: assetId,
        name: newTagName.trim(),
        sha: selectedSha
      });
      setHistory(next);
      setNewTagName('');
      setTagInputOpen(false);
    } catch (err) { onError((err as Error).message); }
    finally { setBusy(false); }
  }

  async function handleRestore(sha: string, shortSha: string) {
    if (busy || readOnly) return;
    setBusy(true);
    try {
      const next = await api<GitHistoryState>(`${scope}/vcs/restore`, 'POST', {
        kind: assetKind,
        id: assetId,
        sha,
        reason: t(`界面操作回滚至 #${shortSha}`, `Rolled back to #${shortSha} from the UI`)
      });
      setHistory(next);
      setSelectedSha(next.headSha);
      setCompareTo('parent');
      await onApplied();
    } catch (err) { onError((err as Error).message); }
    finally { setBusy(false); }
  }

  const selectedCommit = history?.commits.find(c => c.sha === selectedSha);
  const kindLabel = assetKind === 'document' ? t('研究文稿', 'Manuscript') : assetKind === 'source' ? t('原始数据库', 'Raw database') : t('项目数据表', 'Project table');
  const compareLabel = compareTo === 'head'
    ? t(`该版本 (#${selectedCommit?.shortSha || ''}) → 当前最新`, `This version (#${selectedCommit?.shortSha || ''}) → latest HEAD`)
    : t('与上一提交对比 (Parent → Commit)', 'Compared with parent commit (Parent → Commit)');

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <section className="modal git-modal" role="dialog" aria-modal="true" aria-label={t('Git 版本管理', 'Git version control')} onClick={e => e.stopPropagation()}>
        <div className="modal-title git-modal-head">
          <div>
            <div className="eyebrow">{t(`${kindLabel}内置 Git 版本控制 · 分支 / 快照 / 行列级 Diff / 安全回滚`, `${kindLabel} built-in Git · branches / snapshots / row & column diff / safe rollback`)}</div>
            <h2>
              <span>{assetTitle}</span>
              {history && (
                <span className="git-head-chip">
                  <GitBranch size={13} />
                  {history.activeBranch} · #{history.headShortSha}
                </span>
              )}
            </h2>
          </div>
          <button className="icon-button" onClick={onClose} aria-label={t('关闭版本管理', 'Close version control')}><X size={18} /></button>
        </div>

        <div className="git-top-controls">
          <div className="git-branch-bar">
            <label className="git-inline-label">
              <GitBranch size={14} />
              <span>{t('当前分支', 'Current branch')}</span>
              <select
                aria-label={t('切换 Git 分支', 'Switch Git branch')}
                disabled={busy || readOnly || !history}
                value={history?.activeBranch || 'main'}
                onChange={e => void handleSwitchBranch(e.target.value)}
              >
                {(history?.branches || []).map(b => (
                  <option key={b.name} value={b.name}>{b.name} (#{b.shortSha}){b.active ? t(' · 当前', ' · current') : ''}</option>
                ))}
              </select>
            </label>
            {!readOnly && (
              <button
                type="button"
                className="button compact"
                disabled={busy}
                onClick={() => { setBranchFromSha(null); setBranchFormOpen(!branchFormOpen); }}
              >
                <Plus size={13} />{t('新建分支', 'New branch')}
              </button>
            )}
          </div>

          <form className="git-commit-form" onSubmit={handleManualCommit}>
            <input
              aria-label={t('Git 提交说明', 'Git commit message')}
              placeholder={t('填写里程碑版本说明（如：完成31例入组初筛）…', 'Describe this milestone (e.g. finished screening of 31 enrolled cases)…')}
              value={commitMsg}
              onChange={e => setCommitMsg(e.target.value)}
            />
            <input
              className="git-tag-field"
              aria-label={t('里程碑标签（可选）', 'Milestone tag (optional)')}
              placeholder={t('标签 (如 v1.0)', 'Tag (e.g. v1.0)')}
              value={commitTag}
              onChange={e => setCommitTag(e.target.value)}
            />
            <button className="button primary compact" disabled={busy || !commitMsg.trim()}>
              {busy ? <LoaderCircle size={13} className="spin" /> : <GitCommitHorizontal size={14} />}
              {t('提交版本', 'Commit')}
            </button>
          </form>
        </div>

        {branchFormOpen && (
          <form className="git-subform" onSubmit={handleCreateBranch}>
            <GitBranch size={14} />
            <span>
              {branchFromSha
                ? t(`基于提交 #${branchFromSha.slice(0, 7)} 创建分支：`, `Create a branch from commit #${branchFromSha.slice(0, 7)}:`)
                : t(`基于当前 ${history?.activeBranch || 'main'} 创建分支：`, `Create a branch from current ${history?.activeBranch || 'main'}:`)}
            </span>
            <input
              autoFocus
              placeholder={t('新分支名称（如：严格入排方案 或 一审修改版）', 'New branch name (e.g. strict-criteria or revision-1)')}
              value={newBranchName}
              onChange={e => setNewBranchName(e.target.value)}
              required
            />
            <button className="button primary compact" disabled={busy || !newBranchName.trim()}><Check size={13} />{t('创建并切换', 'Create & switch')}</button>
            <button type="button" className="button compact" onClick={() => setBranchFormOpen(false)}>{t('取消', 'Cancel')}</button>
          </form>
        )}

        {!history ? (
          <div className="asset-empty"><LoaderCircle size={24} className="spin" /></div>
        ) : (
          <div className="git-modal-grid">
            <aside className="git-log-list" aria-label={t('Git 提交历史', 'Git commit history')}>
              <div className="git-log-header">
                <b>{t('提交图谱', 'Commit graph')} (git log · {history.commitCount})</b>
              </div>
              {history.commits.map(c => {
                const active = c.sha === selectedSha;
                const s = c.stats || {};
                const statBadges: string[] = [];
                if (s.addedFields) statBadges.push(t(`+${s.addedFields}列`, `+${s.addedFields} col`));
                if (s.removedFields) statBadges.push(t(`-${s.removedFields}列`, `-${s.removedFields} col`));
                if (s.addedRows) statBadges.push(t(`+${s.addedRows}行`, `+${s.addedRows} row`));
                if (s.modifiedRows) statBadges.push(t(`~${s.modifiedRows}行`, `~${s.modifiedRows} row`));
                if (s.removedRows) statBadges.push(t(`-${s.removedRows}行`, `-${s.removedRows} row`));
                if (s.lineAdditions) statBadges.push(`+${s.lineAdditions}`);
                if (s.lineDeletions) statBadges.push(`-${s.lineDeletions}`);

                return (
                  <button
                    key={c.sha}
                    type="button"
                    className={'git-commit-item ' + (active ? 'selected ' : '') + (c.onActiveBranch === false ? 'other-branch' : '')}
                    onClick={() => setSelectedSha(c.sha)}
                  >
                    <div className="git-commit-top">
                      <code className="git-sha">#{c.shortSha}</code>
                      {c.isHead && <span className="git-ref-badge head">HEAD</span>}
                      {c.branches.map(b => <span className="git-ref-badge branch" key={b}>{b}</span>)}
                      {c.tags.map(tag => <span className="git-ref-badge tag" key={tag}>🏷 {tag}</span>)}
                      <small className="git-time">{formatGitTime(c.created, lang)}</small>
                    </div>
                    <div className="git-commit-msg">{c.message}</div>
                    <div className="git-commit-meta">
                      <span className={'history-actor ' + (c.actor.startsWith('ai') ? 'ai' : '')}>
                        {c.actor.startsWith('ai') ? 'AI' : c.actor === 'system' ? t('系', 'Sys') : t('医', 'MD')}
                      </span>
                      <span>{c.authorName}</span>
                      {statBadges.length > 0 && <small className="git-stat-pills">{statBadges.join(' ')}</small>}
                    </div>
                  </button>
                );
              })}
            </aside>

            <div className="git-detail-pane">
              {selectedCommit && (
                <div className="git-detail-toolbar">
                  <div className="browser-mode-switch">
                    <button type="button" className={viewTab === 'visual' ? 'active' : ''} onClick={() => setViewTab('visual')}>
                      <Split size={12} /> {t('可视化变更对比', 'Visual diff')}
                    </button>
                    <button type="button" className={viewTab === 'unified' ? 'active' : ''} onClick={() => setViewTab('unified')}>
                      <Code2 size={12} /> Git Unified Diff
                    </button>
                    <button type="button" className={viewTab === 'snapshot' ? 'active' : ''} onClick={() => setViewTab('snapshot')}>
                      <Eye size={12} /> {t('当时快照预览', 'Snapshot preview')}
                    </button>
                  </div>

                  <div className="git-detail-actions">
                    <select
                      aria-label={t('对比基准', 'Compare against')}
                      value={compareTo}
                      onChange={e => setCompareTo(e.target.value as 'parent' | 'head')}
                    >
                      <option value="parent">{t('对比上一提交 (Parent → 此提交)', 'Compare with parent (Parent → this commit)')}</option>
                      <option value="head">{t('对比当前最新 (此提交 → HEAD)', 'Compare with latest (this commit → HEAD)')}</option>
                    </select>
                    <button
                      type="button"
                      className="button compact"
                      onClick={() => setTagInputOpen(!tagInputOpen)}
                      title={t('为此提交打里程碑标签', 'Tag this commit as a milestone')}
                    >
                      <Tag size={12} />{t('打标签', 'Add tag')}
                    </button>
                    {!readOnly && (
                      <button
                        type="button"
                        className="button compact"
                        onClick={() => { setBranchFromSha(selectedCommit.sha); setBranchFormOpen(true); }}
                        title={t('以此提交为起点创建新分支', 'Create a new branch from this commit')}
                      >
                        <GitBranch size={12} />{t('建分支', 'Branch')}
                      </button>
                    )}
                    <button
                      type="button"
                      className="button compact primary"
                      disabled={busy || readOnly || selectedCommit.sha === history.headSha}
                      title={readOnly ? t('公共只读库不可回滚', 'Read-only shared library cannot be rolled back') : selectedCommit.sha === history.headSha ? t('当前已是最新 HEAD', 'Already at the latest HEAD') : t('安全回滚到此提交版本', 'Safely roll back to this commit')}
                      onClick={() => void handleRestore(selectedCommit.sha, selectedCommit.shortSha)}
                    >
                      <RotateCcw size={12} />{t('回滚到此版本', 'Roll back to this version')}
                    </button>
                  </div>
                </div>
              )}

              {tagInputOpen && selectedCommit && (
                <form className="git-subform" onSubmit={handleAddTag}>
                  <Tag size={14} />
                  <span>{t(`为提交 #${selectedCommit.shortSha} 添加标签：`, `Add a tag to commit #${selectedCommit.shortSha}:`)}</span>
                  <input
                    autoFocus
                    placeholder={t('如：v1.0-入组定稿', 'e.g. v1.0-enrollment-final')}
                    value={newTagName}
                    onChange={e => setNewTagName(e.target.value)}
                    required
                  />
                  <button className="button primary compact" disabled={busy || !newTagName.trim()}><Check size={13} />{t('保存标签', 'Save tag')}</button>
                  <button type="button" className="button compact" onClick={() => setTagInputOpen(false)}>{t('取消', 'Cancel')}</button>
                </form>
              )}

              <div className="git-detail-scroll">
                {loadingDetail || !detail ? (
                  <div className="asset-empty"><LoaderCircle size={22} className="spin" /></div>
                ) : viewTab === 'unified' ? (
                  <pre className="git-unified-pre">
                    {detail.diff.unifiedDiff.split('\n').map((line, idx) => {
                      const cls = line.startsWith('+++') || line.startsWith('---')
                        ? 'hdr'
                        : line.startsWith('@@')
                          ? 'hunk'
                          : line.startsWith('+')
                            ? 'add'
                            : line.startsWith('-')
                              ? 'del'
                              : '';
                      return <div key={idx} className={'diff-line ' + cls}>{line || ' '}</div>;
                    })}
                  </pre>
                ) : viewTab === 'snapshot' ? (
                  detail.snapshotPreview.kind === 'document' ? (
                    <div className="git-doc-snapshot">
                      <h3>{detail.snapshotPreview.title}</h3>
                      <MarkdownView text={detail.snapshotPreview.markdown} />
                    </div>
                  ) : (() => {
                    const tblSnap = detail.snapshotPreview;
                    return (
                      <div className="sheet-scroll">
                        <table className="result-table">
                          <thead>
                            <tr>
                              <th>#</th>
                              {tblSnap.fields.map(f => <th key={f.name}>{f.label}</th>)}
                            </tr>
                          </thead>
                          <tbody>
                            {tblSnap.rows.map(r => (
                              <tr key={r.id}>
                                <td>{r.id}</td>
                                {tblSnap.fields.map(f => <td key={f.name}>{String(r[f.name] ?? '')}</td>)}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    );
                  })()
                ) : detail.diff.kind === 'table' ? (
                  <div className="git-visual-table-diff">
                    <div className="git-compare-banner">
                      <span>{t('对比方向：', 'Comparison: ')}{compareLabel}</span>
                      <span>
                        {t('共新增', 'Added')} <b>{detail.diff.stats.addedFields || 0}</b> {t('列', 'cols')} ·
                        {' '}{t('修改', 'modified')} <b>{detail.diff.stats.modifiedRows || 0}</b> {t('行', 'rows')} (<b>{detail.diff.stats.modifiedCells || 0}</b> {t('个单元格', 'cells')}) ·
                        {' '}{t('新增', 'added')} <b>{detail.diff.stats.addedRows || 0}</b> {t('行', 'rows')} ·
                        {' '}{t('删除', 'removed')} <b>{detail.diff.stats.removedRows || 0}</b> {t('行', 'rows')}
                      </span>
                    </div>

                    {detail.diff.schemaDiff && (
                      detail.diff.schemaDiff.addedFields.length > 0 ||
                      detail.diff.schemaDiff.removedFields.length > 0 ||
                      detail.diff.schemaDiff.projectionChanged ||
                      detail.diff.schemaDiff.filterChanged
                    ) && (
                      <div className="git-schema-changes">
                        {detail.diff.schemaDiff.addedFields.length > 0 && (
                          <div className="schema-pill add">{t('+ 新增字段列：', '+ Added columns: ')}{detail.diff.schemaDiff.addedFields.join(lang === 'en' ? ', ' : '、')}</div>
                        )}
                        {detail.diff.schemaDiff.removedFields.length > 0 && (
                          <div className="schema-pill del">{t('- 移除/隐藏列：', '- Removed/hidden columns: ')}{detail.diff.schemaDiff.removedFields.join(lang === 'en' ? ', ' : '、')}</div>
                        )}
                        {detail.diff.schemaDiff.projectionChanged && (
                          <div className="schema-pill info">{t('列视图变更：', 'Column view changed: ')}{detail.diff.schemaDiff.beforeColumnCount} {t('列', 'cols')} → {detail.diff.schemaDiff.afterColumnCount} {t('列', 'cols')}</div>
                        )}
                        {detail.diff.schemaDiff.filterChanged && (
                          <div className="schema-pill info">{t('纳入条件：', 'Inclusion filter: ')}{detail.diff.schemaDiff.beforeFilter} → {detail.diff.schemaDiff.afterFilter}</div>
                        )}
                      </div>
                    )}

                    {detail.diff.rowDiffs && detail.diff.rowDiffs.length > 0 ? (
                      <div className="git-row-diff-list">
                        {detail.diff.rowDiffs.map(rd => (
                          <div key={`${rd.type}-${rd.rowId}`} className={'git-row-card ' + rd.type}>
                            <div className="git-row-card-head">
                              <span className={'row-op-badge ' + rd.type}>
                                {rd.type === 'added' ? t('+ 新增记录', '+ Added record') : rd.type === 'removed' ? t('- 删除记录', '- Removed record') : t('~ 修改记录', '~ Modified record')}
                              </span>
                              <strong>{rd.rowLabel}</strong>
                            </div>
                            <table className="git-cell-diff-table">
                              <thead>
                                <tr><th>{t('字段列', 'Field')}</th><th>{t('变更前', 'Before')}</th><th>{t('变更后', 'After')}</th></tr>
                              </thead>
                              <tbody>
                                {rd.changes.map(ch => (
                                  <tr key={ch.field}>
                                    <td className="field-col">{ch.label}</td>
                                    <td className="val-before">{ch.before === null || ch.before === '' ? <i className="quiet">{t('（空）', '(empty)')}</i> : String(ch.before)}</td>
                                    <td className="val-after">{ch.after === null || ch.after === '' ? <i className="quiet">{t('（空）', '(empty)')}</i> : String(ch.after)}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="quiet-hint">{t('该对比区间内无逐行单元格差异。', 'No row-level cell differences in this range.')}</p>
                    )}
                  </div>
                ) : (
                  <div className="git-visual-doc-diff">
                    <div className="git-compare-banner">
                      <span>{t('对比方向：', 'Comparison: ')}{compareLabel}</span>
                      <span>
                        {t('新增', 'Added')} <b className="txt-add">+{detail.diff.stats.lineAdditions || 0}</b> {t('行', 'lines')} ·
                        {' '}{t('删除', 'Removed')} <b className="txt-del">-{detail.diff.stats.lineDeletions || 0}</b> {t('行', 'lines')}
                      </span>
                    </div>
                    {detail.diff.titleChanged && (
                      <div className="schema-pill info">
                        {t('文稿标题变更：', 'Title changed: ')}“{detail.diff.titleChanged.before}” → “{detail.diff.titleChanged.after}”
                      </div>
                    )}
                    <div className="git-doc-lines">
                      {(detail.diff.lineDiff || []).map((l, idx) => (
                        <div key={idx} className={'doc-diff-row ' + l.type}>
                          <span className="ln">{l.oldLine ?? ''}</span>
                          <span className="ln">{l.newLine ?? ''}</span>
                          <span className="sig">{l.type === 'add' ? '+' : l.type === 'del' ? '-' : ' '}</span>
                          <span className="txt">{l.text || ' '}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
