#!/usr/bin/env python3
# /// script
# requires-python = ">=3.10"
# dependencies = ["pyyaml"]
# ///
"""Isolated speedtest CLI for Mihomo / Clash Verge profiles.

Launches a throwaway mihomo instance on separate ports so your live Clash
selectors and active connections are never touched. Supports Linux, macOS,
and WSL2 (invoking a Windows mihomo/verge-mihomo.exe binary automatically).

Examples:
    # Preview which nodes will be tested vs skipped (zero network traffic)
    ./scripts/mihomo-speedtest.py --exclude 'Capped|Metered|Internal' --dry-run

    # Run full speedtest excluding capped/internal nodes and chained relays
    ./scripts/mihomo-speedtest.py --exclude 'Capped|Metered|Internal'

    # Run the same script on a remote Linux host over SSH without installing it
    ssh <host> 'python3 - --exclude "Capped|Metered"' < scripts/mihomo-speedtest.py
"""

import argparse
import concurrent.futures
import glob
import http.client
import json
import os
import platform
import random
import re
import shutil
import socket
import statistics
import string
import subprocess
import sys
import tempfile
import time
import urllib.parse
import urllib.request
from pathlib import Path

DEFAULT_TTFB_URL = "https://cp.cloudflare.com/generate_204"
DEFAULT_DOWNLOAD_URL = "https://dl.google.com/chrome/mac/universal/stable/GGRO/googlechrome.dmg"
DEFAULT_FALLBACK_URL = "https://lax-ca-us-ping.vultr.com/vultr.com.1000MB.bin"
BROWSER_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)

BASELINE_CANDIDATES = [
    ("USTC-Arch", "https://mirrors.ustc.edu.cn/archlinux/iso/latest/archlinux-x86_64.iso"),
    ("Aliyun-Arch", "https://mirrors.aliyun.com/archlinux/iso/latest/archlinux-x86_64.iso"),
    ("NJU-Arch", "https://mirrors.nju.edu.cn/archlinux/iso/latest/archlinux-x86_64.iso"),
    ("TUNA-Arch", "https://mirrors.tuna.tsinghua.edu.cn/archlinux/iso/latest/archlinux-x86_64.iso"),
    ("Google-CDN-Direct", DEFAULT_DOWNLOAD_URL),
]

SELECTOR = "SPEEDTEST"
DEFAULT_SKIP_TYPES = {"socks5", "http", "direct", "reject"}


def is_wsl() -> bool:
    return "microsoft" in platform.release().lower() or os.path.exists("/proc/sys/fs/binfmt_misc/WSLInterop")


def no_proxy_opener():
    return urllib.request.build_opener(urllib.request.ProxyHandler({}))


def is_windows_exe(path: str) -> bool:
    return path.lower().endswith(".exe")


def to_windows_path(posix_path: str) -> str:
    return subprocess.check_output(["wslpath", "-w", posix_path], text=True).strip()


def _has_proxies_section(path: str) -> bool:
    try:
        if os.path.getsize(path) < 512:
            return False
        head = Path(path).read_text(encoding="utf-8", errors="ignore")
        return "\nproxies:" in head or head.startswith("proxies:")
    except OSError:
        return False


def _discover_active_verge_profile() -> str | None:
    verge_dirs = [
        os.path.expanduser("~/.local/share/io.github.clash-verge-rev.clash-verge-rev"),
        os.path.expanduser("~/Library/Application Support/io.github.clash-verge-rev.clash-verge-rev"),
    ]
    if is_wsl():
        verge_dirs = [
            *glob.glob("/mnt/c/Users/*/AppData/Roaming/io.github.clash-verge-rev.clash-verge-rev"),
            *verge_dirs,
        ]

    for vdir in verge_dirs:
        index_path = os.path.join(vdir, "profiles.yaml")
        if not os.path.isfile(index_path):
            continue
        try:
            import yaml

            index = yaml.safe_load(Path(index_path).read_text(encoding="utf-8", errors="ignore")) or {}
        except Exception:
            continue
        current = index.get("current")
        if not current:
            continue
        filename = None
        for item in index.get("items") or []:
            if isinstance(item, dict) and item.get("uid") == current and item.get("file"):
                filename = str(item["file"])
                break
        if not filename:
            filename = f"{current}.yaml"
        candidate = os.path.join(vdir, "profiles", filename)
        if os.path.isfile(candidate) and _has_proxies_section(candidate):
            return candidate
    return None


