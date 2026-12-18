import assert from 'node:assert/strict';
import {writeFileSync,mkdirSync} from 'node:fs';
import path from 'node:path';
const base=process.env.CLINSABER_TEST_URL||process.env.MEDAGI_TEST_URL||'http://127.0.0.1:4311';
async function request(route,method='GET',body){const r=await fetch(base+'/api'+route,{method,headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined});const data=await r.json();if(!r.ok)throw new Error(data.error);return data;}
const original=await request('/data');assert.equal(original.rows.length,100);
const row=original.rows.find(r=>r.patient_id==='DEMO-002');assert.ok(row);
const baseline=await request('/analyses','POST',{type:'baseline'});assert.equal(baseline.status,'complete');assert.equal(baseline.rows.length,2);assert.equal(baseline.rows.reduce((s,r)=>s+r.N,0),baseline.n);
const cohort=original.rows.filter(r=>r.included&&Number(r.age)>=18);
for(const group of baseline.rows){const rows=cohort.filter(r=>r.group===group.group);const expected=Math.round(rows.reduce((s,r)=>s+Number(r.age),0)/rows.length*100)/100;assert.equal(group.age_mean,expected);}
let changed;
try{
  changed=await request('/data/'+row.id,'PATCH',{patch:{age:Number(row.age)+1},expectedVersion:original.version});
  assert.ok(changed.version>original.version);
  const state=await request('/state');assert.equal(state.analyses.find(a=>a.id===baseline.id).stale,true);
  const stale=await fetch(base+'/api/data/'+row.id,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({patch:{age:999},expectedVersion:original.version})});assert.equal(stale.status,409);
}finally{const latest=await request('/data');await request('/data/'+row.id,'PATCH',{patch:{age:row.age},expectedVersion:latest.version});}
const survival=await request('/analyses','POST',{type:'survival'});assert.equal(survival.status,'complete');assert.ok(survival.pValue>=0&&survival.pValue<=1);
const before=await request('/state');const project=before.project;
try{await request('/project','PATCH',{patch:{filter:{...project.filter,minAge:40}},expectedVersion:project.version});const after=await request('/state');assert.equal(after.analyses.find(a=>a.id===survival.id).stale,true);}finally{const state=await request('/state');await request('/project','PATCH',{patch:{filter:project.filter},expectedVersion:state.project.version});}
const exported=await fetch(base+'/api/document/export');assert.equal(exported.status,200);const docx=Buffer.from(await exported.arrayBuffer());assert.equal(docx.subarray(0,2).toString(),'PK');assert.ok(docx.length>1000);
const csv=await(await fetch(base+'/api/data/export')).text();assert.match(csv,/DEMO-002/);
mkdirSync('.data/verification',{recursive:true});writeFileSync('.data/verification/manuscript.docx',docx);
const report={passed:true,checks:['100 persistent rows','R summary matches independent arithmetic','data edits invalidate analyses','stale writes rejected','survival R calculation','cohort edits invalidate analyses','DOCX export','CSV export'],checkedAt:new Date().toISOString()};
writeFileSync('.data/verification/smoke.json',JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
