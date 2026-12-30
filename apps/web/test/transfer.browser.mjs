// Requires a local Note test server, an isolated test account and playwright-core.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
const { chromium } = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const url = new URL(process.env.NOTE_TEST_WEB);
assert.equal(url.hostname, '127.0.0.1');
const browser = await chromium.launch({ channel: 'chrome' });
const exact = (page, text) => page.getByText(text, { exact: true });
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const metrics = { offers: 0, accepts: 0, chunks: 0, lost: 0, joined: 0 };
let loseReceipt = false;

async function device(label, strict = false) {
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(12000);
  await page.route('**/files/transfer', async route => {
    const body = route.request().postDataJSON();
    if (body.action === 'join') metrics.joined++;
    if (body.message?.kind === 'offer') metrics.offers++;
    if (body.message?.kind === 'accept') metrics.accepts++;
    if (body.message?.kind === 'chunk') metrics.chunks++;
    if (body.action === 'poll' && label === 'A') {
      try {
        const response = await route.fetch();
        if (loseReceipt && (await response.text()).includes('"received"')) {
          loseReceipt = false;
          metrics.lost++;
          return route.abort();
        }
        return route.fulfill({ response });
      } catch { return route.abort().catch(() => {}); }
    }
    await route.continue();
  });
  await page.goto(url.href + '#/files');
  await page.fill('#login-email', process.env.NOTE_TEST_EMAIL);
  await page.fill('#login-pw', process.env.NOTE_TEST_PASSWORD);
  await page.click('button[type=submit]');
  await page.waitForSelector('#login-email', { state: 'hidden' });
  await page.evaluate(({ label, strict, id }) => {
    const key = 'note.transfer.' + localStorage['note.baseUrl'] + '.' + JSON.parse(localStorage['note.user']).id;
    localStorage[key] = JSON.stringify({ label, limit: 1, strict, device: id });
    const create = RTCPeerConnection.prototype.createDataChannel;
    RTCPeerConnection.prototype.createDataChannel = function (...args) {
      const channel = create.apply(this, args);
      const send = channel.send.bind(channel);
      channel.send = data => {
        send(data);
        if (window.dropChannel && typeof data !== 'string') {
          window.dropChannel = false;
          channel.close();
        }
      };
      return channel;
    };
  }, { label, strict, id: randomBytes(18).toString('hex') });
  await page.goto(url.href + '#/devices');
  await page.locator('.transfer').waitFor();
  return page;
}

const peer = (page, label) => page.locator('.transfer-peer').filter({ hasText: label }).last();
async function offer(a, b, data) {
  await a.locator('.transfer input[type=file]').setInputFiles({ name: 'sample.bin', mimeType: 'application/octet-stream', buffer: data });
  await peer(a, 'Z').evaluate(el => { el.click(); el.click(); });
  await exact(b, '接收').waitFor();
  await exact(b, '接收').evaluate(el => { el.click(); el.click(); });
}
async function download(b, data, relay) {
  await exact(b, relay ? '已通过服务中转接收' : '已通过局域网直传接收').waitFor();
  const [download] = await Promise.all([b.waitForEvent('download'), exact(b, '保存到本机').click()]);
  assert(readFileSync(await download.path()).equals(data));
}
try {
  const a = await device('A');
  const b = await device('Z');
  await peer(a, 'Z').waitFor();
  const data = randomBytes(1024 * 1024 - 1);
  loseReceipt = true;
  await offer(a, b, data);
  await download(b, data, false);
  await exact(a, '对方已接收').waitFor();
  assert.deepEqual([metrics.offers, metrics.accepts, metrics.lost, metrics.chunks], [1, 1, 1, 0]);
  console.log('PASS 1 MiB minus one byte, duplicate clicks, lost receipt poll');

  const third = await device('Third');
  await peer(a, 'Third').waitFor();
  await a.getByText('再次发送给 Z').waitFor();
  assert.match(await a.locator('.transfer-peer').nth(1).innerText(), /Z/);
  // 真实生成和解码二维码。相机权限被拒绝时从图片配对，多设备只保留目标。
  await exact(b, '我的配对码').click();
  const qr = await b.locator('.transfer-discover .qr').screenshot();
  await a.evaluate(() => {
    navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('Denied', 'NotAllowedError'); };
  });
  await a.getByRole('button', { name: '扫一扫', exact: true }).click();
  await a.getByText(/相机暂不可用/).waitFor();
  await a.locator('.transfer-scanner input').setInputFiles({ name: 'qr.png', mimeType: 'image/png', buffer: qr });
  await exact(a, '已配对 · Z').waitFor();
  await exact(b, '已配对 · A').waitFor();
  await peer(a, 'Third').waitFor({ state: 'hidden' });
  assert.equal(metrics.offers, 1);
  console.log('PASS QR image pairing, correct peer, no automatic offer');
  await a.evaluate(() => { window.dropChannel = true; });
  await a.getByText('再次发送给 Z').click();
  await exact(b, '接收').click();
  await download(b, data, true);
  assert.equal(metrics.chunks, 3);
  await exact(a, '解除配对').click();
  await peer(a, 'Third').waitFor();
  console.log('PASS frequent device first, resend, direct interrupted then relay');
  await third.close();

  await offer(a, b, Buffer.alloc(0));
  await download(b, Buffer.alloc(0), false);
  console.log('PASS zero bytes, relay back to direct');
  await a.locator('.transfer input[type=file]').setInputFiles({name:'oversize.bin',mimeType:'application/octet-stream',buffer:Buffer.alloc(1024*1024+1)});
  await peer(a, 'Z').click();
  await a.getByText(/超过两端/).waitFor();
  assert.equal(metrics.offers, 3);

  // Simulate a suspended page without relying on browser-specific background throttling.
  const before = metrics.joined;
  await b.evaluate(() => {
    const now = Date.now;
    Date.now = () => now() - 40000;
    document.dispatchEvent(new Event('freeze'));
    Date.now = now;
    document.dispatchEvent(new Event('resume'));
  });
  await wait(1200);
  assert(metrics.joined > before);
  await peer(a, 'Z').waitFor();
  await a.evaluate(() => { window.RTCPeerConnection = undefined; });
  await offer(a, b, Buffer.alloc(0));
  await download(b, Buffer.alloc(0), true);
  await offer(a, b, data);
  await b.route('**/files/upload**', route => route.fulfill({
    status: 507, json: { error: { code: 'insufficient_storage', message: '存储空间不足' } },
  }));
  await exact(b, '存入文件').click();
  await exact(b, '保存到这里').click();
  await b.locator('.store-received .field-error').waitFor();
  await download(b, data, true);
  console.log('PASS freeze/resume, oversize, storage full with intact local fallback');

  const chunks = metrics.chunks;
  for (const page of [b, a]) {
    await page.locator('.transfer-options summary').click();
    await page.locator('.transfer-settings input[type=checkbox]').check();
    await wait(800);
    await peer(a, 'Z').waitFor();
    await offer(a, b, data);
    await a.getByText(/无法直连/).waitFor();
    await exact(b, '传输已取消').waitFor();
    assert.equal(metrics.chunks, chunks);
  }
  console.log('PASS receiver-only and both LAN-only, no relay traffic');
} finally {
  await browser.close();
}
