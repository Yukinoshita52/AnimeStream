async function runHeatmapUiSmoke(plugin, doc) {
  const results = [], T = plugin.timeline;
  const assert = (ok, message) => { if (!ok) throw new Error(message); };
  const tick = () => new Promise(resolve => doc.defaultView.requestAnimationFrame(() => doc.defaultView.requestAnimationFrame(resolve)));
  const resizeErrors = [];
  const onError = event => { if (event.message?.includes("ResizeObserver")) resizeErrors.push(event.message); };
  doc.defaultView.addEventListener("error", onError);
  let account = T.newAccount({ id: 7, username: "alice", time_offset: 8, reg_time: "2020-01-01T00:00:00Z" });
  const add = (id, date, cat) => { account.events[id] = { id, createdAt: Date.parse(date) / 1000, cat }; };
  add(1, "2024-01-01T00:00:00Z", 3); add(2, "2024-01-01T01:00:00Z", 4);
  account.events[2].detail = { version: 1, action: "看过", subjects: [{ id: 27364, title: "冰菓", type: 2 }], episode: { id: 152245, sort: 3, type: 0, title: "中文章节名" } };
  add(3, "2024-02-29T00:00:00Z", 4); add(4, "2023-12-31T00:00:00Z", 5);
  for (let i = 5; i <= 14; i++) add(i, "2024-03-01T00:00:00Z", 3);
  const fake = { timeline: T, settings: { username: "alice" }, activityAccount: () => account, activityRunning: false, activityError: "" };
  const host = doc.createElement("div"); host.className = "ml-bangumi";
  host.style.cssText = "position:fixed;left:-10000px;top:0;width:1100px;height:900px;overflow:auto;";
  const root = host.createDiv(); doc.body.appendChild(host);
  const view = new plugin.heatmapUi.Heatmap(fake, root);
  const year = value => root.querySelector(`[data-year="${value}"]`).click();
  const key = value => [...root.querySelectorAll("[data-focus-key]")].find(el => el.dataset.focusKey === value);
  try {
    view.render(); year(2024);
    assert(root.querySelector(".ml-activity-partial") && root.querySelector(".is-unknown"), "未完成历史缺少暂计或未知日期标识");
    results.push("不完整历史保留暂计与未知日期");
    account.complete = true; view.render();
    assert(root.querySelectorAll("[data-date]").length === 366, "闰年格子数量错误");
    assert(root.querySelector(".ml-activity-total").textContent === "13 条活动", "年度总数错误");
    assert(root.querySelector('[data-date="2024-03-01"]').classList.contains("ml-activity-level-4"), "高活跃等级错误");
    assert(root.querySelectorAll(".ml-activity-swatch").length === 5, "缺少五级色阶");
    results.push("年度网格、五级颜色与总数");

    root.querySelector('[data-date="2024-01-01"]').click();
    assert(root.querySelector(".ml-activity-day-detail").textContent.includes("收藏 1 · 进度 1"), "每日分类统计错误");
    assert(root.querySelector('[data-date="2024-01-01"]').title.includes("2 条活动"), "悬停信息缺失");
    assert([...root.querySelectorAll("details")].every(el => el.open), "分类默认没有展开");
    assert(root.querySelector(".ml-activity-record-date").textContent === "08:00", "时间未按账号时区展示");
    assert(root.textContent.includes("看过《冰菓》第 3 集") && root.textContent.includes("中文章节名"), "未显示作品、单集操作和章节标题");
    results.push("日期下钻、作品与单集详情、账号时区与默认展开");
    root.querySelector('[data-date="2024-01-01"]').dispatchEvent(new doc.defaultView.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    assert(doc.activeElement?.dataset.date === "2024-01-08", "键盘日期导航错误");
    results.push("键盘日期访问");

    root.querySelector('[data-date="2024-03-01"]').click();
    assert(root.querySelectorAll(".ml-activity-date-row").length === 4, "每日记录未按四条分页");
    key("page:3:1").click();
    assert(root.querySelector(".ml-activity-group-pager").textContent.includes("2 / 3"), "记录分页失败");
    const group = root.querySelector("details"); group.open = false; view.render();
    assert(!root.querySelector("details").open && root.querySelector(".ml-activity-group-pager").textContent.includes("2 / 3"), "刷新丢失展开或分页状态");
    for (let id = 6; id <= 14; id++) delete account.events[id]; view.render();
    assert(!root.querySelector(".ml-activity-group-pager") && root.querySelectorAll(".ml-activity-date-row").length === 1, "数据减少后页码未收敛");
    root.querySelector("details").open = true;
    results.push("逐条分页、折叠记忆与数据减少后的页码收敛");

    for (let id = 20; id < 26; id++) add(id, `2024-03-${String(id - 18).padStart(2, "0")}T01:30:00Z`, 3);
    view.render(); key("clear-date").click();
    assert(root.querySelectorAll(".ml-activity-date-row").length === 4, "整月详细记录未分页");
    key("page:3:1").click();
    assert(root.querySelectorAll(".ml-activity-date-row").length === 3, "详细记录第二页数量错误");
    root.querySelector(".ml-activity-event-time").click();
    assert(view.date && root.querySelector(".ml-activity-day-detail"), "按日记录无法下钻");
    key("clear-date").click(); assert(!view.date && view.month === "2024-03", "返回整月丢失月份");
    results.push("整月逐条分页、日期下钻与返回整月");

    key("month:newer").click();
    assert(view.month === "2024-04" && root.querySelector(".ml-activity-empty"), "空月份无法浏览");
    key("month:older").click(); assert(view.month === "2024-03", "月份切换方向错误");
    year(2023); assert(root.querySelector(".ml-activity-total").textContent === "1 条活动" && !view.date, "切换年份未更新范围");
    key("year:2023").focus(); view.render();
    assert(view.year === 2023 && doc.activeElement === key("year:2023"), "后台刷新丢失年份或焦点");
    results.push("月份边界、空月份与年份焦点保留");

    const absent = ["每一次记录", "刷新活动", "核对全部历史", "悬停查看", "已补齐可读取的历史", "按 Bangumi 时区"];
    assert(absent.every(text => !root.textContent.includes(text)), "页面残留维护按钮或说明注释");
    fake.activityError = "模拟失败，检查点已保留"; view.render();
    assert(!root.querySelector(".ml-activity-error") && root.querySelector(".ml-activity-total").textContent === "1 条活动", "错误出现在看板或清空了缓存");
    results.push("移除维护控件和注释，失败继续展示缓存");

    const geometry = [];
    for (const width of [320, 360, 640, 1000, 1300]) {
      host.style.width = `${width}px`; await tick(); view.layoutCalendar(); await tick();
      assert(root.scrollWidth <= root.clientWidth + 1, `${width}px 横向溢出`);
      const grid = root.querySelector(".ml-activity-grid"), days = [...grid.children];
      const a = days[0].getBoundingClientRect(), b = days[1].getBoundingClientRect(), c = days[7].getBoundingClientRect();
      assert(a.width > 0 && Math.abs(a.width - a.height) < .1, `${width}px 格子不是正方形`);
      assert(Math.abs(b.top - a.bottom - 2) < .1 && Math.abs(c.left - a.right - 2) < .1, `${width}px 格子间距不是双向 2px`);
      assert(root.querySelectorAll("[data-date]").length === 365, `${width}px 产生重复或缺失日期`);
      const nav = root.querySelector(".ml-activity-years").getBoundingClientRect(), graph = root.querySelector(".ml-activity-graph").getBoundingClientRect();
      assert(width < 700 ? nav.bottom <= graph.top : nav.left >= graph.right, `${width}px 年份位置错误`);
      geometry.push({ width, side: Number(a.width.toFixed(2)), rowGap: Number((b.top - a.bottom).toFixed(2)), columnGap: Number((c.left - a.right).toFixed(2)) });
    }
    results.push("五档宽度格子等边、双向 2px、无横向溢出及年份响应布局");
    assert(resizeErrors.length === 0, "尺寸重算产生 ResizeObserver 循环");

    account = T.newAccount({ id: 8, username: "bob", time_offset: -8 }); view.render();
    assert(root.querySelector(".ml-activity-total").textContent === "0 条活动" && !view.date, "切换账号混入旧记录");
    assert(root.querySelector("a").href.includes("/bob/timeline"), "来源链接未跟随账号");
    results.push("账号隔离与来源链接");
    const before = root.innerHTML; view.dispose(); view.render(); assert(root.innerHTML === before, "销毁后仍渲染");
    assert(view.layoutFrame === null, "销毁未取消排队的尺寸重算");
    results.push("无尺寸观察器循环，销毁取消排队重算并阻止更新");
    return { passed: results.length, cases: results, geometry, realNetworkWrites: 0 };
  } finally { view.dispose(); host.remove(); doc.defaultView.removeEventListener("error", onError); }
}
