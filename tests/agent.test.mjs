import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

process.env.CLINSABER_DATA_DIR=mkdtempSync(path.join(tmpdir(),'clinsaber-agent-'));
process.env.CLINSABER_ENGINE_PORT='4322';
process.env.CLINSABER_API_URL='http://127.0.0.1:4321';
const store=await import('../server/store.mjs');
const {saveSettings}=await import('../server/domain.mjs');
const {callTool}=await import('../server/tools.mjs');
const {runAgent,stopEngine}=await import('../server/agent.mjs');

test('OpenCode calls the actual MCP asset tools and persists their changes (controlled provider)',{timeout:100000},async()=>{
  let requests=0;const called=[];
  const toolApi=http.createServer(async(req,res)=>{try{let b='';for await(const c of req)b+=c;const name=req.url.split('/').at(-1);called.push(name);const result=await callTool(name,JSON.parse(b));res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(result));}catch(e){res.writeHead(400,{'Content-Type':'application/json'});res.end(JSON.stringify({error:e.message}));}});
  const provider=http.createServer(async(req,res)=>{
    if(!req.url.includes('chat/completions')){res.writeHead(404);res.end();return;}
    let text='';for await(const chunk of req)text+=chunk;const request=JSON.parse(text);requests++;
    const hasAppend=request.messages.some(m=>m.role==='tool'&&JSON.stringify(m.content).includes('MCP transport integration verified.'));
    const hasWorkspace=request.messages.some(m=>m.role==='tool');
    const suffix=hasWorkspace?'document_append':'workspace_read';
    const tool=request.tools?.find(t=>t.function.name.endsWith(suffix));
    const toolArgs=hasWorkspace?{id:'manuscript',text:'MCP transport integration verified.',expected_version:1}:{};
    const chunks=[];
    if(!hasAppend&&tool){chunks.push({delta:{role:'assistant',tool_calls:[{index:0,id:'call_'+requests,type:'function',function:{name:tool.function.name,arguments:JSON.stringify(toolArgs)}}]},finish_reason:null});chunks.push({delta:{},finish_reason:'tool_calls'});}
    else chunks.push({delta:{role:'assistant',content:'Controlled transport test completed.'},finish_reason:'stop'});
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    for(const choice of chunks)res.write('data: '+JSON.stringify({id:'mock-'+requests,object:'chat.completion.chunk',created:Math.floor(Date.now()/1000),model:'transport-test',choices:[{index:0,...choice}]})+'\n\n');
    res.end('data: [DONE]\n\n');
  });
  await new Promise(r=>toolApi.listen(4321,'127.0.0.1',r));await new Promise(r=>provider.listen(4323,'127.0.0.1',r));
  try{
    saveSettings({baseUrl:'http://127.0.0.1:4323/v1',model:'transport-test',apiKey:'local-test-only'});
    await runAgent('transport-test','Read the workspace, then append the requested test sentence to manuscript using MCP tools.');
    const history=store.messages('transport-test');
    const error=history.find(m=>m.role==='error');assert.ok(!error,error?.body.text);
    assert.ok(called.includes('workspace_read'),JSON.stringify({called,requests,history}));
    assert.ok(called.includes('document_append'),JSON.stringify({called,requests,history}));
    assert.match(JSON.stringify(store.get('document','manuscript').content),/MCP transport integration verified/);
  }finally{stopEngine();provider.closeAllConnections();toolApi.closeAllConnections();await Promise.all([new Promise(r=>provider.close(r)),new Promise(r=>toolApi.close(r))]);}
});