def discover_profile() -> str:
    active = _discover_active_verge_profile()
    if active:
        return active

    patterns = [
        os.path.expanduser("~/.local/share/io.github.clash-verge-rev.clash-verge-rev/profiles/*.yaml"),
        os.path.expanduser("~/Library/Application Support/io.github.clash-verge-rev.clash-verge-rev/profiles/*.yaml"),
        os.path.expanduser("~/.config/mihomo/*.yaml"),
        os.path.expanduser("~/.config/clash/*.yaml"),
    ]
    if is_wsl():
        patterns.insert(
            0,
            "/mnt/c/Users/*/AppData/Roaming/io.github.clash-verge-rev.clash-verge-rev/profiles/*.yaml",
        )

    candidates = []
    for pat in patterns:
        for p in glob.glob(pat):
            base = os.path.basename(p).lower()
            if base in ("merge.yaml", "script.yaml"):
                continue
            if _has_proxies_section(p):
                candidates.append((os.path.getmtime(p), p))

    if not candidates:
        raise SystemExit("Could not auto-detect a Mihomo/Clash profile with proxies; pass --profile PATH.")
    candidates.sort(reverse=True)
    return candidates[0][1]


def discover_binary() -> str:
    env_bin = os.environ.get("MIHOMO_BIN")
    if env_bin and os.path.exists(env_bin):
        return env_bin

    candidates = [
        "/usr/bin/verge-mihomo",
        "/usr/local/bin/mihomo",
        "/Applications/Clash Verge.app/Contents/MacOS/verge-mihomo",
        shutil.which("verge-mihomo") or "",
        shutil.which("mihomo") or "",
    ]
    if is_wsl():
        candidates = [
            "/mnt/c/Program Files/Clash Verge/verge-mihomo.exe",
            *glob.glob("/mnt/c/Users/*/scoop/apps/clash-verge-rev/current/verge-mihomo.exe"),
            *candidates,
        ]
    for c in candidates:
        if c and os.path.isfile(c):
            return c
    raise SystemExit("Could not auto-detect mihomo binary; pass --bin PATH or set MIHOMO_BIN.")


class UnixHTTPConnection(http.client.HTTPConnection):
    def __init__(self, path: str, timeout: float = 4.0):
        super().__init__("localhost", timeout=timeout)
        self._path = path

    def connect(self):
        s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        s.settimeout(self.timeout)
        s.connect(self._path)
        self.sock = s


def snapshot_live_clash() -> dict:
    # Try Clash Verge unix socket first (Linux/macOS), then local HTTP controllers.
    uid = os.getuid() if hasattr(os, "getuid") else 0
    for sock in (
        os.environ.get("CLASH_SOCK", ""),
        f"/run/clash-verge-service/users/{uid}/verge-mihomo.sock",
        f"/var/run/clash-verge-service/users/{uid}/verge-mihomo.sock",
    ):
        if sock and os.path.exists(sock):
            try:
                conn = UnixHTTPConnection(sock, timeout=3)
                conn.request("GET", "/proxies", headers={"Accept": "application/json", "Connection": "close"})
                resp = conn.getresponse()
                data = json.loads(resp.read().decode("utf-8"))["proxies"]
                conn.close()
                return {
                    k: v.get("now")
                    for k, v in data.items()
                    if v.get("type") in ("Selector", "Fallback", "URLTest", "LoadBalance")
                }
            except Exception:
                pass

    for port in (9090, 9097):
        try:
            with no_proxy_opener().open(f"http://127.0.0.1:{port}/proxies", timeout=2) as r:
                data = json.loads(r.read().decode("utf-8"))["proxies"]
            return {
                k: v.get("now")
                for k, v in data.items()
                if v.get("type") in ("Selector", "Fallback", "URLTest", "LoadBalance")
            }
        except Exception:
            continue
    return {}


