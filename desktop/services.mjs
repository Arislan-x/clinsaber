import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';

export function manuscriptArgument(args, cwd) {
  const name = args.find(arg => !arg.startsWith('-') && /\.csmd$/i.test(arg));
  return name ? path.resolve(cwd, name) : null;
}

export function readManuscript(file) {
  const stat = statSync(file);
  if (!stat.isFile() || stat.size > 25 * 1024 * 1024 || !/\.csmd$/i.test(file)) throw new Error('Invalid manuscript');
  const doc = JSON.parse(readFileSync(file, 'utf8'));
  if (doc.schema !== 'clinsaber-manuscript/v1' || doc.content?.type !== 'doc') throw new Error('Invalid manuscript');
  return {
    title: String(doc.title || path.basename(file)),
    projectId: String(doc.projectId || ''), id: String(doc.id || ''),
    markdown: typeof doc.markdown === 'string' ? doc.markdown : JSON.stringify(doc.content, null, 2)
  };
}

export function newerRelease(current, latest) {
  const parse = s => /^v?(\d+)\.(\d+)\.(\d+)$/.exec(s)?.slice(1).map(Number);
  const a = parse(current), b = parse(latest);
  if (!a || !b) throw new Error('Invalid release');
  const i = b.findIndex((value, index) => value !== a[index]);
  return i >= 0 && b[i] > a[i] ? b.join('.') : null;
}
