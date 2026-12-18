// Static audit for model-authored / saved custom R code.
//
// This is a *static* screen, not an OS-level sandbox: it tokenizes R source (comments are removed only
// outside string literals), then checks identifiers, string-built calls, package loads and file paths
// against deny-lists. Anything it cannot prove safe in the common indirection patterns is rejected
// (fail closed). Residual risk: R is a dynamic language, so obfuscation that never mentions a restricted
// name or builds it through arithmetic on character codes cannot be excluded statically. Run saved R only
// through the temporary working directory + sanitized environment, and prefer an OS sandbox for untrusted users.

const RULE_TEXT = {
  process_exec: '禁止调用外部 Shell 或系统子进程（system/pipe/processx 等）',
  native_code: '禁止调用底层原生接口（.Internal/.Call/dyn.load 等）',
  network: '禁止发起外部网络或套接字连接（url/download.file/socket 等）',
  network_url: '禁止在脚本中出现外部网址或网络协议路径',
  dynamic_eval: '禁止动态求值或按名称间接取得函数（eval/parse/get/match.fun/environment 等）',
  string_call: '禁止以字符串形式直接调用函数',
  string_function_name: '禁止以字符串形式引用受限函数名',
  indirect_functional: '禁止通过字符串或动态表达式向 apply/Map/Reduce 类函数传入函数',
  dangerous_package: '禁止加载或调用网络、进程、外部运行时、安装类扩展包',
  dynamic_library: '加载扩展包时必须直接写出包名（不得用变量或拼接）',
  triple_colon: '禁止使用 ::: 访问扩展包内部对象',
  fs_mutation: '禁止改变工作目录或修改/删除沙箱目录以外的文件',
  unsafe_path: '禁止访问沙箱目录以外的路径（绝对路径、UNC、盘符、.. 或 ~）',
  dynamic_path: '读写文件时路径必须是脚本中直接写出的相对文件名（不得用拼接或变量计算）',
  env_access: '禁止读取或修改环境变量（可能包含密钥）',
  shell_command_arg: '禁止通过 cmd= 参数执行外部命令',
  install_package: '禁止在分析脚本中安装或卸载扩展包',
  unterminated_string: 'R 脚本存在未闭合的字符串，已拒绝执行'
};

function map(rule, names) { return names.map(n => [n, rule]); }

const DENY_IDENT = new Map([
  ...map('process_exec', ['system', 'system2', 'shell', 'shell.exec', 'pipe', 'fifo', 'edit', 'fix', 'file.edit', 'file.show', 'page', 'help.start', 'pskill', 'psnice',
    'makeCluster', 'makePSOCKcluster', 'makeForkCluster', 'mclapply', 'mcparallel', 'mcmapply', 'pvec', 'parLapply', 'parSapply']),
  ...map('native_code', ['.Internal', '.Call', '.External', '.External2', '.External.graphics', '.Call.graphics', '.C', '.Fortran', '.Primitive', 'dyn.load', 'dyn.unload', 'library.dynam', 'library.dynam.unload']),
  ...map('network', ['url', 'download.file', 'download', 'socketConnection', 'serverSocket', 'socketSelect', 'make.socket', 'read.socket', 'write.socket', 'close.socket', 'curlGetHeaders', 'browseURL', 'nsl']),
  ...map('dynamic_eval', ['eval', 'evalq', 'eval.parent', 'parse', 'str2lang', 'str2expression', 'forceAndCall', 'match.fun', 'get', 'get0', 'mget', 'getFromNamespace', 'getAnywhere',
    'getFunction', 'getMethod', 'selectMethod', 'getGeneric', 'getExportedValue', 'asNamespace', 'getNamespace', 'as.environment', 'environment', 'environment<-', 'globalenv', 'baseenv', 'emptyenv', 'topenv',
    'parent.frame', 'parent.env', 'parent.env<-', 'sys.frame', 'sys.frames', 'sys.function', 'sys.call', 'sys.calls', 'sys.parent', 'sys.parents', 'sys.nframe', 'sys.status', 'sys.on.exit', 'on.exit',
    'sys.source', 'source', '.BaseNamespaceEnv', 'trace', 'untrace', 'exec', 'invoke', 'invoke_map', 'call2', 'eval_tidy', 'eval_bare',
    'parse_expr', 'parse_exprs', 'as_function', 'env_get', 'ns_env', 'pkg_env', 'global_env', 'base_env',
    'call', 'as.call', 'as.symbol', 'as.name', 'symbol', 'quote', 'enquote', 'substitute', 'bquote', 'expression', 'as.expression',
    'body', 'body<-', 'formals', 'formals<-', 'attributes<-', 'mostattributes<-', 'class<-', 'oldClass<-', 'UseMethod', 'NextMethod', 'Recall', 'delayedAssign', 'makeActiveBinding']),
  ...map('fs_mutation', ['setwd', 'unlink', 'file.remove', 'Sys.chmod', 'Sys.setFileTime', 'Sys.umask', 'file.symlink', 'file.link', 'unzip', 'untar', 'zip', 'tar', 'file.choose', 'choose.files', 'choose.dir']),
  ...map('env_access', ['Sys.setenv', 'Sys.unsetenv']),
  ...map('install_package', ['install.packages', 'update.packages', 'remove.packages', 'download.packages', 'install_github', 'install_url', 'install_git', 'install_version', 'install_bioc', 'install_local'])
]);

