async function runActivityDetailUiSmoke(plugin, doc) {
  const results = [], T = plugin.timeline, D = plugin.activityDetail;
  const assert = (ok, message) => { if (!ok) throw new Error(message); };
  const parse = html => new doc.defaultView.DOMParser().parseFromString(html, "text/html");
  const info = body => parse(`<span class="info_full">${body}<div class="post_actions date">昨天 · API</div></span>`).querySelector(".info_full");
  const card = '<div class="card"><p class="title"><a href="/subject/27364">冰菓<small>氷菓</small></a></p><p>不保存的剧情简介</p></div>';
  const source = info('看过 <a href="/subject/ep/152245">ep.3 日文标题</a>' + card);
  const detail = D.fromWeb(source, 4), formatted = D.describe({ cat: 4, detail });
  assert(formatted.summary === "看过《冰菓》第 3 集" && formatted.secondary === "日文标题", "网页作品或章节提取错误");
  assert(!JSON.stringify(detail).includes("API") && !JSON.stringify(detail).includes("剧情简介"), "原卡片资料或来源混入缓存");
  results.push("网页单集提取中文作品名、章节号与操作，去除卡片和来源");
  const collection = D.fromWeb(info('在看 <a href="https://bangumi.tv/subject/27364" data-subject-name-cn="冰菓">氷菓</a>'), 3);
  assert(D.describe({ cat: 3, detail: collection }).summary === "将《冰菓》标记为在看", "收藏操作提取错误");
  const evil = D.fromWeb(info('看过 <a href="https://evil.invalid/subject/999">假作品</a><script>bad()</script>'), 3);
  assert(!evil.subjects.length && !JSON.stringify(evil).includes("bad()"), "站外链接或脚本内容被接纳");
  results.push("收藏操作和 Bangumi 别名域名，拒绝站外作品与脚本");
  const bulk = D.fromWeb(info('看过了第12话 <a href="/subject/27364">冰菓</a><a href="/subject/ep/1">第1话</a><a href="/subject/ep/2">第2话</a>'), 4);
  assert(!bulk.episode && D.describe({ cat: 4, detail: bulk }).secondary.includes("第12话"), "批量记录被误记成第一集");
  results.push("网页批量原意保留，不把合并胶囊伪装为单集");

  const account = T.newAccount({ id: 7, username: "alice", time_offset: 8 }); account.complete = true; account.detailsVersion = T.DETAILS_VERSION;
  for (let i = 1; i <= 6; i++) account.events[i] = { id: i, cat: 4, createdAt: Date.parse(`2024-01-0${i}T00:00:00Z`) / 1000, detail };
  account.events[7] = { id: 7, cat: 3, createdAt: Date.parse("2024-01-06T01:00:00Z") / 1000, detail: { version: 1, action: "看过", subjects: [{ id: 1, title: '<img src=x onerror="bad()">', type: 2 }], rating: 10, note: '<script>bad()</script>' } };
  const fake = { timeline: T, settings: { username: "alice" }, activityAccount: () => account };
  const host = doc.createElement("div"); host.className = "ml-bangumi";
  host.style.cssText = "position:fixed;left:-10000px;top:0;width:1100px;height:900px;overflow:auto";
  const root = host.createDiv(); doc.body.appendChild(host);
  const view = new plugin.heatmapUi.Heatmap(fake, root);
  const tick = () => new Promise(resolve => doc.defaultView.requestAnimationFrame(() => doc.defaultView.requestAnimationFrame(resolve)));
  try {
    view.render(); root.querySelector('[data-year="2024"]').click(); view.month = "2024-01"; view.render();
    assert(root.querySelectorAll('[data-category="4"] .ml-activity-event-row').length === 4, "月度详情未分页");
    assert(root.textContent.includes("看过《冰菓》第 3 集") && root.textContent.includes("日文标题"), "整月记录仍只有时间数量");
    assert(root.textContent.includes("评分 10 / 10") && root.textContent.includes('<script>bad()</script>'), "评分吐槽快照未按文本显示");
    assert(!root.querySelector("img,script"), "详情被作为 HTML 执行");
    results.push("整月显示具体操作、章节与评分快照，HTML 仅作为字面文本");
    root.querySelector('[data-category="4"] .ml-activity-event-time').click();
    assert(view.date === "2024-01-06" && root.textContent.includes("看过《冰菓》第 3 集"), "按天查看丢失详情");
    root.querySelector(".ml-activity-clear").click();
    assert(view.month === "2024-01" && !view.date, "返回整月失败");
    results.push("日期下钻与返回保留完整详情");
    for (const width of [320, 360, 640, 1000, 1300]) {
      host.style.width = `${width}px`; await tick(); await tick();
      assert(root.scrollWidth <= root.clientWidth + 1, `${width}px 详情横向溢出`);
      for (const item of root.querySelectorAll(".ml-activity-event-content")) assert(item.scrollWidth <= item.clientWidth + 1, `${width}px 长作品或吐槽溢出`);
    }
    results.push("五档宽度下长标题与特殊文本换行，无横向溢出");
    return { passed: results.length, cases: results, realNetworkWrites: 0 };
  } finally { view.dispose(); host.remove(); }
}
