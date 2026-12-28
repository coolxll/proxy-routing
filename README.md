# Proxy Routing Rules (自用分流规则)

本仓库用于维护代理分流规则、Clash 规则集（Rule Provider）、Sing-box 规则集、v2rayN 远程路由规则、Subconverter 配置以及通用辅助工具。

> **公开仓库边界**：本仓库为公开仓库，仅保留规则、模板与通用脚本/工具。主机拓扑、私网地址、个人客户端扩展脚本及日常部署 runbook 维护在私有基础设施仓库，不提交到本仓库。

## 📂 目录结构

```text
├── providers/              # Clash / Mihomo (Clash.Meta) 规则集 (.yaml 格式)
│   ├── ad-union.yaml
│   ├── ai.yaml
│   ├── apple.yaml
│   ├── bank.yaml
│   ├── direct.yaml
│   ├── dmm.yaml
│   ├── download.yaml
│   ├── github.yaml
│   ├── google.yaml
│   ├── microsoft.yaml
│   ├── private.yaml
│   ├── proxy.yaml
│   ├── telegram.yaml
│   ├── tracking.yaml
│   ├── traffic-heavy.yaml
│   ├── travel-direct.yaml
│   ├── unban.yaml
│   └── windows-update.yaml
├── rules/                  # 纯文本分流列表 (.list 格式，适用于 Surge / Shadowrocket / Loon / Subconverter)
│   ├── *.list              # 与 providers/*.yaml 一一对应
│   ├── sing-box/           # 由 .list 自动生成的 Sing-box source rule-set（含 *-domains.json）
│   └── v2rayn-routing.json # v2rayN 远程路由规则
├── templates/              # Clash / ShellCrash / Shadowrocket / Subconverter 模板
│   ├── routing.yaml
│   ├── shadowrocket-bypass-cn.conf
│   ├── shadowrocket-rules.module
│   ├── shadowrocket-tailscale.conf
│   ├── shellcrash-low-geosite.yaml
│   ├── subconverter-low-geosite.ini
│   └── subconverter.ini
├── scripts/
│   ├── build-ad-union.mjs            # 合并上游广告规则生成 ad-union
│   ├── build-sing-box-rule-sets.mjs  # 从 .list 生成 Sing-box source rule-set
│   ├── mihomo-speedtest.py           # 隔离式跨平台 Mihomo / Clash Verge 节点测速脚本
│   ├── select-cloudflare-ip.py       # 基于真实 WebSocket 握手优选 Cloudflare IPv4
│   └── validate.mjs                  # 规则一致性、模板结构与单元测试校验
├── tools/
│   └── resin-purpose-probe/          # Resin 节点用途探测 CLI
└── mitmproxy-capture.yaml            # 可直接导入 Clash/Mihomo 的 mitmproxy 抓包配置
```

## 📝 规则分类与说明

