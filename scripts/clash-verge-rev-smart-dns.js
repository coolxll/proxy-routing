// Clash Verge Rev 订阅扩展脚本 - 智能自适应全网络版 (含 corp172 内网穿透代理)
function main(config) {
  const publicDns = [
    "https://dns.alidns.com/dns-query",
    "https://doh.pub/dns-query"
  ];

  // 自有域名默认走代理，直连例外使用精确主机名和加密 DNS，
  // 避免系统/明文 DNS 污染。
  const directPublicDomains = [
    "derp-sh.229929605.xyz",
    "cfcdn.229929605.xyz",
    "cjp.229929605.xyz",
    "crn.229929605.xyz",
    "rn.229929605.xyz",
    "jph2.229929605.xyz",
    "ss.jph2.229929605.xyz",
    "claude.229929605.xyz",
    "sublink.229929605.xyz",
    "auth.229929605.xyz",
    "travel.229929605.xyz",
    "nav.229929605.xyz",
    "ali-hk.bytecloudapp.com",
    "kddi.bytecloudapp.com",
    "kddi-cf.bytecloudapp.com",
    "kddi-ws.bytecloudapp.com",
    "migu1.bytecloudapp.com",
    "migu2.bytecloudapp.com",
    "dl.coolxll.com"
  ];
  const legacyZonePatterns = ["229929605.xyz", "bytecloudapp.com"]
    .flatMap(zone => [zone, `+.${zone}`, `*.${zone}`]);
  const retiredDnsEntries = [...legacyZonePatterns, "opencode.229929605.xyz"];

  // 公司域名通过 corp172 远端代理直连，兼顾办公网与家庭网无感接入
  const companyDomains = [
    "dongfangfuli.com",
    "dongfuhealth.com",
    "psf-dev.com",
    "ocjfuli.com"
  ];

  /*
   * 1. 注入 corp172 SOCKS5 代理节点与策略组
   */
  const corpProxyNode = {
    name: "corp172-proxy",
    type: "socks5",
    server: "100.93.132.98",
    port: 1080
  };

  const corpGroupName = "🏢 公司内网";
  const corpGroup = {
    name: corpGroupName,
    type: "select",
    proxies: ["corp172-proxy", "DIRECT"]
  };

  config.proxies = config.proxies || [];
  if (!config.proxies.some(p => p.name === corpProxyNode.name)) {
    config.proxies.push(corpProxyNode);
  }

  config["proxy-groups"] = config["proxy-groups"] || [];
  if (!config["proxy-groups"].some(g => g.name === corpGroupName)) {
    config["proxy-groups"].unshift(corpGroup);
  }

  /*
   * 2. DNS 基础配置
   */
  if (!config.dns) {
    config.dns = {};
  }

  config.dns.enable = true;
  config.dns["respect-rules"] = false;
  config.dns["direct-nameserver"] = ["system"];
  config.dns["direct-nameserver-follow-policy"] = true;

  /*
   * 3. DNS 策略
   * 公司域名交由代理远端解析，不再本地强行查询 vpnDns，避免在家庭网/未连 VPN 时超时
   */
  const oldPolicy = config.dns["nameserver-policy"] || {};

  const conflictKeys = [
    "geosite:cn,private",
    "geosite:private,cn",
    "geosite:private",
    "geosite:cn"
  ];

  conflictKeys.forEach(key => {
    delete oldPolicy[key];
  });

  // 清掉旧订阅中的整域 DNS 例外与已停用直连主机，保留精确主机策略。
  for (const key of retiredDnsEntries) {
    delete oldPolicy[key];
  }

  const directPublicPolicy = Object.fromEntries(directPublicDomains.map(domain => [domain, publicDns]));

  config.dns["nameserver-policy"] = {
    ...oldPolicy,
    ...directPublicPolicy,
    "+.ts.net": ["100.100.100.100"],
    "geosite:private": ["system"],
    "geosite:cn": publicDns
  };

  /*
   * 4. Fake-IP 过滤
   * 公司域名不加入 Fake-IP filter，使 Fake-IP 正常生效，请求封装至 SOCKS5 由远端解析
   */
  const filterList = [
    ...directPublicDomains,
    "geosite:private",
    "localhost",
    "+.local",
    "+.tailscale.com",
    "+.tailscale.io",
    "+.ts.net"
  ];

  // 整域排除会覆盖上面的精确主机，代理主机必须去掉整域与已停用主机的 Fake-IP 过滤。
  const retireWholeZone = item => retiredDnsEntries.includes(item);

  config.dns["fake-ip-filter"] = [
    ...new Set([
      ...(config.dns["fake-ip-filter"] || []).filter(item => !retireWholeZone(item)),
      ...filterList
    ])
  ];

  /*
   * 5. 路由规则
   * 优先拦截隐私泄露与无用埋点（必须置于公司内网后缀前，防止未脱敏凭据外泄）
   * 公司域名和 10.0.0.0/8 优先进入「🏢 公司内网」策略组 (默认走 corp172 宿主机直连)
   */
  const privacyRejectRules = [
    "DOMAIN,trace.dongfangfuli.com,REJECT",
    "DOMAIN,dffe-log.cn-shanghai.log.aliyuncs.com,REJECT",
    "DOMAIN,gio.dongfangfuli.com,REJECT",
    "DOMAIN,h5speed.m.jd.com,REJECT"
  ];

  const companyRules = companyDomains.map(
    domain => `DOMAIN-SUFFIX,${domain},${corpGroupName}`
  );

  const tailscaleProcessRules = [
    "PROCESS-NAME,tailscaled.exe,DIRECT",
    "PROCESS-NAME,tailscale-ipn.exe,DIRECT",
    "PROCESS-NAME,tailscaled,DIRECT",
    "PROCESS-NAME,tailscale,DIRECT",
    "PROCESS-NAME,Tailscale,DIRECT",
    "PROCESS-NAME,io.tailscale.ipn.macsys.network-extension,DIRECT",
    "PROCESS-NAME,IPNExtension,DIRECT"
  ];

  const myRules = [
    ...privacyRejectRules,
    ...tailscaleProcessRules,
    `IP-CIDR,10.0.0.0/8,${corpGroupName},no-resolve`,
    ...companyRules
  ];

  const existingRules = config.rules || [];

  config.rules = [
    ...myRules,
    ...existingRules.filter(rule => !myRules.includes(rule))
  ];

  /*
   * 6. TUN 排除列表
   * 让 10.0.0.0/8 进入 TUN 虚拟网卡，由 Mihomo 规则转送给「🏢 公司内网」，
   * 同时确保 Tailnet CGNAT/IPv6 网段始终排除在 TUN 之外。
   */
  if (config.tun) {
    const existingExclusions = Array.isArray(config.tun["route-exclude-address"])
      ? config.tun["route-exclude-address"].filter(item => item !== "10.0.0.0/8")
      : [];
    config.tun["route-exclude-address"] = [...new Set([
      ...existingExclusions,
      "100.64.0.0/10",
      "fd7a:115c:a1e0::/48"
    ])];
  }

  return config;
}
