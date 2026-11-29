// What a session locked down to the limited level may reach beyond GitHub, the console and the models: the package
// registries below, and the domains its person listed for it when they chose the level. Each is reached through the
// console's egress proxy over HTTPS (port 443) alone, as a tunnel the proxy does not read: any host listed here is a way
// out for whatever the session holds, so the level is not airtight (docs/reference.md, "Network lockdown").

import { GITHUB_HOSTS } from './githubEgress.mjs';

// The registries sessions install from. A host serving packages also serves anything else an author puts there.
export const REGISTRY_HOSTS = Object.freeze([
  'registry.npmjs.org', 'registry.yarnpkg.com',
  'pypi.org', 'files.pythonhosted.org',
  'crates.io', 'static.crates.io', 'index.crates.io',
  'rubygems.org', 'index.rubygems.org',
  'proxy.golang.org', 'sum.golang.org',
  'repo.maven.apache.org', 'repo1.maven.org', 'plugins.gradle.org', 'services.gradle.org',
  'packagist.org', 'repo.packagist.org',
  'api.nuget.org',
]);

const HOST_RE = /^(?:\*\.)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
export const MAX_DOMAINS = 100;

/**
 * A session's list as it is kept: lowercase host names, or `*.example.com` for a domain and every name under it. Never an
 * address, a port, a path or a bare `*`.
 * @param {unknown} input  an array, or text with one per line or comma
 * @returns {string[]}
 * @throws {Error}  with `shown` and `status` 400, naming the entry
 */
export function checkDomains(input) {
  const items = Array.isArray(input) ? input : String(input ?? '').split(/[\s,]+/);
  const out = [];
  for (const raw of items) {
    const item = String(raw ?? '').trim().toLowerCase();
    if (!item) continue;
    if (!HOST_RE.test(item)) throw Object.assign(new Error(`${String(raw).slice(0, 60)} is not a host name or *.domain (no address, port, path or bare *)`), { shown: true, status: 400 });
    if (item.startsWith('*.') && item.split('.').length < 3) throw Object.assign(new Error(`${item} would be a whole top-level domain`), { shown: true, status: 400 });
    // GitHub's own hosts are read and held to the push and owner rules by the proxy, never tunnelled: a listed domain that
    // covers one would only look like a way round them.
    const github = [...GITHUB_HOSTS].find((h) => hostMatches(h, item));
    if (github) throw Object.assign(new Error(`${item} covers ${github}: GitHub is reached through the console's own rules, and cannot be listed`), { shown: true, status: 400 });
    if (!out.includes(item)) out.push(item);
  }
  if (out.length > MAX_DOMAINS) throw Object.assign(new Error(`at most ${MAX_DOMAINS} domains`), { shown: true, status: 400 });
  return out;
}

/** @returns {boolean}  whether `host` is `pattern` (a name, or `*.domain` for any name under it, not the domain itself) */
export function hostMatches(host, pattern) {
  const h = String(host).toLowerCase().replace(/\.$/, '');
  if (pattern.startsWith('*.')) return h.endsWith(pattern.slice(1)) && h.length > pattern.length - 1;
  return h === pattern;
}

/**
 * @param {{host: string, port: number, domains: string[]}} args
 * @returns {boolean}  whether the limited level lets a session reach it: a registry or a listed domain, on 443
 */
export function limitedAllows({ host, port, domains = [] }) {
  if (port !== 443) return false;
  return REGISTRY_HOSTS.includes(String(host).toLowerCase()) || domains.some((d) => hostMatches(host, d));
}
