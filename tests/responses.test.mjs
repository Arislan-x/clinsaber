import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';

process.env.CLINSABER_DATA_DIR=mkdtempSync(path.join(tmpdir(),'clinsaber-responses-'));
process.env.CLINSABER_ENGINE_PORT='4324';
process.env.CLINSABER_API_URL='http://127.0.0.1:4325';
const store=await import('../server/store.mjs');
const {saveSettings,publicSettings}=await import('../server/domain.mjs');
const {callTool}=await import('../server/tools.mjs');
const {runAgent,stopEngine,testProvider}=await import('../server/agent.mjs');

test('Responses passes custom authorization, xhigh and store=false through OpenCode and executes MCP tools',{timeout:100000},async()=>{
  let requests=0;const called=[];const captured=[];
  const toolApi=http.createServer(async(req,res)=>{try{let b='';for await(const c of req)b+=c;const name=req.url.split('/').at(-1);called.push(name);const result=await callTool(name,JSON.parse(b));res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(result));}catch(e){res.writeHead(400,{'Content-Type':'application/json'});res.end(JSON.stringify({error:e.message}));}});
  const provider=http.createServer(async(req,res)=>{
    if(req.url!=='/responses'){res.writeHead(404);res.end();return;}
    let raw='';for await(const c of req)raw+=c;const request=JSON.parse(raw);captured.push({request,headers:req.headers});requests++;
    const id='resp_'+requests;const stamp=Math.floor(Date.now()/1000);
    const response={id,object:'response',created_at:stamp,model:'gpt-6.2-sol',status:'completed',output:[],usage:{input_tokens:10,output_tokens:5,total_tokens:15,input_tokens_details:{cached_tokens:0},output_tokens_details:{reasoning_tokens:0}}};
    if(!request.stream){res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({...response,output:[{type:'message',id:'msg_probe',role:'assistant',status:'completed',content:[{type:'output_text',text:'连接成功',annotations:[]}]}]}));return;}
    const outputs=(request.input||[]).filter(i=>i.type==='function_call_output');
    const done=outputs.some(o=>JSON.stringify(o.output).includes('Responses MCP integration verified.'));
    const suffix=outputs.length?'document_append':'workspace_read';
    const tool=request.tools?.find(t=>t.name?.endsWith(suffix));
    res.writeHead(200,{'Content-Type':'text/event-stream'});let seq=0;
    function event(type,data){res.write(`event: ${type}\ndata: ${JSON.stringify({type,sequence_number:seq++,...data})}\n\n`);}
    event('response.created',{response:{...response,status:'in_progress',usage:null}});
    if(!done&&tool){
      const args=JSON.stringify(outputs.length?{id:'manuscript',text:'Responses MCP integration verified.',expected_version:1}:{});
      const item={type:'function_call',id:'fc_'+requests,call_id:'call_'+requests,name:tool.name,arguments:args,status:'completed'};
      event('response.output_item.added',{output_index:0,item:{...item,arguments:'',status:'in_progress'}});
      event('response.function_call_arguments.delta',{item_id:item.id,output_index:0,delta:args});
      event('response.function_call_arguments.done',{item_id:item.id,output_index:0,arguments:args});
      event('response.output_item.done',{output_index:0,item});response.output=[item];
    }else{
      const text='Responses controlled transport test completed.';
      const part={type:'output_text',text,annotations:[]};
      const item={id:'msg_'+requests,type:'message',role:'assistant',status:'completed',content:[part]};
      event('response.output_item.added',{output_index:0,item:{...item,status:'in_progress',content:[]}});
      event('response.content_part.added',{item_id:item.id,output_index:0,content_index:0,part:{...part,text:''}});
      event('response.output_text.delta',{item_id:item.id,output_index:0,content_index:0,delta:text});
      event('response.output_text.done',{item_id:item.id,output_index:0,content_index:0,text});
      event('response.content_part.done',{item_id:item.id,output_index:0,content_index:0,part});
      event('response.output_item.done',{output_index:0,item});response.output=[item];
    }
    event('response.completed',{response});res.end();
  });
  await new Promise(r=>toolApi.listen(4325,'127.0.0.1',r));await new Promise(r=>provider.listen(4326,'127.0.0.1',r));
  try{
    saveSettings({baseUrl:'http://127.0.0.1:4326',model:'gpt-6.2-sol',wireApi:'responses',reasoningEffort:'xhigh',storeResponses:false,requiresApiKey:false,headers:{'x-openai-actor-authorization':'private-test-header'}});
    assert.equal(publicSettings().configured,true);assert.ok(!JSON.stringify(publicSettings()).includes('private-test-header'));
    assert.equal((await testProvider()).message,'连接成功');
    await runAgent('responses-test','Read the workspace, then append the requested verification sentence using MCP tools.');
    const history=store.messages('responses-test');assert.ok(!history.some(m=>m.role==='error'),JSON.stringify(history));
    assert.ok(called.includes('workspace_read'),JSON.stringify({called,requests,history}));assert.ok(called.includes('document_append'),JSON.stringify({called,requests,history}));
    assert.match(JSON.stringify(store.get('document','manuscript').content),/Responses MCP integration verified/);
    for(const {request,headers} of captured){assert.equal(request.model,'gpt-6.2-sol');assert.equal(request.store,false);assert.equal(request.reasoning?.effort,'xhigh');assert.equal(headers['x-openai-actor-authorization'],'private-test-header');}
  }finally{stopEngine();provider.closeAllConnections();toolApi.closeAllConnections();await Promise.all([new Promise(r=>provider.close(r)),new Promise(r=>toolApi.close(r))]);}
});
