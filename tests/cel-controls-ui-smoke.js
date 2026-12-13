async function runCelControlsUiSmoke(plugin, doc) {
  const assert = (ok, message) => { if (!ok) throw new Error(message); };
  const tick = ms => new Promise(resolve => setTimeout(resolve, ms || 0));
  const results = [], C = plugin.core, win = doc.defaultView;
  const key = (el, k) => el.dispatchEvent(new win.KeyboardEvent("keydown", { key: k, bubbles: true }));
  const entries = [
    { fm: { bgm_id: 1, title: "有新集", subject_type: 2, status: "在看", episodes_total: 6, watched_episodes: 2, watched_episode_ids: [1, 2],
      episode_airdates: { 1: "2020-01-01", 2: "2020-01-08", 3: "2020-01-15", 4: "2999-01-01" }, bangumi_tags: ["纯爱", "校园"] } },
    { fm: { bgm_id: 2, title: "长篇", subject_type: 2, status: "在看", episodes_total: 120, watched_episodes: 30, bangumi_tags: ["热血"] } },
    { fm: { bgm_id: 3, title: "看过的书", subject_type: 1, status: "读过", bangumi_tags: ["校园"] } }
  ];
  const fake = { core: C, panels: new Set(), busy: false, manifest: { id: "media-library" }, notes: async () => entries, notify() {}, refreshBroadcast: async () => {}, app: plugin.app };
  const root = doc.createElement("div");
  root.classList.add("ml-library-view"); root.style.cssText = "position:fixed;left:-10000px;top:0;width:1200px;height:800px"; doc.body.append(root);
  const panel = new plugin.ui.LibraryPanel(fake, root, { register() {} });
  try {
    await panel.mount(); await tick(30);
    const card = root.querySelector('.ml-watch-card[data-subject-id="1"]');
    const ticks = [...card.querySelectorAll(".ml-watch-tick")];
    assert(ticks.length === 6 && ticks.filter(t => t.classList.contains("is-watched")).length === 2 && ticks.filter(t => t.classList.contains("is-aired")).length === 1, "逐集刻度数量或状态不对");
    assert(card.querySelector(".ml-watch-new")?.textContent === "新", "有新集的作品没有“新”字贴纸");
    const long = root.querySelector('.ml-watch-card[data-subject-id="2"]');
    assert(long.querySelector(".ml-watch-progress") && !long.querySelector(".ml-watch-tick") && !long.querySelector(".ml-watch-new"), "30 集以上应保留进度条且没有新集贴纸");
    results.push("30 集以内显示逐集刻度，有新集时显示贴纸；长篇保留进度条");

    const type = root.querySelector(".ml-type-select"), trigger = type.querySelector(".ml-drop"), menu = type.querySelector(".ml-drop-menu");
    assert(menu.hidden && trigger.getAttribute("aria-expanded") === "false", "下拉默认应收起");
    trigger.click(); await tick();
    const listbox = type.querySelector(".ml-drop-list"), activeOf = box => box.querySelector(".ml-drop-option.is-active");
    assert(!menu.hidden && trigger.getAttribute("aria-expanded") === "true" && doc.activeElement === listbox && activeOf(type)?.dataset.value === "0", "点按后应展开，焦点在列表框，当前项为已选项");
    key(listbox, "ArrowDown"); await tick();
    const target = activeOf(type).dataset.value;
    assert(listbox.getAttribute("aria-activedescendant") === activeOf(type).id, "方向键未更新 aria-activedescendant");
    key(listbox, "Enter"); await tick(30);
    assert(panel.typeFilter === Number(target) && target !== "0", `回车未选中下一项：${target}`);
    const reopened = root.querySelector(".ml-type-select");
    assert(reopened.querySelector(".ml-drop-menu").hidden && doc.activeElement === reopened.querySelector(".ml-drop"), `选中后应收起并把焦点还给触发按钮：${doc.activeElement?.className}`);
    results.push("方向键移动、回车选中，选中后收起并把焦点还给触发按钮");

    reopened.value = "0"; reopened.dispatchEvent(new win.Event("change", { bubbles: true })); await tick(30);
    const sort = root.querySelector(".ml-sort-select");
    sort.querySelector(".ml-drop").click(); await tick();
    key(doc.activeElement, "Escape"); await tick();
    assert(sort.querySelector(".ml-drop-menu").hidden && doc.activeElement === sort.querySelector(".ml-drop"), "Esc 应关闭并回到触发按钮");
    sort.querySelector(".ml-drop").click(); await tick();
    doc.body.dispatchEvent(new win.PointerEvent("pointerdown", { bubbles: true })); await tick();
    assert(sort.querySelector(".ml-drop-menu").hidden, "点到外面应关闭下拉");
    assert(sort.querySelector(".ml-drop").getAttribute("aria-label").startsWith("收藏排序："), "触发按钮的无障碍名称应包含当前值");
    sort.querySelector(".ml-drop").click(); await tick();
    // 后台窗口里 focus() 不一定触发 focusout，直接派发带 relatedTarget 的事件。
    const outsideButton = doc.createElement("button"); doc.body.append(outsideButton);
    sort.querySelector(".ml-drop-list").dispatchEvent(new win.FocusEvent("focusout", { bubbles: true, relatedTarget: outsideButton })); await tick();
    assert(sort.querySelector(".ml-drop-menu").hidden, "焦点离开下拉后应收起");
    outsideButton.remove();
    results.push("Esc 关闭并回到触发按钮，点到外面或焦点离开时收起，无障碍名称包含当前值");

    const tags = root.querySelector(".ml-tag-select");
    tags.querySelector(".ml-drop").click(); await tick();
    const find = tags.querySelector(".ml-drop-find");
    assert(doc.activeElement === find, "标签下拉展开后应聚焦查找框");
    find.value = "纯"; find.dispatchEvent(new win.Event("input", { bubbles: true }));
    const visible = [...tags.querySelectorAll(".ml-drop-option:not([hidden])")].map(o => o.dataset.value);
    assert(visible.join() === "纯爱", `查找过滤结果不对：${visible.join()}`);
    key(find, "ArrowUp"); key(find, "Enter"); await tick(30);
    assert(panel.tag === "纯爱", "查找框回车应选中第一个匹配项");
    results.push("标签下拉可查找，回车选中第一个匹配项");
  } finally { panel.dispose(); root.remove(); }

  const tab = Object.values(plugin.app.setting?.pluginTabs || {}).find(t => t.plugin === plugin) || (plugin.app.setting?.pluginTabs || []).find?.(t => t.plugin === plugin);
  if (tab) {
    tab.display();
    const el = tab.containerEl;
    const groups = [...el.querySelectorAll(".ml-settings-group > h3")].map(h => h.textContent).join();
    assert(groups === "账号,同步,下载,资料与缓存,帮助", `设置分组不对：${groups}`);
    const cards = [...el.querySelectorAll(".ml-setup-card .ml-setup-name")].map(n => n.firstElementChild?.nextElementSibling?.textContent);
    assert(cards.join() === "Bangumi 账号,qBittorrent,蜜柑订阅", `状态卡不对：${cards.join()}`);
    assert(el.querySelectorAll("details.ml-settings-fold").length === 2, "应有下载与诊断两个折叠区");
    el.empty();
    results.push("设置页按账号、同步、下载、资料与缓存、帮助分组，顶部三张状态卡，低频设置折叠");
  } else results.push("未找到设置页实例，跳过设置页检查");
  return { passed: results.length, results };
}