// Names that are plausible as ordinary data values/labels: as *strings* they are only rejected when handed to an
// apply-style function (where match.fun() would resolve them), or when immediately called.
const AMBIGUOUS_STRING_NAMES = new Set(['system', 'shell', 'pipe', 'source', 'url', 'get', 'eval', 'parse', 'environment', 'download', 'exec', 'invoke', 'tar', 'zip', 'edit', 'fix', 'page', 'trace', 'call', 'quote', 'body', 'expression', 'symbol', 'formals']);

const DENY_PACKAGES = new Set([
  'httr', 'httr2', 'curl', 'RCurl', 'crul', 'processx', 'callr', 'sys', 'ps', 'subprocess', 'reticulate', 'unix', 'rJava', 'Rserve', 'plumber', 'shiny', 'httpuv', 'websocket', 'servr',
  'rstudioapi', 'remotes', 'devtools', 'pak', 'renv', 'installr', 'BiocManager', 'pacman', 'rvest', 'xml2', 'gh', 'googledrive', 'googlesheets4', 'bigrquery', 'DBI', 'RMySQL', 'RPostgres',
  'RPostgreSQL', 'odbc', 'mongolite', 'redux', 'ssh', 'mailR', 'blastula', 'emayili', 'aws.s3', 'paws', 'openai', 'V8', 'parallel', 'future', 'furrr', 'foreach', 'doParallel', 'snow',
  'mirai', 'clustermq', 'batchtools', 'knitr', 'rmarkdown', 'evaluate', 'quarto', 'box', 'modules', 'import', 'tcltk', 'tcltk2', 'rlang', 'pryr'
]);

const LIBRARY_CALLS = new Set(['library', 'require', 'requireNamespace', 'loadNamespace', 'attachNamespace']);

const SAFE_DOCALL = new Set(['rbind', 'cbind', 'c', 'list', 'data.frame', 'rbind.data.frame', 'cbind.data.frame', 'merge', 'paste', 'paste0', 'sum', 'max', 'min', 'pmax', 'pmin', 'mean', 'median',
  'rep', 'seq', 'order', 'expand.grid', 'interaction', 'table', 'bind_rows', 'bind_cols', 'rbindlist']);

const MUTATORS = new Set(['file.rename', 'file.copy', 'file.create', 'file.append', 'dir.create']);

const SAFE_GETENV = /^(?:TZ|LANG|LANGUAGE|LC_[A-Z]+|R_[A-Z0-9_]+|NUMBER_OF_PROCESSORS|OS|PROCESSOR_ARCHITECTURE|CLINSABER_PLOT_FONT|MEDAGI_PLOT_FONT)$/;
const SECRET_NAME = /KEY|TOKEN|SECRET|PASSWORD|PASS|AUTH|CREDENTIAL|API|COOKIE|BEARER/i;

// name -> position of the file argument among unnamed arguments (pos), accepted argument names, and strictness
// (strict: the file argument must be a literal relative path; lenient: only a literal absolute path is rejected).
const IO_SPECS = new Map();
function io(names, spec) { for (const n of names) IO_SPECS.set(n, { strict: true, ...spec }); }
io(['read.csv', 'read.csv2', 'read.delim', 'read.delim2', 'read.table', 'read.fwf', 'read.dcf', 'scan', 'read_csv', 'read_csv2', 'read_tsv', 'read_delim', 'read_lines', 'read_rds', 'read_file',
  'read_excel', 'read_xlsx', 'read_xls', 'read_sas', 'read_sav', 'read_dta', 'read.dta', 'read.spss', 'read.xlsx', 'fread'], { pos: 0, names: ['file', 'path', 'xlsxFile', 'data_file'] });
