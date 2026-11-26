#!/usr/bin/env node

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { buildConfig, loadDomainRuleSets } from "./build-sfa-config.mjs";

const domainSets = await loadDomainRuleSets();
const nodes = [
  { Name: "日本01", LinkCountry: "JP", Link: "vless://00000000-0000-0000-0000-000000000001@192.0.2.1:443?security=tls&sni=example.com" },
  { Name: "corp172-proxy", Link: "socks5://100.93.132.98:1080" },
  { Name: "Relay remark", EffectiveName: "Relay display", Link: "socks5://relay.example:1080" },
  { Name: "Chained node", DialerProxyName: "Relay remark", Link: "socks5://exit.example:1080" },
  { Name: "Local IPv4 SOCKS", Link: "socks5://127.0.0.1:1080" },
  { Name: "Local IPv6 SOCKS", Link: "socks5://[::1]:1080" },
  { Name: "日本01-AnyTLS", LinkCountry: "JP", Link: "anytls://secret@example.com:27443?sni=example.com&fp=chrome&skip-cert-verify=false" },
];
const config = buildConfig(nodes, {}, domainSets);
const sources = new Map();
for (const set of config.route.rule_set.filter((set) => set.format === "source")) {
  const filename = fileURLToPath(new URL(`../rules/sing-box/${set.tag}.json`, import.meta.url));
  sources.set(set.tag, JSON.parse(await readFile(filename, "utf8")).rules);
}
function matches(rule, domain, queryType, mode = "Rule") {
  if (rule.query_type && rule.query_type !== queryType) return false;
  if (rule.clash_mode) return rule.clash_mode === mode;
  if (rule.rule_set) return (sources.get(rule.rule_set) ?? []).some((entry) => matches(entry, domain, queryType, mode));
  return (rule.domain ?? []).includes(domain)
    || (rule.domain_suffix ?? []).some((suffix) => domain === suffix || domain.endsWith(`.${suffix}`))
    || (rule.domain_keyword ?? []).some((keyword) => domain.includes(keyword))
    || (rule.domain_regex ?? []).some((pattern) => new RegExp(pattern).test(domain));
}
function checkDomain(domain, outbound, server, mode = "Rule") {
  // No matching route or DNS rule means the flow falls through to route.final / dns.final.
  const route = config.route.rules.find((rule) => rule.action === "route" && matches(rule, domain, undefined, mode));
  const dns = config.dns.rules.find((rule) => matches(rule, domain, "A", mode));
  assert.equal(route?.outbound ?? config.route.final, outbound, `${domain} (${mode}): outbound`);
  assert.equal(dns?.server ?? config.dns.final, server, `${domain} (${mode}): DNS`);
}
// These used to be split between direct DNS and a different outbound.
checkDomain("officeapps.live.com", "🚀 节点选择", "dns-remote");
checkDomain("swcdn.apple.com", "⬇️ 大流量", "dns-heavy");
checkDomain("www.googletraveladservices.com", "Google", "dns-fakeip");
checkDomain("login.live.com", "direct", "dns-cn");
// 229929605.xyz defaults to the proxy exit; only keep-direct hosts bypass it.
checkDomain("komodo.229929605.xyz", "🚀 节点选择", "dns-remote");
checkDomain("derp-sh.229929605.xyz", "direct-local", "dns-local");
for (const domain of ["cfcdn.229929605.xyz", "cjp.229929605.xyz", "crn.229929605.xyz", "rn.229929605.xyz", "ss.jph2.229929605.xyz",
  "claude.229929605.xyz", "sublink.229929605.xyz", "auth.229929605.xyz",
  "travel.229929605.xyz", "opencode.229929605.xyz", "nav.229929605.xyz"]) {
  checkDomain(domain, "direct", "dns-cn");
}
checkDomain("box.tm.229929605.xyz", "🚀 节点选择", "dns-remote");
checkDomain("host.tail945737.ts.net", "tailscale", "dns-tailscale");
checkDomain("intranet.psf-dev.com", "🏢 公司内网", "dns-fakeip");
checkDomain("intranet.dongfuhealth.com", "🏢 公司内网", "dns-fakeip");
for (const domain of ["play.google.com", "android.apis.google.com", "android.clients.google.com", "dl.google.com", "dl-ssl.google.com", "redirector.gvt1.com", "www.gvt3.com", "connectivitycheck.android.com"]) {
  checkDomain(domain, "Google", "dns-fakeip");
}
// Verify the complete order, including community sets that the domain examples skip.
const expected = config.route.rules.filter((rule) => domainSets.has(rule.rule_set)).map((rule) => domainSets.get(rule.rule_set));
const actual = config.dns.rules.filter((rule) => rule.rule_set).map((rule) => rule.rule_set).filter((tag, index, tags) => tag !== tags[index - 1]);
assert.deepEqual(actual, expected, "DNS classification must preserve route order");
for (const rule of config.dns.rules.filter((rule) => rule.rule_set)) {
  for (const entry of sources.get(rule.rule_set) ?? []) {
    assert.equal(entry.ip_cidr, undefined, `${rule.rule_set}: DNS set contains IP filters`);
  }
}
for (const [tag, original] of [["apple-domains", "apple"], ["direct-domains", "direct"]]) {
  const expected = sources.get(original).map((rule) => Object.fromEntries(Object.entries(rule).filter(([field]) => field.startsWith("domain"))));
  assert.deepEqual(sources.get(tag), expected, `${tag}: stale generated domains`);
}
assert.equal(config.dns.reverse_mapping, true);
assert.deepEqual(config.outbounds.find((outbound) => outbound.tag === "direct").domain_resolver, { server: "dns-cn", strategy: "ipv4_only" });
assert.equal(config.dns.servers.find((server) => server.tag === "dns-google").detour, "Google");
assert.equal(config.route.rules[0].action, "sniff");
assert.equal(config.route.rules[1].action, "hijack-dns", "DNS must not be bypassed by a destination IP rule");
assert.deepEqual(config.inbounds[0].route_exclude_address, [
  "192.0.2.1/32", "224.0.0.251/32", "ff02::fb/128",
], "Android VPN route exclusions must omit loopback and Tailnet addresses");
for (const pkg of ["com.android.vending", "com.google.android.gms", "com.google.android.gsf", "com.android.providers.downloads"]) {
  assert(!config.inbounds[0].exclude_package.includes(pkg), `${pkg}: must remain inside VPN`);
}
assert(!config.inbounds[0].exclude_package.includes("com.alibaba.android.rimet"), "DingTalk must retain company intranet routing");
for (const pkg of ["android", "com.android.settings"]) {
  assert(config.inbounds[0].exclude_package.includes(pkg), `${pkg}: system network settings should bypass TUN`);
}
assert(!config.outbounds.some((outbound) => outbound.type === "urltest"), "Android must not schedule background node probes");
const hasIpv6Reject = config.route.rules.some((rule) => {
  if (rule.action !== "reject") return false;
  if (rule.ip_version === 6) return true;
  if (rule.type === "logical" && rule.rules?.some((sub) => sub.ip_version === 6)) return true;
  return false;
});
assert(!hasIpv6Reject, "post-sniff route rules must not reject IPv6 traffic");
assert.equal(config.route.rules.find((rule) => rule.rule_set === "geoip-cn" && rule.action === "route")?.outbound, "direct", "geoip-cn should route to direct");
for (const pkg of ["com.xingin.xhs", "com.zhihu.android", "com.jd.app.reader", "com.aliyun.tongyi", "com.github.molchuan.cfluxdo"]) {
  assert(config.inbounds[0].exclude_package.includes(pkg), `${pkg}: domestic traffic should bypass TUN`);
}
assert.equal(config.outbounds.find((outbound) => outbound.tag === "corp172-proxy").detour, "tailscale");
assert.equal(config.outbounds.find((outbound) => outbound.tag === "Chained node").detour, "Relay display");
assert.deepEqual(config.outbounds.find((outbound) => outbound.tag === "日本01-AnyTLS"), {
  type: "anytls",
  tag: "日本01-AnyTLS",
  server: "example.com",
  server_port: 27443,
  password: "secret",
  tls: {
    enabled: true,
    server_name: "example.com",
    insecure: false,
    utls: { enabled: true, fingerprint: "chrome" },
  },
});
for (const server of ["100.64.0.1", "node.example.ts.net"]) {
  const conflict = { Name: "Tailnet node", DialerProxyName: "Relay remark", Link: `socks5://${server}:1080` };
  assert.throws(
    () => buildConfig([...nodes, conflict], {}, domainSets),
    /Tailnet node: upstream proxy "Relay remark" conflicts with the required Tailscale detour/,
  );
}
const adBlockRules = config.route.rules.filter((rule) => rule.outbound === "block" && rule.rule_set);
assert.deepEqual(adBlockRules.map((rule) => rule.rule_set), ["tracking", "ad-union"], "ad blocking rule sets");
assert(!config.route.rule_set.some((set) => set.tag === "geosite-category-ads-all"), "compiled ad union replaces the remote geosite set");
assert.equal(config.route.rules.find((rule) => rule.action === "route" && matches(rule, "doubleclick.net", "A"))?.outbound, "block");
assert.equal(config.experimental.clash_api.default_mode, "Rule");
for (const domain of ["login.live.com", "cfcdn.229929605.xyz", "play.google.com", "intranet.psf-dev.com"]) {
  checkDomain(domain, "🚀 节点选择", "dns-remote", "Global");
}
checkDomain("host.tail945737.ts.net", "tailscale", "dns-tailscale", "Global");
checkDomain("derp-sh.229929605.xyz", "direct-local", "dns-local", "Global");
for (const domain of ["play.google.com", "komodo.229929605.xyz"]) {
  checkDomain(domain, "direct", "dns-cn", "Direct");
}
checkDomain("host.tail945737.ts.net", "tailscale", "dns-tailscale", "Direct");
console.log("SFA DNS order, direct resolution, Google Play, clash_mode and Tailnet regression checks passed");
