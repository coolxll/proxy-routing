# 代理规则维护与客户端引用指南 (Proxy Agents Configuration)

本指南说明本公开仓库的边界、规则维护校验流程以及常见代理客户端的引用方式。

---

## 公开仓库边界

本仓库是 **public** 仓库，只放代理规则（`rules/`、`providers/`）、模板（`templates/`）和通用脚本/工具（`scripts/`、`tools/`）。

主机名、私网/Tailscale IP、端口、面板信息、服务端配置、订阅 token、个人客户端扩展脚本以及个人设备/运维 runbook 一律维护在私有基础设施仓库，不得提交到本仓库。生成物保持在 Git 忽略的 `dist/` 下。

---

## 仓库维护与校验流程

### 变更分类

| 类型 | 典型变更 | 是否更新模板 |
| :--- | :--- | :---: |
| 仅更新 list | 在现有分类中增删域名、IP、CIDR | 否 |
| 更新模板 | 新增 provider、调整策略组/规则顺序/DNS/端口 | 是 |

### 流程 A：仅更新 list

1. 修改 `rules/<name>.list`，并同步修改对应的 `providers/<name>.yaml`。两者非注释内容必须完全一致，区别仅在于 YAML 文件外层有 `payload:`。
2. 执行 `node scripts/build-sing-box-rule-sets.mjs`，同步更新 `rules/sing-box/<name>.json`（混合域名/IP 规则集会自动同步 `*-domains.json`）。
3. 若 v2rayN 也使用这一分类，同步更新 `rules/v2rayn-routing.json`。
4. 如更新上游广告源，可执行 `node scripts/build-ad-union.mjs` 重新生成 `ad-union`。
5. 运行完整校验：

   ```bash
   npm run validate
   git diff -- rules providers
   ```

   `scripts/validate.mjs` 会统一检查 list/provider 内容一致性、Mihomo/ShellCrash 模板引用与规则顺序、`dns.enable` 语义、Sing-box/v2rayN JSON 语法与域名伴随文件一致性、`scripts/` 下脚本语法、`tools/resin-purpose-probe` 单元测试以及 `git diff --check`。

### 流程 B：更新模板

1. 修改 `templates/` 下的模板；新增 provider 时，同时添加 `rules/*.list` 和 `providers/*.yaml`，并确保 `RULE-SET` 名称与 `rule-providers` 的键完全一致。
2. 保持核心规则顺序：
   `private` → `unban` → `tracking` → `ad-union` → `download` → `windows-update` → `traffic-heavy` → `google` → `ai` → `microsoft` → `github` → `telegram` → `bank` → `travel-direct` → `apple` → `dmm` → `direct` → `proxy` → 国内域名与 `GEOIP,CN` 兜底 → `MATCH`。
3. 核心策略组必须包含 `🚀 节点选择`、`Google`、`🤖 AI`、`⬇️ 大流量`、`🇯🇵 日本` 与 `♻️ 自动选择` 6 个核心组；地区组使用 `include-all + filter` 时不要再显式加入上级策略组。
4. 低 GeoSite 模板（`templates/shellcrash-low-geosite.yaml`）不得引入 `GEOSITE` 规则。
5. 运行 `npm run validate` 通过后再提交。

---

## 1. Mihomo / Clash.Meta / Clash

推荐使用 `rule-providers`（规则集）以支持动态更新和内存优化。

### 示例配置