| 规则类型 | 说明 | 对应文件 | 示例条目 |
| :--- | :--- | :--- | :--- |
| **🔒 私有地址** | 局域网和私有 IP 地址，确保本地流量不走代理。 | `private.list` / `private.yaml` | `10.0.0.0/8`, `192.168.0.0/16`, `fe80::/10` 等 |
| **🛡️ 防误杀白名单** | 排在广告拦截前，避免误杀常用登录、统计或系统连通性域名。 | `unban.list` / `unban.yaml` | 常见防误杀直连域名 |
| **🚫 埋点补漏** | `geosite:category-ads-all`、`BanAD`、`BanProgramAD` 三套上游都没覆盖的统计/归因端点，只收纯埋点域，不放推送、登录、支付。 | `tracking.list` / `tracking.yaml` | 神策、Singular、`pingfore.qq.com`、`metrics.data.hicloud.com` 等 |
| **🛑 广告并集** | 上述三套上游广告规则的合并去重结果，由脚本生成，替代客户端侧的 `GEOSITE,category-ads-all`。 | `ad-union.list` / `ad-union.yaml` | 约 2300 条广告/追踪域名 |
| **📥 BT/P2P 下载防封** | BT / P2P 及下载类流量直连，降低代理节点封禁风险。 | `download.list` / `download.yaml` | 下载与 P2P Tracker 规则 |
| **🪟 Windows 更新** | Windows Update、Delivery Optimization、Microsoft Store、Edge 与 Microsoft 365 Apps 更新。默认直连，降低 WinHTTP、TLS 检查和 HTTP Range 不兼容导致的失败；同时涵盖 Mac Office 更新 CDN。 | `windows-update.list` / `windows-update.yaml` | `*.do.dsp.mp.microsoft.com`, `*.delivery.mp.microsoft.com`, `*.windowsupdate.com`, Office CDN 等 |
| **⬇️ 大流量** | 包含 YouTube、包管理器（npm, pypi, docker, brew 等）、Apple 系统更新以及 AI CDN/静态资源。Windows Update 因 WinHTTP / Delivery Optimization 的特殊要求单独分组。 | `traffic-heavy.list` / `traffic-heavy.yaml` | YouTube, Docker, npmjs, PyPI, Homebrew, Apple 更新、AI CDN 等 |
| **Google** | Google 服务与 Gemini AI。单独成组以实现更高优先级的分流与连接策略。 | `google.list` / `google.yaml` | Google 基础服务、Gemini AI (`gemini.google.com`, `aistudio.google.com`, `notebooklm.google.com`) |
| **🤖 AI 平台** | 包含主流 AI 平台（不含 Google Gemini）。微软 Copilot 及 Edge Copilot 入口也在此组，以使用地区合适、质量较高且出口一致的节点。 | `ai.list` / `ai.yaml` | OpenAI, Claude, DeepSeek, Mistral, Microsoft Copilot, Cursor 等 |
| **Ⓜ️ Microsoft** | Bing、Microsoft 365、Office、Outlook、OneDrive、SharePoint、账号登录与协作服务。与 Windows Update、Copilot 分组，避免策略互相牵连。 | `microsoft.list` / `microsoft.yaml` | Bing, Microsoft 365, Office, OneDrive, Entra ID 等 |
| **📦 GitHub** | GitHub 的网页、API 和 Copilot 规则，用于提高开发体验和稳定性。 | `github.list` / `github.yaml` | `github.com`, `github.io`, `api.githubcopilot.com` 等 |
| **✈️ Telegram** | Telegram 专属域名和 CDN 地址。 | `telegram.list` / `telegram.yaml` | `t.me`, `telegram.org` 等 |
| **🏦 银行** | 银行网站，默认直连以避免代理出口 IP 触发登录风控。 | `bank.list` / `bank.yaml` | `hsbc.com.sg`, `hsbc.com.hk`, `hsbcnet.com` 等 |
| **✈️ 机酒出行** | 海外航空、酒店与出行预订相关站点，保持直连减少风控校验。 | `travel-direct.list` / `travel-direct.yaml` | 航司、酒店及预订站点 |
| **🍎 Apple** | Apple ID 认证、iCloud、App Store、APNs 推送等核心服务默认直连，避免数据中心 IP 触发登录风控与双重认证延迟；系统更新包在 `traffic-heavy` 先行匹配。 | `apple.list` / `apple.yaml` | `appleid.apple.com`, `gsa.apple.com`, `apple.com`, `icloud.com`, `17.0.0.0/8` 等 |
| **🇯🇵 DMM / FANZA** | 日本区服务固定进入日本策略组，使用远端 list，避免客户端缺少 `geosite:dmm` 标签而加载失败。 | `dmm.list` / `dmm.yaml` | `dmm.com`, `dmm.co.jp`, `dmmapis.com` 等 |
| **🎯 直连** | 额外补充的直连域名与连通性检测端点。 | `direct.list` / `direct.yaml` | `msftconnecttest.com`, `msftncsi.com`, `onedrive.com`, `tailscale.com` 等 |
| **🌐 代理** | 通用代理规则，用于补充 `geolocation-!cn` 之外需要代理的域名。 | `proxy.list` / `proxy.yaml` | WhatsApp, Signal, Reddit 等 |

