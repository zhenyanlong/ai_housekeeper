interface AllowedUrl {
  scheme: string;
  host: string;
  port: string;
  path: string;
}

interface BridgeRules {
  urlPermissionList: AllowedUrl[];
}

interface BridgePermission {
  javascriptProxyPermission: BridgeRules;
}

export class ServerOrigin {
  private static ipv6(raw: string): string {
    // Normalize before displaying the address and comparing it with ArkWeb navigation URLs.
    const halves = raw.split('::');
    if (halves.length > 2) return '';
    const left: string[] = halves[0] ? halves[0].split(':') : [];
    const right: string[] = halves[1] ? halves[1].split(':') : [];
    const size = left.length + right.length;
    if (halves.length === 1 ? size !== 8 : size >= 8) return '';
    while (left.length + right.length < 8) left.push('0');
    const parts = left.concat(right);
    if (parts.some((p: string) => !/^[0-9a-f]{1,4}$/.test(p))) return '';
    const groups = parts.map((p: string) => parseInt(p, 16).toString(16));
    let start = -1;
    let longest = 1;
    let run = 0;
    for (let i = 0; i < groups.length; ++i) {
      run = groups[i] === '0' ? run + 1 : 0;
      if (run > longest) {
        longest = run;
        start = i - run + 1;
      }
    }
    if (longest === 8) return '';
    return start < 0 ? groups.join(':') :
      groups.slice(0, start).join(':') + '::' + groups.slice(start + longest).join(':');
  }

  static parse(input: string): string {
    // The scheme is optional only in the native editor. Page navigation must be HTTPS.
    let value = input.trim().toLowerCase();
    if (value.length > 4096) return '';
    if (/^[a-f0-9:]+\/?$/.test(value) && value.split(':').length > 2) {
      value = '[' + value.replace(/\/$/, '') + ']';
    }
    const match = /^(?:https:\/\/)?([a-z0-9.-]{1,253}|\[[a-f0-9:]{2,39}\])(?::([1-9][0-9]{0,4}))?\/?$/.exec(value);
    if (!match || Number(match[2]) > 65535) return '';
    const suffix = match[2] && match[2] !== '443' ? ':' + match[2] : '';
    if (match[1].startsWith('[')) {
      const host = ServerOrigin.ipv6(match[1].slice(1, -1));
      return host ? 'https://[' + host + ']' + suffix : '';
    }
    if (match[1] === '0.0.0.0' || match[1] === '255.255.255.255') return '';
    const parts = match[1].split('.');
    if (parts.length < 2 && match[1] !== 'localhost') return '';
    if (parts.some((part: string) => !/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(part))) return '';
    if (/^(?:0x[0-9a-f]*|\d+)$/.test(parts[parts.length - 1])) {
      if (parts.length !== 4 || parts.some((p: string) => !/^(0|[1-9]\d{0,2})$/.test(p) || Number(p) > 255)) return '';
    }
    return 'https://' + match[1] + suffix;
  }

  static permission(origin: string): string {
    const address = origin.slice('https://'.length);
    const separator = address.indexOf(':', address.indexOf(']') + 1);
    const host = separator < 0 ? address : address.slice(0, separator);
    const port = separator < 0 ? '443' : address.slice(separator + 1);
    const allowed: AllowedUrl = { scheme: 'https', host: host, port: port, path: '' };
    const rules: BridgePermission = { javascriptProxyPermission: { urlPermissionList: [allowed] } };
    return JSON.stringify(rules);
  }

  static allows(origin: string, target: string): boolean {
    if (!origin || target.includes('\\')) return false;
    return target === origin || target.startsWith(origin + '/');
  }
}
