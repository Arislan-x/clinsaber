import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';

export const runtimeRootDeps = ['@modelcontextprotocol/sdk', 'docx', 'jszip', 'papaparse', 'pptxgenjs', 'zod'];

export function copyRuntimeDependencies(rootDir, stageDir) {
  const outNodeModules = path.join(stageDir, 'node_modules');
  mkdirSync(outNodeModules, { recursive: true });

  const topInstalledVersions = new Map(); // pkgName -> version
  const visitedPkgRealPaths = new Set();

  function resolveDepRealDir(depName, searchDirs) {
    for (const base of searchDirs) {
      const candidate = path.join(base, depName);
      if (existsSync(path.join(candidate, 'package.json'))) {
        return realpathSync(candidate);
      }
    }
    return null;
  }

  function copyRealPackageDir(realDir, targetDir) {
    mkdirSync(targetDir, { recursive: true });
    for (const entry of readdirSync(realDir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.bin') continue;
      const s = path.join(realDir, entry.name);
      const d = path.join(targetDir, entry.name);
      cpSync(s, d, { recursive: true, dereference: true });
    }
  }

  function installClosure(depName, searchDirs, parentTargetDir = null) {
    const realDir = resolveDepRealDir(depName, searchDirs);
    if (!realDir) throw new Error(`Cannot resolve runtime dependency: ${depName}`);
    const pkgJson = JSON.parse(readFileSync(path.join(realDir, 'package.json'), 'utf8'));
    const ver = pkgJson.version;

    let installedTargetDir;
    if (!topInstalledVersions.has(depName)) {
      topInstalledVersions.set(depName, ver);
      installedTargetDir = path.join(outNodeModules, depName);
      copyRealPackageDir(realDir, installedTargetDir);
    } else if (topInstalledVersions.get(depName) === ver) {
      installedTargetDir = path.join(outNodeModules, depName);
    } else {
      if (!parentTargetDir) throw new Error(`Conflicting top-level version for ${depName}`);
      installedTargetDir = path.join(parentTargetDir, 'node_modules', depName);
      if (!existsSync(path.join(installedTargetDir, 'package.json'))) {
        copyRealPackageDir(realDir, installedTargetDir);
      }
    }

    const visitKey = `${realDir}::${installedTargetDir}`;
    if (visitedPkgRealPaths.has(visitKey)) return;
    visitedPkgRealPaths.add(visitKey);

    // In pnpm, realDir is .../.pnpm/<id>/node_modules/<pkgName> (or @scope/<name>),
    // so its sibling node_modules dir holds its exact resolved dependencies & peers!
    const pnpmSiblingNodeModules = depName.startsWith('@')
      ? path.resolve(realDir, '..', '..')
      : path.resolve(realDir, '..');

    const depsToWalk = new Set([
      ...Object.keys(pkgJson.dependencies || {}),
      ...Object.keys(pkgJson.peerDependencies || {}).filter(peer => {
        const meta = pkgJson.peerDependenciesMeta?.[peer];
        if (meta?.optional) return existsSync(path.join(pnpmSiblingNodeModules, peer, 'package.json'));
        return true;
      })
    ]);

    for (const childDep of depsToWalk) {
      // Skip optional peer deps that aren't installed
      if (!resolveDepRealDir(childDep, [pnpmSiblingNodeModules, path.join(rootDir, 'node_modules')])) {
        if (pkgJson.peerDependencies?.[childDep]) continue;
        throw new Error(`Missing transitive dependency ${childDep} required by ${depName}@${ver}`);
      }
      installClosure(childDep, [pnpmSiblingNodeModules, path.join(rootDir, 'node_modules')], installedTargetDir);
    }
  }

  for (const dep of runtimeRootDeps) {
    installClosure(dep, [path.join(rootDir, 'node_modules')]);
  }
  console.log(`  Bundled ${topInstalledVersions.size} runtime npm packages (0 symlinks/junctions).`);
}
