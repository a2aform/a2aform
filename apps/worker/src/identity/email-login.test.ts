import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import type { WorkerEnv } from "@a2aform/contracts";
import { D1IdentityStore } from "../../../../packages/adapters/d1/src/d1-identity-store.ts";
import { SqliteD1Database, applyMigrations } from "../../../../packages/adapters/d1/src/sqlite-d1.ts";
import { CustomDomainService, SessionManager, parseSessionCookie } from "../../../../packages/adapters/identity/src/index.ts";
import { handleEmailLogin } from "./email-login.ts";

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const origin = "https://forms.example.org";
const back = "/oauth/authorize?state=abc&scope=form.read%20case.read&redirect_uri=https%3A%2F%2Fapp.example.org";
const email = "person+test@example.org";
const randomKey = () => randomBytes(32).toString("base64url");
function setup(t: TestContext) {
  const db = new SqliteD1Database();
  t.after(() => db.close());
  applyMigrations(db, join(root, "migrations/d1"));
  db.raw.exec(`
    INSERT INTO tenants(tenant_id, display_name, policy_json) VALUES
      ('a','A','{"notificationEmails":{"staff":"person+test@example.org"}}'), ('b','B','{}');
    INSERT INTO tenant_hosts(hostname,tenant_id,state,verified_at) VALUES
      ('forms.example.org','a','ACTIVE',1), ('another.example.org','b','ACTIVE',1);
    INSERT INTO principals(tenant_id,principal_id) VALUES ('a','staff');
    INSERT INTO tenant_roles(tenant_id,principal_id,role,granted_at,granted_by)
      VALUES ('a','staff','TENANT_ADMIN',1,'staff');
  `);
  const store = new D1IdentityStore(db);
  const deps = { domainService: new CustomDomainService({store}), sessionManager: new SessionManager({store}) };
  const messages: {to:string; subject:string; text:string}[] = [];
  const env: Parameters<typeof handleEmailLogin>[1] = {
    DB: db as unknown as WorkerEnv["DB"], APP_ENV: "production", EMAIL_LOGIN: "true",
    EMAIL_LOGIN_SECRET: randomKey(), EMAIL_FROM: "notify@example.org", EMAIL_PROVIDER: "cloudflare",
    EMAIL: { async send(message) { messages.push(message); return {messageId:crypto.randomUUID()}; } },
  };
  const handle = (path: string, init: RequestInit = {}, base = origin) =>
    handleEmailLogin(new Request(base + path, init), env, deps);
  const open = (lang = "en", base = origin, returnTo = back) =>
    handle("/auth/login?lang=" + lang + "&returnTo=" + encodeURIComponent(returnTo), {}, base);
  async function post(page: Response | null, values: Record<string,string>, options: {
    base?: string; headers?: Record<string,string>; extra?: string;
  } = {}) {
    assert.ok(page);
    const base = options.base ?? origin;
    const html = await page.clone().text();
    const action = html.match(/action="([^"]+)"/)?.[1];
    assert.ok(action);
    const params = new URLSearchParams();
    for (const [,key,value] of html.matchAll(/type="hidden" name="([^"]+)" value="([^"]*)"/g)) {
      params.set(key!, value!.replaceAll("&amp;","&"));
    }
    for (const [key,value] of Object.entries(values)) params.set(key,value);
    const cookie = page.headers.getSetCookie().map(s=>s.split(";")[0]).join("; ");
    return handle(action, {
      method: "POST", headers: { origin:base, cookie, "content-type":"application/x-www-form-urlencoded", ...options.headers },
      body:params.toString()+(options.extra??""),
    },base);
  }
  async function send(mailbox = email, base = origin) {
    const res = await post(await open("en", base), {email:mailbox}, {base});
    assert.equal(res?.status,200);
    const code = messages.at(-1)?.text.match(/^\d{8}$/m)?.[0];
    assert.ok(code);
    return {res,code};
  }
  const count = (table: string) => db.raw.prepare("SELECT count(*) n FROM " + table).get()!.n;
  const cooldown = () => db.raw.exec("UPDATE email_login_limits SET until_ms = 0");
  return {handle,open,post,send,env,deps,db,count,cooldown,messages};
}

