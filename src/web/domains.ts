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
