import { fail } from './db.js';
import ip from 'ipaddr.js';
import { RULE_TYPES, type Kind } from './contract.js';
export function hostname(input: string) {
  const text = input.trim();
  if (ip.isValid(text) || ip.isValidCIDR(text)) return text;
  if (!/^https?:\/\//i.test(text) && !/^([\p{L}\p{N}_-]+\.)+[\p{L}\p{N}-]+[?:/#]/u.test(text)) return text;
  const url = /^https?:\/\//i.test(text) ? text : 'https://' + text;
  return URL.canParse(url) ? new URL(url).hostname.replace(/^\[|\]$|\.$/g, '') : text;
}

export type Entry = { type: Kind; value: string };
export const signature = (r: Entry) => r.type + ',' + r.value.toLowerCase();
const dnsName = /^(?=.{1,253}$)[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)*$/u;
export function parseRule(raw: string, hint?: Kind): Entry | null {
  let value = raw.trim(),
    type = hint;
  if (!value || value.length > 1024 || /[\r\n\0]/.test(value)) return null;
  if (!type && value.includes(',')) {
    const [kind, field] = value.split(',');
    type = kind.trim().toUpperCase() as Kind;
    if (!RULE_TYPES.includes(type)) return null;
    value = field.trim();
  }
  if (
    (!type || type === 'DOMAIN' || type === 'DOMAIN-SUFFIX') &&
    /^(?:https?:\/\/|[^/ ]+\.[a-z]+[/:?])/i.test(value) &&
    !ip.isValidCIDR(value)
  )
    value = hostname(value);
  if (!value || value.includes(',') || /^[#;]/.test(value)) return null;
  if (!type) {
    if (ip.isValid(value) || ip.isValidCIDR(value)) type = value.includes(':') ? 'IP-CIDR6' : 'IP-CIDR';
    else if (/\.(exe|app|bin|dll)$/i.test(value)) type = 'PROCESS-NAME';
    else type = 'DOMAIN-SUFFIX';
  }
  if (type === 'DOMAIN' || type === 'DOMAIN-SUFFIX') {
    value = value
      .replace(/^(?:\+\.|\*\.|\.)/, '')
      .replace(/\.$/, '')
      .toLowerCase();
    if (!dnsName.test(value) || /^[\d.]+$/.test(value)) return null;
  } else if (type.includes('CIDR')) {
    if (ip.isValid(value)) value += value.includes(':') ? '/128' : '/32';
    if (!ip.isValidCIDR(value) || (type !== 'SRC-IP-CIDR' && (type === 'IP-CIDR6') !== value.includes(':')))
      return null;
  } else if (type === 'DOMAIN-REGEX') {
    try {
      new RegExp(value);
    } catch {
      return null;
    }
  } else if (type.endsWith('PORT') || type === 'IP-ASN') {
    if (!/^\d+$/.test(value) || Number(value) > (type === 'IP-ASN' ? 4294967295 : 65535)) return null;
  } else if (!type.startsWith('PROCESS') && /\s/.test(value)) return null;
  return { type, value };
}
export function parseList(text: string, report = false) {
  const unique = new Map<string, Entry>(),
    duplicateValues: string[] = [],
    invalidValues: string[] = [];
  function add(line: string) {
    const raw = line.trim().replace(/^(['"])(.*)\1$/, '$2');
    const r = parseRule(raw);
    if (!r) {
      if (report) invalidValues.push(raw);
      return;
    }
    const key = signature(r);
    if (report && unique.has(key)) duplicateValues.push(r.value);
    unique.set(key, r);
  }
  for (const part of text.split('\n')) {
    const row = part.trim().replace(/\s+#.*$/, '');
    if (!row || /^(?:#|;|\/\/|---|payload:\s*$)/.test(row)) continue;
    if (/^payload:\s*\[/.test(row)) {
      for (const token of row.slice(row.indexOf('[') + 1, -1).match(/"[^"]*"|'[^']*'|[^,\s]+/g) ?? []) add(token);
    } else add(row.replace(/^-\s+/, ''));
  }
  return { rules: [...unique.values()], duplicateValues, invalidValues };
}
export function matcher(input: string) {
  const raw = input.toLowerCase();
  const address = ip.isValid(raw) ? ip.parse(raw) : null;
  if (!raw) fail('请输入测试目标');
  return ({ type, value }: Entry) => {
    const target = value.toLowerCase();
    switch (type) {
      case 'PROCESS-NAME':
      case 'PROCESS-PATH':
        return raw === target;
      case 'DOMAIN':
        return !address && raw === target;
      case 'DOMAIN-SUFFIX':
        return !address && (raw === target || raw.endsWith('.' + target));
      case 'DOMAIN-KEYWORD':
        return !address && raw.includes(target);
      case 'IP-CIDR':
      case 'IP-CIDR6': {
        if (!address) return false;
        const [net, width] = ip.parseCIDR(value);
        return net.kind() === address.kind() && address.match(net, width);
      }
      default:
        return false;
    }
  };
}
