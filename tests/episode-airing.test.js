"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),A=require("../episode-airing");
test("缺失、占位、非法和不完整的首播日期保持未知，不猜每周放送",()=>{
  for(const value of [null,undefined,"","0000-00-00","2026-02-30","2026-10","2026-1-01","pending"])assert.equal(A.state(value),"unknown");
  assert.equal(A.state("2024-02-29",Date.parse("2026-10-31T00:00:00Z")),"aired");
});
test("日期固定按UTC+8跨日，当天仅标已到首播日，未来日期独立于观看状态",()=>{
  const before=Date.parse("2026-10-30T15:59:59Z"),after=Date.parse("2026-10-30T16:00:00Z");
  assert.equal(A.state("2026-10-31",before),"upcoming");assert.equal(A.state("2026-10-31",after),"aired");
  assert.equal(A.description("2026-10-31",after),"2026-10-31 · 已到首播日");assert.equal(A.description("2026-11-01",after),"2026-11-01 · 尚未首播");
  assert.equal(A.description("2026-11-01",after,"发行"),"2026-11-01 · 尚未发行");
});
test("跨日及恢复焦点原地刷新颜色和无障碍说明，保留原标记并清理定时器",()=>{
  const doc=new EventTarget();doc.defaultView=new EventTarget();let now=Date.parse("2026-10-30T15:59:59.990Z"),timer,delay,cleared=0;
  const classes=new Set(["ml-episode-2"]),attrs={},control={dataset:{},classList:{toggle:(name,on)=>on?classes.add(name):classes.delete(name)},setAttribute:(k,v)=>attrs[k]=v};
  const stop=A.watch([{control,date:"2026-10-31",label:"第5话：看过"}],{doc,now:()=>now,setTimer:(fn,ms)=>(timer=fn,delay=ms,1),clearTimer:()=>cleared++});
  assert.equal(control.dataset.airing,"upcoming");assert(classes.has("ml-episode-2"));assert(delay<=31);assert(attrs["aria-label"].includes("尚未首播"));
  now+=40;timer();assert.equal(control.dataset.airing,"aired");assert(classes.has("ml-episode-2"));assert(!classes.has("is-upcoming"));assert(attrs["aria-label"].includes("已到首播日"));
  now-=86400000;doc.defaultView.dispatchEvent(new Event("focus"));assert.equal(control.dataset.airing,"upcoming");stop();const count=cleared;doc.dispatchEvent(new Event("visibilitychange"));assert.equal(cleared,count);
});
