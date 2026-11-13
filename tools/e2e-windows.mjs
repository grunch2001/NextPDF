// End-to-end test of the packaged Windows app: open a PDF given as argument, draw, check that the
// strokes land in the file, hand a second PDF to the running app, close with unsaved strokes.
// Run on Windows: node tools/e2e-windows.mjs <path-to-NextPDF.exe> <work-dir> <sample.pdf>
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

const [exe, work, sample] = process.argv.slice(2);
const profile = path.join(work, 'profile');
const pdf1 = path.join(work, 'Blatt 1.pdf');
const pdf2 = path.join(work, 'Blatt 2.pdf');
fs.rmSync(profile, { recursive: true, force: true });
fs.copyFileSync(sample, pdf1);
fs.copyFileSync(sample, pdf2);
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const start = (file) => spawn(exe, ['--remote-debugging-port=9334', `--user-data-dir=${profile}`, file], { env, stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** The files grow by the annotations (pdf-lib compresses them, so they cannot be counted in the bytes). */
const size = (file) => fs.statSync(file).size;

const child = start(pdf1);
let browser;
for (let i = 0; i < 120 && !browser; i++) {
  await sleep(500);
  browser = await chromium.connectOverCDP('http://127.0.0.1:9334').catch(() => undefined);
}
if (!browser) throw new Error('App nicht erreichbar');
const ctx = browser.contexts()[0];
let page = ctx.pages()[0];
for (let i = 0; i < 20 && !page; i++) {
  await sleep(300);
  page = ctx.pages()[0];
}
const result = {};
await page.waitForSelector('.pdf-page canvas', { timeout: 20000 });
result.title1 = await page.title();

async function stroke(dy) {
  await page.locator('.pen-btn.pen').nth(1).click();
  const box = await page.locator('.pdf-page').first().boundingBox();
  await page.mouse.move(box.x + 120, box.y + 200 + dy);
  await page.mouse.down();
  for (let i = 0; i < 25; i++) await page.mouse.move(box.x + 120 + i * 9, box.y + 200 + dy + Math.sin(i / 3) * 20);
  await page.mouse.up();
}

await stroke(0);
await page.waitForSelector('.save-status.ok', { timeout: 15000 });
result.grew1 = size(pdf1) > size(sample);
await page.screenshot({ path: path.join(work, 'shot-1.png') });

// "Öffnen mit" while the app runs: the running instance takes the file
start(pdf2);
await page.waitForFunction(() => document.title.startsWith('Blatt 2'), null, { timeout: 15000 });
await page.waitForSelector('.pdf-page canvas', { timeout: 20000 });
result.title2 = await page.title();

// close right after drawing: the window saves first
await stroke(80);
result.paths2 = await page.locator('.ink-layer path').count();
result.state2 = await page.locator('.save-status').innerText();
// like the X button: WM_CLOSE to the main window
execFileSync('powershell.exe', ['-NoProfile', '-Command', `(Get-Process -Id ${child.pid}).CloseMainWindow() | Out-Null`]);
for (let i = 0; i < 40 && child.exitCode === null; i++) await sleep(250);
result.exited = child.exitCode !== null;
result.grew2 = size(pdf2) > size(sample);
console.log(JSON.stringify(result, null, 2));
await browser.close().catch(() => {});
if (!result.exited) child.kill();