def sample_nic_mbps(seconds: float = 2.0) -> dict:
    if not os.path.exists("/proc/net/dev"):
        return {}

    def read_dev():
        out = {}
        with open("/proc/net/dev", encoding="utf-8") as f:
            for line in f.readlines()[2:]:
                k, rest = line.split(":", 1)
                cols = rest.split()
                out[k.strip()] = (int(cols[0]), int(cols[8]))
        return out

    a = read_dev()
    time.sleep(seconds)
    b = read_dev()
    stats = {}
    for k in sorted(a):
        if k.startswith(("lo", "br-", "veth", "docker")):
            continue
        rx = (b[k][0] - a[k][0]) * 8 / seconds / 1e6
        tx = (b[k][1] - a[k][1]) * 8 / seconds / 1e6
        if rx > 0.05 or tx > 0.05:
            stats[k] = {"rx_mbps": round(rx, 2), "tx_mbps": round(tx, 2)}
    return stats


def filter_proxies(
    all_proxies: list,
    include_patterns: list[str],
    exclude_patterns: list[str],
    skip_types: set[str],
    allow_chained: bool,
) -> tuple[list, list[tuple[str, str]], list]:
    inc_re = [re.compile(p, re.IGNORECASE) for p in include_patterns]
    exc_re = [re.compile(p, re.IGNORECASE) for p in exclude_patterns]
    by_name = {p.get("name"): p for p in all_proxies if p.get("name")}

    selected = []
    skipped = []

    def is_excluded_name(name: str) -> bool:
        return any(r.search(name) for r in exc_re)

    for p in all_proxies:
        name = p.get("name", "")
        ptype = str(p.get("type", "")).lower()
        if not name:
            continue
        if ptype in skip_types:
            skipped.append((name, f"type={ptype}"))
            continue
        if is_excluded_name(name):
            skipped.append((name, "matched --exclude"))
            continue
        if inc_re and not any(r.search(name) for r in inc_re):
            skipped.append((name, "did not match --include"))
            continue

        # Check dialer-proxy chain so we never accidentally burn traffic on an excluded relay.
        dp = p.get("dialer-proxy")
        if dp:
            if not allow_chained:
                skipped.append((name, f"chained via dialer-proxy={dp}"))
                continue
            seen = {name}
            cur = dp
            blocked_chain = None
            while cur:
                if is_excluded_name(cur):
                    blocked_chain = f"dialer-proxy chain hits excluded node {cur}"
                    break
                if cur in seen:
                    blocked_chain = f"dialer-proxy cycle at {cur}"
                    break
                seen.add(cur)
                nxt = by_name.get(cur)
                cur = nxt.get("dialer-proxy") if nxt else None
            if blocked_chain:
                skipped.append((name, blocked_chain))
                continue

        selected.append(p)

    # If chained nodes are explicitly allowed, include their non-excluded relay dependencies in config
    # without adding them to the test queue.
    needed_deps = {}
    if allow_chained:
        for p in selected:
            cur = p.get("dialer-proxy")
            while cur and cur in by_name and cur not in needed_deps:
                needed_deps[cur] = by_name[cur]
                cur = by_name[cur].get("dialer-proxy")

    return selected, skipped, list(needed_deps.values())


def wait_port(port: int, timeout: float = 12.0) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        with socket.socket() as s:
            s.settimeout(0.4)
            if s.connect_ex(("127.0.0.1", port)) == 0:
                return True
        time.sleep(0.2)
    return False


def ctrl_put_selector(ctrl_port: int, node_name: str):
    body = json.dumps({"name": node_name}).encode("utf-8")
    req = urllib.request.Request(
        f"http://127.0.0.1:{ctrl_port}/proxies/{urllib.parse.quote(SELECTOR, safe='')}",
        data=body,
        method="PUT",
        headers={"Content-Type": "application/json"},
    )
    with no_proxy_opener().open(req, timeout=5) as r:
        r.read()


def ctrl_close_connections(ctrl_port: int):
    req = urllib.request.Request(f"http://127.0.0.1:{ctrl_port}/connections", method="DELETE")
    try:
        with no_proxy_opener().open(req, timeout=3) as r:
            r.read()
    except Exception:
        pass


