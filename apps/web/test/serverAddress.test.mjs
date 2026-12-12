import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeServerAddress as normalize } from '../src/components/serverAddress.mjs';

test('IP, domain, scheme and port inputs yield canonical origins', () => {
  for (const [value, expected] of [
    [' 192.168.1.10 ', 'https://192.168.1.10'],
    ['203.0.113.15:8443', 'https://203.0.113.15:8443'],
    ['House.Example.org:443/', 'https://house.example.org'],
    ['HTTPS://House.Example.org:9443/', 'https://house.example.org:9443'],
    ['例子.测试', 'https://xn--fsqu00a.xn--0zwm56d'],
    ['2001:db8::1', 'https://[2001:db8::1]'],
    ['[2001:db8::2]:4433', 'https://[2001:db8::2]:4433'],
    ['localhost:3100', 'https://localhost:3100'],
    ['http://localhost:3100', 'http://localhost:3100'],
    ['http://127.0.0.1:5173/', 'http://127.0.0.1:5173'],
    ['http://[::1]:3100', 'http://[::1]:3100'],
  ]) {
    assert.equal(normalize(value), expected);
    assert.equal(normalize(expected), expected);
  }
});

test('rejects credentials, paths, query strings and opaque or misleading URLs', () => {
  for (const value of [
    null, 42, '', '  ', 'ftp://home.example.org', 'javascript:alert(1)', 'file:///server',
    '//home.example.org', 'https:///home.example.org', 'https://@home.example.org',
    'user:pass@home.example.org', 'home.example.org/?a=1', 'home.example.org#code',
    'home.example.org/..', 'home.example.org/.', 'home.example.org//', 'home.example.org/%2E',
    'home.example.org/login', 'https://home.example.org\\path', 'home.exa\tmple.org',
    'home.example.org?', 'home.example.org#', 'bad..example.org', '-bad.example.org',
    'home.example.org:0', 'home.example.org:0443', 'home.example.org:65536', 'home.example.org:', 'home.example.org:abc',
    '999.1.1.1', '0.0.0.0', '[::]', '127.1', '2130706433', '0177.0.0.1', '0x7f000001',
    'http://example.org', 'http://localhost.example.org', 'http://192.168.1.4', 'http://[2001:db8::1]',
  ]) assert.throws(() => normalize(value), Error, String(value));
});