io(['readLines', 'readRDS', 'readBin', 'readChar', 'load'], { pos: 0, names: ['con', 'file'] });
io(['write.csv', 'write.csv2', 'write.table', 'write.dcf', 'fwrite', 'write_csv', 'write_tsv', 'write_delim', 'write_rds', 'write_file', 'write_lines', 'write_xlsx', 'write.xlsx', 'saveRDS', 'dput'], { pos: 1, names: ['file', 'path'] });
io(['writeLines', 'writeBin', 'writeChar'], { pos: 1, names: ['con'] });
io(['save', 'dump', 'cat'], { names: ['file'] });
io(['save.image', 'sink'], { pos: 0, names: ['file'] });
io(['file', 'gzfile', 'bzfile', 'xzfile', 'unz'], { pos: 0, names: ['description'] });
io(['png', 'jpeg', 'bmp', 'tiff', 'svg', 'pdf', 'postscript', 'cairo_pdf', 'cairo_ps', 'xfig', 'pictex', 'svglite', 'ggsave', 'clinsaber_svg', 'clinsaber_png', 'medagi_svg', 'medagi_png'], { pos: 0, names: ['filename', 'file'] });
for (const n of ['list.files', 'dir', 'list.dirs', 'Sys.glob', 'file.info', 'file.size', 'file.mtime', 'file.access', 'file.exists', 'dir.exists', 'normalizePath', 'path.expand', 'Sys.readlink']) {
  IO_SPECS.set(n, { strict: false, pos: 0, names: ['path', 'paths'] });
}
const CONNECTION_FUNCS = new Set(['file', 'gzfile', 'bzfile', 'xzfile', 'unz', 'textConnection', 'rawConnection', 'stdin', 'stdout', 'stderr']);

// Functions that take a function as an argument and resolve strings through match.fun().
const FUNCTIONAL = new Map([
  ['lapply', 1], ['sapply', 1], ['vapply', 1], ['mapply', 0], ['Map', 0], ['Reduce', 0], ['Filter', 0], ['Find', 0], ['Position', 0], ['outer', 2], ['apply', 2], ['tapply', 2], ['by', 2],
  ['aggregate', 2], ['rapply', 1], ['eapply', 1], ['Vectorize', 0], ['Negate', 0], ['sweep', 3], ['ave', -1], ['optimize', 0], ['optimise', 0], ['uniroot', 0], ['integrate', 0], ['optim', 1],
  ['nlm', 0], ['across', 1], ['mutate_all', 1], ['mutate_at', 2], ['mutate_if', 2], ['summarise_all', 1], ['summarise_at', 2], ['summarize_all', 1], ['summarize_at', 2], ['Recall', -1]
]);
const FUN_ARG_NAMES = ['FUN', 'f', 'fn', '.f', '.fns', 'FUN.VALUE_'];
const STRING_PRODUCERS = new Set(['paste', 'paste0', 'sprintf', 'as.character', 'toupper', 'tolower', 'format', 'trimws', 'rev', 'unlist', 'c', 'sub', 'gsub', 'substr', 'substring', 'strsplit',
  'noquote', 'chartr', 'casefold', 'intToUtf8', 'rawToChar', 'shQuote', 'sQuote', 'dQuote', 'sapply', 'vapply', 'mapply', 'Reduce', 'tolower', 'strtoi', 'rev', 'make.names', 'make.unique', 'formatC', 'toString']);
const TRANSPARENT_CALLS = new Set(['c', 'list', 'unlist', 'append']);

function isMember(prev) { return prev && prev.type === 'op' && (prev.value === '$' || prev.value === '@'); }
const SYSTEM_PATH_PREFIX = /^[\\/](?:etc|proc|dev|sys|root|home|Users|var|tmp|mnt|bin|sbin|usr|opt|Volumes|private|Library|run|boot|lib|lib64|srv|Windows|WINDOWS|ProgramData|Program Files|Program Files \(x86\))(?:[\\/]|$)/;
const NETWORK_SCHEME = /\b(?:https?|ftps?|sftp|ssh|smb|file|wss?|gopher|ldaps?|tftp|rsync|git):\/\//i;

