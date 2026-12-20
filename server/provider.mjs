const efforts=new Set(['default','none','minimal','low','medium','high','xhigh']);
export function cleanBaseUrl(raw){return String(raw??'').trim().replace(/\/+$/,'');}
export function providerProfileKey(baseUrl,model){
  const u=cleanBaseUrl(baseUrl).toLowerCase();
  const m=String(model??'').trim();
  return u&&m?`${u}::${m}`:'';
}
export function normalizeProvider(input,old={}){
  const cleanUrl=cleanBaseUrl(input?.baseUrl);
  const url=new URL(cleanUrl);
  if(!['https:','http:'].includes(url.protocol)||url.username||url.password||url.search||url.hash)throw new Error('请输入不含账号、查询参数的 API 地址。');
  const sameEndpoint=Boolean(old?.baseUrl&&cleanBaseUrl(old.baseUrl).toLowerCase()===cleanUrl.toLowerCase());
  const baseOld=sameEndpoint?old:{};
  const allowInsecureHttp=input.allowInsecureHttp??baseOld.allowInsecureHttp??false;
  if(url.protocol==='http:'&&!['localhost','127.0.0.1','[::1]'].includes(url.hostname)&&!allowInsecureHttp)throw new Error('此地址使用 HTTP，请明确启用该连接的 HTTP 选项。');
  if(!input.model?.trim())throw new Error('请输入模型名称。');
  const wireApi=input.wireApi??baseOld.wireApi??'chat_completions';
  if(!['responses','chat_completions'].includes(wireApi))throw new Error('未知的模型接口协议。');
  const reasoningEffort=input.reasoningEffort??baseOld.reasoningEffort??'default';
  if(!efforts.has(reasoningEffort))throw new Error('未知的推理强度。');
  const headers=input.headers??baseOld.headers??{};
  if(!headers||Array.isArray(headers)||typeof headers!=='object'||Object.entries(headers).some(([k,v])=>!/^[-!#$%&'*+.^_`|~0-9a-z]+$/i.test(k)||typeof v!=='string'||/[\r\n]/.test(v)))throw new Error('自定义请求头必须是有效的 JSON 字符串键值对象。');
  if(Object.keys(headers).some(k=>['host','content-length','connection','content-type'].includes(k.toLowerCase())))throw new Error('请勿覆盖接口传输所需的请求头。');
  const apiKey=input.clearApiKey===true?'':(input.apiKey||baseOld.apiKey||'');
  return {baseUrl:cleanUrl,model:input.model.trim(),apiKey,wireApi,reasoningEffort,storeResponses:input.storeResponses??baseOld.storeResponses??false,requiresApiKey:input.requiresApiKey??baseOld.requiresApiKey??true,headers,allowInsecureHttp};
}
export function isProviderConfigured(s){return !!(s?.baseUrl&&s.model&&(s.apiKey||s.requiresApiKey===false));}
export function providerHeaders(s){
  const customHeaders=Object.fromEntries(
    Object.entries(s.headers||{}).filter(([k])=>{
      const low=k.toLowerCase();
      return !(s.apiKey&&(low==='authorization'||low==='proxy-authorization'));
    })
  );
  return {'Content-Type':'application/json',...customHeaders,...(s.apiKey?{Authorization:`Bearer ${s.apiKey}`}:{})};
}
export function redactProviderError(message,s={}){
  let safe=String(message);for(const value of [s.apiKey,...Object.values(s.headers||{})])if(value)safe=safe.replaceAll(value,'[redacted]');return safe;
}
export function probeRequest(s){
  const responses=s.wireApi==='responses';
  const disableChatCoT=!responses&&(s.reasoningEffort==='none'||(/:11434\b/.test(s.baseUrl||'')&&(!s.reasoningEffort||s.reasoningEffort==='default')));
  return {url:s.baseUrl+(responses?'/responses':'/chat/completions'),options:{method:'POST',headers:providerHeaders(s),body:JSON.stringify(responses?{model:s.model,input:'请只回复：连接成功',store:s.storeResponses===true,...(s.reasoningEffort&&s.reasoningEffort!=='default'?{reasoning:{effort:s.reasoningEffort}}:{}),max_output_tokens:512}:{model:s.model,...(disableChatCoT?{reasoning_effort:'none'}:{}),messages:[{role:'user',content:'请只回复：连接成功'}],max_tokens:512}),signal:AbortSignal.timeout(60000)}};
}