def run_curl_single(
    url: str,
    proxy: str | None,
    max_time: float,
    connect_timeout: float = 6.0,
    use_browser_ua: bool = True,
) -> dict:
    cmd = [
        "curl",
        "-sS",
        "-L",
        "-o",
        "/dev/null",
        "--connect-timeout",
        str(connect_timeout),
        "--max-time",
        str(max_time),
        "-w",
        "%{http_code} %{size_download} %{time_total} %{time_starttransfer} %{speed_download}",
    ]
    if use_browser_ua:
        cmd += ["-A", BROWSER_UA]
    if proxy:
        cmd += ["--proxy", proxy]
    else:
        cmd += ["--noproxy", "*"]
    cmd.append(url)

    t0 = time.monotonic()
    p = subprocess.run(cmd, capture_output=True, text=True, timeout=max_time + 8)
    wall = time.monotonic() - t0
    parts = p.stdout.strip().split()
    if len(parts) < 5:
        return {
            "ok": False,
            "code": 0,
            "bytes": 0,
            "time_total": wall,
            "ttfb_ms": None,
            "mbps": 0.0,
            "err": (p.stderr.strip() or f"rc={p.returncode}")[:120],
        }
    code = int(parts[0])
    size = int(float(parts[1]))
    ttotal = max(float(parts[2]), 0.001)
    ttfb = float(parts[3]) * 1000.0
    ok = code in (200, 204, 206) and (size > 0 or code == 204)
    mbps = (size * 8.0 / ttotal / 1e6) if ok and size > 0 else 0.0
    return {
        "ok": ok,
        "code": code,
        "bytes": size,
        "time_total": ttotal,
        "ttfb_ms": round(ttfb, 1) if ok else None,
        "mbps": round(mbps, 2),
        "err": "" if ok else (p.stderr.strip() or f"http={code} rc={p.returncode}")[:120],
    }


def run_curl_multi(
    url: str,
    proxy: str | None,
    streams: int,
    max_time: float,
    use_browser_ua: bool = True,
) -> dict:
    t0 = time.monotonic()
    with concurrent.futures.ThreadPoolExecutor(max_workers=streams) as ex:
        futs = [
            ex.submit(run_curl_single, url, proxy, max_time, 6.0, use_browser_ua)
            for _ in range(streams)
        ]
        results = [f.result() for f in futs]
    wall = max(time.monotonic() - t0, 0.001)
    good = [r for r in results if r["ok"] and r["bytes"] > 0]
    total_bytes = sum(r["bytes"] for r in good)
    agg_mbps = (total_bytes * 8.0 / wall / 1e6) if total_bytes > 0 else 0.0
    return {
        "ok": len(good) > 0 and total_bytes > 0,
        "ok_streams": len(good),
        "total_bytes": total_bytes,
        "total_mb": round(total_bytes / 1e6, 1),
        "wall_s": round(wall, 2),
        "mbps": round(agg_mbps, 2),
        "mbs": round(agg_mbps / 8.0, 2),
    }


def probe_ttfb(proxy: str, url: str, n: int = 3, timeout: float = 5.0) -> dict:
    times = []
    errs = []
    for _ in range(n):
        r = run_curl_single(url, proxy, max_time=timeout, connect_timeout=4.5, use_browser_ua=False)
        if r["ok"] and r["ttfb_ms"] is not None:
            times.append(r["ttfb_ms"])
        else:
            errs.append(r["err"] or f"http={r['code']}")
    if not times:
        return {"ok": False, "median_ms": None, "ok_count": 0, "err": errs[0] if errs else "timeout"}
    return {
        "ok": True,
        "median_ms": round(statistics.median(times), 1),
        "ok_count": len(times),
        "err": "",
    }


def measure_baseline(streams: int, duration: float = 6.0) -> dict:
    for label, url in BASELINE_CANDIDATES:
        # Use curl default UA for public mirrors (some university mirrors reject browser UAs or rate-limit)
        probe = run_curl_single(url, proxy=None, max_time=2.5, connect_timeout=4.0, use_browser_ua=False)
        if probe["ok"] and probe["bytes"] >= 1_000_000:
            res = run_curl_multi(url, proxy=None, streams=streams, max_time=duration, use_browser_ua=False)
            if res["ok"] and res["total_bytes"] >= 5_000_000:
                return {"source": label, **res}
    return {"source": None, "ok": False, "mbps": 0.0, "mbs": 0.0, "total_mb": 0.0, "ok_streams": 0}