function pathProblem(value) {
  const v = String(value);
  if (/\0/.test(v)) return '路径含空字符';
  if (NETWORK_SCHEME.test(v)) return '路径是网络地址';
  if (/^[\\/]{2}[^\\/\s]/.test(v) || /^\\\\\?\\/.test(v)) return 'UNC/网络共享路径';
  if (/^[A-Za-z]:/.test(v)) return '盘符路径';
  if (/^[\\/]/.test(v)) return '绝对路径';
  if (/^~/.test(v)) return '用户目录路径 (~)';
  if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(v)) return '含上级目录 (..)';
  if (/^[|!<>]/.test(v) || /[|<>?*"]/.test(v) || v.includes(':')) return '路径含管道或通配/保留字符';
  return null;
}
// Unmistakably out-of-sandbox path strings are rejected wherever they appear (even if the call is not recognised).
function globalPathProblem(value) {
  const v = String(value);
  if (NETWORK_SCHEME.test(v)) return null; // reported separately as network_url
  if (/^[\\/]{2}[^\\/\s]/.test(v) || /^\\\\\?\\/.test(v)) return 'UNC/网络共享路径';
  if (/^[A-Za-z]:[\\/]/.test(v)) return '盘符路径';
  if (/^~(?:[\\/]|$)/.test(v)) return '用户目录路径 (~)';
  if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(v) && /[\\/]/.test(v)) return '含上级目录 (..)';
  if (SYSTEM_PATH_PREFIX.test(v)) return '系统绝对路径';
  return null;
}

function decodeEscapes(raw) {
  let out = '';
  for (let k = 0; k < raw.length; k++) {
    const c = raw[k];
    if (c !== '\\') { out += c; continue; }
    const e = raw[++k];
    if (e === undefined) break;
    switch (e) {
      case 'n': out += '\n'; break;
      case 't': out += '\t'; break;
      case 'r': out += '\r'; break;
      case 'a': out += '\x07'; break;
      case 'b': out += '\b'; break;
      case 'f': out += '\f'; break;
      case 'v': out += '\v'; break;
      case 'x': {
        const m = /^[0-9a-fA-F]{1,2}/.exec(raw.slice(k + 1));
        if (m) { out += String.fromCharCode(parseInt(m[0], 16)); k += m[0].length; } else out += 'x';
        break;
      }
      case 'u': case 'U': {
        const max = e === 'u' ? 4 : 8;
        const braced = raw[k + 1] === '{';
        const m = new RegExp('^' + (braced ? '\\{([0-9a-fA-F]{1,' + max + '})\\}' : '([0-9a-fA-F]{1,' + max + '})')).exec(raw.slice(k + 1));
        if (m) { try { out += String.fromCodePoint(parseInt(m[1], 16)); } catch { /* ignore */ } k += m[0].length; } else out += e;
        break;
      }
      default:
        if (/[0-7]/.test(e)) {
          const m = /^[0-7]{1,3}/.exec(raw.slice(k));
          out += String.fromCharCode(parseInt(m[0], 8)); k += m[0].length - 1;
        } else out += e;
    }
  }
  return out;
}

const NUMBER_RE = /0[xX][0-9a-fA-F]+[Li]?|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?[Li]?/y;
const IDENT_RE = /(?:\p{L}|\.(?![0-9]))[\p{L}\p{N}._]*/uy;
const OPS3 = [':::', '<<-', '->>'];
const OPS2 = ['::', '<-', '->', '|>', '==', '!=', '<=', '>=', '&&', '||', '**'];

