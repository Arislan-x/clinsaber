import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,readFileSync,writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';

process.env.CLINSABER_DATA_DIR=mkdtempSync(path.join(tmpdir(),'clinsaber-core-'));
const store=await import('../server/store.mjs');
const {selectCohort,executeR,rPath,decorate}=await import('../server/analysis.mjs');
const {publicSettings,saveSettings}=await import('../server/domain.mjs');

test('concurrent document edit rejects stale writes and preserves the newer text',()=>{
  const d=store.get('document','manuscript');
  const newer=store.put('document',d.id,{...d,title:'医生保存的标题'},{expectedVersion:d.version});
  assert.throws(()=>store.put('document',d.id,{...d,title:'过期 AI 写入'},{expectedVersion:d.version}),e=>e.status===409);
  assert.equal(store.get('document',d.id).title,newer.title);
});
test('saved assets survive a fresh process',()=>{
  const code="import {get} from './server/store.mjs'; console.log(get('document','manuscript').title)";
  const output=spawnSync(process.execPath,['--input-type=module','-e',code],{cwd:path.resolve(import.meta.dirname,'..'),env:process.env,encoding:'utf8'});
  assert.equal(output.status,0);assert.match(output.stdout,/医生保存的标题/);
});
test('cohort filters apply age, group and inclusion together',()=>{
  const rows=[{id:1,age:20,group:'A',included:true},{id:2,age:17,group:'A',included:true},{id:3,age:30,group:'B',included:true},{id:4,age:40,group:'A',included:false}];
  assert.deepEqual(selectCohort(rows,{group:'A',minAge:18,includedOnly:true}).map(r=>r.id),[1]);
});
test('both changed data and changed cohort settings invalidate an analysis',()=>{
  const p=store.get('project','followup');const a={sourceVersion:store.version('data'),filter:p.filter};
  assert.equal(decorate(a).stale,false);
  store.put('project',p.id,{...p,filter:{...p.filter,minAge:40}});assert.equal(decorate(a).stale,true);
  store.put('project',p.id,p);store.bump('data');assert.equal(decorate(a).stale,true);
});
test('public settings never include an API key',()=>{
  saveSettings({baseUrl:'https://example.org/v1',model:'example',apiKey:'test-secret-that-must-not-escape'});
  assert.equal(publicSettings().configured,true);assert.ok(!JSON.stringify(publicSettings()).includes('test-secret'));
});
test('R executes a real calculation and writes a persistent result',async()=>{
  const dir=mkdtempSync(path.join(tmpdir(),'clinsaber-r-'));
  await executeR('writeLines(as.character(mean(c(10,20,30))),"result.txt")',dir);
  assert.equal(readFileSync(path.join(dir,'result.txt'),'utf8').trim(),'20');
  assert.ok(rPath());
});
test('R preserves Chinese cohort labels through UTF-8 input and output on Windows',async()=>{
  const dir=mkdtempSync(path.join(tmpdir(),'clinsaber-r-unicode-'));
  writeFileSync(path.join(dir,'input.csv'),'group,age\n常规随访,20\n常规随访,40\n强化随访,50\n','utf8');
  await executeR('d<-read.csv("input.csv",fileEncoding="UTF-8",encoding="UTF-8");r<-aggregate(age~group,d,mean);write.csv(r,"result.csv",row.names=FALSE,fileEncoding="UTF-8")',dir);
  const result=readFileSync(path.join(dir,'result.csv'),'utf8');assert.match(result,/常规随访.*,30/);assert.match(result,/强化随访.*,50/);
});
