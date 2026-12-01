// A small HTTP client that keeps cookies, as a browser would. It follows redirects only within the store.
import { STORE_URL } from "./config.ts";
import { totp } from "./totp.ts";
import type { Credentials } from "./provision.ts";

export interface Page { status: number; url: string; text: string }

/** The HTML entities that the store uses in attributes and titles. */
export const decode = (s: string) => s.replaceAll("&amp;", "&").replaceAll("&#x2F;", "/").replaceAll("&quot;", '"').replaceAll("&#039;", "'");

export class StoreClient {
  /** Keyed by name and path. Every request goes to one host, so the domain is only checked, not stored. */
  #cookies = new Map<string, { name: string; value: string; path: string; until: number }>();

  /** Sets a cookie as the store's own scripts would. */
  setCookie(name: string, value: string, path = "/", until = Infinity): void {
    this.#cookies.set(`${name};${path}`, { name, value, path, until });
  }

  #cookiesFor(path: string): string {
    return [...this.#cookies.values()]
      .filter((c) => c.until > Date.now())
      .filter((c) => path === c.path || path.startsWith(c.path.endsWith("/") ? c.path : `${c.path}/`))
      .sort((a, b) => b.path.length - a.path.length)
      .map((c) => `${c.name}=${c.value}`).join("; ");
  }

  /** Browsers also accept Secure cookies from http://localhost, so Secure is not checked. */
  #store(header: string, url: URL): void {
    const [pair = "", ...rest] = header.split(";");
    const eq = pair.indexOf("=");
    const name = pair.slice(0, eq).trim(), value = pair.slice(eq + 1).trim();
    const attributes = new Map(rest.map((a) => {
      const [k = "", ...v] = a.trim().split("=");
      return [k.toLowerCase(), v.join("=")] as const;
    }));
    const domain = attributes.get("domain")?.replace(/^\./, "");
    if (domain && domain !== url.hostname) return; // a browser would refuse it
    const wanted = attributes.get("path");
    const path = wanted?.startsWith("/") ? wanted : url.pathname.slice(0, url.pathname.lastIndexOf("/")) || "/";
    const maxAge = attributes.get("max-age"), expires = attributes.get("expires");
    const until = maxAge !== undefined ? Date.now() + Number(maxAge) * 1000
      : expires !== undefined ? Date.parse(expires) : Infinity;
    if (until <= Date.now()) this.#cookies.delete(`${name};${path}`);
    else this.setCookie(name, value, path, until);
  }

  async request(path: string, init: { method?: string; form?: Record<string, string>; json?: unknown; ajax?: boolean } = {}): Promise<Page> {
    let url = new URL(path, STORE_URL);
    let method = init.method ?? (init.form || init.json !== undefined ? "POST" : "GET");
    let body: string | undefined = init.form ? new URLSearchParams(init.form).toString()
      : init.json !== undefined ? JSON.stringify(init.json) : undefined;
    for (let hop = 0; hop < 10; hop++) {
      if (url.origin !== new URL(STORE_URL).origin) throw new Error(`redirected away from the store: ${url.origin}`);
      const headers: Record<string, string> = { cookie: this.#cookiesFor(url.pathname) };
      if (body !== undefined) headers["content-type"] = init.form ? "application/x-www-form-urlencoded" : "application/json";
      if (init.ajax) headers["x-requested-with"] = "XMLHttpRequest";
      const r = await fetch(url, {
        method, headers, redirect: "manual", signal: AbortSignal.timeout(290_000), ...(body === undefined ? {} : { body }),
      });
      for (const c of r.headers.getSetCookie()) this.#store(c, url);
      const to = r.headers.get("location");
      const text = await r.text();
      if (r.status < 300 || r.status > 399 || !to) return { status: r.status, url: url.href, text };
      url = new URL(to, url);
      if (r.status !== 307 && r.status !== 308) { method = "GET"; body = undefined; }
    }
    throw new Error(`too many redirects: ${path}`);
  }
}

export const formKey = (html: string) => /name="form_key"[^>]*value="([^"]+)"/.exec(html)?.[1];
export const title = (html: string) => decode(/<title>([^<]*)/.exec(html)?.[1] ?? "").replace(/\s+/g, " ").trim();

export type AdminResult =
  | { at: "password"; message: string }
  | { at: "code"; message: string }
  | { at: "dashboard"; title: string };

/**
 * Logs in as a browser would, and says how far it got. `makeCode` can replace the right one-time code. It is
 * called just before the code is sent: the store takes a code for at most 59 s from the start of its 30 s
 * period, and the pages before this can take longer than that.
 */
export async function adminLogin(client: StoreClient, c: Credentials, makeCode = () => totp(c.totpSecret)): Promise<AdminResult> {
  const login = await client.request("admin/");
  const key = formKey(login.text);
  if (login.status !== 200 || !key) throw new Error(`no login form: ${login.status} ${title(login.text)}`);
  const second = await client.request(login.url, {
    form: { form_key: key, "login[username]": c.adminUser, "login[password]": c.adminPassword },
  });
  const refused = /The account sign-in was incorrect[^<]*/.exec(second.text)?.[0];
  if (refused) return { at: "password", message: decode(refused).trim() };
  // The page gets this address, with its secret key, from PHP as JSON.
  const post = /"postUrl":"([^"]*tfa\\?\/google\\?\/authpost[^"]*)"/.exec(second.text)?.[1];
  const pageKey = /FORM_KEY\s*=\s*'([^']+)'/.exec(second.text)?.[1] ?? formKey(second.text);
  if (!post || !pageKey) throw new Error(`no two-factor page after the password: ${second.status} ${title(second.text)}`);
  // With the password only, the store's own link to the start page has to lead back to the second factor.
  const early = await client.request("admin/");
  if (!new URL(early.url).pathname.includes("/tfa/")) throw new Error(`the password alone opened ${new URL(early.url).pathname.split("/key/")[0]}`);
  const answer = await client.request(post.replaceAll("\\/", "/"), { form: { form_key: pageKey, tfa_code: makeCode() }, ajax: true });
  const result = JSON.parse(answer.text) as { success?: boolean; message?: string };
  const page = await client.request("admin/");
  if (result.success !== true) {
    if (result.message !== "Invalid code") throw new Error(`unexpected answer to the code: ${answer.text.slice(0, 200)}`);
    if (!new URL(page.url).pathname.includes("/tfa/")) throw new Error("a wrong code opened the admin");
    return { at: "code", message: result.message };
  }
  if (page.status !== 200 || !title(page.text).startsWith("Dashboard")) throw new Error(`no dashboard: ${page.status} ${title(page.text)}`);
  return { at: "dashboard", title: title(page.text) };
}