export function tokenizeR(src) {
  const tokens = [];
  const stack = [];
  const n = src.length;
  let i = 0; let line = 1; let unterminated = null;
  const push = (type, value, startLine, extra = {}) => tokens.push({ type, value, line: startLine, ...extra });
  while (i < n) {
    const c = src[i];
    if (c === '\n') { line++; i++; continue; }
    if (c === ' ' || c === '\t' || c === '\r' || c === '\f' || c === '\v' || c === ' ' || c === '﻿') { i++; continue; }
    if (c === '#') { while (i < n && src[i] !== '\n') i++; continue; }
    // raw string r"(...)" / R"---[...]---"
    if ((c === 'r' || c === 'R') && (src[i + 1] === '"' || src[i + 1] === "'")) {
      const q = src[i + 1];
      let j = i + 2; let dashes = '';
      while (src[j] === '-') { dashes += '-'; j++; }
      const open = src[j];
      const close = { '(': ')', '[': ']', '{': '}' }[open];
      if (close) {
        const terminator = close + dashes + q;
        const end = src.indexOf(terminator, j + 1);
        const startLine = line;
        if (end < 0) { unterminated = unterminated || startLine; const rest = src.slice(j + 1); for (const ch of rest) if (ch === '\n') line++; push('str', rest, startLine, { raw: true }); i = n; continue; }
        const body = src.slice(j + 1, end);
        push('str', body, startLine, { raw: true });
        for (const ch of src.slice(i, end + terminator.length)) if (ch === '\n') line++;
        i = end + terminator.length; continue;
      }
    }
    if (c === '"' || c === "'") {
      const startLine = line; let j = i + 1; let closed = false;
      while (j < n) {
        const d = src[j];
        if (d === '\\') { if (src[j + 1] === '\n') line++; j += 2; continue; }
        if (d === '\n') line++;
        if (d === c) { closed = true; break; }
        j++;
      }
      if (!closed) { unterminated = unterminated || startLine; push('str', decodeEscapes(src.slice(i + 1)), startLine); i = n; continue; }
      push('str', decodeEscapes(src.slice(i + 1, j)), startLine);
      i = j + 1; continue;
    }
    if (c === '`') {
      const startLine = line; let j = i + 1;
      while (j < n && src[j] !== '`') { if (src[j] === '\\') j++; if (src[j] === '\n') line++; j++; }
      push('id', decodeEscapes(src.slice(i + 1, Math.min(j, n))), startLine, { quoted: true });
      i = j + 1; continue;
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] || ''))) {
      NUMBER_RE.lastIndex = i; const m = NUMBER_RE.exec(src);
      if (m) { push('num', m[0], line); i += m[0].length; continue; }
    }
    IDENT_RE.lastIndex = i;
    const idm = IDENT_RE.exec(src);
    if (idm && idm.index === i) { push('id', idm[0], line); i += idm[0].length; continue; }
    if (c === '%') {
      let j = i + 1; while (j < n && src[j] !== '%' && src[j] !== '\n') j++;
      if (src[j] === '%') { push('op', src.slice(i, j + 1), line); i = j + 1; continue; }
    }
    if (c === '[' && src[i + 1] === '[') { push('op', '[[', line); stack.push('[['); i += 2; continue; }
    if (c === '[') { push('op', '[', line); stack.push('['); i++; continue; }
    if (c === '(' || c === '{') { push('op', c, line); stack.push(c); i++; continue; }
    if (c === ']') {
      const top = stack.pop();
      if (top === '[[' && src[i + 1] === ']') { push('op', ']]', line); i += 2; } else { push('op', ']', line); i++; }
      continue;
    }
    if (c === ')' || c === '}') { stack.pop(); push('op', c, line); i++; continue; }
    const three = src.slice(i, i + 3); const two = src.slice(i, i + 2);
    if (OPS3.includes(three)) { push('op', three, line); i += 3; continue; }
    if (OPS2.includes(two)) { push('op', two, line); i += 2; continue; }
    push('op', c, line); i++;
  }
  return { tokens, unterminated };
}

const OPENERS = new Set(['(', '[', '[[', '{']);
const CLOSERS = new Set([')', ']', ']]', '}']);

