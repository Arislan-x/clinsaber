import { useState, useEffect, useLayoutEffect, useRef } from 'react';
import { X, LoaderCircle, Check, Search, Plus, BookOpen, ChevronRight, Trash2, ListFilter, ArrowUp, ArrowDown, Columns3, Upload, SlidersHorizontal, Cpu, ShieldCheck, Info, Sun, Moon, Download, Terminal, Copy, Languages, RefreshCw, HardDrive, ExternalLink } from 'lucide-react';
import type { Settings, LocalMtEnvironmentReport, Paper, Row, Field, Filter, FilterRule, Source, ProjectTable, SpreadsheetInspectResult, WorkspaceState, Catalog, ZoteroStatus, McpBridgeStatus } from './types';
import { api, apiRequest, localizeServerText } from './api';
import { followupStatuses, formatCompactTime, useI18n, type UILang } from './i18n';
import { DesktopServices, DesktopSetting } from './DesktopControls';
import { version as appVersion } from '../package.json';
import { parseClientSpreadsheet } from './spreadsheet-client';

export function EditableCell({
  row,
  field,
  dataVersion,
  readOnly = false,
  enumOptions,
  onSave,
  onError
}: {
  row: Row;
  field: Field;
  dataVersion: number;
  readOnly?: boolean;
  enumOptions?: string[];
  onSave: (r: Row, f: Field, v: unknown, version: number) => Promise<void>;
  onError: (s: string) => void;
}) {
  const { t } = useI18n();
  const savedValue = String(row[field.name] ?? '');
  const [value, setValue] = useState(savedValue);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const editing = useRef(false);
  const editVersion = useRef(dataVersion);

  useEffect(() => {
    if (!editing.current && !failed) setValue(savedValue);
  }, [savedValue, failed]);

  // The dataset can change while this cell is idle (live refresh, another column's save).
  // Keep the optimistic-lock token current so an idle cell never writes with a stale version;
  // while the user is mid-edit we deliberately keep the version captured at edit start (so a concurrent change conflicts).
  useEffect(() => {
    if (!editing.current) editVersion.current = dataVersion;
  }, [dataVersion]);

  async function save(v: unknown) {
    if (readOnly) return;
    if (v === row[field.name] || String(v ?? '') === String(row[field.name] ?? '')) return;
    setSaving(true);
    try {
      await onSave(row, field, v, editVersion.current);
      setFailed(false);
    } catch (e) {
      setFailed(true);
      onError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  const rowLabel = String(row.patient_id ?? row.case_id ?? row.sample_id ?? row.id);
  const cellLabel = `${rowLabel} ${field.label}`;

  if (field.type === 'boolean') {
    return (
      <input
        className="cell-checkbox"
        aria-label={cellLabel}
        type="checkbox"
        checked={!!row[field.name]}
        disabled={saving || readOnly}
        title={readOnly ? t('只读保护中', 'Read-only protection') : field.label}
        onChange={e => {
          editVersion.current = dataVersion;
          void save(e.target.checked);
        }}
      />
    );
  }

  if (enumOptions && enumOptions.length > 0 && enumOptions.includes(value)) {
    const tone =
      value === '待随访' || value === 'Unmethylated' || value === 'IDH-wildtype' || value === 'HomDel'
        ? 'pending'
        : value === '已完成' || value === 'Methylated' || value === 'IDH-mutant' || value === 'Codel'
          ? 'complete'
          : 'group';
    return (
      <select
        className={'cell-select ' + tone}
        aria-label={cellLabel}
        value={value}
        disabled={saving || readOnly}
        onFocus={() => { editVersion.current = dataVersion; }}
        onChange={e => {
          setValue(e.target.value);
          void save(e.target.value);
        }}
      >
        {enumOptions.map(option => {
          const labels = field.name === 'followup_status' && followupStatuses.find(([zh]) => zh === option);
          return <option key={option} value={option}>{labels ? t(labels[0], labels[1]) : option}</option>;
        })}
      </select>
    );
  }

  const title = readOnly ? t(`只读保护中 · ${savedValue}`, `Read only · ${savedValue}`)
    : failed ? t('未保存。按 Esc 放弃，或重新提交。', 'Unsaved. Press Esc to discard or submit again.')
      : savedValue;

  function startEdit() {
    if (readOnly) return;
    editing.current = true;
    editVersion.current = dataVersion;
  }

  function finishEdit(nextValue: string | number | null) {
    if (!editing.current) return;
    editing.current = false;
    void save(nextValue);
  }

  function cancelEdit(input: HTMLInputElement | HTMLTextAreaElement) {
    editing.current = false;
    setValue(savedValue);
    setFailed(false);
    input.blur();
  }

  const isMultiline = field.type === 'text' && (savedValue.includes('\n') || savedValue.length > 64);
  if (isMultiline) {
    const estRows = Math.min(3, Math.max(2, value.split('\n').length));
    return (
      <textarea
        className={'cell-input cell-textarea ' + (failed ? 'failed' : '')}
        aria-label={cellLabel}
        readOnly={readOnly}
        rows={estRows}
        title={title}
        value={value}
        onFocus={startEdit}
        onChange={e => setValue(e.target.value)}
        onBlur={() => finishEdit(value || null)}
        onKeyDown={e => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) e.currentTarget.blur();
          if (e.key === 'Escape') cancelEdit(e.currentTarget);
        }}
      />
    );
  }

  const numeric = field.type === 'number';
  const inputType = field.type === 'date' ? 'date' : numeric ? 'number' : 'text';
  const textSize = inputType === 'text' ? Math.max(6, Math.ceil(value.replace(/[^\x00-\x7F]/gu, '00').length * 1.12) + 1) : undefined;

  return (
    <input
      className={'cell-input ' + (failed ? 'failed' : '')}
      aria-label={cellLabel}
      readOnly={readOnly}
      size={textSize}
      style={numeric ? { inlineSize: `calc(${Math.max(5, value.length)}ch + 14px)` } : undefined}
      title={title}
      value={value}
      step={numeric ? 'any' : undefined}
      type={inputType}
      onFocus={startEdit}
      onChange={e => setValue(e.target.value)}
      onBlur={() => finishEdit(numeric && value !== '' ? Number(value) : value || null)}
      onKeyDown={e => {
        if (e.key === 'Enter') e.currentTarget.blur();
        if (e.key === 'Escape') cancelEdit(e.currentTarget);
      }}
    />
  );
}

function previewMatchRule(row: Row, rule: FilterRule): boolean {
  if (!rule.field) return true;
  const raw = row[rule.field];
  switch (rule.op) {
    case 'eq': return String(raw ?? '') === String(rule.value ?? '');
    case 'neq': return String(raw ?? '') !== String(rule.value ?? '');
    case 'gte': return raw !== null && raw !== undefined && raw !== '' && Number(raw) >= Number(rule.value);
    case 'lte': return raw !== null && raw !== undefined && raw !== '' && Number(raw) <= Number(rule.value);
    case 'contains': return String(raw ?? '').toLowerCase().includes(String(rule.value ?? '').toLowerCase());
    case 'truthy': return Boolean(raw) && String(raw).toLowerCase() !== 'false' && String(raw) !== '0';
    case 'falsy': return !raw || String(raw).toLowerCase() === 'false' || String(raw) === '0';
    default: return true;
  }
}

export function CohortFilterDialog({
  filter,
  fields,
  sourceRows,
  onClose,
  onSave,
  onError
}: {
  filter: Filter;
  fields: Field[];
  sourceRows?: Row[];
  onClose: () => void;
  onSave: (next: Filter) => Promise<void>;
  onError: (s: string) => void;
}) {
  const { t } = useI18n();
  const hasGroup = fields.some(f => f.name === 'group');
  const hasAge = fields.some(f => f.name === 'age');
  const hasIncluded = fields.some(f => f.name === 'included');
  const groupChoices = Array.from(new Set((sourceRows || []).map(r => String(r.group ?? '')).filter(Boolean)));

  const [group, setGroup] = useState(filter.group || 'all');
  const [minAge, setMinAge] = useState(String(filter.minAge ?? 0));
  const [includedOnly, setIncludedOnly] = useState(Boolean(filter.includedOnly));
  const [rules, setRules] = useState<FilterRule[]>(() => (filter.rules || []).map(r => ({ ...r })));
  const [busy, setBusy] = useState(false);

  const previewCount = sourceRows
    ? sourceRows.filter(r => {
        if (hasIncluded && includedOnly && !r.included) return false;
        if (hasAge && Number(minAge) > 0 && Number(r.age) < Number(minAge)) return false;
        if (hasGroup && group !== 'all' && String(r.group) !== group) return false;
        return rules.every(rule => previewMatchRule(r, rule));
      }).length
    : null;

  function addRule() {
    const defaultField = fields.find(f => !['patient_id', 'case_id', 'sample_id', 'notes'].includes(f.name)) || fields[0];
    if (!defaultField) return;
    setRules(prev => [...prev, { field: defaultField.name, op: defaultField.type === 'number' ? 'gte' : defaultField.type === 'boolean' ? 'truthy' : 'eq', value: '' }]);
  }

  function distinctValuesFor(fieldName: string): string[] {
    if (!sourceRows) return [];
    const set = new Set<string>();
    for (const r of sourceRows) {
      const v = r[fieldName];
      if (v !== null && v !== undefined && v !== '') set.add(String(v));
      if (set.size > 20) return [];
    }
    return [...set];
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form
        className="modal filter-modal"
        aria-label={t('队列纳入与排除筛选', 'Cohort inclusion & exclusion filter')}
        onClick={e => e.stopPropagation()}
        onSubmit={e => {
          e.preventDefault();
          setBusy(true);
          void onSave({
            group: hasGroup ? group : 'all',
            minAge: hasAge ? Math.max(0, Number(minAge) || 0) : 0,
            includedOnly: hasIncluded ? includedOnly : false,
            rules: rules.filter(r => r.field && (r.op === 'truthy' || r.op === 'falsy' || String(r.value ?? '').trim() !== ''))
          })
            .then(onClose)
            .catch(err => onError((err as Error).message))
            .finally(() => setBusy(false));
        }}
      >
        <div className="modal-title">
          <div>
            <div className="eyebrow">{t('动态入排标准 · 自动联动统计与文稿', 'Dynamic criteria · linked to analyses and manuscript')}</div>
            <h2>{t('设置项目队列纳入条件', 'Set cohort inclusion criteria')}</h2>
          </div>
          <button className="icon-button" type="button" onClick={onClose} aria-label={t('关闭', 'Close')}><X size={18} /></button>
        </div>

        {(hasIncluded || hasAge || hasGroup) && (
          <div className="quick-filter-grid">
            {hasGroup && (
              <label>
                {t('分组筛选', 'Group filter')}
                <select aria-label={t('分组', 'Group')} value={group} onChange={e => setGroup(e.target.value)}>
                  <option value="all">{t('全部分组', 'All groups')}</option>
                  {(groupChoices.length ? groupChoices : ['常规随访', '强化随访']).map(g => <option key={g} value={g}>{g}</option>)}
                </select>
              </label>
            )}
            {hasAge && (
              <label>
                {t('最小纳入年龄（岁）', 'Minimum age (years)')}
                <input aria-label={t('最小年龄', 'Minimum age')} type="number" min={0} max={120} value={minAge} onChange={e => setMinAge(e.target.value)} />
              </label>
            )}
            {hasIncluded && (
              <label className="provider-check filter-check">
                <input type="checkbox" checked={includedOnly} onChange={e => setIncludedOnly(e.target.checked)} />
                <span>{t('仅保留「纳入研究 = 是」的记录', 'Keep only rows marked as included in the study')}</span>
              </label>
            )}
          </div>
        )}

        <div className="filter-rules-section">
          <div className="filter-rules-header">
            <b>{t('多维字段筛选规则（支持任意临床/分子指标）', 'Field rules (any clinical or molecular variable)')}</b>
            <button type="button" className="button compact" onClick={addRule}><Plus size={13} />{t('添加条件', 'Add rule')}</button>
          </div>
          {!rules.length && <p className="quiet-hint">{t('未添加额外字段条件；可点击「添加条件」按任意分子分型、病理分级或评分筛选队列。', 'No extra field rules yet. Click Add rule to filter the cohort by any molecular class, pathology grade or score.')}</p>}
          {rules.map((rule, idx) => {
            const suggestions = distinctValuesFor(rule.field);
            const hideValue = rule.op === 'truthy' || rule.op === 'falsy';
            return (
              <div className="filter-rule-row" key={idx}>
                <select
                  aria-label={t('筛选字段', 'Filter field')}
                  value={rule.field}
                  onChange={e => {
                    const nextField = fields.find(f => f.name === e.target.value);
                    setRules(prev => prev.map((item, i) => i === idx ? { field: e.target.value, op: nextField?.type === 'number' ? 'gte' : nextField?.type === 'boolean' ? 'truthy' : 'eq', value: '' } : item));
                  }}
                >
                  {fields.map(f => <option key={f.id} value={f.name}>{f.label}</option>)}
                </select>
                <select
                  aria-label={t('筛选条件', 'Filter operator')}
                  value={rule.op}
                  onChange={e => setRules(prev => prev.map((item, i) => i === idx ? { ...item, op: e.target.value as FilterRule['op'] } : item))}
                >
                  <option value="eq">{t('等于 (=)', 'equals (=)')}</option>
                  <option value="neq">{t('不等于 (≠)', 'not equal (≠)')}</option>
                  <option value="gte">{t('大于等于 (≥)', 'at least (≥)')}</option>
                  <option value="lte">{t('小于等于 (≤)', 'at most (≤)')}</option>
                  <option value="contains">{t('包含文本', 'contains text')}</option>
                  <option value="truthy">{t('为真 / 非空', 'is true / not empty')}</option>
                  <option value="falsy">{t('为假 / 空缺', 'is false / empty')}</option>
                </select>
                {!hideValue && (
                  suggestions.length > 0 && (rule.op === 'eq' || rule.op === 'neq') ? (
                    <select
                      aria-label={t('筛选值', 'Filter value')}
                      value={String(rule.value ?? '')}
                      onChange={e => setRules(prev => prev.map((item, i) => i === idx ? { ...item, value: e.target.value } : item))}
                    >
                      <option value="">{t('选择取值…', 'Choose a value…')}</option>
                      {suggestions.map(val => <option key={val} value={val}>{val}</option>)}
                    </select>
                  ) : (
                    <input
                      aria-label={t('筛选值', 'Filter value')}
                      placeholder={t('输入筛选阈值/关键词', 'Enter a threshold or keyword')}
                      value={String(rule.value ?? '')}
                      onChange={e => setRules(prev => prev.map((item, i) => i === idx ? { ...item, value: e.target.value } : item))}
                    />
                  )
                )}
                <button type="button" className="icon-button" title={t('移除此条件', 'Remove this rule')} onClick={() => setRules(prev => prev.filter((_, i) => i !== idx))}>
                  <Trash2 size={14} />
                </button>
              </div>
            );
          })}
        </div>

        <div className="filter-preview-bar">
          <ListFilter size={14} />
          <span>
            {previewCount !== null
              ? t(`实时队列预览：符合条件 ${previewCount} / ${sourceRows!.length} 例记录`, `Live preview: ${previewCount} of ${sourceRows!.length} rows match`)
              : t('保存后将立即更新项目表队列，并自动标记受影响的统计图表与文稿', 'Saving updates the cohort immediately and flags the affected analyses and manuscript')}
          </span>
          {(rules.length > 0 || group !== 'all' || Number(minAge) > 0 || includedOnly) && (
            <button
              type="button"
              className="text-button"
              onClick={() => { setGroup('all'); setMinAge('0'); setIncludedOnly(false); setRules([]); }}
            >
              {t('清空全部条件', 'Clear all rules')}
            </button>
          )}
        </div>

        <div className="modal-actions">
          <button type="button" className="button" onClick={onClose}>{t('取消', 'Cancel')}</button>
          <button className="button primary" disabled={busy}>
            {busy ? <LoaderCircle size={14} className="spin" /> : <Check size={14} />}{t('应用纳入标准', 'Apply criteria')}
          </button>
        </div>
      </form>
    </div>
  );
}