describe("Opt-in public email sign-in", () => {
  it("requires explicit opt-in, active tenant, TLS, signing secret and a live provider", async t => {
    const {open,env,handle} = setup(t);
    assert.equal(await handle("/auth/callback"), null);
    env.EMAIL_LOGIN="false";
    assert.equal(await open(),null);
    env.EMAIL_LOGIN="true";
    assert.equal((await open("en","https://unverified.example.org"))?.status,403);
    assert.equal((await open("en","http://forms.example.org"))?.status,403);
    assert.equal((await handle("/auth/login?code=not-a-form"))?.status,400);
    assert.equal((await handle("/auth/email/send"))?.status,405);
    env.EMAIL_LOGIN_SECRET="short";
    assert.equal((await open())?.status,503);
    env.EMAIL_LOGIN_SECRET=randomKey();
    env.EMAIL_PROVIDER="disabled";
    assert.equal((await open())?.status,503);
  });

  it("serves private four-language forms and preserves OAuth return information", async t => {
    const {open} = setup(t);
    for (const lang of ["zh-CN","en","ja","es"]) {
      const res=await open(lang);
      assert.equal(res?.status,200);
      assert.equal(res.headers.get("cache-control"),"no-store");
      assert.equal(res.headers.get("content-language"),lang);
      assert.match(res.headers.get("set-cookie")!,/^__Host-.+; Path=\/; HttpOnly; Secure; SameSite=Strict/);
      assert.match(res.headers.get("content-security-policy")!,/frame-ancestors 'none'/);
      const html=await res.text();
      assert.ok(html.includes(`<html lang="${lang}">`));
      assert.match(html,/type="email" name="email"/);
      assert.ok(html.includes(back.replaceAll("&","&amp;")));
      assert.doesNotMatch(html,/invite|turnstile|name="role"/i);
    }
    for (const dest of ["https://other.example.org/","//other.example.org","/\\other.example.org","/.//other.example.org","/%2fother.example.org","/auth/login","/\n/other.example.org"]) {
      const html=await (await open("en",origin,dest))!.text();
      assert.match(html,/name="returnTo" value="\/"/);
    }
  });

  it("creates no identity until verified and never maps notification addresses to privileged people", async t => {
    const {db,send,post,count,messages,deps,cooldown}=setup(t);
    const {res,code}=await send("Person+test@EXAMPLE.org");
    assert.equal(messages[0]!.to,email);
    assert.ok(!messages[0]!.subject.includes(code));
    assert.equal(count("principals"),1);
    assert.equal(count("verified_emails"),0);
    const html=await res.clone().text();
    const challenge=JSON.stringify(db.raw.prepare("SELECT * FROM email_login_challenges").all());
    for (const secret of [email,code]) {
      assert.ok(!html.includes(secret));
      assert.ok(!challenge.includes(secret));
    }
    const auth=await post(res,{code});
    assert.equal(auth?.status,303);
    assert.equal(auth.headers.get("location"),back);
    const id=parseSessionCookie(auth.headers.getSetCookie()[0]);
    assert.ok(id);
    const session=await deps.sessionManager.validateSession("a",id);
    assert.equal(session?.kind,"USER");
    assert.notEqual(session?.principalId,"staff");
    assert.equal(db.raw.prepare("SELECT principal_id FROM verified_emails WHERE tenant_id='a' AND email=?").get(email)?.principal_id,session?.principalId);
    assert.equal(count("tenant_roles"),1);
    assert.equal(count("principals"),2);
    cooldown();
    const next=await send();
    assert.equal((await post(next.res,{code:next.code}))?.status,303);
    assert.equal(count("principals"),2);
    cooldown();
    const disabled=await send();
    db.raw.exec("UPDATE principals SET disabled_at=1 WHERE principal_id<>'staff'");
    assert.equal((await post(disabled.res,{code:disabled.code}))?.status,401);
    assert.equal(count("sessions"),2);
  });

  it("rejects cross-site posts, duplicate fields, malformed input and client-supplied roles", async t => {
    const {open,post,messages}=setup(t);
    const form=await open();
    const badHeaders: Record<string, string>[] = [
      {origin:"https://elsewhere.example.org"}, {"sec-fetch-site":"cross-site"}, {cookie:""}, {host:"elsewhere.example.org"},
    ];
    for (const headers of badHeaders) {
      assert.equal((await post(form,{email},{headers}))?.status,403);
    }
    assert.equal((await post(form,{email,csrf:randomKey()}))?.status,403);
    assert.equal((await post(form,{email,role:"TENANT_ADMIN"}))?.status,400);
    assert.equal((await post(form,{email},{extra:"&email=other%40example.org"}))?.status,400);
    assert.equal((await post(form,{email:"x".repeat(20000)}))?.status,400);
    for(const address of ["bad","a@b","a@b.c,b@c.d","a@b.c\nBcc:x@example.org","x@-example.org"]) {
      const rejected=await post(form,{email:address});
      assert.equal(rejected?.status,400);
      assert.ok(!(await rejected.text()).includes(address));
    }
    assert.equal(messages.length,0);
  });

  it("binds the verification to the browser, tenant, target and email and serializes retries", async t => {
    const {send,post,count}=setup(t);
    const {res,code}=await send();
    const other=await send("different@example.org");
    assert.equal((await post(res,{code},{headers:{cookie:other.res.headers.getSetCookie().join("; ")}}))?.status,403);
    assert.equal((await post(res,{code},{base:"https://another.example.org"}))?.status,401);
    assert.equal((await post(res,{code,returnTo:"/workspace"}))?.status,401);
    const results=await Promise.all(Array.from({length:4},()=>post(res,{code})));
    assert.deepEqual(results.map(r=>r?.status).sort(),[303,401,401,401]);
    assert.equal(count("sessions"),1);
    assert.equal(count("verified_emails"),1);
  });

  it("expires, invalidates superseded codes and allows at most five guesses per challenge", async t => {
    const {send,post,count,cooldown,db}=setup(t);
    const first=await send();
    const wrong=first.code==="00000000"?"00000001":"00000000";
    for(let i=0;i<5;i++){
      const failed=await post(first.res,{code:wrong});
      assert.equal(failed?.status,401);
      const html=await failed.text();
      assert.ok(!html.includes(first.code) && !html.includes(wrong) && !html.includes(email));
    }
    assert.equal((await post(first.res,{code:first.code}))?.status,401);
    cooldown();
    const second=await send();
    cooldown();
    const third=await send();
    assert.equal((await post(second.res,{code:second.code}))?.status,401);
    db.raw.exec("UPDATE email_login_challenges SET issued_at=1,expires_at=2");
    assert.equal((await post(third.res,{code:third.code}))?.status,401);
    assert.equal(count("email_login_challenges"),0);
    assert.equal(count("sessions"),0);
  });

  it("limits duplicate sends even across concurrent requests", async t => {
    const {open,post,messages}=setup(t);
    const form=await open();
    const attempts=await Promise.all([post(form,{email}),post(form,{email})]);
    assert.deepEqual(attempts.map(r=>r?.status).sort(),[200,429]);
    assert.ok(attempts.some(r=>r?.headers.has("retry-after")));
    assert.equal(messages.length,1);
  });

  it("does not activate failed deliveries or leak vendor details", async t => {
    const {env,open,post,count}=setup(t);
    env.EMAIL={async send(m){throw new Error(m.to+" "+m.text);}};
    const res=await post(await open(),{email});
    assert.equal(res?.status,503);
    assert.ok(!(await res.text()).includes(email));
    assert.equal(count("email_login_challenges"),0);
    assert.equal(count("verified_emails"),0);
  });

  it("requires both Turnstile keys and validates the intended origin and action before sending", async t => {
    const {env,open,post,messages}=setup(t);
    env.TURNSTILE_SITE_KEY="example";
    assert.equal((await open())?.status,503);
    env.TURNSTILE_SECRET_KEY=randomKey();
    const form=await open();
    assert.match(await form!.clone().text(),/cf-turnstile/);
    assert.equal((await post(form,{email}))?.status,403);
    let hostname="different.example.org";
    let action="login";
    t.mock.method(globalThis,"fetch",async()=> Response.json({success:true,action,hostname}));
    const send=()=>post(form,{email,"cf-turnstile-response":"test"});
    assert.equal((await send())?.status,403);
    hostname="forms.example.org"; action="other";
    assert.equal((await send())?.status,403);
    assert.equal(messages.length,0);
    action="login";
    assert.equal((await send())?.status,200);
  });
});