export function auditRSource(code) {
  const src = String(code ?? '');
  const { tokens, unterminated } = tokenizeR(src);
  const lines = src.split(/\r?\n/);
  const violations = [];
  const seen = new Set();
  const add = (rule, token, detail = '') => {
    const lineNo = token?.line || 1;
    const key = rule + ':' + lineNo + ':' + (token?.value ?? '') + ':' + detail;
    if (seen.has(key) || violations.length >= 60) return;
    seen.add(key);
    violations.push({ rule, line: lineNo, snippet: String(lines[lineNo - 1] ?? '').trim().slice(0, 140), message: RULE_TEXT[rule] + (detail ? '：' + detail : '') });
  };
  if (unterminated) add('unterminated_string', { line: unterminated, value: '' });

  const N = tokens.length;
  const matchOf = new Array(N).fill(-1);
  const openStack = [];
  for (let i = 0; i < N; i++) {
    const t = tokens[i];
    if (t.type !== 'op') continue;
    if (OPENERS.has(t.value)) openStack.push(i);
    else if (CLOSERS.has(t.value) && openStack.length) { const o = openStack.pop(); matchOf[o] = i; matchOf[i] = o; }
  }
  const calleeOf = idx => {
    const p = tokens[idx - 1];
    if (!p) return null;
    if (p.type === 'id') return p.value;
    if (p.type === 'str') return p.value;
    return null;
  };
  const isOp = (t, v) => t && t.type === 'op' && t.value === v;

  function parseArgs(openIdx) {
    const close = matchOf[openIdx];
    if (close < 0) return { args: [], close: N };
    const args = [];
    let from = openIdx + 1;
    const flush = to => {
      if (to <= from && args.length === 0 && to === close) return;
      let name = null; let a = from;
      if ((tokens[a]?.type === 'id' || tokens[a]?.type === 'str') && isOp(tokens[a + 1], '=') && a + 1 < to) { name = tokens[a].value; a += 2; }
      args.push({ name, from: a, to, tokens: tokens.slice(a, to) });
    };
    for (let j = openIdx + 1; j < close; j++) {
      const t = tokens[j];
      if (t.type === 'op' && OPENERS.has(t.value)) { j = matchOf[j] > j ? matchOf[j] : j; continue; }
      if (isOp(t, ',')) { flush(j); from = j + 1; }
    }
    flush(close);
    return { args, close };
  }

  const consts = new Map();
  const tainted = new Set();
  const frameStack = [];
  const effectiveCall = () => {
    for (let k = frameStack.length - 1; k >= 0; k--) {
      const o = frameStack[k]; const v = tokens[o].value;
      if (v === '(') { const callee = calleeOf(o); if (callee && TRANSPARENT_CALLS.has(callee)) continue; if (!callee) continue; return callee; }
      return null;
    }
    return null;
  };
  const literalOf = toks => {
    if (toks.length === 1) {
      const t = toks[0];
      if (t.type === 'str') return { kind: 'str', value: t.value };
      if (t.type === 'id' && t.value === 'NULL') return { kind: 'null' };
      if (t.type === 'id' && consts.has(t.value)) return { kind: 'str', value: consts.get(t.value) };
      if (t.type === 'id' && CONNECTION_FUNCS.has(t.value)) return null;
    }
    if (toks.length >= 3 && toks[0].type === 'id' && CONNECTION_FUNCS.has(toks[0].value) && isOp(toks[1], '(') && isOp(toks.at(-1), ')')) return { kind: 'conn' };
    return null;
  };
  const literalOnly = toks => toks.every(t => t.type === 'num' || (t.type === 'str' && !pathProblem(t.value))
    || (t.type === 'id' && ['TRUE', 'FALSE', 'T', 'F', 'NULL', 'NA', 'c'].includes(t.value)) || (t.type === 'op' && ['(', ')', ',', '-'].includes(t.value)));

  function checkIoCall(name, idx, args) {
    const spec = IO_SPECS.get(name);
    if (!spec) return;
    let arg = args.find(a => a.name && spec.names.includes(a.name));
    if (!arg && spec.pos !== undefined) arg = args.filter(a => !a.name)[spec.pos];
    if (!arg || !arg.tokens.length) return;
    const lit = literalOf(arg.tokens);
    if (!lit) { if (spec.strict) add('dynamic_path', tokens[idx], name + '()'); return; }
    if (lit.kind === 'str') {
      const problem = pathProblem(lit.value);
      if (problem) add('unsafe_path', tokens[idx], `${name}() → ${problem}`);
    }
  }

  function checkFunctionalCall(name, idx, args) {
    const index = FUNCTIONAL.get(name);
    let arg = args.find(a => a.name && FUN_ARG_NAMES.includes(a.name));
    if (!arg && index >= 0) arg = args.filter(a => !a.name)[index];
    if (!arg || !arg.tokens.length) return;
    const first = arg.tokens[0];
    if (first.type === 'str') {
      if (DENY_IDENT.has(first.value) || PACKAGE_QUALIFIED.test(first.value)) add('indirect_functional', first, name + '()');
      return;
    }
    if (first.type === 'id' && arg.tokens.length === 1 && tainted.has(first.value)) { add('indirect_functional', first, `${name}(…, ${first.value})`); return; }
    if (first.type === 'id' && isOp(arg.tokens[1], '(') && STRING_PRODUCERS.has(first.value)) add('indirect_functional', first, `${name}() 的函数参数由字符串函数生成`);
  }
  const PACKAGE_QUALIFIED = /^(?:[A-Za-z][\w.]*):::?[\w.]+$/;

  for (let i = 0; i < N; i++) {
    const t = tokens[i];
    const prev = tokens[i - 1];
    const next = tokens[i + 1];

    if (t.type === 'op') {
      if (OPENERS.has(t.value)) frameStack.push(i);
      else if (CLOSERS.has(t.value)) frameStack.pop();
      if (t.value === ':::') add('triple_colon', t);
      continue;
    }

    if (t.type === 'str') {
      const v = t.value;
      if (NETWORK_SCHEME.test(v)) add('network_url', t);
      const gp = globalPathProblem(v);
      if (gp) add('unsafe_path', t, gp);
      if (isOp(next, '(')) add('string_call', t, JSON.stringify(v.slice(0, 40)));
      else if (isOp(prev, '::') || isOp(prev, ':::')) add('string_call', t, '命名空间后接字符串');
      else if (DENY_IDENT.has(v) || PACKAGE_QUALIFIED.test(v)) {
        const top = tokens[frameStack.at(-1)];
        const inIndex = top && (top.value === '[' || top.value === '[[');
        const compared = (prev && prev.type === 'op' && ['==', '!=', '%in%'].includes(prev.value)) || (next && next.type === 'op' && ['==', '!=', '%in%'].includes(next.value));
        if (!inIndex && !compared) {
          if (PACKAGE_QUALIFIED.test(v)) add('string_function_name', t, v);
          else if (!AMBIGUOUS_STRING_NAMES.has(v)) add('string_function_name', t, v);
          else { const call = effectiveCall(); if (call && FUNCTIONAL.has(call)) add('string_function_name', t, `${call}(…, "${v}")`); }
        }
      }
      continue;
    }

    if (t.type !== 'id') continue;
    const name = t.value;
    const member = isMember(prev);
    const afterNs = isOp(prev, '::') || isOp(prev, ':::');

    // package::function — check the package
    if ((isOp(next, '::') || isOp(next, ':::')) && !member) {
      if (DENY_PACKAGES.has(name)) add('dangerous_package', t, name + '::');
    }
    if (member) continue;

    const isLabel = isOp(next, '=') && frameStack.length > 0 && tokens[frameStack.at(-1)].value === '(';
    if (isLabel && name === 'cmd') add('shell_command_arg', t);
    const isDefinition = (next && next.type === 'op' && ['<-', '<<-'].includes(next.value)) || (isOp(next, '=') && !isLabel);

    // Track simple constants / string-valued variables for path and FUN checks.
    if (isDefinition) {
      const rhs = tokens[i + 2];
      const after = tokens[i + 3];
      if (rhs && rhs.type === 'str' && (!after || after.line > rhs.line || isOp(after, ';') || isOp(after, '}'))) consts.set(name, rhs.value); else consts.delete(name);
      if (rhs && (rhs.type === 'str' || (rhs.type === 'id' && STRING_PRODUCERS.has(rhs.value) && isOp(tokens[i + 3], '(')))) tainted.add(name); else tainted.delete(name);
    }

    const called = isOp(next, '(');

    if (LIBRARY_CALLS.has(name) && called) {
      const { args } = parseArgs(i + 1);
      const pkgArg = args.find(a => a.name === 'package') || args.filter(a => !a.name)[0];
      if (pkgArg && pkgArg.tokens.length) {
        const only = pkgArg.tokens;
        const charOnly = args.find(a => a.name === 'character.only');
        const pkg = only.length === 1 && (only[0].type === 'id' || only[0].type === 'str') ? only[0].value : null;
        if (!pkg || (charOnly && !(only[0].type === 'str'))) add('dynamic_library', t, name + '()');
        else if (DENY_PACKAGES.has(pkg)) add('dangerous_package', t, pkg);
      }
      continue;
    }

    if (name === 'Sys.getenv') {
      const { args } = called ? parseArgs(i + 1) : { args: [] };
      const first = args.find(a => a.name === 'x') || args.filter(a => !a.name)[0];
      const lit = first && first.tokens.length === 1 && first.tokens[0].type === 'str' ? first.tokens[0].value : null;
      if (!called || lit === null || SECRET_NAME.test(lit) || !SAFE_GETENV.test(lit)) add('env_access', t, lit ? `Sys.getenv("${lit}")` : 'Sys.getenv()');
      continue;
    }

    if (name === 'do.call') {
      if (!called) { add('dynamic_eval', t, 'do.call'); continue; }
      const { args } = parseArgs(i + 1);
      const what = args.find(a => a.name === 'what') || args.filter(a => !a.name)[0];
      const w = what && what.tokens.length === 1 ? what.tokens[0] : null;
      if (!w || !((w.type === 'id' && SAFE_DOCALL.has(w.value)) || (w.type === 'str' && SAFE_DOCALL.has(w.value)))) add('dynamic_eval', t, 'do.call 仅允许 rbind/cbind/c/list/data.frame 等数据组装函数');
      continue;
    }

    if (MUTATORS.has(name)) {
      if (!called) { add('fs_mutation', t, name); continue; }
      const { args } = parseArgs(i + 1);
      for (const a of args) if (!literalOnly(a.tokens)) { add('fs_mutation', t, `${name}() 只允许直接写出的相对文件名`); break; }
      continue;
    }

    if (DENY_IDENT.has(name) && !isLabel && !isDefinition) {
      add(DENY_IDENT.get(name), t, name);
      continue;
    }

    if (called && IO_SPECS.has(name)) {
      const { args } = parseArgs(i + 1);
      checkIoCall(name, i, args);
    }
    if (called && FUNCTIONAL.has(name)) {
      const { args } = parseArgs(i + 1);
      checkFunctionalCall(name, i, args);
    }
    void afterNs;
  }

  return { ok: violations.length === 0, violations };
}

