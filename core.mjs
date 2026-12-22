// Shop Browser 本体。GitHubから自動で配布される部分。npmの部品は読み込まず、土台(host)から受け取る。
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';

export const version = '1.2.1';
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
const focusApp = pid => jxa(APP(pid) + 'a.activateWithOptions(2);1');
function chromePid(id) { try { return Number(fs.readlinkSync(path.join(BASE, 'profiles', id, 'SingletonLock')).split('-').pop()) || 0; } catch { return 0; } }
// 操作の前に前面だったアプリを覚え、専用ブラウザが前に出てきたら隠して元に戻す
async function quietly(id, fn) {
  if (!OSA) return fn();
  const before = await frontPid(), mine = chromePid(id);
  if (mine && before === mine) return fn(); // 利用者が今そのウィンドウを使っている
  try { return await fn(); }
  finally {
    const pid = chromePid(id);
    if (pid && await frontPid() === pid) { await hideApp(pid); if (before) await focusApp(before); }
  }
}

const { open, starting } = state;
async function session(p) {
  if (open.has(p.id)) return open.get(p.id);
  if (!starting.has(p.id)) starting.set(p.id, launch(p).finally(() => starting.delete(p.id)));
  return starting.get(p.id);
}
async function launch(p) {
  const opts = { headless: process.env.SHOP_BROWSER_HEADLESS === '1', chromiumSandbox: process.env.SHOP_BROWSER_NOSANDBOX !== '1', viewport: null, args: ['--window-size=1360,900'] };
  if (process.env.SHOP_BROWSER_EXE) opts.executablePath = process.env.SHOP_BROWSER_EXE; else opts.channel = 'chrome';
  let ctx;
  try { ctx = await chromium.launchPersistentContext(path.join(BASE, 'profiles', p.id), opts); }
  catch (e) {
    if (/ProcessSingleton|already in use|existing browser session|SingletonLock/i.test(e.message)) throw new Error(`${p.name} のウィンドウは別のところで既に開いています。そのウィンドウを閉じてからやり直してください。`);
    throw e;
  }
  const s = { ctx, page: ctx.pages()[0] || await ctx.newPage() };
  ctx.on('page', pg => { s.page = pg; pg.on('close', () => { if (s.page === pg) s.page = ctx.pages().at(-1); }); });
  ctx.on('close', () => open.delete(p.id));
  open.set(p.id, s);
  return s;
}
async function current(p) {
  if (!open.has(p.id)) throw new Error(`${p.name} はまだ開いていません。先に open_page を使ってください。`);
  const s = open.get(p.id);
  if (!s.page || s.page.isClosed()) s.page = s.ctx.pages().at(-1) || await s.ctx.newPage();
  return s.page;
}
const settle = async pg => { await pg.waitForLoadState('domcontentloaded', { timeout: 10000 }).catch(() => {}); await pg.waitForTimeout(1200); };
const head = async (p, pg) => `【${p.name}】${await pg.title().catch(() => '')}\n${pg.url()}`;
const text = t => ({ content: [{ type: 'text', text: t }] });
const cut = (t, off, max) => t.slice(off, off + max) + (t.length > off + max ? `\n…続きあり（offset=${off + max}）` : '');

const profile = z.string().describe('プロファイル名（list_profiles で確認）');
const ref = z.string().regex(/^[a-z0-9]+$/i).describe('snapshot に出た要素の番号（例: e12）');
const tools = [];
function tool(name, description, shape, annotations, fn) {
  tools.push({ name, description, inputSchema: z.object(shape), annotations, handler: async a => {
    if (!a?.profile || name === 'show_window') return fn(a);
    return quietly(find(a.profile).id, () => fn(a));
  } });
}
const RO = { readOnlyHint: true, openWorldHint: true };
const ACT = { readOnlyHint: false, destructiveHint: true, openWorldHint: true };

tool('list_profiles', 'ショップ別プロファイルの一覧と、いま開いているかを返す。', {}, { readOnlyHint: true }, async () =>
  text(load().map(p => `${p.name}（${p.id}）: ${open.has(p.id) ? '開いている ' + (open.get(p.id).page?.url() || '') : '閉じている'}`).join('\n') + `\nShop Browser ${version}`));

