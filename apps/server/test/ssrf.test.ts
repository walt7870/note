import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { isPublicAddress, checkUrl, safeFetch, BlockedError } from '../src/netguard.ts';
import type { Resolver } from '../src/netguard.ts';

test('内网、回环、链路本地等地址判定为非公网', () => {
  const blocked = [
    '127.0.0.1', '127.1.2.3', '10.0.0.1', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254',
    '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '198.18.0.1',
    '::1', '::', 'fe80::1', 'fc00::1', 'fd12:3456::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1',
    '::ffff:7f00:1', '2001:db8::1', '64:ff9b::7f00:1', 'fe80::1%eth0', 'not-an-ip',
  ];
  for (const ip of blocked) assert.equal(isPublicAddress(ip), false, ip);
  for (const ip of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8']) {
    assert.equal(isPublicAddress(ip), true, ip);
  }
});

test('链接预检：协议、IP 字面量、内部主机名、带凭据', () => {
  for (const u of [
    'file:///etc/passwd',
    'ftp://example.com/',
    'gopher://example.com/',
    'http://127.0.0.1/',
    'http://[::1]/',
    'http://169.254.169.254/latest/meta-data',
    'http://0.0.0.0:8080/',
    'http://localhost/',
    'http://foo.localhost/',
    'http://user:pw@example.com/',
    'http://2130706433/', // 十进制写法的 127.0.0.1，URL 解析后规范化为 127.0.0.1
    'http://0x7f.0.0.1/',
  ]) {
    assert.throws(() => checkUrl(u), BlockedError, u);
  }
  assert.equal(checkUrl('https://example.com/a').hostname, 'example.com');
});

const fakeResolver =
  (map: Record<string, string>): Resolver =>
  async (host) => {
    const ip = map[host];
    if (!ip) throw new Error('ENOTFOUND ' + host);
    return [{ address: ip, family: ip.includes(':') ? 6 : 4 }];
  };

test('DNS 解析到内网地址时拒绝', async () => {
  await assert.rejects(
    safeFetch('http://evil.example/', { resolve: fakeResolver({ 'evil.example': '10.1.2.3' }) }),
    (err: Error) => err instanceof BlockedError && /10\.1\.2\.3/.test(err.message),
  );
  await assert.rejects(
    safeFetch('http://rebind.example/', { resolve: fakeResolver({ 'rebind.example': '::ffff:127.0.0.1' }) }),
    BlockedError,
  );
});

test('重定向每一跳都重新检查；超过次数、超时、读取上限', async () => {
  const server = http.createServer((req, res) => {
    if (req.url === '/to-metadata') {
      res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data' });
      return res.end();
    }
    if (req.url === '/to-internal-name') {
      res.writeHead(301, { location: 'http://internal.example/admin' });
      return res.end();
    }
    if (req.url === '/to-ok') {
      res.writeHead(302, { location: '/ok' });
      return res.end();
    }
    if (req.url === '/ok') {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end('<title>ok</title>');
    }
    if (req.url?.startsWith('/loop')) {
      res.writeHead(302, { location: '/loop' + Math.random() });
      return res.end();
    }
    if (req.url === '/big') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      return res.end(Buffer.alloc(3 * 1024 * 1024, 97));
    }
    if (req.url === '/slow') return; // 不响应
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  // public.example 解析到测试服务器；放行判断只额外允许 127.0.0.1，模拟一台公网主机
  const opts = {
    resolve: fakeResolver({ 'public.example': '127.0.0.1', 'internal.example': '192.168.0.10' }),
    allowAddress: (ip: string) => ip === '127.0.0.1' || isPublicAddress(ip),
  };
  const base = `http://public.example:${port}`;
  try {
    const ok = await safeFetch(`${base}/to-ok`, opts);
    assert.equal(ok.status, 200);
    assert.equal(ok.url, `${base}/ok`);
    assert.equal(ok.body.toString(), '<title>ok</title>');

    await assert.rejects(safeFetch(`${base}/to-metadata`, opts), BlockedError);
    await assert.rejects(safeFetch(`${base}/to-internal-name`, opts), BlockedError);
    await assert.rejects(safeFetch(`${base}/loop`, opts), /重定向超过 5 次/);

    const big = await safeFetch(`${base}/big`, opts);
    assert.equal(big.body.length, 1024 * 1024);
    assert.equal(big.truncated, true);

    await assert.rejects(safeFetch(`${base}/slow`, { ...opts, timeoutMs: 200 }), /超时/);

    // 默认放行规则下，本机测试服务器本身也会被拒绝
    await assert.rejects(safeFetch(`http://127.0.0.1:${port}/ok`), BlockedError);
    await assert.rejects(safeFetch(`${base}/ok`, { resolve: opts.resolve }), BlockedError);
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
});
