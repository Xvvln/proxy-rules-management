'use strict';

const $ = (id) => document.getElementById(id);
const storage = chrome.storage.local;
const target = $('target');
const submit = $('submit');
const statusLine = $('status');
const footer = document.querySelector('footer');
let config;
let replace = false;
let busy = false;

// Keep this small suffix list aligned with src/contract.ts.
function parentDomain(host) {
  const labels = host.toLowerCase().split('.');
  if (labels.length < 3 || /^\d+$/.test(labels.at(-1))) return '';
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

function panelAddress(text) {
  const url = /^https?:\/\//i.test(text) && URL.canParse(text) ? new URL(text) : null;
  if (!url || url.hostname.includes('*') || url.username || url.password) {
    throw new Error('请填写以 https:// 或 http:// 开头的面板地址。');
  }
  return url.origin + url.pathname.replace(/\/admin(?:\/login)?\/?$/, '').replace(/\/+$/, '');
}

function hostname(text) {
  const value = text.trim();
  if (!value || /^(?!https?:)[a-z][a-z0-9+.-]*:\/\//i.test(value)) return '';
  const address = /^https?:\/\//i.test(value) ? value : 'https://' + value;
  if (!URL.canParse(address)) return '';
  const url = new URL(address);
  return url.username || url.password ? '' : url.hostname.replace(/\.$/, '');
}

async function request({ panelUrl, apiKey }, path, body) {
  const response = await fetch(panelUrl + '/api/' + path, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + apiKey, ...(body && { 'Content-Type': 'application/json' }) },
    body: JSON.stringify(body),
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(12000),
  });
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error || '面板请求失败'), { status: response.status });
  return data;
}

async function loadCategories(settings) {
  const { data } = await request(settings, 'rulesets?summary=1');
  return data.categories.map(({ id, name }) => ({ id, name }));
}

function message(error) {
  if (error.name === 'TimeoutError') return '连接超时，请检查面板地址。';
  if (error instanceof TypeError || error instanceof SyntaxError) return '无法连接面板，请核对地址和访问权限。';
  return error.message;
}

function update() {
  const root = parentDomain(hostname(target.value));
  $('root').hidden = !root;
  const name = document.createElement('span');
  name.textContent = root;
  $('root').replaceChildren('使用主域名 ', name);
  submit.textContent = !config.apiKey ? '去面板添加' : replace ? '覆盖同名规则并加入' : '加入规则';
  submit.disabled = busy || !!(config.apiKey && !config.categoryId);
  $('toggle').disabled = busy;
  $('choices').disabled = busy;
  target.disabled = busy;
  $('root').disabled = busy;
  $('settings').querySelector('button').disabled = busy;
}

function resetAction() {
  replace = false;
  statusLine.textContent = '';
  update();
}

function renderCategories() {
  const { categories, apiKey } = config;
  if (!categories.some((c) => c.id === config.categoryId)) config.categoryId = categories[0]?.id || '';
  $('choices').hidden = !apiKey || !categories.length;
  $('categories').replaceChildren(
    ...categories.map(({ id, name }) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = name;
      button.setAttribute('aria-pressed', String(id === config.categoryId));
      button.addEventListener('click', async () => {
        config.categoryId = id;
        resetAction();
        renderCategories();
        await storage.set({ categoryId: id });
      });
      return button;
    }),
  );
  update();
  if (apiKey && !categories.length) statusLine.textContent = '请先打开管理面板，新建一个分类。';
}

function showSettings(edit) {
  $('settings').hidden = !edit;
  $('add').hidden = footer.hidden = edit;
  $('toggle').hidden = !config.panelUrl;
  $('toggle').textContent = edit ? '返回' : '设置';
  resetAction();
  if (edit) {
    $('panel').value = config.panelUrl;
    $('key').value = config.apiKey;
  } else {
    $('host').textContent = new URL(config.panelUrl).host;
    renderCategories();
  }
}

$('toggle').addEventListener('click', () => showSettings($('settings').hidden));
$('panel').addEventListener('input', () => {
  if ($('key').value === config.apiKey) $('key').value = '';
});
target.addEventListener('input', resetAction);
$('root').addEventListener('click', () => {
  target.value = parentDomain(hostname(target.value));
  resetAction();
});
$('open').addEventListener('click', async () => {
  await chrome.tabs.create({ url: config.panelUrl + '/admin' });
});

function permission(settings) {
  return settings.apiKey ? new URL(settings.panelUrl).origin + '/*' : '';
}
$('settings').addEventListener('submit', async (event) => {
  event.preventDefault();
  const old = permission(config);
  let granted = '';
  try {
    const panelUrl = panelAddress($('panel').value.trim());
    const apiKey = $('key').value.trim();
    const next = {
      panelUrl,
      apiKey,
      categories: [],
      categoryId: panelUrl === config.panelUrl ? config.categoryId : '',
    };
    busy = true;
    statusLine.textContent = '';
    update();
    if (apiKey) {
      // Keep the permission request in the user's submit gesture.
      const origin = new URL(panelUrl).origin + '/*';
      const allowed = await chrome.permissions.request({ origins: [origin] });
      if (!allowed) throw new Error('未授权。可清空 API Key，改用面板添加。');
      granted = origin;
      statusLine.textContent = '正在验证面板…';
      next.categories = await loadCategories(next);
    }
    await storage.set(next);
    config = next;
    showSettings(false);
    if (old && old !== granted) await chrome.permissions.remove({ origins: [old] });
  } catch (error) {
    statusLine.textContent = message(error);
    if (granted && granted !== permission(config)) await chrome.permissions.remove({ origins: [granted] });
  } finally {
    busy = false;
    update();
  }
});

$('add').addEventListener('submit', async (event) => {
  event.preventDefault();
  const host = hostname(target.value);
  if (!host) {
    statusLine.textContent = '请输入有效的网站域名。';
    return;
  }
  target.value = host;
  if (!config.apiKey) {
    await chrome.tabs.create({ url: config.panelUrl + '/admin?quickAdd=' + encodeURIComponent(host) + '#rules' });
    return;
  }
  busy = true;
  update();
  statusLine.textContent = '正在添加…';
  try {
    const result = await request(config, 'quick-add', {
      target: host,
      category: config.categoryId,
      rootDomain: false,
      replaceConflicts: replace,
      note: '浏览器扩展',
    });
    replace = false;
    statusLine.textContent = result.message;
  } catch (error) {
    replace = error.status === 409;
    statusLine.textContent = message(error);
  } finally {
    busy = false;
    update();
  }
});

async function init() {
  config = await storage.get({ panelUrl: '', apiKey: '', categories: [], categoryId: '' });
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (/^https?:\/\//i.test(tab?.url || '')) target.value = new URL(tab.url).hostname;
  showSettings(!config.panelUrl);
  if (!config.apiKey) return;
  const current = config;
  try {
    const categories = await loadCategories(current);
    if (config !== current || busy) return;
    current.categories = categories;
    await storage.set({ categories });
    if ($('settings').hidden && !busy && !replace) {
      statusLine.textContent = '';
      renderCategories();
    }
  } catch (error) {
    if (config === current && $('settings').hidden && !busy && !replace) statusLine.textContent = message(error);
  }
}
void init();