def render_markdown(results: list, baseline: dict, streams: int) -> str:
    ranked = sorted(results, key=lambda r: (r["alive"], r["multi_mbps"], r["single_mbps"]), reverse=True)
    base_mbps = baseline.get("mbps") or 0.0
    lines = [
        f"| Rank | Node | Type | TTFB (ms) | 1x (Mbps) | {streams}x (Mbps) | {streams}x (MB/s) | % Baseline | Data (MB) |",
        "| ---: | :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: |",
    ]
    for i, r in enumerate(ranked, 1):
        if not r["alive"]:
            lines.append(f"| {i} | `{r['name']}` | {r['type']} | TIMEOUT | - | - | - | - | 0.0 |")
            continue
        pct = f"{(r['multi_mbps'] / base_mbps * 100):.1f}%" if base_mbps > 0 else "-"
        data_mb = round(r["single_mb"] + r["multi_mb"], 1)
        lines.append(
            f"| {i} | `{r['name']}` | {r['type']} | {r['ttfb_ms']} | {r['single_mbps']:.1f} | "
            f"**{r['multi_mbps']:.1f}** | {r['multi_mbs']:.1f} | {pct} | {data_mb:.1f} |"
        )
    return "\n".join(lines)


def make_tempdir(win_exe: bool) -> tuple[str, str]:
    if win_exe:
        win_temp = subprocess.check_output(
            ["powershell.exe", "-NoProfile", "-Command", "[System.IO.Path]::GetTempPath()"],
            stderr=subprocess.DEVNULL,
            text=True,
        ).strip()
        posix_base = subprocess.check_output(["wslpath", "-u", win_temp], text=True).strip()
        rand = "".join(random.choices(string.ascii_lowercase + string.digits, k=8))
        posix_dir = os.path.join(posix_base, f"mihomo-st-{rand}")
        os.makedirs(posix_dir, exist_ok=True)
        return posix_dir, to_windows_path(posix_dir)
    posix_dir = tempfile.mkdtemp(prefix="mihomo-st-")
    os.chmod(posix_dir, 0o700)
    return posix_dir, posix_dir


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(
        description=__doc__,
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    ap.add_argument("--profile", help="Path to Mihomo/Clash profile YAML (auto-detected if omitted)")
    ap.add_argument("--bin", dest="mihomo_bin", help="Path to mihomo / verge-mihomo binary (auto-detected if omitted)")
    ap.add_argument("--include", action="append", default=[], help="Regex of node names to include (repeatable)")
    ap.add_argument("--exclude", action="append", default=[], help="Regex of node names to exclude (repeatable)")
    ap.add_argument(
        "--skip-types",
        default=",".join(sorted(DEFAULT_SKIP_TYPES)),
        help="Comma-separated proxy types to skip (default: direct,http,reject,socks5)",
    )
    ap.add_argument(
        "--allow-chained",
        action="store_true",
        help="Allow nodes with dialer-proxy (still skips chains referencing excluded nodes)",
    )
    ap.add_argument("--duration", type=float, default=8.0, help="Download window in seconds per test (default: 8)")
    ap.add_argument("--streams", type=int, default=4, help="Parallel stream count for multi-thread test (default: 4)")
    ap.add_argument("--pause", type=float, default=1.2, help="Cooldown seconds between nodes (default: 1.2)")
    ap.add_argument("--url", default=DEFAULT_DOWNLOAD_URL, help="Primary download URL (default: Google Global CDN)")
    ap.add_argument("--fallback-url", default=DEFAULT_FALLBACK_URL, help="Fallback download URL if primary returns <64KB")
    ap.add_argument("--ttfb-url", default=DEFAULT_TTFB_URL, help="204 URL for TTFB probing")
    ap.add_argument("--no-baseline", action="store_true", help="Skip direct downlink baseline test")
    ap.add_argument("--port", type=int, default=17895, help="Isolated mixed-port (default: 17895)")
    ap.add_argument("--controller-port", type=int, default=19095, help="Isolated controller port (default: 19095)")
    ap.add_argument("--json-out", help="Write full JSON report to this path")
    ap.add_argument("--dry-run", action="store_true", help="Show selected/skipped nodes and exit without traffic")
    args = ap.parse_args(argv)

    if args.port in (7890, 7897) or args.controller_port in (9090, 9097):
        raise SystemExit("Refusing to use standard Clash Verge ports (7890/7897/9090/9097).")

    try:
        import yaml
    except ImportError as exc:
        raise SystemExit(
            "PyYAML is required (run via `uv run scripts/mihomo-speedtest.py ...`, "
            "or install pyyaml inside a venv / system python3-yaml)."
        ) from exc

    profile_path = args.profile or discover_profile()
    mihomo_bin = args.mihomo_bin or discover_binary()

    with open(profile_path, encoding="utf-8") as f:
        doc = yaml.safe_load(f) or {}

    all_proxies = doc.get("proxies") or []
    skip_types = {t.strip().lower() for t in args.skip_types.split(",") if t.strip()}
    selected, skipped, chain_deps = filter_proxies(
        all_proxies,
        args.include,
        args.exclude,
        skip_types,
        args.allow_chained,
    )

    print(f"Profile : {profile_path}", flush=True)
    print(f"Binary  : {mihomo_bin}", flush=True)
    print(f"Selected: {len(selected)} nodes | Skipped: {len(skipped)} nodes", flush=True)
    if skipped:
        print("Skipped :", flush=True)
        for name, reason in skipped:
            print(f"  - {name} ({reason})", flush=True)
    print("Targets :", flush=True)
    for p in selected:
        print(f"  + {p['name']} [{p.get('type', '?')}]", flush=True)

    if args.dry_run:
        return 0
    if not selected:
        raise SystemExit("No nodes left after filtering.")

    t_start = time.strftime("%Y-%m-%d %H:%M:%S %z")
    pre_nic = sample_nic_mbps(2.0)
    pre_live = snapshot_live_clash()
    print(f"\n[PRE-CHECK] Background NIC: {json.dumps(pre_nic, ensure_ascii=False)}", flush=True)
    if pre_live:
        print(f"[PRE-CHECK] Snapshotted {len(pre_live)} live Clash selector groups", flush=True)

    baseline = {"source": None, "ok": False, "mbps": 0.0, "mbs": 0.0}
    if not args.no_baseline:
        print(f"[BASELINE] Measuring direct downlink (6s x {args.streams} streams)...", flush=True)
        baseline = measure_baseline(args.streams, duration=6.0)
        if baseline["ok"]:
            print(
                f"[BASELINE] {baseline['source']}: {baseline['mbps']:.1f} Mbps ({baseline['mbs']:.1f} MB/s) "
                f"[{baseline['ok_streams']}/{args.streams} streams, {baseline['total_mb']} MB]",
                flush=True,
            )
        else:
            print("[BASELINE] Could not measure direct baseline; continuing.", flush=True)

    win_exe = is_windows_exe(mihomo_bin)
    tmpdir_posix, tmpdir_arg = make_tempdir(win_exe)
    cfg_posix = os.path.join(tmpdir_posix, "config.yaml")
    cfg_arg = f"{tmpdir_arg}\\config.yaml" if win_exe else cfg_posix

    config_proxies = list(selected)
    existing_names = {p["name"] for p in config_proxies}
    for dep in chain_deps:
        if dep["name"] not in existing_names:
            config_proxies.append(dep)
            existing_names.add(dep["name"])

    cfg = {
        "mixed-port": args.port,
        "allow-lan": False,
        "mode": "rule",
        "log-level": "warning",
        "external-controller": f"127.0.0.1:{args.controller_port}",
        "dns": {"enable": False},
        "proxies": config_proxies,
        "proxy-groups": [
            {"name": SELECTOR, "type": "select", "proxies": [p["name"] for p in selected]}
        ],
        "rules": [f"MATCH,{SELECTOR}"],
    }
    fd = os.open(cfg_posix, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(cfg, f, ensure_ascii=False, indent=2)

    log_path = os.path.join(tmpdir_posix, "mihomo.log")
    log_f = open(log_path, "w", encoding="utf-8")
    proc = subprocess.Popen(
        [mihomo_bin, "-d", tmpdir_arg, "-f", cfg_arg],
        stdout=log_f,
        stderr=subprocess.STDOUT,
    )

    proxy_url = f"http://127.0.0.1:{args.port}"
    results = []
    try:
        if not wait_port(args.controller_port, 12.0) or not wait_port(args.port, 12.0):
            log_f.flush()
            tail = Path(log_path).read_text(encoding="utf-8", errors="replace")[-1200:]
            raise SystemExit(f"Isolated mihomo failed to start:\n{tail}")
        print(f"[MIHOMO] Isolated instance ready on :{args.port} (ctrl :{args.controller_port})\n", flush=True)

        for idx, p in enumerate(selected, 1):
            name = p["name"]
            ptype = p.get("type", "?")
            ctrl_close_connections(args.controller_port)
            ctrl_put_selector(args.controller_port, name)
            time.sleep(0.4)

            print(f"[{idx:02d}/{len(selected)}] {name} ({ptype})", flush=True)
            ttfb = probe_ttfb(proxy_url, args.ttfb_url, n=3, timeout=5.0)
            if not ttfb["ok"]:
                print(f"    -> DEAD / TIMEOUT ({ttfb['err']})", flush=True)
                results.append(
                    {
                        "name": name,
                        "type": ptype,
                        "alive": False,
                        "ttfb_ms": None,
                        "single_mbps": 0.0,
                        "single_mb": 0.0,
                        "multi_mbps": 0.0,
                        "multi_mbs": 0.0,
                        "multi_mb": 0.0,
                        "ok_streams": 0,
                        "err": ttfb["err"],
                    }
                )
                time.sleep(0.6)
                continue

            dl_url = args.url
            single = run_curl_single(dl_url, proxy_url, max_time=args.duration)
            if (not single["ok"]) or single["bytes"] < 65536:
                dl_url = args.fallback_url
                single = run_curl_single(dl_url, proxy_url, max_time=args.duration)
            time.sleep(0.4)
            multi = run_curl_multi(dl_url, proxy_url, streams=args.streams, max_time=args.duration)
            single_mb = round(single["bytes"] / 1e6, 1)
            print(
                f"    -> TTFB={ttfb['median_ms']}ms | 1x={single['mbps']:.1f} Mbps ({single_mb}MB) | "
                f"{args.streams}x={multi['mbps']:.1f} Mbps ({multi['mbs']:.1f} MB/s, {multi['total_mb']}MB, "
                f"{multi['ok_streams']}/{args.streams})",
                flush=True,
            )
            results.append(
                {
                    "name": name,
                    "type": ptype,
                    "alive": True,
                    "ttfb_ms": ttfb["median_ms"],
                    "single_mbps": single["mbps"],
                    "single_mb": single_mb,
                    "multi_mbps": multi["mbps"],
                    "multi_mbs": multi["mbs"],
                    "multi_mb": multi["total_mb"],
                    "ok_streams": multi["ok_streams"],
                    "err": "" if single["ok"] else single["err"],
                }
            )
            time.sleep(args.pause)
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=3)
        log_f.close()
        for _ in range(5):
            try:
                shutil.rmtree(tmpdir_posix)
                break
            except OSError:
                time.sleep(0.3)

    post_live = snapshot_live_clash()
    live_unchanged = (pre_live == post_live) if pre_live else True
    dir_cleaned = not os.path.exists(tmpdir_posix)
    port_free = not wait_port(args.controller_port, 0.5)

    print("\n" + render_markdown(results, baseline, args.streams), flush=True)
    print(
        f"\n[POST-CHECK] live_clash_unchanged={live_unchanged} tempdir_cleaned={dir_cleaned} port_released={port_free}",
        flush=True,
    )

    if args.json_out:
        payload = {
            "started_at": t_start,
            "finished_at": time.strftime("%Y-%m-%d %H:%M:%S %z"),
            "pre_nic": pre_nic,
            "baseline": baseline,
            "results": results,
            "post_check": {
                "live_clash_unchanged": live_unchanged,
                "tempdir_cleaned": dir_cleaned,
                "port_released": port_free,
            },
        }
        Path(args.json_out).write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"Saved JSON report to {args.json_out}", flush=True)

    return 0


if __name__ == "__main__":
    sys.exit(main())
