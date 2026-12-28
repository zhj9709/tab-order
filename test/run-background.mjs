// 全程后台真机测试入口：不弹浏览器窗口、不人工操作、自启自收。
// 用法: node test/run-background.mjs [rounds]
// 流程：复制扩展（去掉本机 Chrome/Edge 拒载的 icons 字段）到临时目录 →
// 用 --headless=new + 独立临时 profile 启动同内核 Edge → 等扩展 SW 真就绪 →
// 跑 live-repro.mjs → 关闭浏览器并清理临时目录/profile。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EDGE_CANDIDATES = [
  process.env.EDGE_PATH,
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
].filter(Boolean);
const edge = EDGE_CANDIDATES.find((p) => fs.existsSync(p));
if (!edge) throw new Error('Edge not found; headless Chromium needed for unpacked extension');

const rounds = Math.max(1, Number(process.argv[2] ?? 12));
const port = 9400 + Math.floor(Math.random() * 300);
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tabmgr-bg-'));
const extDir = path.join(scratch, 'extension');
const profileDir = path.join(scratch, 'profile');

function extIdFor(p) {
  const h = crypto.createHash('sha256').update(p.replace(/\\/g, '/'), 'utf8').digest('hex').slice(0, 32);
  let id = '';
  for (const c of h) id += String.fromCharCode(97 + parseInt(c, 16));
  return id;
}

let browser = null;
try {
  fs.mkdirSync(extDir, { recursive: true });
  fs.mkdirSync(profileDir, { recursive: true });
  fs.cpSync(ROOT, extDir, { recursive: true, filter: (p) => !p.includes(`${path.sep}test${path.sep}`) });
  const manifest = JSON.parse(fs.readFileSync(path.join(extDir, 'manifest.json'), 'utf8'));
  delete manifest.icons; // 避免图标 PNG 触发本机策略拒载；测试与图标无关
  fs.writeFileSync(path.join(extDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  let expectedId = extIdFor(extDir.replace(/\\/g, '/'));

  browser = spawn(edge, [
    '--headless=new',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profileDir}`,
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-features=Translate',
    `--load-extension=${extDir}`,
    `--disable-extensions-except=${extDir}`,
    'about:blank',
  ], { stdio: 'ignore', windowsHide: true });

  let ready = false;
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 250));
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const sw = list.find((t) => t.type === 'service_worker' && t.url.endsWith('/service-worker.js'));
      if (sw) {
        expectedId = new URL(sw.url).host;
        ready = true;
        break;
      }
    } catch {}
  }
  if (!ready) throw new Error('Extension service worker did not start in headless browser');

  const { stdout } = await execFileAsync(process.execPath, [
    path.join(ROOT, 'test', 'live-repro.mjs'), String(port), expectedId, String(rounds),
  ], { cwd: ROOT, maxBuffer: 4 * 1024 * 1024 });
  process.stdout.write(stdout);
} finally {
  if (browser && !browser.killed) browser.kill('SIGKILL');
  // 等待句柄释放后再清理临时目录
  await new Promise((r) => setTimeout(r, 300));
  fs.rmSync(scratch, { recursive: true, force: true });
}
