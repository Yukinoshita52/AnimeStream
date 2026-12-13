"""在运行中的 Obsidian 里执行 tests/*-ui-smoke.js。

用法：
    python3 scripts/run-obsidian-smoke.py --vault <库名> [冒烟测试名 ...]

依赖 Obsidian 官方 CLI（设置 → 通用 → 命令行界面），且目标库已安装并启用本插件。
测试只使用内存数据和模拟服务，不读写真实收藏、账号或下载任务。

运行期间 Obsidian 窗口必须可见：窗口隐藏时 Chromium 会暂停 requestAnimationFrame 并大幅节流定时器，
依赖布局和计时的测试会一直等待。脚本在每份测试前检查窗口可见性；macOS 上可加 --activate 先把 Obsidian 切到前台。

加 --background 时不需要窗口可见：运行期间关闭 Obsidian 渲染进程的后台节流（Electron
setBackgroundThrottling），窗口留在后台也能正常计时和渲染，结束后恢复原设置。
"""
import argparse
import json
import pathlib
import subprocess
import sys
import time
import uuid

ROOT = pathlib.Path(__file__).resolve().parent.parent


def cli(vault, code, timeout=30):
    try:
        out = subprocess.run(["obsidian", f"vault={vault}", "eval", f"code={code}"],
                             capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        return ""
    except FileNotFoundError:
        sys.exit("找不到 obsidian 命令：请在 Obsidian 设置 → 通用 中开启命令行界面")
    return out.stdout.strip()


def window_state(vault):
    """返回 visible / hidden / unreachable。"""
    raw = cli(vault, "document.visibilityState").replace("=> ", "").strip()
    return raw if raw in ("visible", "hidden") else "unreachable"


def set_throttling(vault, enabled):
    """设置渲染进程后台节流，返回原来的值；读不到时返回 None。"""
    code = ('(()=>{const wc=window.require("@electron/remote").getCurrentWebContents();'
            'const was=wc.getBackgroundThrottling();wc.setBackgroundThrottling(' + ("true" if enabled else "false") + ');return String(was);})()')
    raw = cli(vault, code).replace("=> ", "").strip()
    return {"true": True, "false": False}.get(raw)


def run(vault, name, limit):
    run_id = uuid.uuid4().hex
    source = (ROOT / "tests" / f"{name}.js").read_text(encoding="utf-8")
    wrapper = ("(()=>{const id=" + json.dumps(run_id) + ";globalThis.__animeStreamSmoke={id,pending:true};"
               "(async()=>{try{const value=await (" + source + ')(app.plugins.plugins["media-library"],document);'
               "globalThis.__animeStreamSmoke={id,ok:true,value};}"
               "catch(e){globalThis.__animeStreamSmoke={id,ok:false,error:String(e&&e.stack||e)||'(empty error)'};}})();"
               "return id;})()")
    started = cli(vault, wrapper, timeout=60)
    if run_id not in started:
        # 启动请求可能已送达，测试或许仍在运行，按超时处理以免干扰后续测试。
        return {"ok": False, "timeout": not started, "error": f"测试未能确认启动：{started[:200] or 'Obsidian 无响应'}"}
    deadline = time.monotonic() + limit
    while time.monotonic() < deadline:
        raw = cli(vault, "JSON.stringify(globalThis.__animeStreamSmoke)")
        text = raw[3:] if raw.startswith("=> ") else raw
        try:
            result = json.loads(text) if text else None
        except json.JSONDecodeError:
            result = None
        if result and result.get("id") == run_id and not result.get("pending"):
            return result
        time.sleep(0.5)
    return {"ok": False, "timeout": True, "error": f"超过 {limit} 秒仍未结束"}


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--vault", required=True, help="Obsidian 库名")
    parser.add_argument("--timeout", type=int, default=120, help="每份测试的最长秒数")
    parser.add_argument("--activate", action="store_true", help="macOS：运行前把 Obsidian 切到前台")
    parser.add_argument("--background", action="store_true", help="不切到前台：运行期间关闭后台节流，结束后恢复")
    parser.add_argument("names", nargs="*", help="测试名，例如 ui-smoke；留空运行全部")
    args = parser.parse_args()
    if args.activate and sys.platform == "darwin":
        subprocess.run(["open", "-a", "Obsidian"], check=False)
        time.sleep(2)
    names = [name.removesuffix(".js") for name in args.names] or sorted(
        p.stem for p in (ROOT / "tests").glob("*.js") if p.name == "ui-smoke.js" or p.name.endswith("-ui-smoke.js"))
    for name in names:
        if not (ROOT / "tests" / f"{name}.js").is_file():
            sys.exit(f"找不到测试文件：tests/{name}.js")
    previous = None
    if args.background:
        previous = set_throttling(args.vault, False)
        if previous is None:
            set_throttling(args.vault, True)
            sys.exit("无法关闭 Obsidian 的后台节流，未运行测试：确认 Obsidian 正在运行、库名正确")
    try:
        return run_all(args, names)
    finally:
        if previous is not None and set_throttling(args.vault, previous) is None:
            print("警告：未能恢复 Obsidian 的后台节流设置，重启 Obsidian 即可恢复默认", flush=True)


def run_all(args, names):
    failed = 0
    for index, name in enumerate(names):
        started = time.monotonic()
        state = window_state(args.vault)
        if state == "unreachable" or (state == "hidden" and not args.background):
            failed += 1
            reason = ("Obsidian 窗口不可见，请把窗口切到前台后重试（macOS 可加 --activate）" if state == "hidden"
                      else "Obsidian 没有响应：确认它正在运行、库名正确且插件已启用")
            print(f"FAIL {name}：{reason}", flush=True)
            continue
        result = run(args.vault, name, args.timeout)
        elapsed = time.monotonic() - started
        if result.get("ok"):
            value = result.get("value")
            passed = value.get("passed") if isinstance(value, dict) else None
            print(f"PASS {name}（{passed} 项，{elapsed:.1f}s）", flush=True)
            continue
        failed += 1
        print(f"FAIL {name}（{elapsed:.1f}s）：{result.get('error', '')[:400]}", flush=True)
        if result.get("timeout"):
            skipped = names[index + 1:]
            if skipped:
                print(f"超时的测试仍在 Obsidian 中运行，可能干扰后续结果，已停止；未运行：{', '.join(skipped)}", flush=True)
                failed += len(skipped)
            break
    print(f"共 {len(names)} 份，失败 {failed} 份", flush=True)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