```yaml
rule-providers:
  private:
    type: http
    behavior: classical
    url: "https://raw.githubusercontent.com/coolxll/proxy-routing/main/providers/private.yaml"
    path: ./ruleset/private.yaml
    interval: 86400

  unban:
    type: http
    behavior: classical
    url: "https://raw.githubusercontent.com/coolxll/proxy-routing/main/providers/unban.yaml"
    path: ./ruleset/unban.yaml
    interval: 86400

  tracking:
    type: http
    behavior: classical
    url: "https://raw.githubusercontent.com/coolxll/proxy-routing/main/providers/tracking.yaml"
    path: ./ruleset/tracking.yaml
    interval: 86400

  ad-union:
    type: http
    behavior: classical
    url: "https://raw.githubusercontent.com/coolxll/proxy-routing/main/providers/ad-union.yaml"
    path: ./ruleset/ad-union.yaml
    interval: 86400

  download:
    type: http
    behavior: classical
    url: "https://raw.githubusercontent.com/coolxll/proxy-routing/main/providers/download.yaml"
    path: ./ruleset/download.yaml
    interval: 86400

  windows-update:
    type: http
    behavior: classical
    url: "https://raw.githubusercontent.com/coolxll/proxy-routing/main/providers/windows-update.yaml"
    path: ./ruleset/windows-update.yaml
    interval: 86400

  traffic-heavy:
    type: http
    behavior: classical
    url: "https://raw.githubusercontent.com/coolxll/proxy-routing/main/providers/traffic-heavy.yaml"
    path: ./ruleset/traffic-heavy.yaml
    interval: 86400

  google:
    type: http
    behavior: classical
    url: "https://raw.githubusercontent.com/coolxll/proxy-routing/main/providers/google.yaml"
    path: ./ruleset/google.yaml
    interval: 86400

  ai:
    type: http
    behavior: classical
    url: "https://raw.githubusercontent.com/coolxll/proxy-routing/main/providers/ai.yaml"
    path: ./ruleset/ai.yaml
    interval: 86400

  microsoft:
    type: http
    behavior: classical
    url: "https://raw.githubusercontent.com/coolxll/proxy-routing/main/providers/microsoft.yaml"
    path: ./ruleset/microsoft.yaml
    interval: 86400

  github:
    type: http
    behavior: classical
    url: "https://raw.githubusercontent.com/coolxll/proxy-routing/main/providers/github.yaml"
    path: ./ruleset/github.yaml
    interval: 86400

  telegram:
    type: http
    behavior: classical
    url: "https://raw.githubusercontent.com/coolxll/proxy-routing/main/providers/telegram.yaml"
    path: ./ruleset/telegram.yaml
    interval: 86400

  bank:
    type: http
    behavior: classical
    url: "https://raw.githubusercontent.com/coolxll/proxy-routing/main/providers/bank.yaml"
    path: ./ruleset/bank.yaml
    interval: 86400

  travel-direct:
    type: http
    behavior: classical
    url: "https://raw.githubusercontent.com/coolxll/proxy-routing/main/providers/travel-direct.yaml"
    path: ./ruleset/travel-direct.yaml
    interval: 86400

  apple:
    type: http
    behavior: classical
    url: "https://raw.githubusercontent.com/coolxll/proxy-routing/main/providers/apple.yaml"
    path: ./ruleset/apple.yaml
    interval: 86400

  dmm:
    type: http
    behavior: classical
    url: "https://raw.githubusercontent.com/coolxll/proxy-routing/main/providers/dmm.yaml"
    path: ./ruleset/dmm.yaml
    interval: 86400

  direct:
    type: http
    behavior: classical
    url: "https://raw.githubusercontent.com/coolxll/proxy-routing/main/providers/direct.yaml"
    path: ./ruleset/direct.yaml
    interval: 86400

  proxy:
    type: http
    behavior: classical
    url: "https://raw.githubusercontent.com/coolxll/proxy-routing/main/providers/proxy.yaml"
    path: ./ruleset/proxy.yaml
    interval: 86400

rules:
  - RULE-SET,private,DIRECT
  - RULE-SET,unban,DIRECT
  - RULE-SET,tracking,REJECT
  - RULE-SET,ad-union,REJECT
  - RULE-SET,download,DIRECT
  - RULE-SET,windows-update,DIRECT
  - RULE-SET,traffic-heavy,⬇️ 大流量
  - RULE-SET,google,Google
  - RULE-SET,ai,🤖 AI
  - RULE-SET,microsoft,🚀 节点选择
  - RULE-SET,github,🚀 节点选择
  - RULE-SET,telegram,🚀 节点选择
  - RULE-SET,bank,DIRECT
  - RULE-SET,travel-direct,DIRECT
  - RULE-SET,apple,DIRECT
  - RULE-SET,dmm,🇯🇵 日本
  - RULE-SET,direct,DIRECT
  - RULE-SET,proxy,🚀 节点选择
  - GEOSITE,cn,DIRECT
  - GEOSITE,geolocation-!cn,🚀 节点选择
  - GEOIP,CN,DIRECT
  - MATCH,🚀 节点选择
```