tool('add_profile', '新しいショップ用のプロファイルを追加する。ログインは他と完全に分かれる。', {
  id: z.string().regex(/^[a-z0-9-]{1,30}$/).describe('半角英小文字・数字・ハイフン'), name: z.string().min(1).max(40), start_url: z.string().url().optional(),
}, { readOnlyHint: false, destructiveHint: false }, async a => {
  const l = load();
  if (l.some(x => x.id === a.id || x.name.toLowerCase() === a.name.toLowerCase())) throw new Error('同じ名前のプロファイルが既にあります。');
  save([...l, { id: a.id, name: a.name, start: a.start_url || START }]); return text(`${a.name} を追加しました。`);
});

tool('open_page', '指定プロファイルの専用ウィンドウでページを裏側で開く（前面には出さない）。url を省くと最初のページ（セラーセンター）。ログイン画面が出たら show_window で表示し、パスワードはユーザー本人が入力する。', { profile, url: z.string().optional() }, { readOnlyHint: false, destructiveHint: false, openWorldHint: true }, async a => {
  const p = find(a.profile), url = a.url || p.start;
  if (!/^https?:\/\//i.test(url)) throw new Error('http か https のURLだけ開けます。');
  await session(p); const pg = await current(p);
  await pg.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 }); await settle(pg);
  return text(await head(p, pg) + (/\/login/.test(pg.url()) ? '\nログインが必要です。show_window で表示し、ユーザー本人に入力してもらってください。' : ''));
});

tool('snapshot', 'ページの構造を要素番号つきで返す。click / type_text の前に使う。', { profile, offset: z.number().int().min(0).default(0), max_chars: z.number().int().min(500).max(40000).default(15000) }, RO, async a => {
  const p = find(a.profile), pg = await current(p);
  return text(await head(p, pg) + '\n\n' + cut(await pg.ariaSnapshot({ mode: 'ai', timeout: 15000 }), a.offset, a.max_chars));
});

tool('read_text', 'ページの文字だけを返す。', { profile, offset: z.number().int().min(0).default(0), max_chars: z.number().int().min(500).max(40000).default(12000) }, RO, async a => {
  const p = find(a.profile), pg = await current(p);
  return text(await head(p, pg) + '\n\n' + cut(await pg.locator('body').innerText({ timeout: 15000 }), a.offset, a.max_chars));
});

tool('screenshot', '見えている範囲を画像で返す。', { profile }, RO, async a => {
  const p = find(a.profile), pg = await current(p);
  const b = await pg.screenshot({ type: 'jpeg', quality: 70, scale: 'css' });
  return { content: [{ type: 'text', text: await head(p, pg) }, { type: 'image', data: b.toString('base64'), mimeType: 'image/jpeg' }] };
});

tool('click', '要素をクリックする。送信・登録・購入・削除など取り消せないボタンは、ユーザーの承認を得てから押す。', { profile, ref, action_summary: z.string().describe('何をするクリックか') }, ACT, async a => {
  const p = find(a.profile), pg = await current(p);
  await pg.locator(`aria-ref=${a.ref}`).click({ timeout: 10000 }); await settle(pg);
  return text(await head(p, await current(p)));
});

tool('type_text', '入力欄に文字を入れる（既存の文字は置き換え）。パスワード欄には入力できない。', { profile, ref, text: z.string(), press_enter: z.boolean().default(false), action_summary: z.string() }, ACT, async a => {
  const p = find(a.profile), pg = await current(p), el = pg.locator(`aria-ref=${a.ref}`);
  const secret = await el.evaluate(e => e.type === 'password' || /password|one-time-code/i.test(e.autocomplete || ''), undefined, { timeout: 10000 });
  if (secret) throw new Error('パスワードと認証コードの欄には入力しません。ユーザー本人がウィンドウで入力してください。');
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
  const p = find(a.profile), pg = await current(p); await pg.bringToFront(); const pid = chromePid(p.id); if (pid) await showApp(pid);
  return text(await head(p, pg) + '\nウィンドウを前面に出しました。');
});

tool('hide_window', 'そのプロファイルのウィンドウを隠す。中のページは動き続ける。', { profile }, { readOnlyHint: false, destructiveHint: false }, async a => {
  const p = find(a.profile); await current(p); const pid = chromePid(p.id); if (pid) await hideApp(pid); return text(`${p.name} を隠しました。`);
});

tool('close_profile', 'そのプロファイルのウィンドウを閉じる。ログインは残る。', { profile }, { readOnlyHint: false, destructiveHint: false }, async a => {
  const p = find(a.profile); if (open.has(p.id)) await open.get(p.id).ctx.close(); return text(`${p.name} を閉じました。ログインは保存されています。`);
});
return { version, tools };
}
