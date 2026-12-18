import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeProvider,redactProviderError} from '../server/provider.mjs';
test('saving model options preserves secrets without returning them and rejects malformed headers',()=>{
  const old=normalizeProvider({baseUrl:'https://example.org',model:'gpt-6.2-sol',apiKey:'private-key',headers:{'x-token':'private-header'},wireApi:'responses',reasoningEffort:'xhigh'});
  const next=normalizeProvider({baseUrl:old.baseUrl,model:old.model,apiKey:''},old);
  assert.equal(next.apiKey,'private-key');assert.deepEqual(next.headers,old.headers);assert.equal(next.wireApi,'responses');assert.equal(next.storeResponses,false);
  assert.equal(redactProviderError('private-key private-header',next),'[redacted] [redacted]');
  assert.throws(()=>normalizeProvider({...old,headers:{'x-token':'value\r\ninjected:true'}}));
  assert.throws(()=>normalizeProvider({...old,baseUrl:'http://remote.example.org'}));
  assert.equal(normalizeProvider({...old,baseUrl:'http://remote.example.org',allowInsecureHttp:true}).allowInsecureHttp,true);
});