export type SettingsTab = 'general' | 'model' | 'agents' | 'privacy' | 'about';

interface AcriManifestInfo {
  apiBaseUrl: string;
  activeProjectId: string;
  activeProjectName: string;
  toolCount: number;
  projects?: { id: string; name: string }[];
  mcp?: McpBridgeStatus;
  runtime: {
    workspaceRoot: string;
    nodeBin: string;
    mcpServerPath: string;
    cliScriptPath: string;
    skillDocPath: string;
  };
}

export function SettingsDialog({
  settings,
  initialTab = 'general',
  theme,
  onThemeChange,
  scope,
  state,
  catalog,
  onAction,
  onClose,
  onSaved,
  onError
}: {
  settings: Settings;
  initialTab?: SettingsTab;
  theme: 'light' | 'dark';
  onThemeChange: (next: 'light' | 'dark') => void;
  scope?: string;
  state?: WorkspaceState | null;
  catalog?: Catalog | null;
  onAction?: (a: { action: string; [key: string]: unknown }) => Promise<unknown>;
  onClose: () => void;
  onSaved: () => void;
  onError: (s: string) => void;
}) {
  const { lang, setLang, t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    return () => element.close();
  }, []);

  function deriveTransSourceMode(ts: Settings['translation'] | undefined): 'follow' | 'local' | 'remote' {
    if (!ts?.enabled || !ts?.usingDedicated) return 'follow';
    if (/(?:127\.0\.0\.1|localhost):11434/i.test(ts.baseUrl || '')) return 'local';
    return 'remote';
  }

  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [modelSlot, setModelSlot] = useState<'agent' | 'translation'>('agent');
  const [transDedicated, setTransDedicated] = useState<boolean>(() => Boolean(settings.translation?.enabled));
  const [transSourceMode, setTransSourceMode] = useState<'follow' | 'local' | 'remote'>(() =>
    deriveTransSourceMode(settings.translation)
  );
  const [liveSettings, setLiveSettings] = useState<Settings>(settings);
  const [baseUrl, setBaseUrl] = useState(settings.baseUrl || 'https://api.openai.com/v1');
  const [model, setModel] = useState(settings.model);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(settings.connectionError || '');
  const [failed, setFailed] = useState(settings.connectionStatus === 'failed');
  const [wireApi, setWireApi] = useState(settings.wireApi);
  const [effort, setEffort] = useState(settings.reasoningEffort);
  const [headers, setHeaders] = useState('');
  const [requiresKey, setRequiresKey] = useState(settings.requiresApiKey);
  const [storeResponses, setStoreResponses] = useState(settings.storeResponses);
  const [allowHttp, setAllowHttp] = useState(settings.allowInsecureHttp);
  const [acriInfo, setAcriInfo] = useState<AcriManifestInfo | null>(null);
  const [mcpLive, setMcpLive] = useState<McpBridgeStatus | null>(state?.mcp || null);
  const [mcpSetup, setMcpSetup] = useState<'agent' | 'codex' | 'claude' | 'json'>('agent');
  const [copiedSlot, setCopiedSlot] = useState<string>('');
  const [localMtEnv, setLocalMtEnv] = useState<LocalMtEnvironmentReport | null>(null);
  const [checkingEnv, setCheckingEnv] = useState(false);
  const [deployingTag, setDeployingTag] = useState('');
  const [deployProgress, setDeployProgress] = useState<{
    tag: string;
    stage: string;
    percent: number;
    detailZh: string;
    detailEn: string;
  } | null>(null);
  const [customLocalTag, setCustomLocalTag] = useState('');

  async function refreshLocalMtEnv() {
    setCheckingEnv(true);
    try {
      const rep = await api<LocalMtEnvironmentReport>('/settings/local-mt/env');
      setLocalMtEnv(rep);
      if (rep.activeDeployment) {
        setDeployingTag(rep.activeDeployment.tag);
        setDeployProgress(rep.activeDeployment);
      }
    } catch (e) {
      console.warn('Local MT environment check failed', e);
    } finally {
      setCheckingEnv(false);
    }
  }

  useEffect(() => {
    if (tab === 'model' && modelSlot === 'translation' && transSourceMode === 'local') {
      void refreshLocalMtEnv();
    }
  }, [tab, modelSlot, transSourceMode]);

  useEffect(() => {
    const onDeployStream = (ev: Event) => {
      const pkt = (ev as CustomEvent<{
        tag?: string;
        stage?: string;
        percent?: number;
        detailZh?: string;
        detailEn?: string;
        done?: boolean;
      }>).detail;
      if (!pkt) return;
      if (pkt.done) {
        if (pkt.stage === 'cancelled') {
          setDeployingTag('');
          setDeployProgress(null);
        }
        return;
      }
      setDeployProgress({
        tag: pkt.tag || '',
        stage: pkt.stage || 'running',
        percent: typeof pkt.percent === 'number' ? pkt.percent : 0,
        detailZh: pkt.detailZh || '',
        detailEn: pkt.detailEn || ''
      });
    };
    window.addEventListener('clinsaber:local-mt-deploy', onDeployStream);
    return () => window.removeEventListener('clinsaber:local-mt-deploy', onDeployStream);
  }, []);

  async function handleOneClickLocalDeploy(targetTag: string) {
    const trimmed = targetTag.trim();
    if (!trimmed || deployingTag || busy) return;
    setDeployingTag(trimmed);
    setFailed(false);
    setMessage('');
    setDeployProgress({
      tag: trimmed,
      stage: 'preflight',
      percent: 4,
      detailZh: '正在执行系统硬件与磁盘环境预检…',
      detailEn: 'Running system hardware & disk pre-flight check…'
    });
    try {
      const out = await api<{
        ok: boolean;
        model: string;
        latencyMs: number;
        sampleTranslation: string;
        settings: Settings;
      }>('/settings/local-mt/deploy', 'POST', { model: trimmed });
      setLiveSettings(out.settings);
      setTransDedicated(true);
      setTransSourceMode('local');
      if (out.settings.translation) {
        setBaseUrl(out.settings.translation.baseUrl);
        setModel(out.settings.translation.model);
        setWireApi(out.settings.translation.wireApi);
        setEffort(out.settings.translation.reasoningEffort);
        setRequiresKey(out.settings.translation.requiresApiKey);
        setAllowHttp(out.settings.translation.allowInsecureHttp);
      }
      onSaved();
      void refreshLocalMtEnv();
      setMessage(t(
        `本地快译模型「${out.model}」一键部署并实测通过（单句延迟 ${(out.latencyMs / 1000).toFixed(2)}s，试译：「${out.sampleTranslation.slice(0, 38)}」），已自动启用！`,
        `Local fast model "${out.model}" deployed & verified (${(out.latencyMs / 1000).toFixed(2)}s; sample: "${out.sampleTranslation.slice(0, 38)}"); now active!`
      ));
    } catch (e) {
      const msg = (e as Error).message;
      setFailed(true);
      setMessage(msg);
      onError(msg);
      void refreshLocalMtEnv();
    } finally {
      setDeployingTag('');
      setDeployProgress(null);
    }
  }

  async function handleCancelLocalDeploy() {
    try {
      await api('/settings/local-mt/cancel', 'POST', {});
    } catch { /* ignore */ }
    setDeployingTag('');
    setDeployProgress(null);
  }

  useEffect(() => {
    setLiveSettings(settings);
  }, [settings]);

  function populateRemoteTransForm(ts: Settings['translation'] | undefined) {
    const hasRemote = Boolean(ts?.baseUrl && !/(?:127\.0\.0\.1|localhost):11434/i.test(ts.baseUrl));
    if (hasRemote && ts) {
      setBaseUrl(ts.baseUrl);
      setModel(ts.model || 'deepseek-chat');
      setWireApi(ts.wireApi || 'chat_completions');
      setEffort(ts.reasoningEffort || 'default');
      setRequiresKey(ts.requiresApiKey);
      setStoreResponses(Boolean(ts.storeResponses));
      setAllowHttp(Boolean(ts.allowInsecureHttp));
    } else {
      setBaseUrl('https://api.deepseek.com/v1');
      setModel('deepseek-chat');
      setWireApi('chat_completions');
      setEffort('default');
      setRequiresKey(true);
      setStoreResponses(false);
      setAllowHttp(false);
    }
  }

  function loadSlotIntoForm(nextSlot: 'agent' | 'translation', source: Settings = liveSettings) {
    setModelSlot(nextSlot);
    setKey('');
    setHeaders('');
    if (nextSlot === 'translation') {
      const ts = source.translation;
      const derivedMode = deriveTransSourceMode(ts);
      setTransDedicated(Boolean(ts?.enabled));
      setTransSourceMode(derivedMode);
      populateRemoteTransForm(ts);
      setFailed(derivedMode !== 'follow' && ts?.connectionStatus === 'failed');
      setMessage(derivedMode !== 'follow' ? (ts?.connectionError || '') : '');
    } else {
      setBaseUrl(source.baseUrl || 'https://api.openai.com/v1');
      setModel(source.model);
      setWireApi(source.wireApi);
      setEffort(source.reasoningEffort);
      setRequiresKey(source.requiresApiKey);
      setStoreResponses(source.storeResponses);
      setAllowHttp(source.allowInsecureHttp);
      setFailed(source.connectionStatus === 'failed');
      setMessage(source.connectionError || '');
    }
  }

  async function selectTranslationSourceMode(nextMode: 'follow' | 'local' | 'remote') {
    setTransSourceMode(nextMode);
    setMessage('');
    setFailed(false);
    if (nextMode === 'follow') {
      setTransDedicated(false);
      if (liveSettings.translation?.enabled) {
        setBusy(true);
        try {
          const updated = await api<Settings>('/settings', 'POST', { target: 'translation', enabled: false });
          setLiveSettings(updated);
          onSaved();
          setMessage(t(
            `已切换为跟随科研主模型（${updated.model || '未配置'}）。`,
            `Switched bilingual translation to follow Primary model (${updated.model || 'unconfigured'}).`
          ));
        } catch (e) {
          setFailed(true);
          setMessage((e as Error).message);
        } finally {
          setBusy(false);
        }
      }
      return;
    }
    if (nextMode === 'local') {
      void refreshLocalMtEnv();
      return;
    }
    populateRemoteTransForm(liveSettings.translation);
  }

  const normEndpoint = (u: string) => u.trim().replace(/\/+$/, '').toLowerCase();
  const profileKeyOf = (u: string, m: string) => {
    const cu = normEndpoint(u);
    const cm = m.trim();
    return cu && cm ? `${cu}::${cm}` : '';
  };
  const savedProfiles = liveSettings.profiles || [];
  const formProfileId = profileKeyOf(baseUrl, model);
  const exactProfile = formProfileId ? savedProfiles.find(p => p.id === formProfileId) : undefined;
  const sameGatewayProfile = (!exactProfile && normEndpoint(baseUrl))
    ? savedProfiles.find(p => normEndpoint(p.baseUrl) === normEndpoint(baseUrl) && (p.hasKey || p.hasHeaders))
    : undefined;
  const formHasDedicatedKey = Boolean(exactProfile?.hasKey);
  const formCanReuseGatewayKey = Boolean(!exactProfile && sameGatewayProfile?.hasKey);
  const formHasAnyKey = formHasDedicatedKey || formCanReuseGatewayKey;
  const formHeaderOwner = exactProfile || sameGatewayProfile;
  const formHasHeaders = Boolean(formHeaderOwner?.hasHeaders);
  const formHeaderNames = formHeaderOwner?.headerNames || [];

  async function selectModelChoice(choice: {
    baseUrl: string;
    model: string;
    wireApi: Settings['wireApi'];
    effort: string;
    requiresKey: boolean;
  }) {
    const pid = profileKeyOf(choice.baseUrl, choice.model);
    const saved = pid ? savedProfiles.find(p => p.id === pid) : undefined;
    const isTrans = modelSlot === 'translation';
    if (isTrans) setTransDedicated(true);
    setKey('');
    setHeaders('');
    setFailed(false);
    if (saved) {
      setBaseUrl(saved.baseUrl);
      setModel(saved.model);
      setWireApi(saved.wireApi);
      setEffort(saved.reasoningEffort);
      setRequiresKey(saved.requiresApiKey);
      setStoreResponses(saved.storeResponses);
      setAllowHttp(saved.allowInsecureHttp);
      const alreadyActiveForSlot = isTrans ? Boolean(saved.translationActive) : saved.active;
      if (saved.configured && !alreadyActiveForSlot) {
        setBusy(true);
        try {
          const updated = await api<Settings>('/settings', 'POST', {
            ...(isTrans ? { target: 'translation', enabled: true } : {}),
            activateProfileId: saved.id
          });
          setLiveSettings(updated);
          onSaved();
          setMessage(isTrans
            ? t(
                `已将双语实时快译模型切换至 ${saved.model}（不影响科研主模型）。`,
                `Switched Fast Translation Model to ${saved.model} (Primary Agent model unchanged).`
              )
            : t(
                `已切换至 ${saved.model}（已自动启用该模型独立保存的密钥与参数）。`,
                `Switched to ${saved.model} using its saved API key and settings.`
              ));
        } catch (e) {
          setFailed(true);
          setMessage((e as Error).message);
        } finally {
          setBusy(false);
        }
      } else if (saved.configured) {
        setFailed(saved.connectionStatus === 'failed');
        setMessage(saved.connectionError || '');
      } else {
        setMessage(t(
          '该模型尚未保存 API Key，请在下方填入密钥后点击「保存连接」。',
          'No API key saved for this model yet. Enter its key below and click Save.'
        ));
      }
      return;
    }
    setBaseUrl(choice.baseUrl);
    setModel(choice.model);
    setWireApi(choice.wireApi);
    setEffort(choice.effort);
    setRequiresKey(choice.requiresKey);
    setStoreResponses(false);
    setAllowHttp(false);
    setMessage('');
  }

  async function clearCurrentModelKey() {
    if (!exactProfile?.hasKey || busy) return;
    setBusy(true);
    setFailed(false);
    try {
      const updated = await api<Settings>('/settings', 'POST', {
        ...(modelSlot === 'translation' ? { target: 'translation', enabled: transDedicated } : {}),
        baseUrl,
        model,
        clearApiKey: true,
        wireApi,
        reasoningEffort: effort,
        requiresApiKey: requiresKey,
        storeResponses,
        allowInsecureHttp: allowHttp
      });
      setLiveSettings(updated);
      setKey('');
      onSaved();
      setMessage(t(`已清除模型 ${model.trim()} 保存在本机的密钥。`, `Cleared saved API key for ${model.trim()}.`));
    } catch (e) {
      setFailed(true);
      setMessage((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function removeSavedProfile(profileId: string, modelName: string) {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      const updated = await api<Settings>('/settings', 'POST', { deleteProfileId: profileId });
      setLiveSettings(updated);
      if (updated.baseUrl) setBaseUrl(updated.baseUrl);
      if (updated.model) setModel(updated.model);
      setWireApi(updated.wireApi);
      setEffort(updated.reasoningEffort);
      setRequiresKey(updated.requiresApiKey);
      setStoreResponses(updated.storeResponses);
      setAllowHttp(updated.allowInsecureHttp);
      onSaved();
      setMessage(t(`已移除已保存模型配置「${modelName}」。`, `Removed saved model profile “${modelName}”.`));
    } catch (e) {
      setFailed(true);
      setMessage((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (state?.mcp) setMcpLive(state.mcp);
  }, [state?.mcp]);

  useEffect(() => {
    const onMcpStream = (ev: Event) => {
      const pkt = (ev as CustomEvent<McpBridgeStatus>).detail;
      if (pkt) setMcpLive(pkt);
    };
    window.addEventListener('clinsaber:mcp-status', onMcpStream);
    return () => window.removeEventListener('clinsaber:mcp-status', onMcpStream);
  }, []);

  useEffect(() => {
    if (tab !== 'agents') return;
    let alive = true;
    const projParam = state?.project?.id ? `?project=${encodeURIComponent(state.project.id)}` : '';
    api<AcriManifestInfo>(`/tools${projParam}`)
      .then(res => {
        if (!alive) return;
        setAcriInfo(res);
        if (res.mcp) setMcpLive(res.mcp);
      })
      .catch(() => { /* ignore */ });
    return () => { alive = false; };
  }, [tab, state?.project?.id]);

  async function copySnippet(slot: string, textValue: string) {
    let feedback = slot;
    try {
      await navigator.clipboard.writeText(textValue);
    } catch {
      feedback = `error:${slot}`;
    }
    setCopiedSlot(feedback);
    window.setTimeout(() => setCopiedSlot(prev => (prev === feedback ? '' : prev)), 2000);
  }

  const pairDirection = state?.policy?.sourceLang === 'en-US' ? 'en-zh' : 'zh-en';
  const privateSources = (catalog?.sources || state?.sources || []).filter(s => s.visibility === 'private' && !s.parentId && (!s.stage || s.stage === 'raw') && !s.projectScoped);

  async function save(test = false) {
    setBusy(true);
    setMessage('');
    setFailed(false);
    try {
      if (requiresKey && !formHasAnyKey && !key.trim()) {
        throw new Error(t(
          '当前模型尚未保存 API Key，请先填写此模型的专属密钥（或展开高级连接选项取消勾选「要求验证 API Key」）。',
          'No API key is saved for this model yet. Please enter its API key first (or uncheck "This gateway requires an API Key" under Advanced).'
        ));
      }
      let parsedHeaders;
      try {
        parsedHeaders = headers.trim() ? JSON.parse(headers) : undefined;
      } catch {
        throw new Error(t('自定义请求头的 JSON 格式有误。', 'Invalid JSON format in custom headers.'));
      }
      const isTrans = modelSlot === 'translation';
      const saved = await api<Settings>('/settings', 'POST', {
        ...(isTrans ? { target: 'translation', enabled: true } : {}),
        baseUrl,
        model,
        apiKey: key,
        wireApi,
        reasoningEffort: effort,
        headers: parsedHeaders,
        requiresApiKey: requiresKey,
        storeResponses,
        allowInsecureHttp: allowHttp
      });
      if (isTrans) {
        setTransDedicated(true);
        setTransSourceMode(/(?:127\.0\.0\.1|localhost):11434/i.test(baseUrl) ? 'local' : 'remote');
      }
      setLiveSettings(saved);
      setKey('');
      setHeaders('');
      onSaved();
      if (test) {
        const r = await api<{ message: string }>('/settings/test', 'POST', isTrans ? { target: 'translation' } : undefined);
        const refreshed = await api<Settings>('/settings');
        setLiveSettings(refreshed);
        onSaved();
        setMessage(r.message);
      } else {
        const savedModelName = isTrans ? (saved.translation?.model || model.trim()) : saved.model;
        setMessage(isTrans
          ? t(
              `已保存并启用独立双语快译模型「${savedModelName}」（科研主模型保持不变）。`,
              `Saved & enabled dedicated Fast Translation Model "${savedModelName}" (Primary Agent model unchanged).`
            )
          : t(
              `已为模型「${savedModelName}」独立保存连接与密钥设置。`,
              `Saved dedicated connection & API key for "${savedModelName}".`
            ));
      }
    } catch (e) {
      setFailed(true);
      setMessage((e as Error).message);
      if (test) {
        void api<Settings>('/settings').then(s => { setLiveSettings(s); onSaved(); }).catch(() => { /* ignore */ });
      }
      onError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function changePairDirection(val: string) {
    if (!scope) return;
    try {
      const next = val === 'en-zh'
        ? { sourceLang: 'en-US', targetLang: 'zh-CN' }
        : { sourceLang: 'zh-CN', targetLang: 'en-US' };
      await api(scope + '/policy', 'PATCH', next);
      onSaved();
    } catch (e) {
      onError((e as Error).message);
    }
  }

  const navItems: { id: SettingsTab; label: string; Icon: typeof SlidersHorizontal }[] = [
    { id: 'general', label: t('通用', 'General'), Icon: SlidersHorizontal },
    { id: 'model', label: t('模型与连接', 'Models & API'), Icon: Cpu },
    { id: 'agents', label: t('外部智能体接管', 'External Agents & MCP'), Icon: Terminal },
    { id: 'privacy', label: t('数据与隐私', 'Data Controls'), Icon: ShieldCheck },
    { id: 'about', label: t('系统与关于', 'About'), Icon: Info }
  ];

  const activeNav = navItems.find(n => n.id === tab) || navItems[0];

  return (
    <dialog
      ref={dialog}
      className="modal settings-modal cgpt-settings-dialog"
      aria-labelledby="provider-title"
      onCancel={e => { e.preventDefault(); onClose(); }}
      onClick={e => { if (e.target === dialog.current) onClose(); }}
    >
      <div className="cgpt-settings-header">
        <h2 id="provider-title">{t('设置', 'Settings')}</h2>
        <button className="icon-button" type="button" onClick={onClose} aria-label={t('关闭设置', 'Close settings')} title={t('关闭设置', 'Close settings')}>
          <X size={18} />
        </button>
      </div>

      <div className="cgpt-settings-layout">
        <nav className="cgpt-settings-nav" aria-label={t('设置分类', 'Settings sections')}>
          {navItems.map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              className={'cgpt-nav-item ' + (tab === id ? 'active' : '')}
              aria-current={tab === id ? 'page' : undefined}
              onClick={() => setTab(id)}
            >
              <Icon size={16} />
              <span>{label}</span>
            </button>
          ))}
          <div className="cgpt-nav-copyright">
            <div>© 2026 PandaMed</div>
            <div>{t('科研免费开源 · 严禁商用', 'Academic Open Source · Non-Commercial')}</div>
          </div>
        </nav>

        <div className="cgpt-settings-panel">
          <h3 className="cgpt-panel-heading">{activeNav.label}</h3>

          {tab === 'general' && (
            <div className="cgpt-rows">
              <div className="cgpt-row">
                <div className="cgpt-row-info">
                  <strong>{t('外观主题', 'Theme')}</strong>
                  <small>{t('切换浅色科研纸面或深色护眼暗色工作台', 'Switch between Light paper or Dark studio interface')}</small>
                </div>
                <div className="cgpt-segmented" role="group" aria-label={t('外观主题', 'Theme')}>
                  <button
                    type="button"
                    className={theme === 'light' ? 'active' : ''}
                    onClick={() => onThemeChange('light')}
                  >
                    <Sun size={14} />{t('浅色', 'Light')}
                  </button>
                  <button
                    type="button"
                    className={theme === 'dark' ? 'active' : ''}
                    onClick={() => onThemeChange('dark')}
                  >
                    <Moon size={14} />{t('深色', 'Dark')}
                  </button>
                </div>
              </div>

              <div className="cgpt-row">
                <div className="cgpt-row-info">
                  <strong>{t('界面语言', 'Language')}</strong>
                  <small>{t('即时切换全局导航、工具台与弹窗界面语种', 'Switch workspace UI between Simplified Chinese and English')}</small>
                </div>
                <select
                  className="cgpt-inline-select"
                  aria-label={t('界面语言', 'Language')}
                  value={lang}
                  onChange={e => setLang(e.target.value as UILang)}
                >
                  <option value="zh">简体中文</option>
                  <option value="en">English</option>
                </select>
              </div>

              <DesktopSetting />

              {scope && state && (
                <div className="cgpt-row">
                  <div className="cgpt-row-info">
                    <strong>{t('1:1 双语对照方向', '1:1 Bilingual Mirror Pair')}</strong>
                    <small>{t('文稿库开启 1:1 双语并排对照时的默认左右栏语言配对', 'Default left-right language pair in 1:1 Bilingual Mirror view')}</small>
                  </div>
                  <select
                    className="cgpt-inline-select"
                    aria-label={t('1:1 双语对照方向', '1:1 Bilingual Mirror Pair')}
                    value={pairDirection}
                    onChange={e => void changePairDirection(e.target.value)}
                  >
                    <option value="zh-en">{t('左栏中文 ↔ 右栏英文 SCI', 'Chinese (Left) ↔ English SCI (Right)')}</option>
                    <option value="en-zh">{t('左栏英文 ↔ 右栏中文对照', 'English (Left) ↔ Chinese (Right)')}</option>
                  </select>
                </div>
              )}

              <div className="cgpt-row">
                <div className="cgpt-row-info">
                  <strong>{t('对话发送快捷键', 'Send Message Shortcut')}</strong>
                  <small>{t('在左侧研究智能体输入框中快速提交或换行', 'Keyboard shortcut inside the Research Agent composer')}</small>
                </div>
                <span className="cgpt-kbd-hint">Enter {t('发送', 'Send')} · Shift+Enter {t('换行', 'New line')}</span>
              </div>
            </div>
          )}

          {tab === 'model' && (() => {
            const isTrans = modelSlot === 'translation';
            const agentPresets = [
              { baseUrl: 'https://api.openai.com/v1', model: 'gpt-6.2-sol', wireApi: 'responses' as const, effort: 'xhigh', label: 'GPT-6.2 (Responses)' },
              { baseUrl: 'https://discovery-api.intern-ai.org.cn/v1', model: 'Sage-S2.1-Flash', wireApi: 'responses' as const, effort: 'high', label: 'Sage S2.1 (书生科学)' },
              { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-v4-pro', wireApi: 'chat_completions' as const, effort: 'default', label: 'DeepSeek-V4-Pro' },
              { baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen4-max', wireApi: 'chat_completions' as const, effort: 'default', label: 'Qwen4 旗舰' },
              { baseUrl: 'http://127.0.0.1:11434/v1', model: 'modelscope.cn/Qwen/Qwen3-8B-GGUF', wireApi: 'chat_completions' as const, effort: 'default', label: t('Qwen3-8B 本地单卡 (Ollama)', 'Qwen3-8B Local GPU') }
            ];
            const translationPresets = [
              { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', wireApi: 'chat_completions' as const, effort: 'default', label: t('DeepSeek-Chat (云端极速非推理)', 'DeepSeek-Chat (Cloud Fast Non-CoT)') },
              { baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-mt-turbo', wireApi: 'chat_completions' as const, effort: 'default', label: t('Qwen-MT-Turbo (通义云端专译)', 'Qwen-MT-Turbo (Cloud MT)') },
              { baseUrl: 'https://discovery-api.intern-ai.org.cn/v1', model: 'Sage-S2.1-Flash', wireApi: 'responses' as const, effort: 'low', label: t('Sage-S2.1-Flash (云端低延迟档)', 'Sage-S2.1-Flash (Low Latency)') }
            ];
            const normalizeTagCompare = (s: string) => s.trim().toLowerCase().replace(/:latest$/, '');
            const compactModelTitle = (raw?: string) => {
              const s = (raw || '').trim();
              if (!s) return t('未配置', 'Not configured');
              return s.replace(/^modelscope\.cn\/[^/]+\//i, '').replace(/-GGUF(?::latest)?$/i, '').replace(/:latest$/i, '');
            };
            const presetsList = isTrans ? translationPresets : agentPresets;
            const presetIdSet = new Set(presetsList.map(p => profileKeyOf(p.baseUrl, p.model)));
            const customSavedProfiles = savedProfiles.filter(p =>
              !presetIdSet.has(p.id) &&
              (!isTrans || !/(?:127\.0\.0\.1|localhost):11434/i.test(p.baseUrl || ''))
            );
            const transInfo = liveSettings.translation;
            const primaryHealthy = Boolean(liveSettings.configured && liveSettings.connectionStatus !== 'failed');
            const transHealthy = transInfo?.usingDedicated
              ? Boolean(transInfo.configured && transInfo.connectionStatus !== 'failed')
              : primaryHealthy;
            const activeLocalTrans = Boolean(
              transInfo?.usingDedicated && /(?:127\.0\.0\.1|localhost):11434/i.test(transInfo.baseUrl || '')
            );
            const activeRemoteTrans = Boolean(transInfo?.usingDedicated && !activeLocalTrans);
            const showEndpointForm = !isTrans || transSourceMode === 'remote';

            return (
              <div className="cgpt-model-pane">
                <div className="cgpt-model-scroll">
                  <div className="model-role-cards" role="tablist" aria-label={t('选择要配置的模型职责', 'Select model role to configure')}>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={!isTrans}
                      className={'model-role-card ' + (!isTrans ? 'active' : '')}
                      disabled={busy || !!deployingTag}
                      onClick={() => loadSlotIntoForm('agent')}
                    >
                      <div className="model-role-card-top">
                        <span className="model-role-title">
                          <Cpu size={14} />
                          <strong>{t('Copilot 科研主模型', 'Copilot Primary Model')}</strong>
                        </span>
                        <span className="model-role-active-pill">
                          <span className={'status-dot ' + (primaryHealthy ? '' : 'amber')} />
                          <span>{compactModelTitle(liveSettings.model)}</span>
                        </span>
                      </div>
                      <small>{t('负责智能体对话、六库工具编排、R 统计与正文血缘核验', 'Powers Agent chat, 6-library tools, R stats & lineage verification')}</small>
                    </button>

                    <button
                      type="button"
                      role="tab"
                      aria-selected={isTrans}
                      className={'model-role-card ' + (isTrans ? 'active' : '')}
                      disabled={busy || !!deployingTag}
                      onClick={() => loadSlotIntoForm('translation')}
                    >
                      <div className="model-role-card-top">
                        <span className="model-role-title">
                          <Languages size={14} />
                          <strong>{t('文稿双语翻译', 'Manuscript Translation')}</strong>
                        </span>
                        <span className="model-role-active-pill">
                          <span className={'status-dot ' + (transHealthy ? '' : 'amber')} />
                          <span>
                            {transInfo?.usingDedicated
                              ? (activeLocalTrans
                                  ? t(`本机 · ${compactModelTitle(transInfo.model)}`, `Local · ${compactModelTitle(transInfo.model)}`)
                                  : compactModelTitle(transInfo.model))
                              : t('跟随主模型', 'Follows Primary')}
                          </span>
                        </span>
                      </div>
                      <small>{t('负责文稿库 1:1 双语同构翻译、单段精准更正与自动同步', 'Powers 1:1 bilingual sync, single-block updates & auto-sync')}</small>
                    </button>
                  </div>

                  {!isTrans && (
                    <div className="cgpt-status-bar">
                      <span className={'status-dot ' + (primaryHealthy ? '' : 'amber')} />
                      <span>
                        {liveSettings.connectionStatus === 'connected'
                          ? t(`当前生效并已验证连通：${liveSettings.model}`, `Active & verified: ${liveSettings.model}`)
                          : liveSettings.configured
                            ? t(`当前生效主模型：${liveSettings.model}（可点击下方「保存并测试」校验连通性）`, `Active Primary model: ${liveSettings.model} (click "Save & Test" below to verify)`)
                            : t('尚未配置科研主模型，请在下方选择推荐预设或填写接口信息', 'Primary model not configured yet; pick a preset or enter API details below')}
                      </span>
                    </div>
                  )}

                  {isTrans && (
                    <div className="trans-source-selector-box">
                      <div className="trans-source-head">
                        <strong>{t('翻译引擎来源', 'Translation Engine Source')}</strong>
                        <div className="cgpt-segmented" role="radiogroup" aria-label={t('翻译引擎来源', 'Translation Engine Source')}>
                          <button
                            type="button"
                            role="radio"
                            aria-checked={transSourceMode === 'follow'}
                            className={transSourceMode === 'follow' ? 'active' : ''}
                            disabled={busy || !!deployingTag}
                            onClick={() => void selectTranslationSourceMode('follow')}
                          >
                            {t('跟随主模型', 'Follow Primary')}
                          </button>
                          <button
                            type="button"
                            role="radio"
                            aria-checked={transSourceMode === 'local'}
                            className={transSourceMode === 'local' ? 'active' : ''}
                            disabled={busy || !!deployingTag}
                            onClick={() => void selectTranslationSourceMode('local')}
                          >
                            {t('本机轻量模型', 'Local Fast Model')}
                          </button>
                          <button
                            type="button"
                            role="radio"
                            aria-checked={transSourceMode === 'remote'}
                            className={transSourceMode === 'remote' ? 'active' : ''}
                            disabled={busy || !!deployingTag}
                            onClick={() => void selectTranslationSourceMode('remote')}
                          >
                            {t('独立云端 API', 'Cloud / Custom API')}
                          </button>
                        </div>
                      </div>

                      {transSourceMode === 'follow' && (
                        <div className="trans-follow-summary-card">
                          <div className="trans-follow-status-line">
                            <span className={'status-dot ' + (primaryHealthy ? '' : 'amber')} />
                            <strong>
                              {liveSettings.configured
                                ? t(`当前双语翻译直接复用科研主模型：${liveSettings.model}`, `Bilingual translation currently reuses Primary model: ${liveSettings.model}`)
                                : t('科研主模型尚未配置，请先切回左侧「Copilot 科研主模型」完成配置', 'Primary model is not configured yet; configure "Copilot Primary Model" first')}
                            </strong>
                          </div>
                          <p>
                            {t(
                              '无需重复填写 API Key，也不会额外占用本机显卡显存。若您的科研主模型开启了深度思考链导致整篇翻译耗时较长，可随时切换至上方「本机轻量模型」（显卡秒级离线快译）或「独立云端 API」（低延迟非推理接口）实现快慢分离。',
                              'Requires no extra API key or local GPU VRAM. If your Primary model uses long reasoning chains that slow down full-manuscript translation, switch to "Local Fast Model" (offline GPU acceleration) or "Cloud / Custom API" above.'
                            )}
                          </p>
                        </div>
                      )}

                      {transSourceMode === 'remote' && (
                        <div className="cgpt-status-bar" style={{ marginTop: 10, marginBottom: 0 }}>
                          <span className={'status-dot ' + (activeRemoteTrans && transHealthy ? '' : 'amber')} />
                          <span>
                            {activeRemoteTrans
                              ? t(`当前生效独立云端快译接口：${transInfo?.model}（主模型仍为 ${liveSettings.model || '未配置'}）`, `Active dedicated cloud translation API: ${transInfo?.model} (Primary remains ${liveSettings.model || 'unconfigured'})`)
                              : t('尚未启用独立云端快译接口：请在下方点选快译预设或填写 API 密钥后，点击底部「保存并启用」即可生效', 'Not enabled yet: pick a cloud preset or enter API details below, then click "Save & Enable"')}
                          </span>
                        </div>
                      )}
                    </div>
                  )}

                  {isTrans && transSourceMode === 'local' && (
                    <section className="local-mt-deploy-card" aria-label={t('本地轻量翻译模型环境预检与一键部署', 'Local Lightweight Translation Model Pre-flight & One-Click Deployment')}>
                      <div className="local-mt-card-head">
                        <div>
                          <strong>
                            {activeLocalTrans
                              ? t(`已启用本机轻量快译：${compactModelTitle(transInfo?.model)}`, `Active Local Fast MT: ${compactModelTitle(transInfo?.model)}`)
                              : t('选择本机开源轻量模型 · 一键预检并启用', 'Choose a Local Open-Source Fast Model · 1-Click Activate')}
                          </strong>
                          <small>
                            {activeLocalTrans
                              ? t('翻译全程在本机离线完成（自动关闭思考链开销，科研主模型保持不变）；也可在下方一键切换其他本地模型', 'Runs 100% locally with zero reasoning overhead while leaving your Primary model untouched; switch models anytime below')
                              : t('自动核查 GPU 显存、内存、磁盘与 Ollama 状态；已缓存模型免下载直接秒启，未缓存模型自动拉取并实测启用', 'Checks GPU VRAM, RAM, disk & Ollama; cached models activate instantly, new models download, smoke-test & activate in 1 click')}
                          </small>
                        </div>
                        <button
                          type="button"
                          className="button compact"
                          disabled={checkingEnv || !!deployingTag}
                          onClick={() => void refreshLocalMtEnv()}
                        >
                          <RefreshCw size={12} className={checkingEnv ? 'spin' : ''} />
                          <span>{checkingEnv ? t('检测中…', 'Checking…') : t('重新体检', 'Re-check')}</span>
                        </button>
                      </div>

                      {localMtEnv ? (
                        <>
                          <div className="local-mt-env-grid">
                            <div className={'local-mt-env-pill ' + (localMtEnv.gpu.accelerated ? 'ok' : 'warn')}>
                              <Cpu size={13} />
                              <div>
                                <b>{t('GPU 算力', 'GPU Compute')}</b>
                                <span>
                                  {localMtEnv.gpu.detected
                                    ? `${localMtEnv.gpu.name}${localMtEnv.gpu.vramTotalGB > 0 ? ` · ${localMtEnv.gpu.vramTotalGB} GB` : ''}`
                                    : t('未检出独显（走 CPU 推理）', 'No discrete GPU (CPU mode)')}
                                </span>
                              </div>
                            </div>
                            <div className={'local-mt-env-pill ' + (localMtEnv.memory.totalGB >= 8 ? 'ok' : 'warn')}>
                              <SlidersHorizontal size={13} />
                              <div>
                                <b>{t('系统内存', 'System RAM')}</b>
                                <span>{t(`可用 ${localMtEnv.memory.freeGB} / ${localMtEnv.memory.totalGB} GB`, `${localMtEnv.memory.freeGB} / ${localMtEnv.memory.totalGB} GB free`)}</span>
                              </div>
                            </div>
                            <div className={'local-mt-env-pill ' + (localMtEnv.disk.freeGB >= 6 ? 'ok' : 'warn')}>
                              <HardDrive size={13} />
                              <div>
                                <b>{t('模型盘剩余', 'Free Disk')}</b>
                                <span>{`${localMtEnv.disk.freeGB} GB`}</span>
                              </div>
                            </div>
                            <div className={'local-mt-env-pill ' + (localMtEnv.runtime.installed ? 'ok' : 'err')}>
                              <Terminal size={13} />
                              <div>
                                <b>{t('本地运行时', 'Local Runtime')}</b>
                                <span>
                                  {localMtEnv.runtime.installed
                                    ? (localMtEnv.runtime.serviceRunning
                                        ? `Ollama ${localMtEnv.runtime.version} · ${t('服务在线', 'Online')}`
                                        : `Ollama ${localMtEnv.runtime.version} · ${t('待命（点击部署自动拉起）', 'Standby (auto-starts)')}`)
                                    : t('未安装 Ollama', 'Ollama not installed')}
                                </span>
                              </div>
                            </div>
                          </div>

                          {!localMtEnv.runtime.installed && (
                            <div className="notice warning" style={{ margin: '0 0 10px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                              <span>{t('预检提示：本机尚未检测到 Ollama 本地推理引擎。请先下载安装 Ollama（约 1 分钟），安装后点击右上角「重新体检」即可一键部署任意轻量快译模型。', 'Pre-flight notice: Ollama runtime was not detected on this computer. Install Ollama first, then click "Re-check" to deploy any local model in 1 click.')}</span>
                              <a className="button compact" href={localMtEnv.runtime.downloadUrl} target="_blank" rel="noreferrer">
                                <ExternalLink size={12} />
                                <span>{t('下载 Ollama', 'Get Ollama')}</span>
                              </a>
                            </div>
                          )}

                          {deployProgress && (
                            <div className="local-mt-progress-box" role="status">
                              <div className="local-mt-progress-top">
                                <span>
                                  <LoaderCircle size={13} className="spin" />
                                  {lang === 'en' ? deployProgress.detailEn : deployProgress.detailZh}
                                </span>
                                <button type="button" className="button compact" onClick={() => void handleCancelLocalDeploy()}>
                                  {t('取消', 'Cancel')}
                                </button>
                              </div>
                              <div className="local-mt-progress-track">
                                <div className="local-mt-progress-fill" style={{ width: `${Math.max(4, Math.min(100, deployProgress.percent))}%` }} />
                              </div>
                            </div>
                          )}

                          <div className="local-mt-model-list">
                            {localMtEnv.catalog.map(item => {
                              const compat = item.compatibility;
                              const isRecommended = localMtEnv.recommendedTag === item.tag;
                              const isCurrentlyActive = Boolean(
                                transInfo?.usingDedicated &&
                                transInfo.baseUrl.includes('11434') &&
                                normalizeTagCompare(transInfo.model) === normalizeTagCompare(item.tag) &&
                                localMtEnv.runtime.serviceRunning
                              );
                              const isThisDeploying = deployingTag === item.tag;
                              return (
                                <div key={item.id} className={'local-mt-model-row tier-' + compat.tier + (isCurrentlyActive ? ' is-active' : '')}>
                                  <div className="local-mt-model-info">
                                    <div className="local-mt-model-title">
                                      <strong>{lang === 'en' ? item.nameEn : item.nameZh}</strong>
                                      {isRecommended && <span className="local-mt-badge rec">{t('本机推荐', 'Recommended')}</span>}
                                      {compat.alreadyInstalled && <span className="local-mt-badge cached">{t('本地已缓存', 'Cached')}</span>}
                                      {isCurrentlyActive && <span className="local-mt-badge active">{t('当前生效', 'Active')}</span>}
                                    </div>
                                    <div className="local-mt-model-meta">
                                      <code>{item.tag}</code>
                                      <span>· {item.paramsLabel} · ~{item.diskGB} GB · {lang === 'en' ? item.sourceLabelEn : item.sourceLabelZh}</span>
                                    </div>
                                    <small className="local-mt-model-desc">{lang === 'en' ? item.descEn : item.descZh}</small>
                                    <small className={'local-mt-verdict ' + compat.tier}>
                                      {compat.tier === 'blocked' ? '✕ ' : '✓ '}
                                      {lang === 'en' ? compat.reasonEn : compat.reasonZh}
                                    </small>
                                  </div>
                                  <div className="local-mt-model-act">
                                    <button
                                      type="button"
                                      className={'button compact ' + (compat.canDeploy && !isCurrentlyActive ? 'primary' : '')}
                                      disabled={!compat.canDeploy || !!deployingTag || busy}
                                      title={lang === 'en' ? compat.reasonEn : compat.reasonZh}
                                      onClick={() => void handleOneClickLocalDeploy(item.tag)}
                                    >
                                      {isThisDeploying ? <LoaderCircle size={13} className="spin" /> : isCurrentlyActive ? <Check size={13} /> : <Download size={13} />}
                                      <span>
                                        {isThisDeploying
                                          ? t('部署中…', 'Deploying…')
                                          : isCurrentlyActive
                                            ? t('重新预热校验', 'Re-verify')
                                            : compat.canDeploy
                                              ? (compat.alreadyInstalled
                                                  ? t('一键启动并启用', 'Instant Start & Use')
                                                  : t('一键部署并启用', '1-Click Deploy'))
                                              : t('预检未通过', 'Pre-flight Blocked')}
                                      </span>
                                    </button>
                                  </div>
                                </div>
                              );
                            })}
                          </div>

                          <div className="local-mt-custom-row">
                            <input
                              type="text"
                              value={customLocalTag}
                              disabled={!localMtEnv.runtime.installed || !!deployingTag || busy}
                              onChange={e => setCustomLocalTag(e.target.value)}
                              placeholder={t('也可输入任意 Ollama / ModelScope 模型标签（如 qwen2.5:1.5b 或 modelscope.cn/...）', 'Or enter any Ollama / ModelScope tag (e.g. qwen2.5:1.5b)')}
                              aria-label={t('自定义本地模型标签', 'Custom local model tag')}
                            />
                            <button
                              type="button"
                              className="button compact"
                              disabled={!localMtEnv.runtime.installed || !customLocalTag.trim() || !!deployingTag || busy}
                              onClick={() => void handleOneClickLocalDeploy(customLocalTag)}
                            >
                              <Download size={12} />
                              <span>{t('预检并部署', 'Check & Deploy')}</span>
                            </button>
                          </div>
                        </>
                      ) : (
                        <div className="local-mt-loading">
                          <LoaderCircle size={15} className="spin" />
                          <span>{t('正在检查本机 GPU 显存、内存、磁盘与本地推理引擎状态…', 'Inspecting GPU VRAM, RAM, disk space, and local runtime…')}</span>
                        </div>
                      )}
                    </section>
                  )}

                  {showEndpointForm && (
                    <>
                  <div className="cgpt-preset-block">
                    <span className="cgpt-field-caption">
                      {isTrans
                        ? t('云端低延迟快译推荐预设（点击填入或一键切换）', 'Recommended Cloud Low-Latency Fast MT Presets (click to fill or switch)')
                        : t('快速切换推荐模型（各模型独立保存专属 API Key，带 ✓ 点击即切换）', 'Quick Model Switcher (each model stores its own API key; ✓ switches in 1 click)')}
                    </span>
                    <div className="bench-pills">
                      {presetsList.map(item => {
                        const pid = profileKeyOf(item.baseUrl, item.model);
                        const saved = savedProfiles.find(p => p.id === pid);
                        const isFormSelected = formProfileId === pid;
                        return (
                          <button
                            key={pid}
                            type="button"
                            disabled={busy}
                            className={'lineage-chip model-preset-chip ' + (isFormSelected ? 'active-bm ' : '') + (saved?.configured ? 'is-saved' : '')}
                            title={saved?.hasKey
                              ? t(`${item.label} · 已独立保存密钥，点击直接切换`, `${item.label} · API key saved; click to switch`)
                              : t(`${item.label} · 点击填入推荐参数`, `${item.label} · Click to fill preset parameters`)}
                            onClick={() => void selectModelChoice({
                              baseUrl: item.baseUrl,
                              model: item.model,
                              wireApi: item.wireApi,
                              effort: item.effort,
                              requiresKey: !item.baseUrl.includes('127.0.0.1')
                            })}
                          >
                            {saved?.configured && <Check size={12} className="preset-saved-check" />}
                            <span>{item.label}</span>
                          </button>
                        );
                      })}
                    </div>

                    {customSavedProfiles.length > 0 && (
                      <div className="custom-profiles-block">
                        <span className="cgpt-field-caption">{t('已保存的自定义模型配置', 'Saved Custom Model Profiles')}</span>
                        <div className="bench-pills">
                          {customSavedProfiles.map(prof => {
                            const hostLabel = (() => { try { return new URL(prof.baseUrl).host; } catch { return prof.baseUrl; } })();
                            const isFormSelected = formProfileId === prof.id;
                            return (
                              <span key={prof.id} className={'lineage-chip saved-profile-pill ' + (isFormSelected ? 'active-bm' : '')}>
                                <button
                                  type="button"
                                  className="saved-profile-main"
                                  disabled={busy}
                                  title={`${prof.model} @ ${prof.baseUrl}`}
                                  onClick={() => void selectModelChoice({
                                    baseUrl: prof.baseUrl,
                                    model: prof.model,
                                    wireApi: prof.wireApi,
                                    effort: prof.reasoningEffort,
                                    requiresKey: prof.requiresApiKey
                                  })}
                                >
                                  {prof.configured && <Check size={12} className="preset-saved-check" />}
                                  <span>{prof.model}</span>
                                  <small>{hostLabel}</small>
                                </button>
                                <button
                                  type="button"
                                  className="saved-profile-del"
                                  disabled={busy}
                                  aria-label={t(`删除配置 ${prof.model}`, `Remove profile ${prof.model}`)}
                                  title={t('移除此保存的模型配置', 'Remove this saved model profile')}
                                  onClick={() => void removeSavedProfile(prof.id, prof.model)}
                                >
                                  <X size={11} />
                                </button>
                              </span>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>

                  <label>
                    {t('API 地址', 'API Base URL')}
                    <input aria-label={t('API 地址', 'API Base URL')} value={baseUrl} onChange={e => setBaseUrl(e.target.value)} placeholder="https://api.openai.com/v1" />
                  </label>
                  <label>
                    {t('模型名称', 'Model ID')}
                    <input aria-label={t('模型名称', 'Model ID')} value={model} onChange={e => setModel(e.target.value)} placeholder={t('填写服务商提供的模型 ID', 'Enter provider model ID')} />
                  </label>
                  <div className="provider-options">
                    <label>
                      {t('接口协议', 'Wire Protocol')}
                      <select aria-label={t('接口协议', 'Wire Protocol')} value={wireApi} onChange={e => setWireApi(e.target.value as Settings['wireApi'])}>
                        <option value="responses">Responses</option>
                        <option value="chat_completions">Chat Completions</option>
                      </select>
                    </label>
                    <label>
                      {t('默认推理强度', 'Reasoning Effort')}
                      <select aria-label={t('推理强度', 'Reasoning Effort')} value={effort} onChange={e => setEffort(e.target.value)}>
                        {['default', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh'].map(v => (
                          <option key={v} value={v}>{v === 'default' ? t('服务商默认', 'Provider default') : v}</option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <label>
                    <span className="api-key-label-row">
                      <span>API Key{!requiresKey && t('（可选）', ' (Optional)')}</span>
                      {formHasDedicatedKey ? (
                        <span className="key-status-group">
                          <span className="key-status-tag saved">{t('✓ 该模型已独立保存密钥', '✓ Dedicated key saved')}</span>
                          {!key && (
                            <button type="button" className="text-button key-clear-link" disabled={busy} onClick={() => void clearCurrentModelKey()}>
                              {t('清除', 'Clear')}
                            </button>
                          )}
                        </span>
                      ) : formCanReuseGatewayKey ? (
                        <span className="key-status-tag shared">{t('✓ 可复用同网关密钥（也可填独立密钥）', '✓ Can reuse gateway key')}</span>
                      ) : requiresKey ? (
                        <span className="key-status-tag empty">{t('当前模型尚未保存密钥', 'No key saved for this model')}</span>
                      ) : null}
                    </span>
                    <input
                      aria-label="API Key"
                      type="password"
                      autoComplete="off"
                      value={key}
                      onChange={e => setKey(e.target.value)}
                      placeholder={
                        formHasDedicatedKey
                          ? t('该模型密钥已独立保存在本机，留空直接使用（输入新值则更新）', 'Saved for this model; leave blank to keep (or type new key)')
                          : formCanReuseGatewayKey
                            ? t('留空将复用该 API 地址已存密钥，也可输入此模型独立密钥', 'Leave blank to reuse gateway key, or enter a dedicated key')
                            : t('请输入此模型的 API Key（按模型独立保存在本机 127.0.0.1）', 'Enter API key for this model (stored per-model on 127.0.0.1)')
                      }
                    />
                  </label>

                  <details className="provider-advanced">
                    <summary>
                      {t('高级连接选项', 'Advanced Connection Options')}
                      {formHasHeaders ? t(` · 已保存 ${formHeaderNames.length} 个请求头`, ` · ${formHeaderNames.length} custom headers`) : ''}
                    </summary>
                    <label>
                      {t('自定义请求头（JSON）', 'Custom Headers (JSON)')}
                      <textarea
                        aria-label={t('自定义请求头', 'Custom headers')}
                        spellCheck={false}
                        value={headers}
                        onChange={e => setHeaders(e.target.value)}
                        placeholder={formHasHeaders ? t(`已保存 ${formHeaderNames.join(', ')}；留空保留，输入 {} 清空`, `Saved ${formHeaderNames.join(', ')}; {} to clear`) : '{"X-Custom-Header": "value"}'}
                      />
                    </label>
                    <label className="provider-check">
                      <input type="checkbox" checked={requiresKey} onChange={e => setRequiresKey(e.target.checked)} />
                      <span>{t('此网关要求验证 API Key', 'This gateway requires an API Key')}</span>
                    </label>
                    {wireApi === 'responses' && (
                      <label className="provider-check">
                        <input type="checkbox" checked={storeResponses} onChange={e => setStoreResponses(e.target.checked)} />
                        <span>{t('允许服务端保存响应状态 (store)', 'Allow upstream response storage (store)')}</span>
                      </label>
                    )}
                    <label className="provider-check">
                      <input type="checkbox" checked={allowHttp} onChange={e => setAllowHttp(e.target.checked)} />
                      <span>{t('允许连接院内局域网非加密 HTTP 端点', 'Allow plain HTTP for intranet endpoints')}</span>
                    </label>
                  </details>
                    </>
                  )}
                </div>

                {(showEndpointForm || message) && (
                  <div className="cgpt-model-footer">
                    {message && <div role="status" className={'notice ' + (failed ? 'warning' : 'success')}>{localizeServerText(message, lang)}</div>}
                    {showEndpointForm && (
                      <div className="modal-actions">
                        <button type="button" className="button" disabled={busy} onClick={() => void save(true)}>
                          {t('保存并测试', 'Save & Test')}
                        </button>
                        <button type="button" className="button primary" disabled={busy} onClick={() => void save(false)}>
                          {busy ? <LoaderCircle className="spin" size={15} /> : <Check size={15} />}
                          {isTrans ? t('保存并启用', 'Save & Enable') : t('保存连接', 'Save')}
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })()}

          {tab === 'agents' && (() => {
            const apiUrl = acriInfo?.apiBaseUrl || window.location.origin || 'http://127.0.0.1:4311';
            const projId = state?.project?.id || acriInfo?.activeProjectId || '__active__';
            const projName = state?.project?.name || acriInfo?.activeProjectName || 'Active Clinical Project';
            const toolTotal = acriInfo?.toolCount || 59;
            const nodeBin = acriInfo?.runtime?.nodeBin || 'node';
            const mcpPath = acriInfo?.runtime?.mcpServerPath || 'server/mcp.mjs';

            const takeoverPrompt = lang === 'en'
              ? [
                  `Take over my running local ClinSaber clinical research workstation (${apiUrl}, active project: "${projName}", project ID: "${projId}").`,
                  `1. Run GET ${apiUrl}/api/tools?project=${projId} to discover all ${toolTotal} six-library tool JSON schemas and ACRI clinical rigor invariants.`,
                  `2. Invoke tools via POST ${apiUrl}/api/tools/<toolName> with headers "Content-Type: application/json" and "x-clinsaber-project: ${projId}" (start with workspace_read; if creating a new project via project_create, pass your current workspace directory as project_dir so manuscripts/files live directly in your project folder and statistical analyses live in Statistical_Analyses/). Every edit updates my live ClinSaber client canvas in real time via SSE.`,
                  `3. Enforce ACRI guardrails: audit independent patient units before inferential P-values (data_clean_and_precipitate), persist intermediate/derived tables with Git commits, respect schema_only zero row-level PHI egress, and bind R runId snapshots to bilingual manuscripts (.csmd) and PPTX slides.`,
                  `My research task: [Describe your goal here, e.g., deduplicate the active cohort, run SCI Table 1 and survival analysis, and update the bilingual draft]`
                ].join('\n')
              : [
                  `请连接并实时操控我本机正在运行的 ClinSaber 临床科研工作站（${apiUrl}，当前项目：「${projName}」，Project ID：${projId}）。`,
                  `1. 先请求 GET ${apiUrl}/api/tools?project=${projId} 自动发现全部 ${toolTotal} 个六库工具 Schema 与 ACRI 临床科研护栏规范；`,
                  `2. 通过 POST ${apiUrl}/api/tools/<toolName>（请求头带 Content-Type: application/json 与 x-clinsaber-project: ${projId}，先调 workspace_read；若需调用 project_create 新建项目，请将你当前所在工作区文件夹绝对路径传入 project_dir，使项目文稿原位直读该目录、统计分析落盘在 Statistical_Analyses/）直接驱动客户端画布实时刷新；`,
                  `3. 严格执行 ACRI 四大铁律：计算推断性 P 值前先核查独立患者单元防伪重复（data_clean_and_precipitate）、主动沉淀中间表与派生表并提交内置 Git、遵守 schema_only 零患者明细出域、统计快照保血缘同步至双语文稿（.csmd）与 PPTX。`,
                  `我的具体科研任务是：【在此输入需求，例如：对当前项目数据表完成独立患者去重，运行 SCI 三线基线表与生存分析，并同步更新双语初稿】`
                ].join('\n');

            const mcpEnv = { CLINSABER_API_URL: apiUrl, CLINSABER_PROJECT_ID: projId };
            const windowsRuntime = /^(?:[a-z]:[\\/]|\\\\)/i.test(nodeBin);
            const quoteShellArg = (value: string) => `'${value.replaceAll("'", windowsRuntime ? "''" : "'\"'\"'")}'`;
            const claudeEnv = Object.entries(mcpEnv).map(([name, value]) => quoteShellArg(`${name}=${value}`));
            const manifestUrl = `${apiUrl}/api/acri/manifest`;
            const setupPrompt = [
              t(
                `请实际配置你当前使用的本机客户端，把正在运行的 ClinSaber 添加为持久的本机 STDIO MCP 服务。先读取 ${manifestUrl}，用返回的 runtime.nodeBin 启动 runtime.mcpServerPath。将 CLINSABER_API_URL 设为清单的 apiBaseUrl，将 CLINSABER_PROJECT_ID 设为 ${projId}。`,
                `Configure the current local client to connect to my running ClinSaber as a persistent STDIO MCP server. Fetch ${manifestUrl} and launch runtime.mcpServerPath with runtime.nodeBin from the manifest. Set CLINSABER_API_URL to apiBaseUrl and CLINSABER_PROJECT_ID to ${projId}.`
              ),
              t(
                '按当前客户端使用 codex mcp add、agy mcp add 或 claude mcp add --transport stdio。也可以合并到该客户端的 MCP 配置。已有 ClinSaber 条目时，沿用它的名称和作用域，保留其他设置。新增时用 clinsaber。',
                'Use codex mcp add, agy mcp add, or claude mcp add --transport stdio for your current client, or merge the entry into that client’s MCP settings. Reuse the name and scope of any existing ClinSaber entry and preserve other settings. Use clinsaber for a new entry.'
              ),
              t(
                '配置后通过客户端的 MCP 工具列表确认连接。验证只需要列出工具名称。告诉我配置位置和结果，以及是否需要重启客户端或开启新会话。',
                'Verify the connection through the client’s MCP tool list. Listing tool names is sufficient. Report where you saved the configuration, the result, and whether the client needs a restart or a new session.'
              )
            ].join('\n\n');
            const mcpSnippets = {
              agent: setupPrompt,
              codex: [
                '# ~/.codex/config.toml',
                '[mcp_servers.clinsaber]',
                `command = ${JSON.stringify(nodeBin)}`,
                `args = [${JSON.stringify(mcpPath)}]`,
                `env = { CLINSABER_API_URL = ${JSON.stringify(apiUrl)}, CLINSABER_PROJECT_ID = ${JSON.stringify(projId)} }`
              ].join('\n'),
              claude: `claude mcp add --env ${claudeEnv.join(' ')} --transport stdio clinsaber -- ${quoteShellArg(nodeBin)} ${quoteShellArg(mcpPath)}`,
              json: JSON.stringify({ mcpServers: { clinsaber: { command: nodeBin, args: [mcpPath], env: mcpEnv } } }, null, 2)
            };
            const mcpSetupHelp = {
              agent: t('把配置指令粘贴给本机的 Codex、Antigravity 或 Claude Code，由它按当前客户端完成注册。', 'Paste the setup instructions into your local Codex, Antigravity, or Claude Code session to register the server for that client.'),
              codex: t('在 Codex 桌面版的「设置 → MCP servers」添加 STDIO，也可合并下面的 TOML。同一宿主上的桌面版与 CLI 共用配置。', 'Add a STDIO server in Codex desktop under Settings → MCP servers, or merge the TOML below. The desktop app and CLI share configuration on the same host.'),
              claude: windowsRuntime
                ? t('在当前工作区的 PowerShell 中注册 Claude Code 的本机 STDIO 服务。', 'Run this in PowerShell from your workspace to register a local STDIO server for Claude Code.')
                : t('在当前工作区的终端中注册 Claude Code 的本机 STDIO 服务。', 'Run this in a terminal from your workspace to register a local STDIO server for Claude Code.'),
              json: t('把这一项合并到 Antigravity、Claude Desktop、Cursor 等客户端的 mcpServers 配置。', 'Merge this entry into the mcpServers configuration for Antigravity, Claude Desktop, Cursor, or another compatible client.')
            }[mcpSetup];
            const mcpCopySlot = `mcp:${mcpSetup}`;

            const mcpSnapshot = mcpLive || acriInfo?.mcp || state?.mcp || null;
            const mcpSessions = mcpSnapshot?.sessions || [];
            const mcpRecentSteps = mcpSnapshot?.recentSteps || [];
            const projectNameById = new Map((acriInfo?.projects || []).map(p => [p.id, p.name]));
            if (state?.project?.id) projectNameById.set(state.project.id, state.project.name);

            return (
              <div className="cgpt-rows cgpt-agent-bridge">
                <div className="cgpt-status-bar">
                  <span className="status-dot" />
                  <span>
                    {t(
                      `ACRI 接口已就绪：${apiUrl} · ${toolTotal} 个六库工具 · 当前联动项目「${projName}」`,
                      `ACRI Bridge Online: ${apiUrl} · ${toolTotal} tools · Active project "${projName}"`
                    )}
                  </span>
                </div>

                <div className="cgpt-bridge-card cgpt-mcp-live-card" role="status" aria-live="polite">
                  <div className="cgpt-bridge-head">
                    <div>
                      <strong>{t('已连接客户端与实时调用状态', 'Connected MCP Clients & Live Activity')}</strong>
                      <small>
                        {t(
                          '支持多个外部 MCP 客户端（1 对多）同时接入同一工作站；工具执行结果通过 SSE 实时同步至六库画布。',
                          'Multiple MCP hosts (1-to-N) can connect concurrently; tool mutations stream live onto the six-library canvas.'
                        )}
                      </small>
                    </div>
                    {mcpSessions.length > 0 ? (
                      <span className="cgpt-pill-ok cgpt-tabular-num">
                        {t(`已连接 ${mcpSessions.length} 个客户端`, `${mcpSessions.length} Connected`)}
                      </span>
                    ) : (
                      <span className="cgpt-kbd-hint cgpt-tabular-num">
                        {t('当前 0 个活跃连接', '0 Active Connections')}
                      </span>
                    )}
                  </div>

                  {mcpSessions.length > 0 ? (
                    <div className="cgpt-mcp-session-list">
                      {mcpSessions.map(sess => {
                        const targetLabel = !sess.projectId || sess.projectId === '__active__'
                          ? t(`跟随当前项目（${projName}）`, `Follows active project (${projName})`)
                          : (projectNameById.get(sess.projectId) || sess.projectId);
                        return (
                          <div key={sess.id} className={'cgpt-mcp-session-row' + (sess.activeTool ? ' is-running' : '')}>
                            <div className="cgpt-mcp-session-main">
                              {sess.activeTool ? (
                                <LoaderCircle size={13} className="spin cgpt-mcp-session-icon" aria-hidden="true" />
                              ) : (
                                <span className="status-dot" aria-hidden="true" />
                              )}
                              <strong>{sess.clientName}</strong>
                              {sess.clientVersion && <span className="cgpt-kbd-hint cgpt-tabular-num">v{sess.clientVersion}</span>}
                              <span className="cgpt-mcp-proto-tag">
                                {sess.transport === 'http' ? 'ACRI HTTP' : 'STDIO MCP'}
                              </span>
                            </div>
                            <div className="cgpt-mcp-session-meta cgpt-tabular-num">
                              <span>{t('项目：', 'Project: ')}{targetLabel}</span>
                              <span>·</span>
                              <span>{t(`累计调用 ${sess.callCount} 次`, `${sess.callCount} call(s)`)}</span>
                              {sess.activeToolLabel ? (
                                <>
                                  <span>·</span>
                                  <span className="cgpt-mcp-active-tool">
                                    {t(`正在执行：${sess.activeToolLabel}`, `Running: ${sess.activeToolLabel}`)}
                                  </span>
                                </>
                              ) : sess.lastToolLabel ? (
                                <>
                                  <span>·</span>
                                  <span>
                                    {t(`最近：${sess.lastToolLabel}`, `Last: ${sess.lastToolLabel}`)}
                                    {sess.lastToolAt ? ` (${formatCompactTime(sess.lastToolAt, lang)})` : ''}
                                  </span>
                                </>
                              ) : null}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="quiet-hint cgpt-mcp-empty">
                      {t(
                        '暂未检测到活跃的外部 MCP 会话。按下方任一方式在 Codex、Antigravity 或 Claude Code 中启动连接后，此处与顶栏状态胶囊会自动亮起。',
                        'No active MCP session detected yet. Once connected from Codex, Antigravity, or Claude Code using any snippet below, this panel and the topbar indicator light up automatically.'
                      )}
                    </p>
                  )}

                  {mcpRecentSteps.length > 0 && (
                    <div className="cgpt-mcp-recent-trace">
                      <div className="cgpt-mcp-trace-head">
                        {t('最近外部调用记录', 'Recent External Tool Calls')}
                      </div>
                      <ul className="cgpt-mcp-trace-list">
                        {mcpRecentSteps.slice().reverse().map(st => (
                          <li key={st.id} className={'st-' + st.status}>
                            <span className="cgpt-mcp-trace-badge">
                              {st.status === 'running'
                                ? t('执行中', 'Running')
                                : st.status === 'checkpoint'
                                  ? t('待核验', 'Pending')
                                  : st.status === 'error'
                                    ? t('异常', 'Error')
                                    : t('完成', 'Done')}
                            </span>
                            <strong>{st.clientName}</strong>
                            <span>{st.label}</span>
                            {st.detail && <small>· {st.detail}</small>}
                            <time className="cgpt-tabular-num">{formatCompactTime(st.at, lang)}</time>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>

                <div className="cgpt-bridge-card">
                  <div className="cgpt-bridge-head">
                    <div>
                      <strong>{t('通过 HTTP 使用当前项目', 'Use the current project over HTTP')}</strong>
                      <small>
                        {t(
                          '把接管指令粘贴给能访问本机的智能体，再描述这次要做的研究任务。',
                          'Paste the connection prompt into an agent with access to this computer and describe the research task for this session.'
                        )}
                      </small>
                    </div>
                    <button
                      type="button"
                      className="button primary compact"
                      onClick={() => void copySnippet('prompt', takeoverPrompt)}
                    >
                      {copiedSlot === 'prompt' ? <Check size={13} /> : <Copy size={13} />}
                      {copiedSlot === 'prompt' ? t('已复制', 'Copied') : copiedSlot === 'error:prompt' ? t('重试复制', 'Retry Copy') : t('复制接管指令', 'Copy Connection Prompt')}
                    </button>
                  </div>
                  <pre className="cgpt-bridge-pre cgpt-bridge-prompt">{takeoverPrompt}</pre>
                </div>

                <div className="cgpt-bridge-card">
                  <div className="cgpt-bridge-head">
                    <div>
                      <strong>{t('保存为 MCP 服务', 'Save as an MCP server')}</strong>
                    </div>
                    <button
                      type="button"
                      className="button compact"
                      onClick={() => void copySnippet(mcpCopySlot, mcpSnippets[mcpSetup])}
                    >
                      {copiedSlot === mcpCopySlot ? <Check size={13} /> : <Copy size={13} />}
                      {copiedSlot === mcpCopySlot ? t('已复制', 'Copied')
                        : copiedSlot === `error:${mcpCopySlot}` ? t('重试复制', 'Retry Copy')
                        : mcpSetup === 'agent' ? t('复制配置指令', 'Copy Setup Prompt') : t('复制 MCP 配置', 'Copy MCP Config')}
                    </button>
                  </div>

                  <div className="cgpt-segmented cgpt-host-tabs" role="group" aria-label={t('MCP 配置方式', 'MCP setup method')}>
                    {([
                      ['agent', t('交给智能体配置', 'Ask Agent to Set Up')],
                      ['codex', 'Codex'],
                      ['claude', 'Claude Code'],
                      ['json', t('AGY / 客户端 JSON', 'AGY / Client JSON')]
                    ] as const).map(([method, label]) => (
                      <button key={method} type="button" aria-pressed={mcpSetup === method}
                        className={mcpSetup === method ? 'active' : ''} onClick={() => setMcpSetup(method)}>
                        {label}
                      </button>
                    ))}
                  </div>

                  <small className="cgpt-bridge-help">{mcpSetupHelp}</small>
                  <pre className={mcpSetup === 'agent' ? 'cgpt-bridge-pre cgpt-bridge-prompt' : 'cgpt-bridge-pre'}>{mcpSnippets[mcpSetup]}</pre>
                </div>
              </div>
            );
          })()}

          {tab === 'privacy' && (
            <div className="cgpt-rows">
              <div className="cgpt-row">
                <div className="cgpt-row-info">
                  <strong>{t('本地优先患者隐私边界', 'Local-First PHI Sovereignty')}</strong>
                  <small>{t('所有原始数据表、R 统计快照与内置 Git 历史均存储于本机，不上传商业云端', 'All cohort tables, R snapshots, and Git history stay strictly on 127.0.0.1')}</small>
                </div>
                <span className="cgpt-pill-ok">127.0.0.1 {t('本机隔离', 'Local Only')}</span>
              </div>

              <div className="cgpt-subsection">
                <strong>{t('院内/私有数据库 AI 脱敏访问控制', 'Private Database AI Access Control')}</strong>
                <small>{t('开启「仅字段结构 (Schema-Only)」后，云端大模型仅能看到列名与本地 R 汇总结果，逐行患者明细 0 外发。', 'In Schema-Only mode, cloud LLMs receive column schemas and aggregated R outputs only—zero raw patient rows leave 127.0.0.1.')}</small>
                {privateSources.length > 0 && onAction ? (
                  <div className="cgpt-source-list">
                    {privateSources.map(src => (
                      <div key={src.id} className="cgpt-source-row">
                        <span>{src.name}</span>
                        <select
                          className="cgpt-inline-select"
                          value={src.privacyMode === 'schema_only' ? 'schema_only' : 'full'}
                          onChange={e => {
                            void onAction({ action: 'protection', kind: 'source', id: src.id, privacyMode: e.target.value })
                              .catch(err => onError((err as Error).message));
                          }}
                        >
                          <option value="schema_only">{t('Schema-Only 脱敏（明细不出域）', 'Schema-Only (Zero Row Exposure)')}</option>
                          <option value="full">{t('允许 AI 读取明细行', 'Allow AI Row Inspection')}</option>
                        </select>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="quiet-hint">{t('当前暂无私有数据库，导入私有 Excel/CSV 后可在此统一管控脱敏权限。', 'No private databases yet. Imported private cohorts will appear here.')}</p>
                )}
              </div>
            </div>
          )}

          {tab === 'about' && (
            <div className="cgpt-rows">
              <div className="cgpt-row">
                <div className="cgpt-row-info">
                  <strong>ClinSaber</strong>
                  <small>{t('临床医生的 AI 原生科研工作站 (Clinician-centered Stateful Agent for Bilingual, Evidence-verified Research)', 'AI-Native Clinician Research Workstation & Stateful Harness')}</small>
                </div>
                <span className="cgpt-kbd-hint">v{appVersion}</span>
              </div>
              <DesktopServices />

              <div className="cgpt-row">
                <div className="cgpt-row-info">
                  <strong>{t('统计与版本计算内核', 'Biostatistics & VCS Kernel')}</strong>
                  <small>{t('内置便携 R 统计引擎、SQLite 零配置表引擎与单元格级/行级 Git 版本库', 'Portable R Engine · Built-in SQLite · Cell & Line-Level SHA-1 Git')}</small>
                </div>
                <span className="cgpt-pill-ok">{t('运行正常', 'Online')}</span>
              </div>

              <div className="cgpt-row">
                <div className="cgpt-row-info">
                  <strong>{t('ACRI 外部智能体与 MCP 桥接', 'ACRI External Agent & MCP Bridge')}</strong>
                  <small>{t('支持 Codex、Claude Code、DeepSeek Harness 一段话直控本客户端或作为 MCP 插件挂载', 'Drive this live client from Codex, Claude Code, or DeepSeek harnesses via prompt or MCP')}</small>
                </div>
                <button type="button" className="button compact" onClick={() => setTab('agents')}>
                  <Terminal size={13} />{t('查看接管配置', 'Open Bridge')}
                </button>
              </div>

              {state && (
                <div className="cgpt-row">
                  <div className="cgpt-row-info">
                    <strong>{t(`当前项目「${state.project.name}」资产总览`, `Active Project "${state.project.name}"`)}</strong>
                    <small>{t('六大常驻库实时持久化计数', 'Live asset counts across the six interconnected libraries')}</small>
                  </div>
                  <span className="cgpt-kbd-hint">
                    {t(
                      `${state.tables.length} 表 · ${state.literature.length} 文献 · ${state.analyses.length} 统计 · ${state.documents.length + state.files.length} 文稿`,
                      `${state.tables.length} Tables · ${state.literature.length} Papers · ${state.analyses.length} Stats · ${state.documents.length + state.files.length} Docs`
                    )}
                  </span>
                </div>
              )}

              <div className="cgpt-row">
                <div className="cgpt-row-info">
                  <strong>{t('版权归属 (Copyright)', 'Copyright')}</strong>
                  <small>{t('© 2026 PandaMed Team 保留所有权利（All Rights Reserved）', '© 2026 PandaMed Team. All rights reserved.')}</small>
                </div>
                <span className="cgpt-kbd-hint">PandaMed</span>
              </div>

              <div className="cgpt-row">
                <div className="cgpt-row-info">
                  <strong>{t('学术科研非商业开源协议', 'Academic Non-Commercial License')}</strong>
                  <small>
                    {t(
                      '基于 PolyForm Noncommercial 1.0.0 许可协议：面向学术与临床医学科研、教学免费开源；未经 PandaMed 书面授权，严禁任何商业销售、收费云托管或商业化衍生分发。',
                      'PolyForm Noncommercial 1.0.0: Free and open-source for academic & clinical research and education. Commercial sale, paid SaaS hosting, or commercial distribution is prohibited without prior written authorization from PandaMed.'
                    )}
                  </small>
                </div>
                <span className="cgpt-pill-ok">{t('科研免费 · 禁商用', 'Non-Commercial')}</span>
              </div>
            </div>
          )}
        </div>
      </div>
    </dialog>
  );
}

interface FormField { name: string; label: string; placeholder?: string; defaultValue?: string; options?: string[][]; optional?: boolean }
export function SimpleForm({ title, fields, submitLabel, onClose, onSubmit, onError }: { title: string; fields: FormField[]; submitLabel?: string; onClose: () => void; onSubmit: (b: Record<string, string>) => Promise<void>; onError: (s: string) => void }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form
        className="modal"
        onClick={e => e.stopPropagation()}
        onSubmit={e => {
          e.preventDefault(); setBusy(true);
          const result: Record<string, string> = {};
          new FormData(e.currentTarget).forEach((v, k) => { result[k] = String(v); });
          void onSubmit(result).catch(err => onError(err.message)).finally(() => setBusy(false));
        }}
      >
        <div className="modal-title"><h2>{title}</h2><button className="icon-button" type="button" onClick={onClose} aria-label={t('关闭', 'Close')}><X size={18} /></button></div>
        {fields.map(f => (
          <label key={f.name}>
            {f.label}
            {f.options
              ? <select name={f.name} defaultValue={f.defaultValue}>{f.options.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
              : <input name={f.name} defaultValue={f.defaultValue} placeholder={f.placeholder} required={!f.optional} />}
          </label>
        ))}
        <div className="modal-actions"><button type="button" className="button" onClick={onClose}>{t('取消', 'Cancel')}</button><button className="button primary" disabled={busy}>{submitLabel || t('保存', 'Save')}</button></div>
      </form>
    </div>
  );
}

export function PaperDialog({ scope, folderId, addToProject, onClose, onAdded, onError }: { scope: string; folderId: string | null; addToProject: boolean; onClose: () => void; onAdded: (paper: Paper) => void; onError: (s: string) => void }) {
  const { t } = useI18n();
  const [mode, setMode] = useState<'pubmed' | 'zotero' | 'bib' | 'manual'>('pubmed');
  const [query, setQuery] = useState('WHO CNS5 glioma IDH CDKN2A');
  const [results, setResults] = useState<Paper[]>([]);
  const [busy, setBusy] = useState(false);

  // Local Zotero state
  const [zoteroInfo, setZoteroInfo] = useState<ZoteroStatus | null>(null);
  const [zoteroLoading, setZoteroLoading] = useState(false);
  const [zoteroCol, setZoteroCol] = useState('');
  const [zoteroQuery, setZoteroQuery] = useState('');
  const [zoteroPreview, setZoteroPreview] = useState<Paper[]>([]);

  // BibTeX / RIS / CSL-JSON state
  const [bibText, setBibText] = useState('');
  const bibFileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (mode !== 'zotero') return;
    let alive = true;
    setZoteroLoading(true);
    api<ZoteroStatus>(scope + '/literature/zotero')
      .then(info => {
        if (!alive) return;
        setZoteroInfo(info);
        if (info.available) {
          void previewZotero(zoteroCol, zoteroQuery);
        }
      })
      .catch(e => { if (alive) onError((e as Error).message); })
      .finally(() => { if (alive) setZoteroLoading(false); });
    return () => { alive = false; };
  }, [mode, scope]);

  async function previewZotero(collectionKey: string, q: string) {
    setBusy(true);
    try {
      const res = await api<{ items: Paper[] }>(scope + '/literature/zotero', 'POST', {
        mode: 'preview',
        collectionKey,
        query: q,
        limit: 80
      });
      setZoteroPreview(res.items || []);
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function syncZoteroCollection() {
    setBusy(true);
    try {
      const res = await api<{ importedCount: number; papers: Paper[] }>(scope + '/literature/zotero', 'POST', {
        mode: 'sync',
        collectionKey: zoteroCol,
        query: zoteroQuery,
        limit: 120,
        addToProject,
        folderId
      });
      if (res.papers?.[0]) onAdded(res.papers[0]);
      onClose();
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function importBibContent() {
    if (!bibText.trim()) return;
    setBusy(true);
    try {
      const res = await api<{ importedCount: number; papers: Paper[] }>(scope + '/literature/import', 'POST', {
        content: bibText,
        addToProject,
        folderId
      });
      if (res.papers?.[0]) onAdded(res.papers[0]);
      onClose();
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function search() {
    setBusy(true);
    try { setResults(await api<Paper[]>(scope + '/literature/search?q=' + encodeURIComponent(query))); }
    catch (e) { onError((e as Error).message); }
    finally { setBusy(false); }
  }

  async function add(p: Partial<Paper>) {
    try {
      const paper = await api<Paper>(scope + '/literature', 'POST', { ...p, addToProject, folderId });
      onAdded(paper);
      onClose();
    } catch (e) { onError((e as Error).message); }
  }

  if (mode === 'manual') {
    return (
      <SimpleForm
        title={t('手动录入标准题录与摘要', 'Manual Reference & Abstract Entry')}
        fields={[
          { name: 'title', label: t('完整文献题名', 'Full Title') },
          { name: 'authors', label: t('作者列表（如 Brat DJ, Aldape K）', 'Authors') },
          { name: 'year', label: t('发表年份', 'Year') },
          { name: 'journal', label: t('期刊 / 指南名称', 'Journal / Guideline') },
          { name: 'doi', label: 'DOI', optional: true },
          { name: 'pmid', label: 'PMID', optional: true },
          { name: 'abstract', label: t('论文摘要 (Abstract)', 'Abstract'), optional: true },
          { name: 'evidenceTier', label: t('证据属性', 'Evidence Tier'), options: [['in_use', t('临床/指南在用标准 (In-Use)', 'Clinical Guideline / In-Use')], ['exploratory', t('前沿/在野探索研究 (Exploratory)', 'Exploratory Research')]] },
          { name: 'status', label: t('纳入状态', 'Status'), options: [['included', t('纳入本研究', 'Included')], ['pending', t('待核验评估', 'Pending')], ['excluded', t('已排除', 'Excluded')]] }
        ]}
        onClose={onClose}
        onSubmit={add}
        onError={onError}
      />
    );
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <section className="modal search-modal lit-hub-modal" role="dialog" aria-modal="true" aria-label={t('文献题录与 Zotero 中心', 'Literature & Zotero Hub')} onClick={e => e.stopPropagation()}>
        <div className="modal-title">
          <h2>{t('添加文献题录 · PubMed / Zotero / BibTeX', 'Add References · PubMed / Zotero / BibTeX')}</h2>
          <button className="icon-button" onClick={onClose} aria-label={t('关闭', 'Close')}><X size={18} /></button>
        </div>

        <div className="cgpt-segmented lit-hub-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={mode === 'pubmed'} className={mode === 'pubmed' ? 'active' : ''} onClick={() => setMode('pubmed')}>
            {t('PubMed / DOI 检索', 'PubMed / DOI')}
          </button>
          <button type="button" role="tab" aria-selected={mode === 'zotero'} className={mode === 'zotero' ? 'active' : ''} onClick={() => setMode('zotero')}>
            {t('本机 Zotero 直连', 'Local Zotero')}
          </button>
          <button type="button" role="tab" aria-selected={mode === 'bib'} className={mode === 'bib' ? 'active' : ''} onClick={() => setMode('bib')}>
            {t('导入 .bib / .ris', 'Import .bib / .ris')}
          </button>
          <button type="button" role="tab" className="" onClick={() => setMode('manual')}>
            {t('手动录入', 'Manual')}
          </button>
        </div>

        {mode === 'pubmed' && (
          <>
            <form className="literature-search" onSubmit={e => { e.preventDefault(); void search(); }}>
              <Search size={16} />
              <input aria-label={t('PubMed 检索词', 'PubMed query')} placeholder={t('输入关键词、DOI 或 PMID（自动抓取题录与英文摘要）…', 'Keywords, DOI, or PMID (fetches citation & abstract)…')} value={query} onChange={e => setQuery(e.target.value)} />
              <button className="button primary" disabled={busy}>{busy ? <LoaderCircle className="spin" size={15} /> : t('检索', 'Search')}</button>
            </form>
            <div className="search-results">
              {results.map((p, i) => (
                <div key={p.id || i} className="lit-search-card">
                  <div className="lit-cite-head">
                    <span className="cite-key-badge">{p.shortCite || `${p.authors?.split(',')[0] || 'Ref'}, ${p.year || ''}`}</span>
                    <i>{p.journal}</i>
                    {p.pmid && <small>PMID: {p.pmid}</small>}
                    {p.doi && <small>DOI: {p.doi}</small>}
                  </div>
                  <h3>{p.title}</h3>
                  {p.abstract && <p className="lit-abstract-snippet">{p.abstract}</p>}
                  <div className="lit-card-foot">
                    <span>{p.authors}</span>
                    <button className="button compact primary" onClick={() => void add({ ...p, status: 'included' })}><Plus size={13} />{t('纳入文献库', 'Add Reference')}</button>
                  </div>
                </div>
              ))}
              {!results.length && <div className="search-empty"><BookOpen size={28} /><p>{t('实时检索 PubMed / Crossref 标准题录与结构化摘要（Abstract）。', 'Search PubMed & Crossref citations with structured abstracts.')}</p></div>}
            </div>
          </>
        )}

        {mode === 'zotero' && (
          <div className="zotero-sync-pane">
            {zoteroLoading ? (
              <div className="search-empty"><LoaderCircle size={24} className="spin" /><p>{t('正在探测本机 Zotero 题录库…', 'Detecting local Zotero library…')}</p></div>
            ) : !zoteroInfo?.available ? (
              <div className="search-empty">
                <BookOpen size={28} />
                <p>{t('未在默认路径检测到本机 Zotero 数据库（~/Zotero/zotero.sqlite）。您可直接切换到「导入 .bib / .ris」导入 Zotero 导出的题录文件。', 'Local Zotero database (~/Zotero/zotero.sqlite) not found. Switch to "Import .bib / .ris" to load exported Zotero files.')}</p>
              </div>
            ) : (
              <>
                <div className="cgpt-status-bar" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span className="status-dot" />
                    <span>
                      {t(
                        `已连接本机 Zotero（共 ${zoteroInfo.totalItems} 篇题录 · ${zoteroInfo.collections.length} 个文献夹，只读快照零锁冲突）`,
                        `Connected to local Zotero (${zoteroInfo.totalItems} items · ${zoteroInfo.collections.length} collections · read-only snapshot)`
                      )}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="button compact"
                    disabled={busy}
                    title={t('通过 127.0.0.1:23119 Zotero Connector 将当前项目文献直接推入运行中的 Zotero 客户端', 'Push active project papers directly into running Zotero 7 Desktop via 127.0.0.1:23119')}
                    onClick={async () => {
                      setBusy(true);
                      try {
                        const res = await api<{ pushedCount: number }>(`${scope}/literature/zotero-push`, 'POST', {});
                        setZoteroInfo(await api<ZoteroStatus>(`${scope}/literature/zotero`));
                        window.alert(t(`已推送 ${res.pushedCount} 篇项目文献至运行中的 Zotero 客户端。`, `Pushed ${res.pushedCount} project references to running Zotero Desktop.`));
                      } catch (e) {
                        onError((e as Error).message);
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    <Upload size={13} />
                    {zoteroInfo.connectorOnline
                      ? t('反向推入运行中的 Zotero (23119 在线)', 'Push to Live Zotero (23119 Online)')
                      : t('反向推入 Zotero 客户端', 'Push to Zotero Client')}
                  </button>
                </div>
                <div className="zotero-filter-bar">
                  <select
                    aria-label={t('选择 Zotero 文献夹', 'Select Zotero collection')}
                    value={zoteroCol}
                    onChange={e => { setZoteroCol(e.target.value); void previewZotero(e.target.value, zoteroQuery); }}
                  >
                    <option value="">{t(`全部 Zotero 馆藏 (${zoteroInfo.totalItems})`, `All Zotero Items (${zoteroInfo.totalItems})`)}</option>
                    {zoteroInfo.collections.map(c => (
                      <option key={c.key} value={c.key}>{c.pathName} ({c.itemCount})</option>
                    ))}
                  </select>
                  <input
                    aria-label={t('筛选 Zotero 题录', 'Filter Zotero items')}
                    placeholder={t('按题名/作者/摘要筛选…', 'Filter title/author/abstract…')}
                    value={zoteroQuery}
                    onChange={e => setZoteroQuery(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void previewZotero(zoteroCol, zoteroQuery); } }}
                  />
                  <button type="button" className="button" disabled={busy} onClick={() => void previewZotero(zoteroCol, zoteroQuery)}>
                    {t('筛选', 'Filter')}
                  </button>
                  <button type="button" className="button primary" disabled={busy || !zoteroPreview.length} onClick={() => void syncZoteroCollection()}>
                    {busy ? <LoaderCircle size={14} className="spin" /> : <Download size={14} />}
                    {t(`一键同步 (${zoteroPreview.length})`, `Sync (${zoteroPreview.length})`)}
                  </button>
                </div>
                <div className="search-results">
                  {zoteroPreview.map((p, idx) => (
                    <div key={p.zoteroKey || idx} className="lit-search-card">
                      <div className="lit-cite-head">
                        <span className="cite-key-badge">{p.shortCite || `${p.authors?.split(';')[0] || 'Ref'}, ${p.year || ''}`}</span>
                        <i>{p.journal}</i>
                        {p.abstract && <small className="abs-tag">{t('含摘要', 'Abstract')}</small>}
                        {p.doi && <small>DOI: {p.doi}</small>}
                      </div>
                      <h3>{p.title}</h3>
                      {p.abstract && <p className="lit-abstract-snippet">{p.abstract}</p>}
                      <div className="lit-card-foot">
                        <span>{p.authors}</span>
                        <button type="button" className="button compact" onClick={() => void add({ ...p, status: 'included' })}>
                          <Plus size={13} />{t('单篇导入', 'Import')}
                        </button>
                      </div>
                    </div>
                  ))}
                  {!zoteroPreview.length && <div className="search-empty"><p>{t('该文献夹下暂无匹配题录。', 'No matching items in this Zotero collection.')}</p></div>}
                </div>
              </>
            )}
          </div>
        )}

        {mode === 'bib' && (
          <div className="bib-import-pane">
            <div className="bib-import-toolbar">
              <span>{t('支持 Zotero / EndNote / PubMed 导出的 BibTeX (.bib)、RIS (.ris)、NBIB (.nbib) 或 CSL-JSON (.json)', 'Supports BibTeX (.bib), RIS (.ris), PubMed (.nbib), and Zotero CSL-JSON (.json)')}</span>
              <input
                ref={bibFileRef}
                hidden
                type="file"
                accept=".bib,.ris,.nbib,.json,.txt"
                onChange={e => {
                  const f = e.target.files?.[0];
                  if (f) void f.text().then(txt => setBibText(txt));
                  e.target.value = '';
                }}
              />
              <button type="button" className="button compact" onClick={() => bibFileRef.current?.click()}>
                <Upload size={13} />{t('选择本地题录文件', 'Choose File')}
              </button>
            </div>
            <textarea
              className="wide-input bib-textarea"
              rows={9}
              placeholder={'@article{capper2018dna,\n  title = {DNA methylation-based classification of central nervous system tumours},\n  author = {Capper, David and Jones, David T. W.},\n  journal = {Nature},\n  year = {2018},\n  doi = {10.1038/nature26000},\n  abstract = {...}\n}'}
              value={bibText}
              onChange={e => setBibText(e.target.value)}
            />
            <div className="modal-actions">
              <button type="button" className="button" onClick={onClose}>{t('取消', 'Cancel')}</button>
              <button type="button" className="button primary" disabled={busy || !bibText.trim()} onClick={() => void importBibContent()}>
                {busy ? <LoaderCircle size={14} className="spin" /> : <Check size={14} />}
                {t('解析并导入题录与摘要', 'Parse & Import References')}
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function SpreadsheetImportDialog({
  file,
  scope,
  projectId,
  projectName,
  defaultVisibility,
  defaultCollectionId,
  onClose,
  onImported,
  onError
}: {
  file: File;
  scope: string;
  projectId: string;
  projectName: string;
  defaultVisibility: 'project_only' | 'private' | 'public';
  defaultCollectionId: string | null;
  onClose: () => void;
  onImported: (result: Source & { projectTable?: ProjectTable }) => Promise<void>;
  onError: (s: string) => void;
}) {
  const { lang, t } = useI18n();
  const baseName = file.name.replace(/\.(xlsx|csv|tsv)$/i, '');
  const [name, setName] = useState(baseName);
  const [visibility, setVisibility] = useState<'project_only' | 'private' | 'public'>(defaultVisibility);
  const [allowAiRead, setAllowAiRead] = useState(false);
  const [linkToProject, setLinkToProject] = useState(true);
  const [sourceUrl, setSourceUrl] = useState('');
  const [inspectInfo, setInspectInfo] = useState<SpreadsheetInspectResult | null>(null);
  const [sheetName, setSheetName] = useState('');
  const [inspecting, setInspecting] = useState(true);
  const [busy, setBusy] = useState(false);
  const fileBase64Ref = useRef<string>('');
  const fileBufferRef = useRef<ArrayBuffer | null>(null);

  useEffect(() => {
    let live = true;
    setInspecting(true);
    file.arrayBuffer()
      .then(async buf => {
        fileBufferRef.current = buf;
        const b64 = arrayBufferToBase64(buf);
        fileBase64Ref.current = b64;
        const res = await api<SpreadsheetInspectResult>(scope + '/sources/inspect', 'POST', {
          filename: file.name,
          fileBase64: b64
        });
        if (!live) return;
        setInspectInfo(res);
        setSheetName(res.defaultSheet || res.sheets[0]?.name || '');
      })
      .catch(e => { if (live) onError((e as Error).message); })
      .finally(() => { if (live) setInspecting(false); });
    return () => { live = false; };
  }, [file, scope, onError]);

  const activeSheetInfo = inspectInfo?.sheets.find(s => s.name === sheetName) || inspectInfo?.sheets[0];

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form
        className="modal"
        aria-label={t('导入数据表格', 'Import data table')}
        onClick={e => e.stopPropagation()}
        onSubmit={e => {
          e.preventDefault();
          setBusy(true);
          void (async () => {
            const cleanName = name.trim() || baseName;
            if (visibility === 'project_only') {
              const buf = fileBufferRef.current || await file.arrayBuffer();
              const parsed = await parseClientSpreadsheet(buf, file.name, sheetName || undefined);
              if (!parsed.rows.length) {
                throw new Error(t('导入表格没有有效数据行。', 'The selected spreadsheet contains no valid data rows.'));
              }
              if (parsed.rows.length > 5000) {
                throw new Error(t('超过 5,000 行的大型主队列请归入「🔒 共享私有数据库」导入。', 'For cohorts exceeding 5,000 rows, please import into "🔒 Shared private database".'));
              }
              const precipitated = await apiRequest<{ source: Source; projectTable?: ProjectTable }>('/tools/data_precipitate_table', {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  'x-clinsaber-project': projectId
                },
                body: JSON.stringify({
                  name: cleanName,
                  stage: 'raw',
                  project_scoped: true,
                  privacy_mode: 'full',
                  fields: parsed.fields,
                  rows: parsed.rows,
                  origin_area: 'data',
                  transform: 'project_spreadsheet_upload'
                })
              });
              if (defaultCollectionId && precipitated.projectTable?.id) {
                await api('/catalog/action', 'POST', {
                  action: 'move',
                  kind: 'table',
                  id: precipitated.projectTable.id,
                  projectId,
                  targetProjectId: projectId,
                  folderId: defaultCollectionId
                }).catch(() => {});
              }
              await onImported({ ...precipitated.source, projectTable: precipitated.projectTable });
              return;
            }
            const b64 = fileBase64Ref.current || arrayBufferToBase64(await file.arrayBuffer());
            const result = await api<Source & { projectTable?: ProjectTable }>(scope + '/sources/import', 'POST', {
              name: cleanName,
              filename: file.name,
              fileBase64: b64,
              sheetName: sheetName || undefined,
              visibility,
              privacyMode: visibility === 'private' ? (allowAiRead ? 'full' : 'schema_only') : 'full',
              linkToProject,
              collectionId: defaultCollectionId,
              sourceUrl: sourceUrl.trim()
            });
            await onImported(result);
          })()
            .catch(err => onError((err as Error).message))
            .finally(() => setBusy(false));
        }}
      >
        <div className="modal-title">
          <div>
            <div className="eyebrow">{t('支持原生 Excel (.xlsx) 与 CSV/TSV · 自动转换序列日期与多行文本', 'Native Excel (.xlsx) and CSV/TSV · serial dates and multi-line text converted automatically')}</div>
            <h2>{t('导入数据表格', 'Import data table')}</h2>
          </div>
          <button className="icon-button" type="button" onClick={onClose} aria-label={t('关闭', 'Close')}><X size={18} /></button>
        </div>

        <div className="filter-preview-bar">
          <Upload size={14} />
          {inspecting ? (
            <span>{t('正在解析文件结构：', 'Inspecting the file structure: ')}{file.name}…</span>
          ) : activeSheetInfo ? (
            <span>
              {t('已识别', 'Detected')} <b>{inspectInfo?.format.toUpperCase()}</b>: {t(`${activeSheetInfo.rowCount} 条记录 · ${activeSheetInfo.columnCount} 列`, `${activeSheetInfo.rowCount} rows · ${activeSheetInfo.columnCount} columns`)}
              {activeSheetInfo.columns.length > 0 && ` (${activeSheetInfo.columns.slice(0, 5).join(lang === 'en' ? ', ' : '、')}${activeSheetInfo.columnCount > 5 ? '…' : ''})`}
            </span>
          ) : (
            <span>{t('文件：', 'File: ')}{file.name}</span>
          )}
        </div>

        {inspectInfo && inspectInfo.sheets.length > 1 && (
          <label>
            {t('选择 Excel 工作表 (Sheet)', 'Excel worksheet')}
            <select value={sheetName} onChange={e => setSheetName(e.target.value)}>
              {inspectInfo.sheets.map(s => (
                <option key={s.name} value={s.name}>{s.name} ({t(`${s.rowCount} 行 · ${s.columnCount} 列`, `${s.rowCount} rows · ${s.columnCount} columns`)})</option>
              ))}
            </select>
          </label>
        )}

        <label>
          {t('数据集名称', 'Dataset name')}
          <input value={name} onChange={e => setName(e.target.value)} placeholder={baseName} required />
        </label>

        <label>
          {t('数据归属与合规层级', 'Storage tier & compliance scope')}
          <select value={visibility} onChange={e => setVisibility(e.target.value as 'project_only' | 'private' | 'public')}>
            <option value="project_only">{t(`📁 仅当前项目表格集（项目专属表，不进入共享/公共数据库）`, `📁 Current project tables only (do not add to Shared/Public Databases)`)}</option>
            <option value="private">{t('🔒 共享私有数据库（跨项目复用原始主表 · 默认脱敏）', '🔒 Shared private database (cross-project root cohort · de-identified by default)')}</option>
            <option value="public">{t('🌍 共享公共参考数据库（如 TCGA/CGGA 公开主表 · 默认只读）', '🌍 Shared public reference database (e.g. TCGA/CGGA · read-only by default)')}</option>
          </select>
        </label>

        {visibility === 'private' && (
          <label className="provider-check">
            <input type="checkbox" checked={allowAiRead} onChange={e => setAllowAiRead(e.target.checked)} />
            <span>{t('允许研究助手 (AI) 读取逐行明细并扩充字段（不勾选则保持默认脱敏保护）', 'Allow the AI assistant to read row-level details (leave unchecked for default schema-only protection)')}</span>
          </label>
        )}

        {visibility !== 'project_only' && (
          <label className="provider-check">
            <input type="checkbox" checked={linkToProject} onChange={e => setLinkToProject(e.target.checked)} />
            <span>{t(`导入后同时加入当前项目「${projectName}」表格集`, `Also add it to this project's tables (${projectName})`)}</span>
          </label>
        )}

        {visibility !== 'project_only' && (
          <label>
            {t('数据来源 URL / DOI（可选）', 'Source URL / DOI (optional)')}
            <input value={sourceUrl} onChange={e => setSourceUrl(e.target.value)} placeholder="https://..." />
          </label>
        )}

        <div className="modal-actions">
          <button type="button" className="button" onClick={onClose} disabled={busy}>{t('取消', 'Cancel')}</button>
          <button className="button primary" disabled={busy || inspecting}>
            {busy ? <LoaderCircle size={14} className="spin" /> : <Check size={14} />}{t('确认导入', 'Import')}
          </button>
        </div>
      </form>
    </div>
  );
}

export function ColumnProjectionDialog({
  tableName,
  allFields,
  selectedColumns,
  onClose,
  onSave,
  onError
}: {
  tableName: string;
  allFields: Field[];
  selectedColumns?: string[] | null;
  onClose: () => void;
  onSave: (nextColumns: string[] | null, nextName: string) => Promise<void>;
  onError: (s: string) => void;
}) {
  const { t } = useI18n();
  const [name, setName] = useState(tableName);
  const [ordered, setOrdered] = useState<string[]>(() => {
    if (selectedColumns?.length) return [...selectedColumns];
    return allFields.map(f => f.name);
  });
  const [busy, setBusy] = useState(false);

  const selectedSet = new Set(ordered);
  const unselected = allFields.filter(f => !selectedSet.has(f.name));
  const fieldByName = new Map(allFields.map(f => [f.name, f]));

  function toggleField(fieldName: string) {
    setOrdered(prev => prev.includes(fieldName) ? prev.filter(x => x !== fieldName) : [...prev, fieldName]);
  }

  function moveField(idx: number, dir: -1 | 1) {
    setOrdered(prev => {
      const next = [...prev];
      const target = idx + dir;
      if (target < 0 || target >= next.length) return prev;
      [next[idx], next[target]] = [next[target], next[idx]];
      return next;
    });
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form
        className="modal filter-modal"
        aria-label={t('项目表显示列与顺序配置', 'Project table columns & order')}
        onClick={e => e.stopPropagation()}
        onSubmit={e => {
          e.preventDefault();
          if (!ordered.length) { onError(t('请至少保留一列展示字段。', 'Keep at least one visible column.')); return; }
          setBusy(true);
          const isAllDefaultOrder = ordered.length === allFields.length && ordered.every((col, i) => col === allFields[i].name);
          void onSave(isAllDefaultOrder ? null : ordered, name.trim() || tableName)
            .then(onClose)
            .catch(err => onError((err as Error).message))
            .finally(() => setBusy(false));
        }}
      >
        <div className="modal-title">
          <div>
            <div className="eyebrow">{t('原始数据库字段投影 · 按需汇总呈现目标表格', 'Raw database field projection · summarise only what the table needs')}</div>
            <h2>{t('配置项目表展示列与顺序', 'Configure project table columns & order')}</h2>
          </div>
          <button className="icon-button" type="button" onClick={onClose} aria-label={t('关闭', 'Close')}><X size={18} /></button>
        </div>

        <label>
          {t('项目表名称', 'Table name')}
          <input value={name} onChange={e => setName(e.target.value)} required />
        </label>

        <div className="filter-rules-header">
          <b>{t(`当前已选展示列（${ordered.length} / ${allFields.length} 列，支持上下调整顺序）`, `Selected columns (${ordered.length} / ${allFields.length}; reorder with the arrows)`)}</b>
          <button type="button" className="text-button" onClick={() => setOrdered(allFields.map(f => f.name))}>{t('恢复展示全部原始列', 'Show all raw columns')}</button>
        </div>

        <div className="column-picker-list">
          {ordered.map((colName, idx) => {
            const f = fieldByName.get(colName);
            if (!f) return null;
            return (
              <div className="column-picker-item active" key={colName}>
                <label className="provider-check">
                  <input type="checkbox" checked onChange={() => toggleField(colName)} />
                  <span><b>{idx + 1}.</b> {f.label}</span>
                </label>
                <div className="column-order-btns">
                  <button type="button" className="icon-button" disabled={idx === 0} title={t('上移', 'Move up')} onClick={() => moveField(idx, -1)}><ArrowUp size={13} /></button>
                  <button type="button" className="icon-button" disabled={idx === ordered.length - 1} title={t('下移', 'Move down')} onClick={() => moveField(idx, 1)}><ArrowDown size={13} /></button>
                </div>
              </div>
            );
          })}
          {unselected.map(f => (
            <div className="column-picker-item" key={f.name}>
              <label className="provider-check">
                <input type="checkbox" checked={false} onChange={() => toggleField(f.name)} />
                <span>{f.label} <small className="quiet">{t('（原始数据库保留，当前视图隐藏）', '(kept in the raw database, hidden in this view)')}</small></span>
              </label>
            </div>
          ))}
        </div>

        <div className="filter-preview-bar">
          <Columns3 size={14} />
          <span>{t('保存后仅影响当前项目表视图与导出列，底层原始数据库的全部字段与数据完整保留。', 'Saving only changes this table view and its exported columns; the raw database keeps every field and value.')}</span>
        </div>

        <div className="modal-actions">
          <button type="button" className="button" onClick={onClose} disabled={busy}>{t('取消', 'Cancel')}</button>
          <button className="button primary" disabled={busy || !ordered.length}>
            {busy ? <LoaderCircle size={14} className="spin" /> : <Check size={14} />}{t('保存列视图', 'Save column view')}
          </button>
        </div>
      </form>
    </div>
  );
}
