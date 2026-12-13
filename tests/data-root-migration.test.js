"use strict";
const { test } = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), os = require("node:os");
const R = require("../data-root-migration");
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "animestream-root-"));
  assert(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep + "animestream-root-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const pluginDir = ".obsidian/plugins/media-library", old = path.join(root, R.OLD), next = path.join(root, R.NAME);
  const write = async (name, content) => { const file = path.join(root, name); await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, typeof content === "string" ? content : JSON.stringify(content)); };
  await write(pluginDir + "/data.json", { settings: { downloadRoot: old, autoDownloads: true, qbitApiKeySecret: "alias-only" }, baselines: {keep: 1} });
  const settings = { downloadRoot: old, qbitUrl: "" }, plugin = { settings, state: {qbitCheck: {}}, manifest: {dir: pluginDir}, app: {vault: {adapter: {getBasePath: () => root}}} };
  const library = {version: 1, entries: [{fm: {bgm_id: 1, title: "MediaLibrary是原始标题", personal_comment: "MediaLibrary/这是一条吐槽", download_folder: path.join(old, "Downloads", "作品"), cover: "https://lain.bgm.tv/pic/cover/l/test.jpg"}, notePath: null}]};
  await write(R.OLD + "/library.json", library); await write(R.OLD + "/Covers/封面 [1].jpg", "image"); await write("AnimeList/keep.md", "unchanged");
  const downloads = {version: 1, works: {1: {id: "1", name: "作品", rules: {enabled: true, folder: path.join(old, "Downloads", "作品"), overrides: {a: {folder: path.join(root, "custom")}}}}}, resources: {}, ledger: {}};
  await write(R.OLD + "/downloads.json", downloads);
  return {root, old, next, pluginDir, plugin, write, read: async name => JSON.parse(await fs.readFile(path.join(root, name), "utf8"))};
}
async function withTasks(f) {
  const folder = path.join(f.old, "Downloads", "作品"), tasks = [1, 2, 3].map(i => ({hash: String(i).repeat(40), save_path: i === 3 ? path.join(f.root,"external") : folder,
    state: i === 2 ? "stoppedUP" : "stalledUP", ratio_limit: 1.35, seeding_time_limit: -1, inactive_seeding_time_limit: -1, share_limit_action: "Stop", auto_tmm: false}));
  await f.write(R.OLD + "/Downloads/作品/1.mkv", "media-one"); await f.write(R.OLD + "/Downloads/作品/2.mkv", "media-two");
  const file = path.join(folder,"1.mkv"), stat = await fs.stat(file), data = await f.read(R.OLD + "/downloads.json");
  data.ledger[tasks[0].hash] = {owned: true, phase: "complete", folder, targets: [file], proof: [{path:file,size:stat.size,mtimeMs:stat.mtimeMs}]};
  await f.write(R.OLD + "/downloads.json", data);
  const calls = [], preferences = {save_path: path.join(f.root,"external"), temp_path: path.join(f.old,"temp"), temp_path_enabled: false}, rules = {legacy:{enabled:false,savePath:folder,torrentParams:{save_path:folder},affectedFeeds:["fixture-private-rss"]}};
  const client = {login: async () => {}, json: async route => JSON.parse(JSON.stringify(route === "torrents/info" ? tasks : route === "rss/rules" ? rules : route === "app/preferences" ? preferences : {})),
    request: async (route, params) => { calls.push({route,params});
      const selected = tasks.filter(t => (params.hashes || "").split("|").includes(t.hash));
      if (route === "torrents/stop") selected.forEach(t => t.state = "stoppedUP");
      if (route === "torrents/start") selected.forEach(t => t.state = "stalledUP");
      if (route === "torrents/setLocation") { for (const task of selected) { await fs.mkdir(params.location,{recursive:true});const name=task.hash[0]+".mkv";await fs.rename(path.join(task.save_path,name),path.join(params.location,name));task.save_path=params.location; } }
      if (route === "rss/setRule") rules[params.ruleName] = JSON.parse(params.ruleDef);
      if (route === "app/setPreferences") Object.assign(preferences, JSON.parse(params.json));
      return {status:200,text:""};
    }};
  f.plugin.settings.qbitUrl = "http://localhost:8070"; f.plugin.qbitClient = () => client;
  return {client,tasks,calls,rules,preferences};
}
test("路径只迁移旧根内部，保留外部目录、原文、UNC边界与文件URL", () => {
  const from="E:\\vault\\MediaLibrary",to="E:\\vault\\AnimeStream";
  assert.equal(R.rebase("E:/vault/MediaLibrary/Downloads/a",from,to),to+"\\Downloads\\a");
  assert.equal(R.rebase("E:\\vault\\MediaLibrary-other\\a",from,to),"E:\\vault\\MediaLibrary-other\\a");
  assert.equal(R.rebase("MediaLibrary/Covers/a.jpg",from,to),"AnimeStream/Covers/a.jpg");
  assert.equal(R.rebase("file:///E:/vault/MediaLibrary/Downloads/a%20b.mkv",from,to),"file:///E:/vault/AnimeStream/Downloads/a%20b.mkv");
  assert.equal(R.rebase("https://example.test/MediaLibrary/a",from,to),"https://example.test/MediaLibrary/a");
});
test("资料和封面完整移动，精确改写路径，原文与其他插件不变，重复运行无操作", async t => {
  const f=await fixture(t), result=await R.migrate(f.plugin);
  assert(result.migrated);assert.equal(await fs.readFile(path.join(f.next,"Covers/封面 [1].jpg"),"utf8"),"image");
  const data=await f.read(R.NAME+"/library.json");assert.equal(data.entries[0].fm.personal_comment,"MediaLibrary/这是一条吐槽");assert.equal(data.entries[0].fm.title,"MediaLibrary是原始标题");
  assert(data.entries[0].fm.download_folder.startsWith(f.next));assert.equal(await fs.readFile(path.join(f.root,"AnimeList/keep.md"),"utf8"),"unchanged");
  assert.equal((await f.read(f.pluginDir+"/data.json")).settings.downloadRoot,f.next);await assert.rejects(fs.stat(f.old),{code:"ENOENT"});assert.equal((await R.migrate(f.plugin)).migrated,false);
});
test("自定义资源目录在旧根内时跟随迁移，库外路径不变", async t => {
  const f=await fixture(t),inside=path.join(f.old,"Media"),data=await f.read(f.pluginDir+"/data.json");
  data.settings.resourceFolder=inside;await f.write(f.pluginDir+"/data.json",data);f.plugin.settings.resourceFolder=inside;
  await R.migrate(f.plugin);
  assert.equal(f.plugin.settings.resourceFolder,path.join(f.next,"Media"));assert.equal((await f.read(f.pluginDir+"/data.json")).settings.resourceFolder,path.join(f.next,"Media"));
  const g=await fixture(t),outside=path.join(g.root,"外部");g.plugin.settings.resourceFolder=outside;await R.migrate(g.plugin);assert.equal(g.plugin.settings.resourceFolder,outside);
});
test("两侧目录同时存在时不合并、不覆盖；链接目录不能迁移", async t => {
  const f=await fixture(t);await fs.mkdir(f.next);await assert.rejects(R.migrate(f.plugin),/同时存在/);assert(await fs.stat(path.join(f.old,"library.json")));
  await fs.rmdir(f.next);const outside=path.join(f.root,"outside");await fs.mkdir(outside);await fs.symlink(outside,f.next,process.platform==="win32"?"junction":"dir");await assert.rejects(R.migrate(f.plugin),/普通目录/);
});
test("qBittorrent移动真实文件并续做种，手动暂停与外部任务保持，路径证明和规则同步", async t => {
  const f=await fixture(t),q=await withTasks(f);const result=await R.migrate(f.plugin,{sleep:async()=>{}});assert.equal(result.tasks,2);
  assert.equal(q.tasks[0].state,"stalledUP");assert.equal(q.tasks[1].state,"stoppedUP");assert.equal(q.tasks[2].save_path,path.join(f.root,"external"));assert.equal(q.tasks[0].ratio_limit,1.35);
  const ledger=(await f.read(R.NAME+"/downloads.json")).ledger[q.tasks[0].hash];assert(ledger.proof[0].path.startsWith(f.next));assert.equal(await fs.readFile(ledger.proof[0].path,"utf8"),"media-one");
  assert.equal(q.rules.legacy.enabled,false);assert.equal(q.rules.legacy.affectedFeeds[0],"fixture-private-rss");assert(q.rules.legacy.savePath.startsWith(f.next));assert(q.preferences.temp_path.startsWith(f.next));assert.equal(q.preferences.save_path,path.join(f.root,"external"));
  const receipt=await fs.readFile(path.join(f.root,f.pluginDir,"backups/data-root-migration/receipt.json"),"utf8");assert(!receipt.includes("fixture-private-rss"));assert(q.calls.every(c=>!/^torrents\/(?:add|delete|setShareLimits)$/.test(c.route)));
});
test("移动响应丢失后检查点恢复，不重复移文件或覆盖备份", async t => {
  const f=await fixture(t),q=await withTasks(f),request=q.client.request;let once=true;
  q.client.request=async(...args)=>{const result=await request(...args);if(once&&args[0]==="torrents/setLocation"){once=false;throw Error("response lost");}return result;};
  await assert.rejects(R.migrate(f.plugin,{sleep:async()=>{}}),/response lost/);assert.equal(q.tasks[0].state,"stoppedUP");
  await R.migrate(f.plugin,{sleep:async()=>{}});assert.equal(q.tasks[0].state,"stalledUP");assert.equal(q.tasks[1].state,"stoppedUP");assert.equal(q.calls.filter(c=>c.route==="torrents/setLocation").length,1);
});
test("JSON已改写但规则更新失败仍可恢复", async t => {
  const f=await fixture(t),q=await withTasks(f),request=q.client.request;let once=true;
  q.client.request=async(...args)=>{if(once&&args[0]==="rss/setRule"){once=false;throw Error("offline");}return request(...args);};
  await assert.rejects(R.migrate(f.plugin,{sleep:async()=>{}}),/offline/);assert((await f.read(R.NAME+"/downloads.json")).works[1].rules.folder.startsWith(f.next));
  await R.migrate(f.plugin,{sleep:async()=>{}});assert.equal(q.tasks[0].state,"stalledUP");
});
test("连接失败前不移动文件，原样备份可复用后重试", async t => {
  const f=await fixture(t),q=await withTasks(f);q.client.login=async()=>{throw Error("offline");};await assert.rejects(R.migrate(f.plugin),/offline/);assert(await fs.stat(f.old));
  q.client.login=async()=>{};await R.migrate(f.plugin,{sleep:async()=>{}});assert(await fs.stat(f.next));
});
test("启动响应先返回时等待读回运行状态再完成检查点", async t => {
  const f=await fixture(t),q=await withTasks(f),request=q.client.request,json=q.client.json;let pending=0,sleeps=0;
  q.client.request=async(...args)=>{const value=await request(...args);if(args[0]==="torrents/start"){q.tasks[0].state="stoppedUP";pending=2;}return value;};
  q.client.json=async route=>{if(route==="torrents/info"&&pending&&!--pending)q.tasks[0].state="stalledUP";return json(route);};
  await R.migrate(f.plugin,{sleep:async()=>sleeps++});assert(sleeps>0);assert.equal(q.tasks[0].state,"stalledUP");assert.equal(q.tasks[1].state,"stoppedUP");
});
test("中断后出现外部编辑时不覆盖，保留修改和检查点", async t => {
  const f=await fixture(t),q=await withTasks(f),request=q.client.request;
  q.client.request=async(...args)=>{if(args[0]==="rss/setRule")throw Error("offline");return request(...args);};
  await assert.rejects(R.migrate(f.plugin),/offline/);const data=await f.read(R.NAME+"/library.json");data.entries[0].fm.title="我的新修改";await f.write(R.NAME+"/library.json",data);
  await assert.rejects(R.migrate(f.plugin),/外部修改/);assert.equal((await f.read(R.NAME+"/library.json")).entries[0].fm.title,"我的新修改");assert.equal(q.tasks[0].state,"stoppedUP");
});
test("恢复运行的响应丢失后不再暂停任务或重做文件校验", async t => {
  const f=await fixture(t),q=await withTasks(f),request=q.client.request;let once=true;
  q.client.request=async(...args)=>{const value=await request(...args);if(once&&args[0]==="torrents/start"){once=false;throw Error("start response lost");}return value;};
  await assert.rejects(R.migrate(f.plugin),/start response lost/);assert.equal(q.tasks[0].state,"stalledUP");const count=q.calls.length;
  const file=path.join(f.next,"Downloads/作品/1.mkv");await fs.utimes(file,new Date(),new Date());
  await R.migrate(f.plugin);assert.equal(q.calls.length,count);assert.equal(q.tasks[0].state,"stalledUP");assert.equal(q.tasks[1].state,"stoppedUP");
});