### 节点流量配额与分层策略

为防止有限配额或按量计费节点在自动测速组中吸走大流量（YouTube、包管理器、系统更新、视频站点等）或产生意外 On-Demand 费用，标准模板 [`templates/routing.yaml`](./templates/routing.yaml) 按通用命名标签将节点分为三档：

- **管够节点（无标签）**：月流量充裕或不限流节点，正常进入 `♻️ 自动选择`、`⬇️ 大流量`、`🇯🇵 日本`。
- **优质配额节点（`优质` / `Premium` / `💎`）**：低延迟、高出口质量但有流量配额的节点（含依赖此类节点前置中转的链式节点），自动排除出 `♻️ 自动选择`、`⬇️ 大流量` 与 `🇯🇵 日本`，专进 `💎 优质节点`（无匹配节点时自动回退到 `♻️ 自动选择`）并挂载在 `Google` / `🤖 AI` 策略组首位。
- **按量计费 / 应急备用节点（`按量` / `计费` / `备用` / `限流` / `配额` / `Metered` / `Capped` / `OnDemand` / `💧`）**：如按量计费或极低免费出向额度的云主机节点，既不进入任何自动/大流量组，也不进入 `💎 优质节点`，仅在需要时手动从全量列表切换。

### Microsoft 分流原则

Microsoft 流量按用途拆分，并按以下顺序匹配：

1. `windows-update`：默认 `DIRECT`。微软明确建议 `*.do.dsp.mp.microsoft.com` 直连并绕过 TLS 检查；更新内容代理还必须支持 HTTP Range / 206，否则 WinHTTP 可能下载失败、退回全量下载或出现 503。
2. `ai`：Copilot 网站、Microsoft 365 Copilot 共用入口、Edge Copilot 容器。AI 服务对地区和出口 IP 更敏感。
3. `microsoft`：Bing、Microsoft 365、账号与其他交互服务。可按所在网络选择代理或直连。
4. `direct`：`msftconnecttest.com` / `msftncsi.com` 保持直连，避免 Windows 网络状态检测误判。

`*.cloud.microsoft` 是 Microsoft 365 的统一域名，既承载 Copilot，也承载 Office、Outlook 等服务，单凭域名无法按 URL 路径完全拆开。本仓库将已知的 `copilot.cloud.microsoft` 与 `m365.cloud.microsoft` 优先放入 AI，其余 `cloud.microsoft` 流量进入 Microsoft 组。

规则依据以微软官方动态资料为准：

