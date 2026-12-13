async function runBroadcastUiSmoke(plugin, doc) {
  const results = [], root = doc.createElement("div"), B = plugin.broadcastModule;
  const assert = (ok, message) => { if (!ok) throw new Error(message); };
  const entries = [
    { fm: { bgm_id: 1, subject_type: 2, status: "在看", title: "正在放送的动画", watched_episodes: 3, episodes_total: 12 } },
    { fm: { bgm_id: 2, subject_type: 2, status: "在看", title: "中文长标题与HTML字面文本<script>不会执行</script> 第2部分" } },
    { fm: { bgm_id: 3, subject_type: 2, status: "在看", title: "已结束的旧作" } },
    { fm: { bgm_id: 4, subject_type: 2, status: "已看", title: "完成动画" } },
    { fm: { bgm_id: 5, subject_type: 1, status: "在读", title: "正在读的书" } },
    { fm: { bgm_id: 6, subject_type: 2, status: "在看", title: "同日第二部" } }
  ];
  let refreshes = 0;
  const fake = { core: plugin.core, panels: new Set(), busy: false, notes: async () => entries,
    broadcastUi: plugin.broadcastUi, broadcast: { data: { version: 1, updatedAt: Date.now(), calendar: [{ id: 1, weekday: 2 }, { id: 2, weekday: 4 }, { id: 6, weekday: 4 }, { id: 4, weekday: 1 }, { id: 5, weekday: 1 }], details: [{ id: 1, updatedAt: Date.now(), time: "25:00 JST", channel: "TOKYO MX", platform: "TV" }] }, loading: false, error: "" },
    refreshBroadcast: async () => { refreshes++; },
    loadSubjectDetail: async id => ({ note: entries.find(n => n.fm.bgm_id === id), snapshot: { subject_type: 2, status: "在看", score: 0 }, episodes: [], collection: {} })
  };
  root.classList.add("ml-library-view"); root.style.cssText = "position:fixed;left:-10000px;top:0;width:1200px;height:700px"; doc.body.append(root);
  const panel = new plugin.ui.LibraryPanel(fake, root, { register() {} });
  const css = el => doc.defaultView.getComputedStyle(el), rect = el => el.getBoundingClientRect();
  const visibleColumns = () => [...root.querySelectorAll(".ml-broadcast-column")].filter(el => css(el).display !== "none");
  const clickDay = n => root.querySelector(`[data-weekday="${n}"]`).click();
  try {
    await panel.mount(); panel.tag = "保留标签";
    assert(refreshes === 1, "启动时未按缓存有效期检查放送表");
    refreshes = 0;
    assert(!root.querySelector('[data-screen="broadcast"]'), "放送表仍占用顶部标签");
    root.querySelector(".ml-watch-schedule").click();
    assert(panel.screen === "broadcast" && panel.layout.hidden && !panel.broadcastEl.hidden, "页面切换错误");
    assert(refreshes === 1 && root.querySelectorAll('.ml-view-tab[aria-pressed="true"]').length === 1, "首次进入未更新或入口状态错误");
    assert(root.querySelectorAll(".ml-broadcast-card").length === 3 && visibleColumns().length === 7, "混入未追或已完成作品");
    results.push("独立放送页、七日排列，仅展示在看与当前放送交集");
    assert(root.querySelectorAll(".ml-broadcast-card .ml-cover").length === 3, "封面丢失");
    for (const card of root.querySelectorAll(".ml-broadcast-card")) assert(card.children.length === 2 && card.querySelector(".ml-broadcast-title"), "卡片多余信息");
    assert(!root.querySelector("script") && root.textContent.includes("<script>不会执行</script>"), "标题未按文本显示");
    assert(!root.querySelector(".ml-broadcast-status,.ml-broadcast-actions,.ml-broadcast-unlisted,.ml-broadcast-note,.ml-broadcast-progress,.ml-broadcast-channel,.ml-broadcast-time"), "旧说明或控制仍在页面");
    assert(!/已看 3|TOKYO MX|25:00|时刻未提供|上次更新|列入当前放送表/.test(root.textContent), "旧详情仍被显示");
    results.push("卡片仅封面与名称，移除进度、时刻、电视台、状态说明和维护入口");
    const axis = root.querySelector(".ml-broadcast-axis");
    assert(axis.children.length === 7 && axis.previousElementSibling.classList.contains("ml-broadcast-stacks"), "时间轴位置错误");
    for (const card of root.querySelectorAll(".ml-broadcast-card")) assert(rect(card).bottom < rect(axis).top, "番剧不在时间轴上方");
    const stack = root.querySelectorAll(".ml-broadcast-column")[3];
    assert(stack.children.length === 2 && rect(stack.children[0]).bottom < rect(stack.children[1]).top, "同日番剧没有纵向堆叠");
    assert(css(root.querySelector(".ml-broadcast-column")).borderTopWidth === "0px", "空日残留边框");
    results.push("时间轴在下、番剧在上，同日堆叠且空日无边框");
    const today = (new Date(Date.now() + 8 * 3600000).getUTCDay() || 7);
    assert(root.querySelector(`[data-weekday="${today}"]`).getAttribute("aria-current") === "date", "今天时区错误");
    clickDay(2);
    assert(panel.broadcastDay === 2 && visibleColumns().length === 7 && root.querySelectorAll(".ml-broadcast-card").length === 3, "宽屏选择日期隐藏了其他天");
    const before = refreshes, focused = root.querySelector('[data-weekday="2"]'); focused.focus(); panel.renderBroadcast();
    assert(doc.activeElement.dataset.weekday === "2", "重绘丢失焦点");
    doc.activeElement.dispatchEvent(new doc.defaultView.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    assert(panel.broadcastDay === 3 && doc.activeElement.dataset.weekday === "3" && refreshes === before, "键盘换日错误或触发网络");
    results.push("今天与选择独立，日期切换保留焦点且只读缓存");
    clickDay(2); root.querySelector('.ml-broadcast-card[data-subject-id="1"] .ml-cover').click();
    await new Promise(r => setTimeout(r, 0));
    assert(panel.selectedId === 1 && root.querySelector(".ml-breadcrumb button").textContent.includes("每日放送"), "整卡无法查看详情");
    root.querySelector(".ml-breadcrumb button").click();
    assert(panel.screen === "broadcast" && panel.tag === "保留标签" && panel.broadcastDay === 2, "返回丢失日期或收藏条件");
    results.push("整卡打开详情，返回保留星期与原收藏筛选");
    fake.broadcast.loading = true; fake.broadcast.error = "请求超时"; panel.renderBroadcast();
    assert(root.querySelectorAll(".ml-broadcast-card").length === 3 && !root.textContent.includes("请求超时"), "加载失败清空缓存或留下错误横栏");
    fake.broadcast.loading = false;
    results.push("加载与失败继续展示缓存，不在看板显示持久错误横栏");
    clickDay(4);
    for (const width of [320, 360, 640, 800, 1000, 1500]) {
      root.style.width = `${width}px`;
      const narrow = panel.broadcastEl.clientWidth <= 660, columns = visibleColumns();
      assert(columns.length === (narrow ? 1 : 7), `${width}px 日列显隐错误`);
      const bounds = rect(panel.broadcastEl), buttons = [...root.querySelectorAll(".ml-broadcast-day")];
      assert(buttons.every(b => rect(b).left >= bounds.left && rect(b).right <= bounds.right + 1), `${width}px 七日轴越界`);
      assert(panel.broadcastEl.scrollWidth <= panel.broadcastEl.clientWidth + 1, `${width}px 放送表横向溢出`);
      const card = root.querySelector('.ml-broadcast-card[data-subject-id="2"]'), title = card.querySelector(".ml-broadcast-title");
      assert(rect(title).width >= 65, `${width}px 名称挤成竖条`);
      if (narrow) assert(rect(card).bottom < rect(root.querySelector(".ml-broadcast-axis")).top, "窄屏时间轴不在卡片下");
    }
    root.style.width = "360px"; clickDay(3);
    assert(visibleColumns()[0].textContent.includes("周三暂无"), "窄屏空日缺少状态");
    root.style.width = "1200px";
    results.push("320 / 360 / 640 / 800 / 1000 / 1500px 响应式：宽屏七日、窄屏单日，无竖排标题或横向溢出");
    entries[0].fm.status = "已看"; await panel.refresh(1, { note: entries[0] });
    await new Promise(r => setTimeout(r, 150));
    assert(root.querySelectorAll(".ml-broadcast-card").length === 2, "状态变化后还显示已完成条目");
    results.push("收藏状态变化后即时重新匹配");
    fake.broadcast.data = { version: 1, updatedAt: 0, calendar: [], details: [] }; panel.renderBroadcast();
    assert(root.querySelector(".ml-broadcast-placeholder").textContent.includes("插件设置"), "首次离线没有可用入口说明");
    fake.broadcast.loading = true; panel.renderBroadcast(); assert(root.textContent.includes("正在获取放送表"), "首次加载状态缺失");
    for (const note of entries) note.fm.status = "已看"; panel.renderBroadcast();
    assert(root.querySelector(".ml-empty").textContent.includes("还没有在看的动画"), "无追番空态错误");
    assert(B.week([], fake.broadcast.data).scheduled === 0, "空收藏错误");
    results.push("首次离线、加载与无追番空态");
    return { passed: results.length, results, realNetworkWrites: 0 };
  } finally { panel.dispose(); root.remove(); }
}
