"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),os=require("node:os"),path=require("node:path");
const {MikanRss,RULE,FEED,sourceUrl,findFeed}=require("../qbit-rss");
const url="https://mikanani.me/RSS/MyBangumi?token=private-fixture",clone=v=>JSON.parse(JSON.stringify(v));
async function fixture(t,options={}){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"ml-rss-"));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const writes=[],saved=[],secrets=new Map([["rss",url]]),logs=[],notices=[],rules=options.rules||{};
  let feed=options.feed||null,failRead=false;
  const prefs={rss_processing_enabled:true,rss_auto_downloading_enabled:true,rss_refresh_interval:30,save_path:"UNCHANGED",...options.prefs};
  const client={base:"http://127.0.0.1:8070",login:async()=>"v5.2.3.10",json:async route=>{
    if(route==="rss/rules")return clone(rules);
    if(route.startsWith("rss/items"))return feed?{[FEED]:clone(feed)}:{};
    if(route==="app/preferences")return clone(prefs);
    if(route==="torrents/info")return [];
    throw new Error("unexpected read");
  },request:async(route,params)=>{
    writes.push({route,params:clone(params)});
    if(route==="rss/setRule")rules[params.ruleName]=JSON.parse(params.ruleDef);
    else if(route==="rss/addFeed")feed={url,uid:"feed-uid",isLoading:false,hasError:!!options.feedError,lastBuildDate:"",articles:[{id:"old-1",isRead:false},{id:"old-2",isRead:false}]};
    else if(route==="rss/markAsRead"){if(!options.badMark)for(const article of feed.articles)article.isRead=true;}
    else if(route==="app/setPreferences")Object.assign(prefs,JSON.parse(params.json));
    else if(route!=="rss/refreshItem")throw new Error("unexpected mutation");
  }};
  const plugin={settings:{downloadRoot:root,mikanRssSecret:"rss"},state:{qbitRss:null},app:{secretStorage:{getSecret:k=>secrets.get(k),setSecret:async(k,v)=>secrets.set(k,v)}},
    secret:key=>secrets.get(plugin.settings[key]),qbitSettingsIdentity:()=>"connection",qbitClient:()=>client,notifyQbitSettings(){},notify:s=>notices.push(s),
    save:async()=>saved.push(clone(plugin.state)),logger:{record:(...args)=>logs.push(args)}};
  const service=new MikanRss(plugin,{sleep:async()=>{},attempts:2});
  return{service,plugin,client,writes,saved,secrets,logs,notices,rules,prefs,get feed(){return feed;}};
}
test("首次跳过已有资源后启用，迁移仅此源的冲突规则，秘密只存钥匙串",async t=>{
  const other="https://example.com/feed",f=await fixture(t,{rules:{"文件":{enabled:true,affectedFeeds:[url]},other:{enabled:true,affectedFeeds:[url,other],lastMatch:"preserve"}}});
  const info=await f.service.enable();assert(info.enabled&&info.pathCorrect);assert.equal(f.plugin.state.qbitRss.skipped,2);
  const mark=f.writes.findIndex(w=>w.route==="rss/markAsRead"),enable=f.writes.findIndex(w=>w.route==="rss/setRule"&&w.params.ruleName===RULE&&JSON.parse(w.params.ruleDef).enabled);
  assert(mark>=0&&enable>mark);assert.equal(f.rules["文件"].enabled,false);assert.deepEqual(f.rules.other.affectedFeeds,[other]);assert.equal(f.rules.other.lastMatch,"preserve");
  assert.equal(f.prefs.save_path,"UNCHANGED");assert(!f.writes.some(w=>w.route==="torrents/add"||w.route==="app/setPreferences"));
  assert.equal(f.rules[RULE].torrentParams.save_path,path.join(f.plugin.settings.downloadRoot,"Downloads"));
  assert(!JSON.stringify(f.saved).includes("private-fixture"));assert(!JSON.stringify(f.logs).includes("private-fixture"));assert.equal(f.secrets.size,2);
});
test("重复启用与暂停恢复保留已读和匹配历史，未读新资源不被重新跳过",async t=>{
  const f=await fixture(t);await f.service.enable();f.feed.articles.push({id:"new",isRead:false});f.rules[RULE].lastMatch="keep";f.rules[RULE].previouslyMatchedEpisodes=["ep"];
  f.writes.length=0;await f.service.pause();assert.equal(f.rules[RULE].enabled,false);await f.service.enable();
  assert.equal(f.rules[RULE].lastMatch,"keep");assert.deepEqual(f.rules[RULE].previouslyMatchedEpisodes,["ep"]);
  assert(!f.writes.some(w=>["rss/markAsRead","rss/addFeed","app/setPreferences","torrents/stop"].includes(w.route)));assert.equal(f.feed.articles.at(-1).isRead,false);
});
test("首次获取失败或旧资源跳过未核对成功时不启用，之后允许重试",async t=>{
  for(const options of [{feedError:true},{badMark:true}]){const f=await fixture(t,options);await assert.rejects(f.service.enable(),/获取 RSS 失败|跳过状态核对失败/);assert.equal(f.rules[RULE].enabled,false);assert.equal(f.plugin.state.qbitRss,null);assert.equal(f.service.running,false);}
});
test("开启全局RSS会启动其他规则时先暂停插件规则，不更改全局偏好",async t=>{
  const f=await fixture(t,{rules:{other:{enabled:true,affectedFeeds:["https://example.com"]}},prefs:{rss_auto_downloading_enabled:false}});
  await assert.rejects(f.service.enable(),/同时启动其他规则/);assert.equal(f.rules[RULE].enabled,false);assert.equal(f.prefs.rss_auto_downloading_enabled,false);
});
test("没有其他启用规则时仅开启两个RSS开关，目录与其他全局配置不变",async t=>{
  const f=await fixture(t,{prefs:{rss_processing_enabled:false,rss_auto_downloading_enabled:false}});await f.service.enable();
  const write=f.writes.find(w=>w.route==="app/setPreferences");assert.deepEqual(JSON.parse(write.params.json),{rss_processing_enabled:true,rss_auto_downloading_enabled:true});assert.equal(f.prefs.save_path,"UNCHANGED");
});
test("已有初始化凭据但缓存丢失时拒绝重新初始化，避免旧资源重新下载",async t=>{
  const f=await fixture(t);await f.service.enable();f.feed.uid="changed";f.writes.length=0;await assert.rejects(f.service.enable(),/缓存已更换/);assert.equal(f.writes.length,0);
});
test("订阅响应和路径状态可诊断，刷新不重置已读记录或写下载规则",async t=>{
  const f=await fixture(t);await f.service.enable();f.writes.length=0;const status=await f.service.refresh();
  assert.equal(status.articleCount,2);assert.equal(status.intervalMinutes,30);assert(!JSON.stringify(status).includes("private-fixture"));assert.deepEqual(f.writes.map(w=>w.route),["rss/refreshItem"]);
});
test("拒绝无效私有源与配置中途变化，不把原始错误或Token写入提示",async t=>{
  for(const value of ["not a URL","https://evil.example/RSS/MyBangumi?token=private-fixture","https://mikanani.me/RSS/MyBangumi"]){assert.throws(()=>sourceUrl(value),e=>!e.message.includes("private-fixture"));}
  assert.equal(findFeed({Folder:{Source:{url,uid:"1"}}},url).itemPath,"Folder\\Source");
  const f=await fixture(t);f.client.login=async()=>{f.plugin.qbitSettingsIdentity=()=>"changed";};await assert.rejects(f.service.enable(),/配置已变化/);assert.equal(f.writes.length,0);
});
test("系统代理用于本机RSS及种子文件HTTP请求，不更改BT代理开关或覆盖已有其他代理",async t=>{
  const f=await fixture(t,{prefs:{proxy_type:"None",proxy_bittorrent:false,proxy_peer_connections:false,proxy_misc:false}});
  f.plugin.resolveSystemProxy=async()=>"PROXY 127.0.0.1:7897";const info=await f.service.useSystemProxy();assert(info.nonBtOnly);
  assert.equal(f.prefs.proxy_rss,true);assert.equal(f.prefs.proxy_bittorrent,false);assert.equal(f.prefs.proxy_misc,true);
  f.prefs.proxy_type="SOCKS5";f.prefs.proxy_bittorrent=true;await assert.rejects(f.service.useSystemProxy(),/已有其他代理/);
  f.client.base="http://remote.example:8080";await assert.rejects(f.service.useSystemProxy(),/只可为本机/);
});
