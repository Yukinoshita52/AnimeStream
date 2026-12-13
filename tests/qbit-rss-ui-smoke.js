async function runQbitRssUiSmoke(plugin, doc) {
  const assert=(ok,message)=>{if(!ok)throw new Error(message);},tick=()=>new Promise(r=>setTimeout(r,10));
  const P=require("node:path"),fixtureRoot=P.join(P.sep==="\\"?"E:\\":"/","workspace","media-library","AnimeStream");
  const root=doc.createElement("div");root.style.cssText="position:fixed;left:-10000px;width:736px";doc.body.append(root);
  const calls=[],host={app:plugin.app,settings:{downloadRoot:fixtureRoot,mikanRssSecret:""},state:{},
    qbitSettingsViews:new Set(),save:async()=>{},run:fn=>fn(),qbitSettingsIdentity:()=>"fixture",notifyQbitSettings(){for(const v of this.qbitSettingsViews)if(v.el.isConnected)v.update();else this.qbitSettingsViews.delete(v);},
    downloads:{running:false,data:{works:{1:{}},resources:{a:{}}},request:async()=>calls.push("compare"),schedule(){},start(){}}};
  host.rssDownloads={useSystemProxy:async()=>calls.push("proxy")};
  host.openDownloadManager=async()=>calls.push("open");
  try{
    plugin.renderQbitSettings(root,host);
    assert(root.textContent.includes("1 部作品"),"缺少新的资源比对说明");
    assert(root.textContent.includes(P.join("AnimeStream","Downloads"))&&root.textContent.includes("只在 Obsidian 打开时新增任务"),"缺少保存目录与运行方式");
    for(const text of ["打开下载管理","刷新并比对","使用系统代理"]){[...root.querySelectorAll("button")].find(b=>b.textContent===text).click();await tick();}
    assert(JSON.stringify(calls)===JSON.stringify(["open","compare","proxy"]),"订阅动作没有关联对应服务");
    host.downloads.running=true;host.notifyQbitSettings();assert([...root.querySelectorAll("button")].find(b=>b.textContent==="刷新并比对").disabled&&!([...root.querySelectorAll("button")].find(b=>b.textContent==="打开下载管理").disabled),"后台刷新应防重，但不能锁住返回下载管理");
    host.downloads.running=false;host.downloads.error="测试失败";host.notifyQbitSettings();
    assert(root.textContent.includes("测试失败")&&!root.textContent.includes("首次跳过 12"),"仍展示旧的RSS已读模式");
    root.remove();host.notifyQbitSettings();assert(host.qbitSettingsViews.size===0,"设置关闭后引用未释放");
    return{passed:3,realNetworkWrites:0,realFileWrites:0};
  }finally{root.remove();}
}
