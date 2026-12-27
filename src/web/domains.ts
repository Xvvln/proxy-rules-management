export function extract(input: string) {
  const value = input.trim();
  const explicit = /^https?:\/\//i.test(value);
  if (!explicit) {
    if (/^(?:\d{1,3}\.){3}\d{1,3}\/\d+$/.test(value) || /^[^/:?#]+\.(exe|app|bin|dll)$/i.test(value)) return value;
    if (!/^(?:[\p{L}\p{N}-]+\.)+[\p{L}\p{N}-]+\.?(?::\d+)?(?:[/?#]|$)/u.test(value)) return value;
  }
  const url = explicit ? value : 'https://' + value;
  return URL.canParse(url) ? new URL(url).hostname.replace(/^\[|\]$|\.$/g, '') : value;
}

export function rawGithubUrl(input: string) {
  const url = input.trim();
  const match = /^https?:\/\/github\.com\/([^/?#]+\/[^/?#]+)\/blob\/([^/?#]+\/[^?#]+)(?:[?#].*)?$/i.exec(url);
  return match ? 'https://raw.githubusercontent.com/' + match[1] + '/' + match[2] : url;
}

export function parentDomain(host: string) {
  const labels = host.toLowerCase().split('.');
  if (labels.length < 3 || /^\d+$/.test(labels.at(-1)!)) return '';
  const suffix = labels.slice(-2).join('.');
  const compound =
    /^(?:co|com|org|net|edu|gov|ac|or|ne|go|mil|id|gen|nom)\.[a-z]{2}$/.test(suffix) ||
    [
      'github.io',
      'pages.dev',
      'workers.dev',
      'vercel.app',
      'netlify.app',
      'appspot.com',
      'blogspot.com',
      'cloudfront.net',
    ].includes(suffix);
  const size = compound ? 3 : 2;
  return labels.length > size ? labels.slice(-size).join('.') : '';
}