export function referencedColumnsOf(code, knownColumns = []) {
  const known = new Set(knownColumns);
  const { tokens } = tokenizeR(String(code ?? ''));
  const found = new Set();
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type !== 'id' || t.value !== 'd' || isMember(tokens[i - 1])) continue;
    const a = tokens[i + 1]; const b = tokens[i + 2];
    if (isOp(a, '$') && b && (b.type === 'id' || b.type === 'str')) { if (known.has(b.value)) found.add(b.value); }
    else if (isOp(a, '[[') && b && b.type === 'str' && isOp(tokens[i + 3], ']]')) { if (known.has(b.value)) found.add(b.value); }
  }
  return [...found];
  function isOp(t, v) { return t && t.type === 'op' && t.value === v; }
}

export function formatAuditViolations(violations, limit = 6) {
  const items = (violations || []).slice(0, limit).map(v => `第 ${v.line} 行 ${v.message || v.rule}${v.snippet ? `（${v.snippet.slice(0, 60)}）` : ''}`);
  const more = (violations || []).length > limit ? `；另有 ${(violations || []).length - limit} 项` : '';
  return items.join('；') + more;
}

// Throws a Chinese error listing the violations; used before executing or persisting model-authored/saved custom R.
export function assertRSourceSafe(code, label = '自定义 R 脚本') {
  const result = auditRSource(code);
  if (!result.ok) {
    throw Object.assign(new Error(`${label}未通过 R 安全审计，已拒绝${label.includes('保存') ? '保存' : '执行'}：${formatAuditViolations(result.violations)}。请改用只读取 d 数据框、仅写入 summary.csv / figure.svg / figure.png 等相对文件名的纯统计代码。`), { status: 400, violations: result.violations });
  }
  return result;
}

const ENV_ALLOW_EXACT = new Set([
  'PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'COMSPEC',
  'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH',
  'LANG', 'LANGUAGE', 'TZ', 'OS', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE',
  'CLINSABER_PLOT_FONT', 'MEDAGI_PLOT_FONT'
]);
const ENV_SECRET_DENY = /KEY|TOKEN|SECRET|PASS|AUTH|CREDENTIAL|API/i;

export function sanitizedEnv(overrides = {}, sourceEnv = process.env) {
  const clean = {};
  for (const [key, val] of Object.entries(sourceEnv || {})) {
    if (val === undefined || val === null) continue;
    if (ENV_SECRET_DENY.test(key)) continue;
    const upper = key.toUpperCase();
    if (ENV_ALLOW_EXACT.has(upper) || upper.startsWith('LC_') || upper.startsWith('R_')) {
      clean[key] = String(val);
    }
  }
  for (const [key, val] of Object.entries(overrides || {})) {
    if (val === undefined || val === null) delete clean[key];
    else if (!ENV_SECRET_DENY.test(key)) clean[key] = String(val);
  }
  return clean;
}
