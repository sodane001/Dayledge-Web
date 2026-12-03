// node テスト\auth-test.mjs : checks the Worker login endpoints with a fake Google.
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(here, '..', 'サーバー', 'dayledge-web-auth.js'), 'utf8');
const dayledgeWebAuth = new Function(source + '\nreturn dayledgeWebAuth;')();

const key = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64');
const env = { DAYLEDGE_WEB_CLIENT_ID: 'id.apps', DAYLEDGE_WEB_CLIENT_SECRET: 'secret', DAYLEDGE_WEB_COOKIE_KEY: key };
const site = 'https://homesite.example';
let google = null, calls = [];
globalThis.fetch = async (url, init) => {
  calls.push({ url: String(url), body: init && init.body ? String(init.body) : '' });
  return new Response(JSON.stringify(google.reply), { status: google.status });
};
const cookieOf = (response, name) => response.headers.getSetCookie().find(c => c.startsWith(name + '='));
const value = cookie => cookie.split(';')[0];
let passed = 0;
async function test(name, fn) { await fn(); passed++; console.log('ok  ' + name); }

let flowCookie, loginCookie, state;
await test('login sends the browser to Google with PKCE and offline access', async () => {
  const r = await dayledgeWebAuth(new Request(site + '/api/dayledge-web/login?hint=a@b.c'), env);
  assert.strictEqual(r.status, 302);
  const to = new URL(r.headers.get('Location'));
  assert.strictEqual(to.origin, 'https://accounts.google.com');
  assert.strictEqual(to.searchParams.get('redirect_uri'), site + '/api/dayledge-web/callback');
  assert.strictEqual(to.searchParams.get('access_type'), 'offline');
  assert.strictEqual(to.searchParams.get('code_challenge_method'), 'S256');
  assert.strictEqual(to.searchParams.get('login_hint'), 'a@b.c');
  state = to.searchParams.get('state');
  flowCookie = cookieOf(r, '__Host-dayledge-web-flow');
  assert.match(flowCookie, /HttpOnly; Secure; SameSite=Lax/);
});

await test('callback with a wrong state is refused', async () => {
  const r = await dayledgeWebAuth(new Request(site + '/api/dayledge-web/callback?code=c&state=x', { headers: { Cookie: value(flowCookie) } }), env);
  assert.strictEqual(r.headers.get('Location'), site + '/dayledge-web/?login=expired');
});

await test('callback keeps the refresh token in an encrypted cookie', async () => {
  google = { status: 200, reply: { access_token: 'a1', refresh_token: 'REFRESH-1', scope: 'https://www.googleapis.com/auth/drive.appdata', expires_in: 3599 } };
  calls = [];
  const r = await dayledgeWebAuth(new Request(site + '/api/dayledge-web/callback?code=c&state=' + state, { headers: { Cookie: value(flowCookie) } }), env);
  assert.strictEqual(r.headers.get('Location'), site + '/dayledge-web/');
  assert.match(calls[0].body, /code_verifier=/);
  loginCookie = cookieOf(r, '__Host-dayledge-web');
  assert.match(loginCookie, /Max-Age=15552000/);
  assert.ok(!loginCookie.includes('REFRESH-1'));
});

await test('callback without the Drive scope is refused', async () => {
  google = { status: 200, reply: { access_token: 'a1', refresh_token: 'R', scope: 'openid' } };
  const r = await dayledgeWebAuth(new Request(site + '/api/dayledge-web/callback?code=c&state=' + state, { headers: { Cookie: value(flowCookie) } }), env);
  assert.strictEqual(r.headers.get('Location'), site + '/dayledge-web/?login=denied');
});

const post = (action, cookie, headers = {}) => new Request(site + '/api/dayledge-web/' + action, {
  method: 'POST', headers: Object.assign({ Cookie: cookie, 'X-Dayledge-Web': '1', Origin: site }, headers)
});

await test('token gives a fresh access token from the stored refresh token', async () => {
  google = { status: 200, reply: { access_token: 'a2', expires_in: 3599 } };
  calls = [];
  const r = await dayledgeWebAuth(post('token', value(loginCookie)), env);
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(await r.json(), { access_token: 'a2', expires_in: 3599 });
  assert.match(calls[0].body, /refresh_token=REFRESH-1/);
  assert.ok(cookieOf(r, '__Host-dayledge-web'));
});

await test('token from another site or without the header is refused', async () => {
  assert.strictEqual((await dayledgeWebAuth(post('token', value(loginCookie), { Origin: 'https://evil.example' }), env)).status, 404);
  assert.strictEqual((await dayledgeWebAuth(new Request(site + '/api/dayledge-web/token', { method: 'POST', headers: { Cookie: value(loginCookie) } }), env)).status, 404);
});

await test('a tampered or missing cookie means not signed in', async () => {
  const bad = value(loginCookie).slice(0, -4) + 'AAAA';
  assert.strictEqual((await dayledgeWebAuth(post('token', bad), env)).status, 401);
  assert.strictEqual((await dayledgeWebAuth(post('token', ''), env)).status, 401);
});

await test('a revoked login clears the cookie', async () => {
  google = { status: 400, reply: { error: 'invalid_grant' } };
  const r = await dayledgeWebAuth(post('token', value(loginCookie)), env);
  assert.strictEqual(r.status, 401);
  assert.match(cookieOf(r, '__Host-dayledge-web'), /Max-Age=0/);
});

await test('logout clears the cookie', async () => {
  const r = await dayledgeWebAuth(post('logout', value(loginCookie)), env);
  assert.strictEqual(r.status, 200);
  assert.match(cookieOf(r, '__Host-dayledge-web'), /Max-Age=0/);
});

await test('without the settings nothing is done', async () => {
  const r = await dayledgeWebAuth(new Request(site + '/api/dayledge-web/login'), {});
  assert.strictEqual(r.status, 503);
});

console.log(passed + ' passed');