- [Using a proxy with Delivery Optimization](https://learn.microsoft.com/en-us/windows/deployment/do/delivery-optimization-proxy)
- [Connection endpoints for Windows 11 Enterprise](https://learn.microsoft.com/en-us/windows/privacy/manage-windows-11-endpoints)
- [Microsoft 365 IP Address and URL web service](https://learn.microsoft.com/en-us/microsoft-365/enterprise/microsoft-365-ip-web-service)
- [Microsoft 365 Copilot network requirements](https://learn.microsoft.com/en-us/microsoft-365/copilot/microsoft-365-copilot-requirements)
- [Allowlist for Microsoft Edge endpoints](https://learn.microsoft.com/en-us/deployedge/microsoft-edge-security-endpoints)
- [Network requests in Office for Mac](https://learn.microsoft.com/en-us/microsoft-365/enterprise/network-requests-in-office-2016-for-mac)

## ⚙️ 使用方法

### 1. Subconverter 与规则引用

本仓库包含 Subconverter 转换配置与 Mihomo / Clash 模板：

- 标准配置：[`templates/subconverter.ini`](./templates/subconverter.ini) 与 [`templates/routing.yaml`](./templates/routing.yaml)
- 低 GeoSite 依赖版：[`templates/subconverter-low-geosite.ini`](./templates/subconverter-low-geosite.ini) 与 [`templates/shellcrash-low-geosite.yaml`](./templates/shellcrash-low-geosite.yaml)
- Shadowrocket 模块与配置：[`templates/shadowrocket-rules.module`](./templates/shadowrocket-rules.module)、[`templates/shadowrocket-tailscale.conf`](./templates/shadowrocket-tailscale.conf) 与面向分享的极简绕过中国配置 [`templates/shadowrocket-bypass-cn.conf`](./templates/shadowrocket-bypass-cn.conf)

低 GeoSite 版本用本仓库生成的 `ad-union.list` 与 `tracking.list` 替代 `GEOSITE,category-ads-all`，DMM / FANZA 使用 `dmm.list`，中国域名使用 `ChinaDomain.list`，其余流量由 `GEOIP,CN` 和 `MATCH` 兜底，不依赖 GeoSite 数据文件。

规则引用的 Raw 链接格式如下：

- List 规则：`https://raw.githubusercontent.com/coolxll/proxy-routing/main/rules/{{filename}}.list`
- YAML 规则集：`https://raw.githubusercontent.com/coolxll/proxy-routing/main/providers/{{filename}}.yaml`
- Sing-box source 规则集：`https://raw.githubusercontent.com/coolxll/proxy-routing/main/rules/sing-box/{{filename}}.json`
- v2rayN 远程路由规则：`https://raw.githubusercontent.com/coolxll/proxy-routing/main/rules/v2rayn-routing.json`

各客户端（Clash / Mihomo、Surge、Shadowrocket、Loon、Sing-box、v2rayN）的引用示例见 [`AGENTS.md`](./AGENTS.md)。

### 2. 规则构建与本地校验

修改规则后请同步构建派生文件并运行校验：

```bash
# 重新拉取并合并上游广告并集（按需执行）
node scripts/build-ad-union.mjs

# 从 rules/*.list 同步生成 rules/sing-box/*.json（含域名伴随文件）
node scripts/build-sing-box-rule-sets.mjs

# 运行完整校验（list/provider 一致性、模板结构、JSON 语法、脚本语法、单元测试、git diff --check）
npm run validate
```

### 3. 通用工具

- **独立 Go 单二进制测速 CLI（推荐）**：[`netprobe`](https://github.com/coolxll/netprobe)（`netprobe mihomo` 子命令），已整合隔离式 Mihomo 节点批量测速、多出口横向对比、QoS 取证与内网直传测速，静态编译零运行时依赖。
- **Mihomo 隔离测速脚本（Python 应急版）**：[`scripts/mihomo-speedtest.py`](./scripts/mihomo-speedtest.py)，无需预编译二进制，支持本机 `uv run` 或通过 `ssh <host> 'python3 - ...'` 远程无安装执行。
- **Cloudflare IPv4 优选脚本**：[`scripts/select-cloudflare-ip.py`](./scripts/select-cloudflare-ip.py)，使用真实 TLS + WebSocket 升级探测筛选 Cloudflare IPv4 并支持按需更新 DNS 记录。
- **Resin 节点用途探测 CLI**：[`tools/resin-purpose-probe/`](./tools/resin-purpose-probe/README.md)，无第三方依赖的 Node.js CLI，用于探测 Resin 节点池对 `GoogleAI` 与 `OpenCode` 的可用性。

### 4. 使用 Clash + mitmproxy 抓包

仓库提供了一个不依赖 Python、可直接导入 Clash/Mihomo 的配置文件：[`mitmproxy-capture.yaml`](./mitmproxy-capture.yaml)。它只配置本机 mitmproxy，不包含任何上游节点。

先启动 mitmproxy：

```bash
mitmweb --listen-host 0.0.0.0 --listen-port 8080
```

然后将 `mitmproxy-capture.yaml` 导入 Clash，并把系统或设备代理指向 Clash 的 HTTP 端口 `7890`（SOCKS5 端口为 `7891`）。首次抓 HTTPS 前，需要安装 mitmproxy 提供的 CA 证书。

如果 Clash 和 mitmproxy 不在同一台设备上，将 YAML 中的 `127.0.0.1` 改成 mitmproxy 所在设备的局域网 IP。配置默认把除本机回环地址外的流量全部交给 mitmproxy；`抓包` 策略组中的 `DIRECT` 仅用于临时绕过抓包。
