// Shop Browser 本体。GitHubから自動で配布される部分。npmの部品は読み込まず、土台(host)から受け取る。
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';

export const version = '1.5.0';
export function create({ chromium, z, state, BASE, defaults }) {
const LIST = path.join(BASE, 'profiles.json');
const START = 'https://seller-jp.tiktok.com/homepage?shop_region=JP';
const load = () => { try { return JSON.parse(fs.readFileSync(LIST, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return defaults; throw new Error('profiles.json が読めません: ' + e.message); } };
const save = l => fs.writeFileSync(LIST, JSON.stringify(l, null, 2), { mode: 0o600 });
if (!fs.existsSync(LIST)) save(defaults);

function find(key) {
  const l = load(), k = key.trim().toLowerCase();
  const p = l.find(x => x.id === k || x.name.toLowerCase() === k);
  if (!p) throw new Error(`「${key}」というプロファイルはありません。あるのは: ${l.map(x => x.name).join('、')}`);
  return p;
}

// --- 画面の前後の制御（macOS）。Claudeの操作で利用者の作業画面を奪わないため ---
const OSA = process.env.SHOP_BROWSER_OSA || (process.platform === 'darwin' ? '/usr/bin/osascript' : '');
const jxa = code => new Promise(res => { if (!OSA) return res(''); execFile(OSA, ['-l', 'JavaScript', '-e', "ObjC.import('AppKit');" + code], { timeout: 4000 }, (e, out) => res(e ? '' : String(out).trim())); });
const frontPid = async () => Number(await jxa('$.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier')) || 0;
const APP = pid => `var a=$.NSRunningApplication.runningApplicationWithProcessIdentifier(${pid});`;
const hideApp = pid => jxa(APP(pid) + 'a.hide;1');
const showApp = pid => jxa(APP(pid) + 'a.unhide;a.activateWithOptions(3);1');
function chromePid(id) { try { return Number(fs.readlinkSync(path.join(BASE, 'profiles', id, 'SingletonLock')).split('-').pop()) || 0; } catch { return 0; } }
const { open, starting } = state;
// 見張り役: 操作中はずっと、専用ブラウザが画面に出たらすぐ隠し、使っていたアプリへ戻す。出ていた時間も測る
const guards = new Map(), stats = new Map(), births = new Map(); // id -> 見張り / 直近の実測
const guardCode = (flag, lock) => `ObjC.import('AppKit');
var ws=$.NSWorkspace.sharedWorkspace,fm=$.NSFileManager.defaultManager;
function app(p){return $.NSRunningApplication.runningApplicationWithProcessIdentifier(p)}
function front(){var f=ws.frontmostApplication;return Number(f.processIdentifier)||0}
var cgs=0;try{ObjC.bindFunction('CGSMainConnectionID',['int',[]]);ObjC.bindFunction('CGSGetActiveSpace',['unsigned long long',['int']]);cgs=$.CGSMainConnectionID()}catch(e){}
function space(){try{return cgs?String($.CGSGetActiveSpace(cgs)):''}catch(e){return ''}}
var sp=space(),moves=0;
function pid(){var l=fm.destinationOfSymbolicLinkAtPathError(${JSON.stringify(lock)},null);var s=l&&l.js;return s?Number(String(s).split('-').pop())||0:0}
var t0=Date.now(),prev=t0,last=front(),vis=0,top=0,hides=0;if(last===pid())last=0;
while(Date.now()-t0<180000&&fm.fileExistsAtPath(${JSON.stringify(flag)})){
var now=Date.now(),dt=now-prev;prev=now;var p=pid(),f=front(),q=space();if(q!==sp){moves++;sp=q}
if(p){var a=app(p),b='';try{b=String(a.bundleIdentifier.js||'')}catch(e){}
if(b.indexOf('com.google.')===0){if(f===p)top+=dt;
if(!a.hidden){vis+=dt;a.hide;hides++;if(f===p&&last)app(last).activateWithOptions(2)}}}
if(f&&f!==p)last=f;
$.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.03));
if(Date.now()-now<15)$.NSThread.sleepForTimeInterval(0.03)}
JSON.stringify({visible:vis,front:top,hides:hides,moves:sp?moves:'測定不可'})`;
function startGuard(id) {
  let g = guards.get(id);
  if (g) { clearTimeout(g.timer); g.n++; return; }
  const flag = path.join(BASE, `guard-${id}`); fs.writeFileSync(flag, '');
  g = { n: 1, flag };
  g.done = new Promise(res => execFile(OSA, ['-l', 'JavaScript', '-e', guardCode(flag, path.join(BASE, 'profiles', id, 'SingletonLock'))], { timeout: 190000 }, (e, out) => { stats.set(id, e ? '測定できず: ' + String(e.message).split('\n').pop().slice(0, 120) : String(out).trim()); res(); }));
  guards.set(id, g);
}
async function stopGuard(id) {
  const g = guards.get(id); if (!g) return;
  clearTimeout(g.timer); guards.delete(id); fs.rmSync(g.flag, { force: true }); await g.done;
}
function releaseGuard(id) { // 遅れて前に出てくることがあるので、少し長めに見張る
  const g = guards.get(id); if (!g || --g.n > 0) return;
  g.timer = setTimeout(() => stopGuard(id), 2500); g.timer.unref?.();
}
async function quietly(id, fn) {
  if (!OSA) return fn();
  const s = open.get(id), mine = chromePid(id);
  if (s && mine && await frontPid() === mine) return fn(); // 利用者が今そのウィンドウを使っている
  if (s?.shown && /\/login/.test(s.page?.url() || '')) return fn(); // ログイン待ちで出してあるウィンドウは隠さない
  if (s) s.shown = false;
  startGuard(id);
  try { return await fn(); } finally { releaseGuard(id); }
}

async function session(p) {
  if (open.has(p.id)) return open.get(p.id);
  if (!starting.has(p.id)) starting.set(p.id, launch(p).finally(() => starting.delete(p.id)));
  return starting.get(p.id);
}
// 起動直後の一瞬も見えないように画面の外で開き、隠れてから元の位置へ戻す
const AWAY = { left: 12000, top: 12000 }, HOME = { left: 80, top: 60, width: 1360, height: 900 };
async function moveWindow(pg, to) {
  const c = await pg.context().newCDPSession(pg);
  try { const w = await c.send('Browser.getWindowForTarget'); if (to) await c.send('Browser.setWindowBounds', { windowId: w.windowId, bounds: to }); return w.bounds; }
  catch { return null; } finally { await c.detach().catch(() => {}); }
}
// --- どの窓が何用かを見分けるための色と名札 ---
const COLORS = { 赤: [211, 47, 47], 青: [25, 103, 210], 緑: [24, 128, 56], 紫: [132, 48, 206], 橙: [232, 113, 10], 桃: [208, 24, 132], 灰: [95, 99, 104], 水色: [18, 158, 175] };
// 用途と色が未設定なら、最初のページと並び順から自動で決める
const SITES = [[/seller.*\.tiktok\.com/, 'TikTok Shop'], [/ads\.tiktok\.com/, 'TikTok広告'], [/tiktok\.com/, 'TikTok'], [/instagram\.com/, 'Instagram'], [/(^|\.)(x|twitter)\.com/, 'X'], [/line\.biz/, 'LINE公式'], [/threads\./, 'Threads'], [/youtube\.com/, 'YouTube'], [/amazon\./, 'Amazon']];
const purposeOf = p => { if (p.purpose) return p.purpose; try { const h = new URL(p.start).hostname; return SITES.find(([re]) => re.test(h))?.[1] || h; } catch { return ''; } };
const ORDER = ['青', '緑', '橙', '赤', '紫', '水色', '桃', '灰'];
const colorOf = p => COLORS[p.color] ? p.color : ORDER[Math.max(0, load().findIndex(x => x.id === p.id)) % ORDER.length];
const label = p => purposeOf(p) ? `${p.name}｜${purposeOf(p)}` : p.name;
const tag = ({ text, name, rgb }) => {
  if (window.top !== window) return;
  const pre = `【${name}】`;
  const title = () => { if (document.title && !document.title.startsWith(pre)) document.title = pre + document.title; };
  const badge = () => {
    if (!document.body || document.getElementById('shop-browser-tag')) return;
    const h = document.createElement('div'); h.id = 'shop-browser-tag'; h.setAttribute('aria-hidden', 'true');
    h.style.cssText = 'all:initial;position:fixed;top:0;left:50%;transform:translateX(-50%);z-index:2147483647;pointer-events:none';
    const b = document.createElement('div'); b.textContent = text;
    b.style.cssText = `background:rgb(${rgb});color:#fff;font:600 12px/20px system-ui,sans-serif;padding:0 12px;border-radius:0 0 8px 8px;white-space:nowrap`;
    h.attachShadow({ mode: 'closed' }).append(b); document.documentElement.append(h);
  };
  const run = () => { title(); badge(); };
  const go = () => { run(); new MutationObserver(run).observe(document.head || document.documentElement, { childList: true, subtree: true, characterData: true }); };
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', go); else go();
};
// 起動設定。ウィンドウなしで起動するため、Playwrightの既定値をここに書き写して自分で渡す
const FLAGS = ['--disable-field-trial-config', '--disable-background-networking', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-back-forward-cache', '--disable-breakpad', '--disable-component-extensions-with-background-pages', '--disable-component-update', '--no-default-browser-check', '--disable-default-apps', '--disable-dev-shm-usage', '--disable-extensions',
  '--disable-features=AvoidUnnecessaryBeforeUnloadCheckSync,DestroyProfileOnBrowserClose,HttpsUpgrades,HttpsFirstBalancedModeAutoEnable,LensOverlay,MediaRouter,PaintHolding,SuppressFullscreenFromUnfocusedView,ThirdPartyStoragePartitioning,AvoidCorsURLLoaderRestartOnRedirect,OptimizationHints,NetworkTimeServiceQuerying,AimEnabled,PreconnectToSearch', '--enable-features=CDPScreenshotNewSurface,SkipListAccountsWithoutGaiaCookies',
  '--allow-pre-commit-input', '--disable-hang-monitor', '--disable-ipc-flooding-protection', '--disable-popup-blocking', '--disable-prompt-on-repost', '--disable-renderer-backgrounding', '--disable-updater-scheduler', '--force-color-profile=srgb', '--metrics-recording-only', '--no-first-run', '--password-store=basic', '--no-service-autorun', '--disable-search-engine-choice-screen', '--disable-infobars', '--disable-sync'];
// ウィンドウを「使用中」にせずに作る。使用中になると、macOSがそのデスクトップへ移動してしまう
async function quietPage(ctx) {
  const c = await ctx.browser().newBrowserCDPSession();
  try {
    const wait = ctx.waitForEvent('page', { timeout: 20000 });
    await c.send('Target.createTarget', { url: 'about:blank', newWindow: true, background: true, width: HOME.width, height: HOME.height, ...(OSA ? AWAY : {}) });
    return await wait;
  } finally { await c.detach().catch(() => {}); }
}
async function launch(p) {
  const dir = path.join(BASE, 'profiles', p.id);
  const opts = { headless: false, viewport: null, ignoreDefaultArgs: true,
    args: [...FLAGS, ...(process.env.SHOP_BROWSER_HEADLESS === '1' ? ['--headless=new'] : []), ...(process.env.SHOP_BROWSER_NOSANDBOX === '1' ? ['--no-sandbox'] : []),
      // macOSでは、保存したパスワードとログイン情報をキーチェーンの鍵で暗号化する
      ...(process.platform === 'darwin' ? [] : ['--use-mock-keychain']),
      // 閉じるとき消える種類のログイン情報も、次に開いたときに引き継ぐ
      '--restore-last-session', '--no-startup-window', '--window-size=1360,900', ...(OSA ? [`--window-position=${AWAY.left},${AWAY.top}`] : []),
      `--install-autogenerated-theme=${COLORS[colorOf(p)]}`, `--user-data-dir=${dir}`, '--remote-debugging-pipe'] };
  if (process.env.SHOP_BROWSER_EXE) opts.executablePath = process.env.SHOP_BROWSER_EXE; else opts.channel = 'chrome';
  let ctx;
  try { ctx = await chromium.launchPersistentContext(dir, opts); }
  catch (e) {
    if (/ProcessSingleton|already in use|existing browser session|SingletonLock/i.test(e.message)) throw new Error(`${p.name} のウィンドウは別のところで既に開いています。そのウィンドウを閉じてからやり直してください。`);
    throw e;
  }
  // 引き継いだ古いタブは閉じ、1枚だけ残す
  const keep = ctx.pages()[0] || await quietPage(ctx);
  const born = OSA ? await moveWindow(keep) : null;
  await keep.waitForTimeout(2000);
  for (const t of ctx.pages()) if (t !== keep) await t.close().catch(() => {});
  if (OSA) { await moveWindow(keep, HOME); if (born) births.set(p.id, `${born.left},${born.top}`); }
  await ctx.addInitScript(tag, { text: label(p), name: p.name, rgb: COLORS[colorOf(p)] });
  const s = { ctx, page: keep };
  ctx.on('page', pg => { s.page = pg; pg.on('close', () => { if (s.page === pg) s.page = ctx.pages().at(-1); }); });
  ctx.on('close', () => open.delete(p.id));
  open.set(p.id, s);
  return s;
}
async function current(p) {
  if (!open.has(p.id)) throw new Error(`${p.name} はまだ開いていません。先に open_page を使ってください。`);
  const s = open.get(p.id);
  if (!s.page || s.page.isClosed()) s.page = s.ctx.pages().at(-1) || await quietPage(s.ctx);
  return s.page;
}
// --- パスワードをClaudeに見せない・ログインボタンを押させない ---
const SECRET = e => e.matches?.('input') && (e.type === 'password' || /password|one-time-code/i.test(e.autocomplete || '') || /passw|パスワード|認証コード|verification.?code|otp/i.test([e.name, e.id, e.placeholder, e.getAttribute('aria-label')].join(' ')));
const SECRET_CSS = ['input[type=password]', 'input[autocomplete*=password i]', 'input[autocomplete=one-time-code]', ...['passw', 'パスワード', '認証コード', 'verification code', 'otp'].flatMap(w => ['name', 'id', 'placeholder', 'aria-label'].map(k => `input[${k}*="${w}" i]`))].join(',');
const HIDDEN = '（入力欄の中身は非表示）';
async function maskSnapshot(pg, snap) {
  const out = []; let skip = -1;
  for (const line of snap.split('\n')) {
    const ind = line.search(/\S/);
    if (skip >= 0) { if (ind > skip) continue; skip = -1; }
    const m = line.match(/^(\s*- textbox\b.*?\[ref=(\w+)\](?: \[[^\]]*\])*)(:.*)?$/);
    if (m && m[3] !== undefined) {
      const hide = await pg.locator(`aria-ref=${m[2]}`).evaluate(SECRET, undefined, { timeout: 3000 }).catch(() => true);
      if (hide) { out.push(`${m[1]}: ${HIDDEN}`); skip = ind; continue; }
    }
    out.push(line);
  }
  return out.join('\n');
}
async function passwordFilled(pg) {
  for (const f of pg.frames()) if (await f.evaluate(css => [...document.querySelectorAll(css)].some(e => e.offsetParent && (e.value || e.matches(':autofill'))), SECRET_CSS).catch(() => false)) return true;
  return false;
}
const ASK = 'パスワードが入っている画面です。ログインのボタンは押しません。show_window で表示し、ユーザー本人に押してもらってください。';
const settle = async pg => { await pg.waitForLoadState('domcontentloaded', { timeout: 10000 }).catch(() => {}); await pg.waitForTimeout(1200); };
const head = async (p, pg) => `【${label(p)}】${(await pg.title().catch(() => '')).replace(`【${p.name}】`, '')}\n${pg.url()}`;
const text = t => ({ content: [{ type: 'text', text: t }] });
const cut = (t, off, max) => t.slice(off, off + max) + (t.length > off + max ? `\n…続きあり（offset=${off + max}）` : '');

const profile = z.string().describe('プロファイル名（list_profiles で確認）');
const ref = z.string().regex(/^[a-z0-9]+$/i).describe('snapshot に出た要素の番号（例: e12）');
const tools = [];
function tool(name, description, shape, annotations, fn) {
  tools.push({ name, description, inputSchema: z.object(shape), annotations, handler: async a => {
    if (!a?.profile || name === 'show_window' || name === 'hide_window' ) return fn(a);
    return quietly(find(a.profile).id, () => fn(a));
  } });
}
const RO = { readOnlyHint: true, openWorldHint: true };
const ACT = { readOnlyHint: false, destructiveHint: true, openWorldHint: true };

tool('list_profiles', 'ショップ別プロファイルの一覧と、いま開いているかを返す。', {}, { readOnlyHint: true }, async () =>
  text(load().map(p => `${p.name}（${p.id}）${purposeOf(p)}／${colorOf(p)}${p.account ? '／' + p.account : ''}: ${open.has(p.id) ? '開いている ' + (open.get(p.id).page?.url() || '') : '閉じている'}${stats.has(p.id) ? ' 起動位置 ' + (births.get(p.id) || '-') + ' 画面に出た時間 ' + stats.get(p.id) : ''}`).join('\n') + `\nShop Browser ${version}`));

tool('add_profile', '新しいアカウント用のプロファイルを追加する。ログインは他と完全に分かれる。既にある id を渡すと、名前・用途・色・メールアドレスだけを変える（ログインは残り、次に開いたときに反映）。', {
  id: z.string().regex(/^[a-z0-9-]{1,30}$/).describe('半角英小文字・数字・ハイフン'), name: z.string().min(1).max(40), start_url: z.string().url().optional(), purpose: z.string().max(40).optional().describe('何用か（例: TikTok Shop セラーセンター）'), color: z.enum(Object.keys(COLORS)).optional(), account: z.string().max(80).optional().describe('ログインに使うメールアドレス'),
}, { readOnlyHint: false, destructiveHint: false }, async a => {
  const l = load(), old = l.find(x => x.id === a.id);
  if (old) {
    if (l.some(x => x !== old && x.name.toLowerCase() === a.name.toLowerCase())) throw new Error('同じ名前のプロファイルが既にあります。');
    old.name = a.name; if (a.start_url) old.start = a.start_url;
    for (const k of ['purpose', 'color', 'account']) if (a[k] !== undefined) old[k] = a[k];
    save(l); return text(`${label(old)}（${colorOf(old)}）に変えました。`);
  }
  if (l.some(x => x.name.toLowerCase() === a.name.toLowerCase())) throw new Error('同じ名前のプロファイルが既にあります。');
  save([...l, { id: a.id, name: a.name, start: a.start_url || START, purpose: a.purpose, color: a.color, account: a.account }]); return text(`${a.name} を追加しました。`);
});

tool('open_page', '指定プロファイルの専用ウィンドウでページを裏側で開く（前面には出さない）。url を省くと最初のページ（セラーセンター）。ログイン画面が出たら show_window で表示し、パスワードはユーザー本人が入力する。', { profile, url: z.string().optional() }, { readOnlyHint: false, destructiveHint: false, openWorldHint: true }, async a => {
  const p = find(a.profile), url = a.url || p.start;
  if (!/^https?:\/\//i.test(url)) throw new Error('http か https のURLだけ開けます。');
  await session(p); const pg = await current(p);
  await pg.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 }); await settle(pg);
  return text(await head(p, pg) + (/\/login/.test(pg.url()) ? '\nログインが必要です。show_window で表示し、ユーザー本人にログインしてもらってください（保存済みのパスワードは自動で入ります。初回は貼り付けて「保存」を押してもらいます）。' : ''));
});

tool('snapshot', 'ページの構造を要素番号つきで返す。click / type_text の前に使う。', { profile, offset: z.number().int().min(0).default(0), max_chars: z.number().int().min(500).max(40000).default(15000) }, RO, async a => {
  const p = find(a.profile), pg = await current(p);
  return text(await head(p, pg) + '\n\n' + cut(await maskSnapshot(pg, await pg.ariaSnapshot({ mode: 'ai', timeout: 15000 })), a.offset, a.max_chars));
});

tool('read_text', 'ページの文字だけを返す。', { profile, offset: z.number().int().min(0).default(0), max_chars: z.number().int().min(500).max(40000).default(12000) }, RO, async a => {
  const p = find(a.profile), pg = await current(p);
  return text(await head(p, pg) + '\n\n' + cut(await pg.locator('body').innerText({ timeout: 15000 }), a.offset, a.max_chars));
});

tool('screenshot', '見えている範囲を画像で返す。', { profile }, RO, async a => {
  const p = find(a.profile), pg = await current(p);
  const b = await pg.screenshot({ type: 'jpeg', quality: 70, scale: 'css', mask: pg.frames().map(f => f.locator(SECRET_CSS)), maskColor: '#888888' });
  return { content: [{ type: 'text', text: await head(p, pg) }, { type: 'image', data: b.toString('base64'), mimeType: 'image/jpeg' }] };
});

tool('click', '要素をクリックする。送信・登録・購入・削除など取り消せないボタンは、ユーザーの承認を得てから押す。', { profile, ref, action_summary: z.string().describe('何をするクリックか') }, ACT, async a => {
  const p = find(a.profile), pg = await current(p);
  const el = pg.locator(`aria-ref=${a.ref}`);
  const button = await el.evaluate(e => !!e.closest('button,[role=button],input[type=submit],input[type=button],input[type=image]') || /^(ログイン|サインイン|log ?in|sign ?in|続ける|続行|次へ|continue|next)$/i.test((e.innerText || '').trim()), undefined, { timeout: 10000 });
  if (button && await passwordFilled(pg)) throw new Error(ASK);
  await el.click({ timeout: 10000 }); await settle(pg);
  return text(await head(p, await current(p)));
});

tool('type_text', '入力欄に文字を入れる（既存の文字は置き換え）。パスワード欄には入力できない。', { profile, ref, text: z.string(), press_enter: z.boolean().default(false), action_summary: z.string() }, ACT, async a => {
  const p = find(a.profile), pg = await current(p), el = pg.locator(`aria-ref=${a.ref}`);
  const secret = await el.evaluate(SECRET, undefined, { timeout: 10000 });
  if (secret) throw new Error('パスワードと認証コードの欄には入力しません。ユーザー本人がウィンドウで入力してください。');
  if (a.press_enter && await passwordFilled(pg)) throw new Error(ASK);
  await el.fill(a.text, { timeout: 10000 }); if (a.press_enter) { await el.press('Enter'); await settle(pg); }
  return text(await head(p, await current(p)));
});

tool('scroll', 'ページを上下にスクロールする。', { profile, direction: z.enum(['up', 'down']), pixels: z.number().int().min(50).max(5000).default(700) }, RO, async a => {
  const p = find(a.profile), pg = await current(p);
  await pg.mouse.move(700, 450); await pg.mouse.wheel(0, a.direction === 'down' ? a.pixels : -a.pixels); await pg.waitForTimeout(700); return text(await head(p, pg));
});

tool('tabs', 'そのプロファイルのタブを一覧・切替・閉じる。', { profile, action: z.enum(['list', 'select', 'close']).default('list'), index: z.number().int().min(0).optional() }, { readOnlyHint: false, destructiveHint: false }, async a => {
  const p = find(a.profile); await current(p); const s = open.get(p.id);
  if (a.action !== 'list') {
    const t = s.ctx.pages()[a.index ?? -1]; if (!t) throw new Error('その番号のタブはありません。');
    if (a.action === 'select') s.page = t;
    else { if (s.ctx.pages().length === 1) throw new Error('最後のタブです。close_profile を使ってください。'); await t.close(); await current(p); }
  }
  const out = []; for (const [i, t] of s.ctx.pages().entries()) out.push(`${i}${t === s.page ? '*' : ''}: ${await t.title().catch(() => '')} ${t.url()}`);
  return text(`【${p.name}】\n` + out.join('\n'));
});

tool('show_window', 'そのプロファイルのウィンドウを前面に出す。ログインなど、ユーザー本人が操作するときだけ使う。', { profile }, { readOnlyHint: false, destructiveHint: false }, async a => {
  const p = find(a.profile), pg = await current(p); await stopGuard(p.id); open.get(p.id).shown = true; if (OSA && ((await moveWindow(pg))?.left ?? 0) > 9000) await moveWindow(pg, HOME); await pg.bringToFront(); const pid = chromePid(p.id); if (pid) await showApp(pid);
  return text(await head(p, pg) + '\nウィンドウを前面に出しました。');
});

tool('hide_window', 'そのプロファイルのウィンドウを隠す。中のページは動き続ける。', { profile }, { readOnlyHint: false, destructiveHint: false }, async a => {
  const p = find(a.profile); await current(p); open.get(p.id).shown = false; const pid = chromePid(p.id); if (pid) await hideApp(pid); return text(`${p.name} を隠しました。`);
});

tool('close_profile', 'そのプロファイルのウィンドウを閉じる。ログインは残る。', { profile }, { readOnlyHint: false, destructiveHint: false }, async a => {
  const p = find(a.profile); if (open.has(p.id)) { const s = open.get(p.id); if (OSA && s.page && !s.page.isClosed()) await moveWindow(s.page, AWAY); await s.ctx.close(); } return text(`${p.name} を閉じました。ログインは保存されています。`);
});
return { version, tools };
}
