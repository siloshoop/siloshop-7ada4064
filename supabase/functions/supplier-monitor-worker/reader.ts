// Reads ONE public supplier product page, the way the supplier allows it:
// - only for suppliers the owner marked as allowing it, only on the supplier's own https hosts;
// - the supplier's robots.txt is read first and obeyed;
// - one plain request that says who it is (no cookies, no login, no browser disguise);
// - a block, a challenge page, a login redirect or anything unclear is reported as an error
//   and is never worked around.
import { feedUrlAllowed } from "./feed.ts";
import { PageResult, READER_USER_AGENT, extractProduct, pageProblem, robotsAllows } from "./page.ts";

const MAX_CHARS = 4_000_000;
const TIMEOUT_MS = 15_000;
export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

const get = async (fetcher: Fetcher, url: string, accept: string): Promise<Response | string> => {
  try {
    return await fetcher(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { Accept: accept, "User-Agent": READER_USER_AGENT },
    });
  } catch (e) {
    return (e as Error)?.name === "TimeoutError" ? "timeout" : "connection_failed";
  }
};

/** null = this address may be read; otherwise the reason it may not. */
const robotsProblem = async (fetcher: Fetcher, url: URL, cache: Map<string, string | null>): Promise<string | null> => {
  let rules = cache.get(url.host);
  if (rules === undefined) {
    const res = await get(fetcher, `https://${url.host}/robots.txt`, "text/plain");
    if (typeof res === "string") return "robots_unreachable";
    if (res.status === 200) rules = (await res.text()).slice(0, 500_000);
    else {
      await res.body?.cancel().catch(() => {});
      if (res.status === 401 || res.status === 403 || res.status === 429) return "access_denied";
      if (res.status === 404 || res.status === 410) rules = null; // the site publishes no rules
      else return "robots_unreachable";
    }
    cache.set(url.host, rules);
  }
  return rules === null || robotsAllows(rules, url.pathname + url.search) ? null : "robots_disallowed";
};

export const readProductPage = async (
  rawUrl: string, allowedHosts: readonly string[], fetcher: Fetcher = fetch, robotsCache = new Map<string, string | null>(),
): Promise<PageResult> => {
  if (!feedUrlAllowed(rawUrl, allowedHosts)) return { ok: false, error: "url_not_allowed" };
  let url = new URL(rawUrl);
  for (let hop = 0; hop < 4; hop++) {
    const blocked = await robotsProblem(fetcher, url, robotsCache);
    if (blocked) return { ok: false, error: blocked };
    const res = await get(fetcher, url.href, "text/html,application/xhtml+xml");
    if (typeof res === "string") return { ok: false, error: res };
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      await res.body?.cancel().catch(() => {});
      let next: URL;
      try { next = new URL(location ?? "", url); } catch { return { ok: false, error: "redirect_not_followed" }; }
      if (!location || !feedUrlAllowed(next.href, allowedHosts)) return { ok: false, error: "redirect_not_followed" };
      if (/\/(login|giris|signin|uyelik|auth)\b/i.test(next.pathname)) return { ok: false, error: "access_denied" };
      // sent back to the front page: the address no longer leads to a product (not proof it is sold out)
      if (next.pathname === "/" && url.pathname !== "/") return { ok: false, error: "page_not_found_unverified" };
      url = next;
      continue;
    }
    const problem = pageProblem(res.status, res.headers.get("content-type"));
    if (problem) {
      await res.body?.cancel().catch(() => {});
      return { ok: false, error: problem };
    }
    const html = await res.text();
    if (html.length > MAX_CHARS) return { ok: false, error: "response_too_large" };
    const result = extractProduct(html, url.href);
    if (result.ok) result.info.final_url = url.href;
    return result;
  }
  return { ok: false, error: "redirect_not_followed" };
};
