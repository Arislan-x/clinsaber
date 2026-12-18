import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {copyFileSync,mkdtempSync,readFileSync,unlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import Zip from 'jszip';

const dir=mkdtempSync(path.join(tmpdir(),'clinsaber-workspace-'));
copyFileSync('.data/baserow.local.json',path.join(dir,'baserow.local.json'));
const port=4331,base='http://127.0.0.1:'+port+'/api';
const child=spawn(process.execPath,['server/index.mjs','--production'],{env:{...process.env,CLINSABER_DATA_DIR:dir,CLINSABER_PORT:String(port)},stdio:['ignore','pipe','pipe'],windowsHide:true});
let logs='';child.stdout.on('data',b=>logs+=b);child.stderr.on('data',b=>logs+=b);
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function uiHeaders(){
  const tokPath=path.join(dir,'ui-session.token');
  try{return {'X-ClinSaber-UI-Token':readFileSync(tokPath,'utf8').trim()};}catch{return {};}
}
async function request(route,method='GET',body,status=200){
  const baseHdr=uiHeaders();
  const options=body instanceof Uint8Array?{headers:baseHdr,body}:body===undefined?{headers:baseHdr}:{headers:{...baseHdr,'Content-Type':'application/json'},body:JSON.stringify(body)};
  const response=await fetch(base+route,{method,...options});
  const json=response.headers.get('content-type')?.startsWith('application/json');
  const value=json?await response.json():new Uint8Array(await response.arrayBuffer());
  assert.equal(response.status,status,method+' '+route+': '+JSON.stringify(value).slice(0,800));return value;
}
const ws=id=>'/workspace/'+id;
let importedTableId;
try{
  let ready=false;
  for(let attempt=0;attempt<60&&!ready;attempt++){
    try{ready=(await request('/health')).ok;}catch{await wait(200);}
    if(child.exitCode!==null)break;
  }
  assert.ok(ready,logs);
  const a=await request('/projects','POST',{name:'A'},201),b=await request('/projects','POST',{name:'B'},201);
  const aPath=ws(a.id),bPath=ws(b.id);
  const empty=await request(aPath+'/state');
  for(const key of ['tables','documents','files','analyses','paperLinks','bookmarks'])assert.equal(empty[key].length,0,key);
  const roots=await request('/catalog');
  for(const area of ['data','literature','analysis','document','browser','tools']){
    assert.equal(roots.areas[area].find(p=>p.id===a.id).root.name,'A');
    assert.equal(roots.areas[area].find(p=>p.id===b.id).root.name,'B');
  }
  await request('/catalog/action','POST',{action:'rename',kind:'project',id:a.id,name:'A renamed'});
  const renamed=await request('/catalog');
  for(const groups of Object.values(renamed.areas))assert.equal(groups.find(p=>p.id===a.id).root.name,'A renamed');
  const imported=await request(aPath+'/sources/import','POST',{name:'ClinSaber integration '+Date.now(),csv:'sample,value,accepted\nS1,12.5,true\nS2,23.5,false'},201);
  importedTableId=imported.tableId;
  const importedRows=await request(bPath+'/data?source='+imported.id);
  assert.equal(importedRows.count,2);assert.equal(Number(importedRows.rows[0].value),12.5);assert.equal(importedRows.rows[0].accepted,true);
  assert.equal((await request('/catalog')).sources.find(s=>s.id===imported.id).visibility,'private');
  await request('/catalog/action','POST',{action:'visibility',kind:'source',id:imported.id,visibility:'public'});
  assert.equal((await request('/catalog')).sources.find(s=>s.id===imported.id).visibility,'public');
  const initial=await request(aPath+'/data?source=demo-cases');
  const choose=initial.rows.filter(r=>r.included).slice(0,8);
  const subset=await request(aPath+'/sources/subset','POST',{name:'已选样本',parentId:'demo-cases',rowIds:choose.map(r=>r.id)},201);
  const collection=await request(aPath+'/folders','POST',{area:'data',name:'队列集'},201);
  const t=await request(aPath+'/tables','POST',{name:'纳入病例',sourceId:subset.id,collectionId:collection.id},201);
  assert.deepEqual((await request(aPath+'/data?table='+t.id)).rows.map(r=>r.id),choose.map(r=>r.id));
  assert.deepEqual((await request(bPath+'/data?source='+subset.id)).rows.map(r=>r.id),choose.map(r=>r.id));
  await request(bPath+'/data?table='+t.id,'GET',undefined,404);
  const p=empty.literature[0];
  const library=await request(aPath+'/folders','POST',{area:'literature',name:'证据'},201);
  await request(aPath+'/literature/link','POST',{paperId:p.id,folderId:library.id},201);
  await request('/catalog/action','POST',{action:'link',kind:'shared-paper',id:p.id,targetProjectId:b.id});
  assert.equal((await request(aPath+'/state')).paperLinks[0].paperId,(await request(bPath+'/state')).paperLinks[0].paperId);
  await request(aPath+'/literature/edge','POST',{fromId:p.id,toId:empty.literature[1].id},201);
  assert.equal((await request(bPath+'/state')).paperEdges.length,1);
  const draft=await request(aPath+'/documents','POST',{title:'研究稿'},201);
  const file=await request(aPath+'/files?name=notes.md','POST',Buffer.from('# 项目笔记'),201);
  assert.equal(Buffer.from(await request(aPath+'/files/'+file.id)).toString(),'# 项目笔记');
  await request(bPath+'/files/'+file.id,'GET',undefined,404);
  await request(bPath+'/documents/'+draft.id,'PATCH',{patch:{content:{type:'doc'}},expectedVersion:draft.version},404);
  await request('/documents/'+draft.id,'PATCH',{patch:{content:{type:'doc'}},expectedVersion:draft.version},404);
  const deck=new Zip();deck.file('ppt/slides/slide1.xml','<p:sld xmlns:p="urn:p" xmlns:a="urn:a"><a:p><a:t>Slide</a:t></a:p></p:sld>');
  const slide=await request(aPath+'/files?name=slides.pptx','POST',await deck.generateAsync({type:'uint8array'}),201);
  assert.ok((await request(aPath+'/files/'+slide.id)).byteLength>100);
  await request(aPath+'/bookmarks','POST',{name:'NCBI',url:'https://www.ncbi.nlm.nih.gov/'},201);
  const session=await request(aPath+'/sessions','POST',undefined,201);
  await request(bPath+'/sessions/'+session.session_id,'GET',undefined,404);
  await request('/catalog/action','POST',{action:'rename',kind:'session',id:session.session_id,projectId:a.id,name:'验证会话'});
  await request('/catalog/action','POST',{action:'move',kind:'session',id:session.session_id,projectId:a.id,targetProjectId:b.id});
  await request(aPath+'/sessions/'+session.session_id,'GET',undefined,404);
  assert.ok((await request('/projects')).find(p=>p.id===b.id).sessions.some(c=>c.title==='验证会话'));
  const aiFolder=await fetch(base+'/tools/catalog_edit',{method:'POST',headers:{'content-type':'application/json','x-clinsaber-project':b.id},body:JSON.stringify({action:'create',kind:'folder',area:'tools',name:'助手创建的目录'})});
  assert.equal(aiFolder.status,200);
  assert.ok((await request('/catalog')).areas.tools.find(p=>p.id===b.id).folders.some(f=>f.name==='助手创建的目录'));
  const result=await request(aPath+'/analyses','POST',{type:'histogram',fieldX:'age',tableId:t.id});
  assert.equal(result.n,8);assert.equal(result.rows[0].N,8);assert.equal(result.autoSync,true);
  assert.ok((await request(aPath+'/analyses/'+result.id+'/figure.svg')).byteLength>100);
  await request(bPath+'/analyses/'+result.id+'/figure.svg','GET',undefined,404);
  await request(aPath+'/documents/'+draft.id+'/analysis','POST',{analysisId:result.id,expectedVersion:draft.version});
  const group=choose[0].group,filtered=choose.filter(r=>r.group===group).length;
  assert.ok(filtered>0&&filtered<choose.length);
  await request(aPath+'/tables/'+t.id,'PATCH',{group,minAge:0,includedOnly:false,expectedVersion:t.version});
  let updated;
  for(let attempt=0;attempt<40;attempt++){
    updated=(await request(aPath+'/state')).analyses.find(x=>x.id===result.id);
    if(updated.n===filtered&&!updated.stale&&!updated.syncing)break;
    await wait(300);
  }
  assert.equal(updated.n,filtered);assert.equal(updated.rows[0].N,filtered);assert.equal(updated.stale,false);assert.notEqual(updated.runId,result.runId);
  const docx=await request(aPath+'/documents/'+draft.id+'/export');
  assert.equal(Buffer.from(docx).subarray(0,2).toString(),'PK');
  await request('/projects/'+a.id,'DELETE');
  await request(aPath+'/state','GET',undefined,404);
  const after=await request(bPath+'/state');
  assert.equal(after.documents.length,0);assert.equal(after.analyses.length,0);assert.equal(after.bookmarks.length,0);assert.equal(after.paperLinks.length,1);
  assert.ok(after.sources.some(x=>x.id===subset.id));
  await request('/projects/'+a.id+'/restore','POST');
  assert.equal((await request(aPath+'/state')).documents[0].id,draft.id);
  console.log('Workspace smoke passed: project isolation/delete/restore, shared source and graph, asset folders, session ownership, file upload/export, R auto-sync.');
} finally{
  if(child.exitCode===null){const exit=new Promise(resolve=>child.once('exit',resolve));child.kill();await exit;}
  try{if(importedTableId&&importedTableId<900000){
    const account=JSON.parse(readFileSync(path.join(dir,'baserow.local.json'),'utf8'));
    const origin=process.env.BASEROW_URL||'http://127.0.0.1:8320';
    const auth=await fetch(origin+'/api/user/token-auth/',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:account.email,password:account.password}),signal:AbortSignal.timeout(1500)});
    const token=await auth.json();
    await fetch(origin+'/api/database/tables/'+importedTableId+'/',{method:'DELETE',headers:{Authorization:'JWT '+(token.token||token.access_token)},signal:AbortSignal.timeout(1500)}).catch(()=>{});
  }}catch{}finally{try{unlinkSync(path.join(dir,'baserow.local.json'));}catch{}}
}