---

## 2. Surge / Shadowrocket / Loon

三者均支持直接订阅本仓库的纯文本 `.list` 规则集；Shadowrocket 也可直接引用 `templates/shadowrocket-rules.module` 或 `templates/shadowrocket-tailscale.conf`。

```ini
[Rule]
RULE-SET,https://raw.githubusercontent.com/coolxll/proxy-routing/main/rules/private.list,DIRECT,no-resolve
RULE-SET,https://raw.githubusercontent.com/coolxll/proxy-routing/main/rules/unban.list,DIRECT
RULE-SET,https://raw.githubusercontent.com/coolxll/proxy-routing/main/rules/tracking.list,REJECT
RULE-SET,https://raw.githubusercontent.com/coolxll/proxy-routing/main/rules/ad-union.list,REJECT
RULE-SET,https://raw.githubusercontent.com/coolxll/proxy-routing/main/rules/download.list,DIRECT
RULE-SET,https://raw.githubusercontent.com/coolxll/proxy-routing/main/rules/windows-update.list,DIRECT
RULE-SET,https://raw.githubusercontent.com/coolxll/proxy-routing/main/rules/traffic-heavy.list,⬇️ 大流量
RULE-SET,https://raw.githubusercontent.com/coolxll/proxy-routing/main/rules/google.list,Google
RULE-SET,https://raw.githubusercontent.com/coolxll/proxy-routing/main/rules/ai.list,🤖 AI
RULE-SET,https://raw.githubusercontent.com/coolxll/proxy-routing/main/rules/microsoft.list,🚀 节点选择
RULE-SET,https://raw.githubusercontent.com/coolxll/proxy-routing/main/rules/github.list,🚀 节点选择
RULE-SET,https://raw.githubusercontent.com/coolxll/proxy-routing/main/rules/telegram.list,🚀 节点选择
RULE-SET,https://raw.githubusercontent.com/coolxll/proxy-routing/main/rules/bank.list,DIRECT
RULE-SET,https://raw.githubusercontent.com/coolxll/proxy-routing/main/rules/travel-direct.list,DIRECT
RULE-SET,https://raw.githubusercontent.com/coolxll/proxy-routing/main/rules/apple.list,DIRECT
RULE-SET,https://raw.githubusercontent.com/coolxll/proxy-routing/main/rules/dmm.list,🇯🇵 日本
RULE-SET,https://raw.githubusercontent.com/coolxll/proxy-routing/main/rules/direct.list,DIRECT
RULE-SET,https://raw.githubusercontent.com/coolxll/proxy-routing/main/rules/proxy.list,🚀 节点选择
GEOIP,CN,DIRECT
FINAL,🚀 节点选择
```

---

## 3. Sing-box

`node scripts/build-sing-box-rule-sets.mjs` 将 `rules/*.list` 自动转换为 `rules/sing-box/*.json`（Sing-box source rule-set format v3），同时为同时包含域名和 IP 的分类额外生成 `*-domains.json` 供 DNS 规则引用。

---

## 4. v2rayN

远程路由规则地址：

```text
https://raw.githubusercontent.com/coolxll/proxy-routing/main/rules/v2rayn-routing.json
```

规则按文件中的顺序从上到下匹配。

---

## Microsoft 分流注意事项

- `windows-update` 必须在 `microsoft` 前。`*.do.dsp.mp.microsoft.com` 是 Delivery Optimization 控制面，微软建议绕过代理与 TLS 检查并直连公网。
- Windows Update 使用 WinHTTP；更新内容下载依赖 HTTP Range / 206。若上游代理不支持 Range、需要认证、修改响应或出口不稳定，可能出现 407、503、全量重下或更新失败。
- `ai` 必须在 `microsoft` 前，确保 `copilot.microsoft.com`、`copilot.cloud.microsoft`、`m365.cloud.microsoft` 与 `edgeservices.bing.com` 优先走 AI 策略。
- `microsoft` 承接 Bing、Microsoft 365、Office、OneDrive、Outlook、Teams 与账号登录。不要把整个 Microsoft 域名集合塞进 AI 或更新组。
- `msftconnecttest.com` 与 `msftncsi.com` 继续直连，用于 Windows 网络连接状态检测。
