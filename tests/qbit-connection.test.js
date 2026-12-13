"use strict";
const {test}=require("node:test"), assert=require("node:assert/strict"), http=require("node:http");
const {QbitClient}=require("../core");
const key="qbt_"+"A".repeat(28), ok=value=>({status:200,headers:{},text:typeof value==="string"?value:JSON.stringify(value)});

test("API密钥认证使用真实HTTP Bearer读取连接信息，不请求登录或发送Cookie",async t=>{
  const requests=[],logs=[];
  const server=http.createServer((req,res)=>{
    requests.push({method:req.method,path:req.url});
    assert.equal(req.headers.authorization,"Bearer "+key);assert.equal(req.headers.cookie,undefined);
    assert.equal(req.headers.origin,`http://127.0.0.1:${server.address().port}`);
    const data={"/api/v2/app/version":"v5.2.3.10","/api/v2/app/webapiVersion":"2.14.1","/api/v2/torrents/info":[{name:"不保存的任务名",hash:"sensitive"}],"/api/v2/rss/rules":{one:{}},"/api/v2/rss/items":{folder:{feed:{url:"https://example.com/rss"}}}};
    assert(Object.hasOwn(data,req.url));res.end(typeof data[req.url]==="string"?data[req.url]:JSON.stringify(data[req.url]));
  });
  await new Promise(r=>server.listen(0,"127.0.0.1",r));t.after(()=>new Promise(r=>server.close(r)));
  const client=new QbitClient(`http://127.0.0.1:${server.address().port}`,"ignored","ignored",undefined,{authMode:"api-key",apiKey:key,log:(event,fields)=>logs.push({event,...fields})});
  client.cookie="SID=stale";
  assert.deepEqual(await client.connectionInfo(),{version:"v5.2.3.10",apiVersion:"2.14.1",torrentCount:1,ruleCount:1,feedCount:1});
  assert.equal(requests.length,5);assert(requests.every(r=>r.method==="GET"));
  assert(!JSON.stringify(logs).includes(key));assert(!JSON.stringify(logs).includes("不保存的任务名"));assert(!JSON.stringify(logs).includes("sensitive"));
});

test("密钥失效不回退密码或重试登录，错误和日志不泄露正文",async()=>{
  const calls=[],logs=[],client=new QbitClient("http://localhost","username","password",async req=>{calls.push(req);return {status:403,headers:{},text:key};},{authMode:"api-key",apiKey:key,log:(...row)=>logs.push(row)});
  await assert.rejects(client.login(),e=>e.message.includes("403")&&!e.message.includes(key));
  assert.equal(calls.length,1);assert(calls[0].url.endsWith("app/version"));assert(!JSON.stringify(logs).includes(key));
  await assert.rejects(client.request("auth/login",{}),/不调用登录/);assert.equal(calls.length,1);
});

test("无效密钥、认证方式和越界接口在发送前拒绝",async()=>{
  let calls=0;const send=async()=>{calls++;return ok("v5.2.3");};
  for(const value of ["","invalid",key+"\r\nX:value"])assert.throws(()=>new QbitClient("http://localhost","","",send,{authMode:"api-key",apiKey:value}),/密钥格式/);
  assert.throws(()=>new QbitClient("http://localhost","","",send,{authMode:"other"}),/认证方式/);
  const client=new QbitClient("http://localhost","","",send,{authMode:"api-key",apiKey:key});
  await assert.rejects(client.request("../../auth/login"),/路径/);assert.equal(calls,0);
});

test("只读探测要求任务数组和合法版本，不把HTML或畸形接口当成功",async()=>{
  const html=new QbitClient("http://localhost","","",async()=>ok("<html>login</html>"),{authMode:"api-key",apiKey:key});
  await assert.rejects(html.connectionInfo(),/版本接口/);
  const bad=new QbitClient("http://localhost","","",async req=>ok(req.url.endsWith("app/version")?"v5.2.3":req.url.endsWith("webapiVersion")?"2.14.1":{}),{authMode:"api-key",apiKey:key});
  await assert.rejects(bad.connectionInfo(),/响应格式/);
});

test("连接失败及超时只有脱敏提示，不自动重试",async()=>{
  const logs=[];let count=0;
  const client=new QbitClient("http://localhost","","",async req=>{count++;assert.equal(req.timeout,5000);throw new Error(key+" timeout");},{authMode:"api-key",apiKey:key,timeout:5000,log:(...row)=>logs.push(row)});
  await assert.rejects(client.login(),e=>e.message.includes("5 秒")&&!e.message.includes(key));assert.equal(count,1);assert(!JSON.stringify(logs).includes(key));
});
