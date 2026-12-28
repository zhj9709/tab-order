// 无头 Edge 启动器：加载未打包扩展到临时目录，运行指定的 CDP 脚本。
// 用法: node test/run-live.mjs <script.mjs> [args...]   （默认 live-matrix.mjs）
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
if (!edge) throw new Error('Edge not found; set EDGE_PATH or install Edge');

const script = process.argv[2] ?? 'live-matrix.mjs';
const extra = process.argv.slice(3);
const port = 9400 + Math.floor(Math.random() * 300);
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tabmgr-live-'));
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
  // 默认加载仓库根目录（含探针、可跑 AC-6）；RUN_LIVE_SRC=dist 时加载发布版 dist/。
  const SRC = process.env.RUN_LIVE_SRC === 'dist' ? path.join(ROOT, 'dist') : ROOT;
  fs.cpSync(SRC, extDir, { recursive: true, filter: (p) => !p.includes(`${path.sep}test${path.sep}`) });
  const manifest = JSON.parse(fs.readFileSync(path.join(extDir, 'manifest.json'), 'utf8'));
  delete manifest.icons;
  fs.writeFileSync(path.join(extDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  let expectedId = extIdFor(extDir.replace(/\\/g, '/'));

  browser = spawn(edge, [
    '--headless=new',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profileDir}`,
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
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
  if (!ready) throw new Error('Extension service worker did not start');

  try {
    const { stdout } = await execFileAsync(process.execPath, [
      path.join(ROOT, 'test', script), String(port), expectedId, ...extra,
    ], { cwd: ROOT, maxBuffer: 8 * 1024 * 1024 });
    process.stdout.write(stdout);
  } catch (e) {
    process.stdout.write(e.stdout ?? '');
    process.stderr.write(e.stderr ?? '');
    process.exitCode = 1;
  }
} finally {
  if (browser && !browser.killed) browser.kill('SIGKILL');
  await new Promise((r) => setTimeout(r, 300));
  fs.rmSync(scratch, { recursive: true, force: true });
}
