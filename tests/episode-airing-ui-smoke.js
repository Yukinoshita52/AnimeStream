async function runEpisodeAiringUiSmoke(plugin,doc){
  const assert=(v,m)=>{if(!v)throw Error(m);},results=[],root=doc.createElement("div"),C=plugin.core,now=Date.now(),day=offset=>new Date(now+8*3600000+offset*86400000).toISOString().slice(0,10);
  const episodes=[[-1,0],[1,0],[null,0],[1,2],[1,1],[1,3]].map(([offset,type],i)=>({type,episode:{id:i+1,sort:i+1,type:0,name_cn:"测试章节"+(i+1),airdate:offset==null?"":day(offset)}}));
  episodes.push({type:0,episode:{id:7,sort:13.5,type:1,name_cn:"特别篇",airdate:day(1)}});
  const note={fm:{bgm_id:1,title:"首播日期配色",subject_type:2,status:"在看",score:0,episodes_total:6}};let writes=0,reads=0;
  const detail=()=>({note,episodes,collection:{ep_status:1},snapshot:C.snapshot({type:3,rate:0,subject_type:2},episodes)});
  const fake={core:C,panels:new Set(),busy:false,notes:async()=>[note],loadSubjectDetail:async()=>{reads++;return detail();},notify(){},applyBangumiAction:async(id,action)=>{writes++;episodes.find(e=>e.episode.id===action.id).type=action.value;return detail();}};
  root.className="ml-library-view";root.style.cssText="position:fixed;left:0;top:0;width:1000px;height:720px;z-index:9998";doc.body.append(root);
  const panel=new plugin.ui.LibraryPanel(fake,root,{register(){}}),get=id=>root.querySelector(`[data-episode-id="${id}"]`),css=el=>doc.defaultView.getComputedStyle(el);
  try{
    await panel.mount();await panel.select(1);
    assert(get(1).dataset.airing==="aired"&&get(2).dataset.airing==="upcoming"&&get(3).dataset.airing==="unknown","首播状态分组不正确");
    assert(css(get(1)).backgroundColor!==css(get(2)).backgroundColor&&css(get(2)).borderStyle==="dashed"&&css(get(3)).borderStyle!=="dashed","已到日期与未来格子未区分");
    assert(get(2).getAttribute("aria-label").includes("尚未首播")&&get(3).title.includes("日期未提供"),"颜色没有文字说明");results.push("已到日 / 未来 / 未知配色、虚线和无障碍说明");
    const theme=doc.body.className,luminance=color=>{const rgb=color.match(/[\d.]+/g).slice(0,3).map(v=>+v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);return rgb[0]*.2126+rgb[1]*.7152+rgb[2]*.0722;};
    try{for(const name of["theme-dark","theme-light"]){doc.body.classList.remove("theme-dark","theme-light");doc.body.classList.add(name);for(const id of[1,2]){const s=css(get(id)),a=luminance(s.color),b=luminance(s.backgroundColor);assert((Math.max(a,b)+.05)/(Math.min(a,b)+.05)>=4.5,"深浅主题文字对比度不足");}}}finally{doc.body.className=theme;}results.push("深浅主题均有清晰文字对比度");
    assert(get(4).classList.contains("ml-episode-2")&&css(get(4)).backgroundColor!==css(get(2)).backgroundColor,"未来日期覆盖已看绿色");
    assert(get(5).classList.contains("ml-episode-1")&&get(6).classList.contains("ml-episode-3")&&!get(2).disabled,"未来章节标记色或操作被禁用");results.push("观看状态色优先，未来章节仍可操作");
    get(2).dispatchEvent(new doc.defaultView.MouseEvent("contextmenu",{bubbles:true,cancelable:true}));const pop=doc.querySelector(".ml-episode-popover");assert(pop?.textContent.includes("尚未首播")&&writes===0,"打开未来章节写入或丢失日期说明");
    pop.querySelector('[data-episode-action="1"]').click();await new Promise(r=>setTimeout(r,0));assert(writes===1&&get(2).classList.contains("ml-episode-1")&&get(2).dataset.airing==="upcoming","标记后首播分类丢失");results.push("浮层显示日期说明，标记后保留首播分类");
    root.querySelector('[data-episode-group="1"]').click();assert(get(7).dataset.airing==="upcoming","特别篇未按自己的日期显示");const before=reads;
    doc.defaultView.dispatchEvent(new Event("focus"));assert(reads===before,"恢复焦点额外请求远端");panel.showList();assert(panel.airingCleanup===null,"返回列表未释放日期监听");panel.dispose();results.push("分组、焦点恢复和退出清理不访问远端");
    return{passed:results.length,results,realNetworkWrites:0};
  }finally{panel.dispose();root.remove();}
}
