#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Node's Happy Eyeballs gives each address only 250ms by default. The TCP handshake to
// the Cloudflare-fronted SublinkPro often takes longer from China (and IPv6 is
// unreachable), so every attempt fails with ETIMEDOUT even though the server is up.
net.setDefaultAutoSelectFamilyAttemptTimeout(3000);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outputPath = path.join(root, "dist", "sfa-tailscale.json");
const customRuleSetNames = [
  "private",
  "unban",
  "tracking",
  "ad-union",
  "download",
  "windows-update",
  "traffic-heavy",
  "google",
  "ai",
  "microsoft",
  "github",
  "telegram",
  "bank",
  "travel-direct",
  "apple",
  "dmm",
  "direct",
  "proxy",
];

function parseEnv(contents) {
  const values = {};
  for (const originalLine of contents.split(/\r?\n/)) {
    const line = originalLine.trim();
    if (!line || line.startsWith("#")) continue;
    const separator = line.indexOf("=");
    if (separator < 1) continue;
    const key = line.slice(0, separator).trim();
    let value = line.slice(separator + 1).trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    values[key] = value;
  }
  return values;
}

async function loadEnvironment() {
  let fileValues = {};
  try {
    fileValues = parseEnv(await readFile(path.join(root, ".env"), "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  return { ...fileValues, ...process.env };
}

function csv(value) {
  return (value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function asBoolean(value) {
  return ["1", "true", "yes", "on"].includes(String(value).toLowerCase());
}

function decode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function uniqueTag(name, usedTags) {
  const base = name.trim() || "Proxy";
  let tag = base;
  let suffix = 2;
  while (usedTags.has(tag)) tag = `${base} ${suffix++}`;
  usedTags.add(tag);
  return tag;
}

function tlsOptions(url, query, reality = false) {
  const serverName = query.get("sni") || query.get("peer") || url.hostname;
  const insecure =
    asBoolean(query.get("allowInsecure")) ||
    asBoolean(query.get("insecure")) ||
    asBoolean(query.get("skip-cert-verify"));
  const alpn = csv(query.get("alpn"));
  const fingerprint = query.get("fp");
  const tls = {
    enabled: true,
    server_name: serverName,
    insecure,
  };

  if (alpn.length > 0) tls.alpn = alpn;
  if (fingerprint) tls.utls = { enabled: true, fingerprint };
  if (reality) {
    const publicKey = query.get("pbk") || query.get("public-key");
    if (!publicKey) throw new Error("Reality VLESS node is missing pbk/public-key");
    tls.reality = {
      enabled: true,
      public_key: publicKey,
      short_id: query.get("sid") || query.get("short-id") || "",
    };
  }
  return tls;
}

function vlessTransport(query) {
  const type = (query.get("type") || "tcp").toLowerCase();
  if (type === "tcp" || type === "none") return undefined;
  if (type === "ws") {
    const transport = {
      type: "ws",
      path: query.get("path") || "/",
    };
    const host = query.get("host");
    if (host) transport.headers = { Host: host };
    return transport;
  }
  if (type === "grpc") {
    return {
      type: "grpc",
      service_name: query.get("serviceName") || query.get("service_name") || "",
    };
  }
  throw new Error(`unsupported VLESS transport: ${type}`);
}

function parseVless(url, tag) {
  const query = url.searchParams;
  const security = (query.get("security") || "none").toLowerCase();
  const outbound = {
    type: "vless",
    tag,
    server: url.hostname,
    server_port: Number(url.port),
    uuid: decode(url.username),
  };
  const flow = query.get("flow");
  const transport = vlessTransport(query);

  if (flow) outbound.flow = flow;
  if (security === "tls" || security === "reality") {
    outbound.tls = tlsOptions(url, query, security === "reality");
  }
  if (transport) outbound.transport = transport;
  return outbound;
}

function parseHysteria2(url, tag) {
  const query = url.searchParams;
  const password = query.get("auth") || decode(url.password || url.username);
  if (!password) throw new Error("Hysteria2 node is missing a password");

  const outbound = {
    type: "hysteria2",
    tag,
    server: url.hostname,
    server_port: Number(url.port),
    password,
    tls: tlsOptions(url, query),
  };
  const portRange = query.get("mport") || query.get("ports");
  if (portRange) outbound.server_ports = [portRange.replaceAll("-", ":")];

  const obfsType = query.get("obfs");
  if (obfsType) {
    const obfsPassword = query.get("obfs-password") || query.get("obfs_password");
    if (!obfsPassword) throw new Error("Hysteria2 obfs is missing a password");
    outbound.obfs = { type: obfsType, password: obfsPassword };
  }
  return outbound;
}

function parseAnytls(url, tag) {
  const query = url.searchParams;
  const password = decode(url.password || url.username);
  if (!password) throw new Error(`${tag}: AnyTLS node is missing a password`);

  return {
    type: "anytls",
    tag,
    server: url.hostname,
    server_port: Number(url.port) || 443,
    password,
    tls: tlsOptions(url, query),
  };
}

function parseSocks(url, tag) {
  const outbound = {
    type: "socks",
    tag,
    server: url.hostname,
    server_port: Number(url.port) || 1080,
  };
  if (url.username) outbound.username = decode(url.username);
  if (url.password) outbound.password = decode(url.password);
  return outbound;
}

function isTailnetAddress(host) {
  if (typeof host !== "string") return false;
  if (host.endsWith(".ts.net")) return true;
  // 100.64.0.0/10 (Tailnet CGNAT IPv4 range: 100.64.0.0 - 100.127.255.255)
  if (/^100\.(6[4-9]|[7-9][0-9]|1[0-1][0-9]|12[0-7])\.\d+\.\d+$/.test(host)) return true;
  return false;
}

function parseNode(node, usedTags) {
  const url = new URL(node.Link);
  const scheme = url.protocol.slice(0, -1).toLowerCase();
  const tag = uniqueTag(node.EffectiveName || node.Name || decode(url.hash.slice(1)), usedTags);
  let outbound;

  if (scheme === "vless") outbound = parseVless(url, tag);
  else if (scheme === "hysteria2" || scheme === "hy2") outbound = parseHysteria2(url, tag);
  else if (scheme === "anytls") outbound = parseAnytls(url, tag);
  else if (scheme === "socks" || scheme === "socks5") outbound = parseSocks(url, tag);
  else throw new Error(`${tag}: unsupported node protocol: ${scheme}`);

  // Nodes hosted inside Tailnet (e.g. corp172-proxy at 100.93.132.98) must dial through
  // the Tailscale endpoint, otherwise Android attempts direct WAN dial and fails.
  if (isTailnetAddress(outbound.server)) {
    outbound.detour = "tailscale";
  }

  return {
    outbound,
    country: String(node.LinkCountry || "").toUpperCase(),
  };
}

async function fetchNodes(baseUrl, apiKey, subscriptionName) {
  const url = new URL("/api/v1/subcription/get", baseUrl);
  const response = await fetch(url, { headers: { "X-API-Key": apiKey } });
  if (!response.ok) throw new Error(`SublinkPro returned HTTP ${response.status}`);
  const body = await response.json();
  if (body.code !== 200) throw new Error(`SublinkPro error: ${body.msg || body.code}`);
  const subscription = body.data.find(({ Name }) => Name === subscriptionName);
  if (!subscription?.Nodes?.length) {
    throw new Error(`SublinkPro subscription "${subscriptionName}" has no selected nodes`);
  }
  return subscription.Nodes;
}

function customRuleSets(domainRuleSets) {
  const tags = [...new Set([...customRuleSetNames, ...domainRuleSets.values()])].filter((tag) => !tag.startsWith("geosite-"));
  return tags.map((tag) => ({
    type: "remote",
    tag,
    format: "source",
    url: `https://raw.githubusercontent.com/coolxll/proxy-routing/main/rules/sing-box/${tag}.json`,
    http_client: "direct-http",
    update_interval: "1d",
  }));
}

function communityRuleSets() {
  const geosite = (tag) => ({
    type: "remote",
    tag: `geosite-${tag}`,
    format: "binary",
    url: `https://raw.githubusercontent.com/SagerNet/sing-geosite/rule-set/geosite-${tag}.srs`,
    http_client: "direct-http",
    update_interval: "1d",
  });
  return [
    geosite("cn"),
    geosite("geolocation-!cn"),
    {
      type: "remote",
      tag: "geoip-cn",
      format: "binary",
      url: "https://raw.githubusercontent.com/SagerNet/sing-geoip/rule-set/geoip-cn.srs",
      http_client: "direct-http",
      update_interval: "1d",
    },
  ];
}

function selector(tag, outbounds, defaultTag = outbounds[0]) {
  return {
    type: "selector",
    tag,
    outbounds,
    default: defaultTag,
    interrupt_exist_connections: false,
  };
}

function route(ruleSet, outbound) {
  return { rule_set: ruleSet, action: "route", outbound };
}

// DNS uses domain-only companions for mixed domain/IP rule-sets. Referencing the
// original mixed set would introduce response-IP filtering into DNS matching.
async function loadDomainRuleSets() {
  const domainFields = ["domain", "domain_suffix", "domain_keyword", "domain_regex"];
  const tags = new Map(["geosite-cn", "geosite-geolocation-!cn"].map((tag) => [tag, tag]));
  for (const tag of customRuleSetNames) {
    const file = path.join(root, "rules", "sing-box", `${tag}.json`);
    const { rules } = JSON.parse(await readFile(file, "utf8"));
    if (!rules.some((rule) => domainFields.some((field) => rule[field]?.length))) continue;
    const dnsTag = rules.some((rule) => rule.ip_cidr?.length) ? `${tag}-domains` : tag;
    if (dnsTag !== tag) await readFile(path.join(root, "rules", "sing-box", `${dnsTag}.json`));
    tags.set(tag, dnsTag);
  }
  return tags;
}

function orderedDnsRules(routeRules, domainRuleSets, dnsByOutbound) {
  return routeRules.flatMap((rule) => {
    const dnsTag = domainRuleSets.get(rule.rule_set);
    const explicitDomains = Object.fromEntries(Object.entries(rule).filter(([field]) => ["domain", "domain_suffix", "domain_keyword", "domain_regex"].includes(field)));
    if (!dnsTag && (!Object.keys(explicitDomains).length || !dnsByOutbound.has(rule.outbound))) return [];
    const matcher = dnsTag ? { rule_set: dnsTag } : explicitDomains;
    if (rule.outbound === "block") {
      return [{ ...matcher, action: "predefined", rcode: "NXDOMAIN" }];
    }
    const server = dnsByOutbound.get(rule.outbound);
    if (!server) throw new Error(`missing DNS mapping for ${rule.outbound}`);
    if (rule.outbound === "Google") {
      // Preserve the original domain even when TLS/QUIC cannot be sniffed. VLESS,
      // Hysteria2 and SOCKS resolve at the selected exit; direct resolves via dns-cn.
      return [
        { ...matcher, query_type: "A", action: "route", server: "dns-fakeip" },
        { ...matcher, query_type: "HTTPS", action: "predefined", rcode: "NOERROR" },
        { ...matcher, action: "route", server },
      ];
    }
    return [{ ...matcher, action: "route", server }];
  });
}

// System network settings and domestic-only apps bypass the TUN.
// Bypassing them avoids userspace TCP dial timeouts to unreachable internal IPs.
// Note: Google Play (needs proxy) and DingTalk (accesses company intranet) are intentionally kept in TUN.
const defaultExcludePackages = [
  "android",                    // Android system: retain the physical network view
  "com.android.settings",       // Wireless debugging should show the Wi-Fi address
  "com.tencent.mm",             // WeChat
  "com.tencent.mobileqq",      // QQ
  "com.eg.android.AlipayGphone", // Alipay
  "com.aliyun.tongyi",         // Qwen/千问
  "com.taobao.taobao",         // Taobao
  "com.autonavi.minimap",      // Amap/高德地图
  "ctrip.android.view",        // Trip.com/携程
  "com.dianping.v1",           // 大众点评
  "com.sankuai.meituan",       // 美团
  "com.MobileTicket",          // 铁路12306
  "com.jd.lib.un.jdmobilelite", // JD (lite)
  "com.jingdong.app.mall",     // JD
  "com.ss.android.ugc.aweme",  // 抖音
  "com.kuaishou.nebula",       // 快手
  "com.smile.gifmaker",        // 快手 (old pkg)
  "tv.danmaku.bili",           // 哔哩哔哩
  "com.xiaomi.market",         // Xiaomi AppStore
  "com.miui.gallery",          // MIUI Gallery
  "com.xingin.xhs",           // Xiaohongshu
  "com.zhihu.android",        // Zhihu
  "com.jd.app.reader",        // JD Reader
  "com.github.molchuan.cfluxdo", // CFluxDo
];

function buildConfig(nodes, environment, domainRuleSets) {
  const proxyTag = "🚀 节点选择";
  // Keep the historical tag so saved selector references remain valid; no probes run.
  const autoTag = "♻️ 自动选择";
  const googleTag = "Google";
  const aiTag = "🤖 AI";
  const heavyTrafficTag = "⬇️ 大流量";
  const japanTag = "🇯🇵 日本";
  const corpTag = "🏢 公司内网";

  const usedTags = new Set([
    "direct",
    "direct-local",
    "block",
    "tailscale",
    proxyTag,
    autoTag,
    googleTag,
    aiTag,
    heavyTrafficTag,
    japanTag,
    corpTag,
  ]);
  const parsedNodes = [];
  for (const node of nodes) {
    const parsed = parseNode(node, usedTags);
    if (parsed) parsedNodes.push({ node, ...parsed });
  }
  const tagsByName = new Map();
  for (const { node, outbound } of parsedNodes) {
    if (node.Name) tagsByName.set(node.Name, outbound.tag);
    if (node.EffectiveName) tagsByName.set(node.EffectiveName, outbound.tag);
  }
  for (const { node, outbound } of parsedNodes) {
    if (!node.DialerProxyName) continue;
    if (outbound.detour === "tailscale") {
      throw new Error(`${outbound.tag}: upstream proxy "${node.DialerProxyName}" conflicts with the required Tailscale detour`);
    }
    const detour = tagsByName.get(node.DialerProxyName);
    if (!detour || detour === outbound.tag) {
      throw new Error(`${outbound.tag}: invalid upstream proxy "${node.DialerProxyName}"`);
    }
    outbound.detour = detour;
  }
  const nodeTags = parsedNodes.map(({ outbound }) => outbound.tag);
  if (nodeTags.length === 0) throw new Error("SublinkPro returned no nodes");

  const japanTags = parsedNodes
    .filter(({ country, outbound }) => country === "JP" || /(日本|Japan|JP|东京|大阪)/i.test(outbound.tag))
    .map(({ outbound }) => outbound.tag);
  if (japanTags.length === 0) {
    throw new Error("no Japanese node found for the DMM route");
  }

  const autoTags = nodeTags.filter((tag) => !/(Home-Shanghai|corp172|上海|内网)/i.test(tag));
  if (autoTags.length === 0) {
    throw new Error("no public proxy node available for ♻️ 自动选择");
  }
  const autoOutbounds = autoTags;
  const manualDefault = autoTags.includes("DediRock-LA") ? "DediRock-LA" : autoTags[0];
  const corpOutbounds = nodeTags.includes("corp172-proxy")
    ? ["corp172-proxy", "direct"]
    : ["direct"];

  const tailnetRoutes = ["100.64.0.0/10", "fd7a:115c:a1e0::/48", ...csv(environment.SFA_TAILSCALE_ROUTES)];
  const tailnetDnsDomains = ["ts.net", ...csv(environment.SFA_TAILSCALE_DNS_DOMAINS)];
  const companyDomains = ["dongfangfuli.com", "dongfuhealth.com", "psf-dev.com", "ocjfuli.com"];
  // 229929605.xyz 默认走代理；以下主机依赖直连（节点服务器、认证、订阅与大流量）。
  // derp-sh 由上面的 direct-local 规则单独处理。其余子域（komodo、beszel 等
  // Cloudflare 橙云主机）落到 final 的代理出口，缓解直连抖动。
  const personalDirectDomains = [
    "cfcdn.229929605.xyz",
    "cjp.229929605.xyz",
    "crn.229929605.xyz",
    "rn.229929605.xyz",
    "ss.jph2.229929605.xyz",
    "claude.229929605.xyz",
    "sublink.229929605.xyz",
    "auth.229929605.xyz",
    "travel.229929605.xyz",
    "opencode.229929605.xyz",
    "nav.229929605.xyz",
  ];
  const commonChoices = [proxyTag, autoTag, "direct", ...nodeTags];

  // Proxy node server IPs: exclude from TUN at the system routing table level so
  // outbound connections to the proxy servers never re-enter the TUN.
  // Tailnet IPs must enter the TUN. Android rejects VPN routes covering loopback.
  const loopback = new net.BlockList();
  loopback.addSubnet("127.0.0.0", 8);
  loopback.addAddress("::1", "ipv6");
  const nodeServerIPs = [
    ...new Set(
      parsedNodes
        .map(({ outbound }) => outbound.server)
        .filter((s) => !isTailnetAddress(s))
        .filter((s) => {
          const family = net.isIP(s);
          return family !== 0 && !loopback.check(s, family === 4 ? "ipv4" : "ipv6");
        })
    ),
  ].map((ip) => (ip.includes(":") ? `${ip}/128` : `${ip}/32`));

  // Package exclusion: allow user override or append via SFA_EXCLUDE_PACKAGES (+pkg adds to default, otherwise replaces).
  const envPackages = environment.SFA_EXCLUDE_PACKAGES;
  const excludePackages = envPackages !== undefined
    ? (envPackages.startsWith("+")
        ? [...new Set([...defaultExcludePackages, ...csv(envPackages.slice(1))])]
        : csv(envPackages))
    : defaultExcludePackages;

  const routeRules = [
    { action: "sniff" },
    { protocol: "dns", action: "hijack-dns" },
    { domain_suffix: tailnetDnsDomains, action: "route", outbound: "tailscale" },
    { ip_cidr: tailnetRoutes, action: "route", outbound: "tailscale" },
    { domain: ["derp-sh", "derp-sh.229929605.xyz"], action: "route", outbound: "direct-local" },
    { clash_mode: "Global", action: "route", outbound: proxyTag },
    { clash_mode: "Direct", action: "route", outbound: "direct" },
    // 公司内网与业务域名（优先于 private 直连，默认走 corp172 远端代理直连）
    { domain_suffix: companyDomains, action: "route", outbound: corpTag },
    { ip_cidr: ["10.0.0.0/8"], action: "route", outbound: corpTag },
    { domain: personalDirectDomains, action: "route", outbound: "direct" },
    route("private", "direct"),
    // Google UnBan entries must skip ad blocking while following the Google exit.
    // Keep the shared list compatible with other clients; override only SFA here.
    { domain: ["dl.google.com"], domain_suffix: ["googletraveladservices.com"], action: "route", outbound: googleTag },
    route("unban", "direct"),
    route("tracking", "block"),
    route("ad-union", "block"),
    route("download", "direct"),
    route("windows-update", "direct"),
    route("traffic-heavy", heavyTrafficTag),
    route("google", googleTag),
    route("ai", aiTag),
    route("microsoft", proxyTag),
    route("github", proxyTag),
    route("telegram", proxyTag),
    route("bank", "direct"),
    route("travel-direct", "direct"),
    route("apple", "direct"),
    route("dmm", japanTag),
    route("direct", "direct"),
    route("proxy", proxyTag),
    route("geosite-cn", "direct"),
    route("geosite-geolocation-!cn", proxyTag),
    route("geoip-cn", "direct"),
  ];
  const dnsByOutbound = new Map([
    ["direct", "dns-cn"],
    [proxyTag, "dns-remote"],
    [googleTag, "dns-google"],
    [aiTag, "dns-ai"],
    [heavyTrafficTag, "dns-heavy"],
    [japanTag, "dns-japan"],
  ]);
  const proxyDnsServers = [...dnsByOutbound].filter(([tag]) => tag !== "direct").map(([detour, tag]) => ({
    type: "https", tag, server: "1.1.1.1", server_port: 443, detour,
    tls: { enabled: true, server_name: "cloudflare-dns.com" },
  }));
  const publicDnsRules = orderedDnsRules(routeRules, domainRuleSets, dnsByOutbound);

  return {
    log: { level: "warn", timestamp: true },
    dns: {
      servers: [
        { type: "local", tag: "dns-local" },
        {
          type: "https",
          tag: "dns-cn",
          server: "223.5.5.5",
          server_port: 443,
          tls: { enabled: true, server_name: "dns.alidns.com" },
        },
        ...proxyDnsServers,
        {
          type: "tailscale",
          tag: "dns-tailscale",
          endpoint: "tailscale",
          accept_default_resolvers: false,
          accept_search_domain: true,
        },
        {
          type: "fakeip",
          tag: "dns-fakeip",
          inet4_range: "198.18.0.0/15",
        },
      ],
      rules: [
        // derp-sh is behind the home NAT. Let the router's split DNS return its LAN address
        // instead of resolving the public address through dns-cn and causing NAT hairpinning.
        { domain: ["derp-sh", "derp-sh.229929605.xyz"], action: "route", server: "dns-local" },
        // Honor MagicDNS and every split-DNS suffix advertised by the Tailscale endpoint.
        // This must precede the public/local resolvers so private names never leak to them.
        { preferred_by: "dns-tailscale", action: "route", server: "dns-tailscale" },
        { domain_suffix: tailnetDnsDomains, action: "route", server: "dns-tailscale" },
        { domain_regex: ["^[^.]+$"], action: "route", server: "dns-tailscale" },
        // Keep public traffic on IPv4 even when Android has a nominal but unreliable
        // IPv6 address. Tailscale DNS rules above still return AAAA for Tailnet names.
        { query_type: "AAAA", action: "predefined", rcode: "NOERROR" },
        { domain_suffix: ["msftconnecttest.com", "msftncsi.com"], action: "route", server: "dns-local" },
        { clash_mode: "Global", action: "route", server: "dns-remote" },
        { clash_mode: "Direct", action: "route", server: "dns-cn" },
        // Internal company domains resolve via Fake-IP so Android avoids public NXDOMAIN/timeout;
        // sing-box maps the Fake-IP back to the original domain name and the SOCKS5 proxy resolves it remotely.
        { domain_suffix: companyDomains, query_type: "A", action: "route", server: "dns-fakeip" },
        { domain_suffix: companyDomains, action: "predefined", rcode: "NOERROR" },
        // Only the keep-direct hosts use the domestic resolver; the rest of the zone is
        // resolved by the selected proxy exit (publicDnsRules already maps direct-domains
        // to dns-cn and leaves everything else on the proxied classification).
        { domain: personalDirectDomains, action: "route", server: "dns-cn" },
        ...publicDnsRules,
      ],
      final: "dns-remote",
      strategy: "prefer_ipv4",
      reverse_mapping: true,
    },
    inbounds: [
      {
        type: "tun",
        tag: "tun-in",
        address: ["172.19.0.1/30", "fdfe:dcba:9876::1/126"],
        mtu: 9000,
        auto_route: true,
        strict_route: false,
        stack: "mixed",
        // Proxy node server IPs bypass TUN to prevent routing loops. Keep mDNS
        // multicast on the physical network for wireless ADB discovery as well.
        route_exclude_address: [...nodeServerIPs, "224.0.0.251/32", "ff02::fb/128"],
        // Domestic-only apps bypass the TUN entirely via Android VpnService.
        // Their traffic never enters sing-box's userspace stack, eliminating
        // dial timeout errors for unreachable internal IPs (e.g. Alibaba ACCS).
        exclude_package: excludePackages,
      },
    ],
    endpoints: [
      {
        type: "tailscale",
        tag: "tailscale",
        state_directory: "tailscale",
        hostname: environment.SFA_TAILSCALE_HOSTNAME || "sfa-android",
        accept_routes: true,
      },
    ],
    outbounds: [
      { type: "direct", tag: "direct", domain_resolver: { server: "dns-cn", strategy: "ipv4_only" } },
      { type: "direct", tag: "direct-local", domain_resolver: "dns-local" },
      { type: "block", tag: "block" },
      ...parsedNodes.map(({ outbound }) => outbound),
      selector(corpTag, corpOutbounds, corpOutbounds[0]),
      selector(proxyTag, [autoTag, "direct", ...nodeTags], autoTag),
      selector(autoTag, autoOutbounds, manualDefault),
      selector(googleTag, commonChoices, proxyTag),
      selector(aiTag, commonChoices, proxyTag),
      selector(heavyTrafficTag, [autoTag, proxyTag, "direct", ...nodeTags], autoTag),
      selector(japanTag, japanTags),
    ],
    http_clients: [
      {
        tag: "direct-http",
        // An omitted detour uses direct dialing; an empty direct outbound is rejected.
      },
    ],
    route: {
      rules: routeRules,
      rule_set: [...customRuleSets(domainRuleSets), ...communityRuleSets()],
      final: proxyTag,
      default_domain_resolver: "dns-local",
      auto_detect_interface: true,
      override_android_vpn: true,
    },
    experimental: {
      clash_api: {
        default_mode: "Rule",
      },
      cache_file: {
        enabled: true,
        path: "cache.db",
        store_fakeip: true,
        store_dns: true,
      },
    },
  };
}

async function publishToGist(filePath, existingGistId) {
  try {
    execFileSync("gh", ["--version"], { stdio: "pipe" });
  } catch {
    throw new Error("gh CLI is not installed. Install it with: brew install gh");
  }

  if (existingGistId) {
    const content = await readFile(filePath, "utf8");
    const payload = JSON.stringify({
      files: { "sfa-tailscale.json": { content } },
    });

    try {
      execFileSync("gh", ["api", `/gists/${existingGistId}`, "-X", "PATCH", "--input", "-"], {
        input: payload,
        stdio: ["pipe", "pipe", "inherit"],
      });
    } catch (error) {
      throw new Error(`Failed to update gist ${existingGistId}: ${error.message}`);
    }

    const owner = execFileSync(
      "gh",
      ["api", `/gists/${existingGistId}`, "--jq", ".owner.login"],
      { encoding: "utf8" }
    ).trim();

    const rawUrl = `https://gist.githubusercontent.com/${owner}/${existingGistId}/raw/sfa-tailscale.json`;
    console.log(`updated secret gist: ${existingGistId}`);
    return { gistId: existingGistId, rawUrl };
  } else {
    let output;
    try {
      output = execFileSync(
        "gh",
        ["gist", "create", filePath, "-d", "SFA Tailscale config"],
        { encoding: "utf8", stdio: ["pipe", "pipe", "inherit"] }
      ).trim();
    } catch (error) {
      throw new Error(`Failed to create gist: ${error.message}`);
    }

    const gistId = output.split("/").pop();
    const user = output.split("/").slice(-2, -1)[0];
    const rawUrl = `https://gist.githubusercontent.com/${user}/${gistId}/raw/sfa-tailscale.json`;

    console.log(`created secret gist: ${output}`);
    return { gistId, rawUrl };
  }
}

async function saveGistIdToEnv(envPath, gistId) {
  let content = "";
  try {
    content = await readFile(envPath, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  const line = `SFA_GIST_ID=${gistId}`;
  const lines = content.split(/\r?\n/);
  const existingIndex = lines.findIndex((l) => l.trim().startsWith("SFA_GIST_ID="));

  if (existingIndex >= 0) {
    lines[existingIndex] = line;
  } else {
    while (lines.length > 0 && lines[lines.length - 1].trim() === "") {
      lines.pop();
    }
    lines.push(line);
  }

  await writeFile(envPath, lines.join("\n") + "\n", { mode: 0o600 });
  await chmod(envPath, 0o600);
  console.log(`saved SFA_GIST_ID to .env`);
}

function tryShowQrCode(url) {
  try {
    const qr = execFileSync("qrencode", ["-t", "UTF8", url], { encoding: "utf8" });
    console.log("\n扫描二维码添加到 SFA Remote Profile：\n");
    console.log(qr);
  } catch {
    console.log("\n(安装 qrencode 可以显示二维码: brew install qrencode)");
  }
}

export { buildConfig, loadDomainRuleSets };

async function main() {
  const environment = await loadEnvironment();
  const baseUrl = environment.SUBLINK_BASE_URL;
  const apiKey = environment.SUBLINK_API_KEY;
  if (!baseUrl || !apiKey) {
    throw new Error("SUBLINK_BASE_URL and SUBLINK_API_KEY are required in .env or the environment");
  }

  const cliArgs = process.argv.slice(2);
  const shouldPublish = cliArgs.includes("--publish");

  const nodes = await fetchNodes(baseUrl, apiKey, environment.SFA_SUBSCRIPTION_NAME || "sublink");
  const config = buildConfig(nodes, environment, await loadDomainRuleSets());
  await mkdir(path.dirname(outputPath), { recursive: true });
  await writeFile(outputPath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  await chmod(outputPath, 0o600);

  console.log(`generated ${path.relative(root, outputPath)} with ${nodes.length} proxy nodes`);
  console.log("Tailscale authentication is intentionally left to SFA Tools > Endpoints.");

  if (shouldPublish) {
    const gistId = environment.SFA_GIST_ID;
    const result = await publishToGist(outputPath, gistId);

    if (!gistId) {
      await saveGistIdToEnv(path.join(root, ".env"), result.gistId);
    }

    console.log(`\nraw URL: ${result.rawUrl}`);
    tryShowQrCode(result.rawUrl);
  }

  process.exit(0);

}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
