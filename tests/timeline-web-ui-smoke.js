async function runTimelineWebUiSmoke(plugin, doc) {
  const T = plugin.timeline, results = [];
  const assert = (ok, message) => { if (!ok) throw new Error(message); };
  const parse = html => new doc.defaultView.DOMParser().parseFromString(html, "text/html");
  const item = (id, time, source = "API", body = '看过 <a href="/subject/ep/1746120">ep.14 章节</a>') =>
    `<li id="tml_${id}"><span class="info_full">${body}<div class="post_actions date"><span class="titleTip" title="${time}">22小时前</span> · ${source}</div></span></li>`;
  const html = (items, next = "") => `<div id="headerProfile"><div class="headerAvatar"><a class="avatar" href="/user/alice">Alice</a></div></div><div id="timeline"><ul>${items}</ul>${next}</div>`;
  const read = value => T.parseWebPage(parse(value), "alice", 7, 8);
  const fail = value => { let failed = false; try { read(value); } catch { failed = true; } assert(failed, "异常网页被接受"); };

  const rows = read(html(item(22, "2026-10-22 00:47") + item(20, "2026-10-20 22:57"))).rows;
  assert(rows.length === 2 && rows.every(e => e.cat === 4), "API 进度记录未计入");
  const a = T.newAccount({ id: 7, username: "alice", time_offset: 8 });
  a.complete = true; a.events = Object.fromEntries(rows.map(e => [e.id, e]));
  const grid = T.calendar(a, 2026, Date.parse("2026-10-23T00:00:00Z") / 1000);
  assert(grid.cells.find(c => c.date === "2026-10-20").count === 1 && grid.cells.find(c => c.date === "2026-10-22").count === 1, "日期落在错误的一天");
  results.push("同一章节两次 API 活动各计一次，按 UTC+8 正确归日");

  assert(JSON.stringify(read(html(item(1, "2026-10-22 00:47", "web"))).rows).replace('"id":1', '"id":22') === JSON.stringify([rows[0]]), "按来源区别过滤了活动");
  assert(Object.keys(rows[0]).sort().join() === "cat,createdAt,detail,id", "持久化包含未经挑选的字段");
  assert(rows[0].detail.action === "看过" && rows[0].detail.episode.sort === 14, "网页单集操作详情缺失");
  assert(!JSON.stringify(rows[0]).includes("API"), "保存了原网页或来源正文");
  results.push("web 与 API 来源同等计数，保留规范化的单集操作详情");

  const bulk = read(html(item(1, "2026-10-22 01:00", "API", '看过了第12话 <a href="/subject/42">作品</a><a href="/subject/ep/2">第1话</a><a href="/subject/ep/3">第2话</a>'))).rows;
  assert(bulk.length === 1 && bulk[0].cat === 4, "批量记录按章节数放大");
  const unknown = read(html(item(2, "2026-10-22 01:00", "API", "其他未识别操作"))).rows;
  assert(unknown.length === 1 && unknown[0].cat === 0, "未知类别被丢弃或错误分类");
  results.push("批量记录按胶囊 ID 计一次，未知类别也不漏计");

  const next = '<div class="page_inner"><a href="/user/alice/timeline?type=all&amp;page=2">下一页</a></div>';
  assert(read(html(item(1, "2026-10-22 00:47"), next)).nextPage === 2, "下一页链接未识别");
  assert(read(html(item(1, "2026-10-22 00:47"), next.replace("/user/alice/", "https://evil.invalid/user/alice/"))).nextPage === null, "接受了站外翻页");
  results.push("分页限定当前账号和 Bangumi 域名");

  fail(html(item(1, "2026-10-22 00:47")).replace('href="/user/alice"', 'href="/user/bob"'));
  fail("<html><title>Checking your browser</title></html>");
  fail(html("页面结构变化了"));
  results.push("错账号、验证页和未知空页面不会被当作历史结束");

  fail(html(item(1, "22小时前")));
  fail(html(item(1, "2026-02-30 00:47")));
  fail(html(item(1, "2026-10-22 00:47") + item(1, "2026-10-22 00:47")));
  results.push("只接受绝对有效日期，拒绝重复记录 ID");

  let request;
  const client = new T.WebTimelineClient("alice", 7, async r => { request = r; return { status: 200, text: html(item(1, "2026-10-22 00:47")) }; }, parse);
  await client.page(1);
  assert(request.url === "https://bgm.tv/user/alice/timeline?type=all&page=1" && !request.headers.Authorization && !request.headers.Cookie, "网页请求含凭证或地址错误");
  results.push("兼容读取使用公开网页，不发送 Token 或 Cookie");

  const fake = { timeline: T, settings: { username: "alice" }, activityAccount: () => a, activityRunning: false };
  const root = doc.createElement("div"), view = new plugin.heatmapUi.Heatmap(fake, root);
  try {
  view.year = 2026; view.render();
  const day = root.querySelector('[data-date="2026-10-20"]');
  assert(day?.dataset.count === "1" && day.classList.contains("ml-activity-level-1"), "API 活动未显示为粉色格子");
  day.click(); assert(root.querySelector(".ml-activity-day-detail").textContent.includes("进度 1"), "API 活动分类未显示");
  results.push("解析后的 API 活动进入热力图与每日进度统计");
  return { passed: results.length, results, realNetworkWrites: 0 };
  } finally { view.dispose(); }
}
