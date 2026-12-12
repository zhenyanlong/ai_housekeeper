/**
 * Parse an address entered by a person, never a redirect parameter.
 * Both the web page and Windows launcher use the canonical origin for confirmation.
 * @param {string} input
 * @returns {string}
 */
export function normalizeServerAddress(input) {
  if (typeof input !== 'string' || !input.trim()) throw new Error('请输入服务器 IP 或域名');
  const value = input.trim();
  // A URL parser would silently discard some of these, including dot segments.
  if (value.length > 1024 || /[\s\p{C}\\@%?#]/u.test(value)) {
    throw new Error('仅填写服务器地址和端口，请去掉账号、参数或特殊字符');
  }
  const scheme = value.match(/^https?:\/\//i)?.[0];
  let authority = value.slice(scheme?.length ?? 0).replace(/\/$/, '');
  if (authority.includes('/')) throw new Error('请填写 HTTPS 根地址，去掉路径');
  if (!scheme && /^[0-9a-f:.]+$/i.test(authority) && authority.split(':').length > 2) {
    authority = '[' + authority + ']';
  }
  const parts = authority.match(/^(\[[\da-f:.]+\]|[^:]+)(?::(\d{1,5}))?$/i);
  if (!parts) throw new Error('请检查地址和端口，IPv6 带端口时请加方括号');
  if (parts[2] && (parts[2].startsWith('0') || Number(parts[2]) > 65535)) {
    throw new Error('端口应在 1 到 65535 之间，请勿以 0 开头');
  }
  let url;
  try {
    url = new URL((scheme || 'https://') + authority);
  } catch {
    throw new Error('服务器 IP 或域名格式不正确');
  }
  const host = url.hostname;
  if (host === '0.0.0.0' || host === '[::]' || host === '255.255.255.255') {
    throw new Error('请使用具体的服务器 IP 或域名');
  }
  if (/^[\d.]+$/.test(host)) {
    // Avoid browser-specific expansion of short, hexadecimal or octal addresses.
    if (host !== parts[1]) throw new Error('请使用完整的十进制 IPv4 地址');
  } else if (!host.startsWith('[') && host !== 'localhost') {
    if (host.length > 253 || !host.includes('.') ||
        host.split('.').some(label => !/^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(label))) {
      throw new Error('请填写完整域名或 IP 地址');
    }
  }
  if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(host)) {
    throw new Error('远程服务器需要 HTTPS，仅本机开发可使用 HTTP');
  }
  return url.origin;
}
