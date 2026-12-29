import { GITHUB_MIRROR_PRESETS, type ApiKeySummary, type RuleSettings } from '../contract.js';
import { useRef, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Download, Pencil, Plus, Trash2, Upload } from 'lucide-react';
import { CopyButton, Dialog, ErrorLine, request, useChange, values } from './common.js';

function QuickAccess({ url, close }: { url: string; close: () => void }) {
  const [tab, setTab] = useState('浏览器扩展');
  const panel = url.replace(/\/api\/quick-add$/, '');
  const destination = panel + '/admin?quickAdd=';
  const bookmark = `javascript:(()=>{if(/^https?:/.test(location.protocol)&&location.hostname)window.open(${JSON.stringify(destination)}+encodeURIComponent(location.hostname)+'#rules','_blank','noreferrer')})()`;
  const example = JSON.stringify(
    {
      target: 'https://m.bilibili.com',
      category: '个人直连',
      rootDomain: true,
      replaceConflicts: false,
      note: 'iOS 快捷指令',
    },
    null,
    2,
  );
  return (
    <Dialog title="快捷接入" close={close}>
      <div className="stack quick-access">
        <div className="format-tabs">
          {['浏览器扩展', '浏览器书签', 'iOS 快捷指令'].map((name) => (
            <button key={name} aria-pressed={tab === name} onClick={() => setTab(name)}>
              {name}
            </button>
          ))}
        </div>
        {tab === '浏览器扩展' ? (
          <>
            <p>
              推荐 Chrome 和 Edge 用户安装。浏览网站时点右上角的扩展图标，填了 API Key
              就能直接加规则，留空则打开面板帮你填好域名。
            </p>
            <div>
              <div className="line">
                面板地址
                <div className="right">
                  <CopyButton text={panel} label="复制地址" />
                </div>
              </div>
              <code className="quick-url">{panel}</code>
            </div>
            <ol aria-label="浏览器扩展">
              <li>
                打开
                <a href="https://github.com/XVVLN/proxy-rules-management" target="_blank" rel="noopener noreferrer">
                  项目仓库
                </a>
                ，点「Code → Download ZIP」。解压后找到 <code>extension</code> 文件夹，保留在固定位置。
              </li>
              <li>
                在地址栏输入 <code>edge://extensions</code>（Edge）或 <code>chrome://extensions</code>
                （Chrome），按回车，打开「开发人员模式」或「开发者模式」。
              </li>
              <li>
                Edge 点「加载解压缩的扩展」，Chrome 点「加载已解压的扩展程序」，选中 <code>extension</code> 文件夹。
              </li>
              <li>
                点地址栏右侧的拼图图标，选「Proxy Rules Management」，粘贴上方地址。API Key
                可留空，也可在本页点「生成」并复制密钥填入。点「保存设置」，如有提示，允许访问自己的面板。
              </li>
            </ol>
          </>
        ) : tab === '浏览器书签' ? (
          <>
            <p>不用装插件，把浏览器的一个收藏项改成“一键加规则”按钮，点它就会自动打开面板并填好当前网站域名。</p>
            <div>
              <div className="line">
                书签代码
                <div className="right">
                  <CopyButton text={bookmark} label="复制代码" />
                </div>
              </div>
              <code className="quick-url">{bookmark}</code>
            </div>
            <ol aria-label="浏览器书签">
              <li>点上方「复制代码」。</li>
              <li>
                <b>Edge</b> 在地址栏输入 <code>edge://favorites</code>{' '}
                并按回车，或右键收藏夹栏选「管理收藏夹」，再点「添加收藏项」。<b>Chrome</b> 右键书签栏，点「添加网页」。
              </li>
              <li>名称填「加规则」，把代码粘贴到「URL / 网址」栏并保存。</li>
              <li>
                浏览网站时点「加规则」。看不到收藏栏时，可从右上角收藏夹中找到它，或按 ⌘+L / Ctrl+L
                输入「加规则」，选中同名书签并回车。按 ⇧+⌘+B / Ctrl+Shift+B 可常驻显示收藏栏。
              </li>
            </ol>
          </>
        ) : (
          <>
            <div>
              <div className="line">
                <code>POST</code>
                <div className="right">
                  <CopyButton text={url} label="复制地址" />
                </div>
              </div>
              <code className="quick-url">{url}</code>
            </div>
            <div>
              <div className="line">
                JSON 示例
                <div className="right">
                  <CopyButton text={example} label="复制示例" />
                </div>
              </div>
              <pre className="mono">{example}</pre>
            </div>
            <ol aria-label="iOS 快捷指令">
              <li>新建快捷指令，开启「在共享表单中显示」，接收网址。</li>
              <li>
                添加「获取 URL 内容」，粘贴上方地址，方法选 <code>POST</code>。
              </li>
              <li>
                在请求头添加 <code>Authorization</code>，值填 <code>Bearer 你的密钥</code>。
              </li>
              <li>
                请求体选 JSON，将 <code>target</code> 设为「快捷指令输入」，<code>category</code>{' '}
                填已有分类名。读取返回的 <code>message</code> 并显示通知。
              </li>
            </ol>
          </>
        )}
      </div>
    </Dialog>
  );
}
function ApiKeys() {
  const [quick, setQuick] = useState(false);
  const query = useQuery({
    queryKey: ['keys'],
    queryFn: () => request<{ keys: ApiKeySummary[]; quickAddUrl: string }>('api-keys'),
  });
  const [editing, setEditing] = useState<ApiKeySummary | 'new'>();
  const [token, setToken] = useState('');
  const save = useChange<{ apiKey?: string }>((result) => {
    if (result.apiKey) setToken(result.apiKey);
    setEditing(undefined);
  });
  return (
    <section>
      <div className="line">
        <strong>API Key</strong>
        <button className="right" disabled={!query.data} onClick={() => setQuick(true)}>
          快捷接入
        </button>
        <button
          onClick={() => {
            save.reset();
            setEditing('new');
          }}
        >
          <Plus />
          生成
        </button>
      </div>
      {quick && query.data && <QuickAccess url={query.data.quickAddUrl} close={() => setQuick(false)} />}
      {query.data?.keys.map((k) => (
        <div className="line" key={k.id}>
          <code>{k.keyPrefix}</code>
          <span>{k.note}</span>
          <div className="tools">
            <button
              className="icon"
              aria-label="修改备注"
              onClick={() => {
                save.reset();
                setEditing(k);
              }}
            >
              <Pencil />
            </button>
            <button
              className="icon"
              aria-label="撤销密钥"
              onClick={() => {
                if (confirm('撤销 ' + k.keyPrefix + '？')) save.mutate({ path: 'api-keys/' + k.id, method: 'DELETE' });
              }}
            >
              <Trash2 />
            </button>
          </div>
        </div>
      ))}
      {!editing && <ErrorLine error={save.error || query.error} />}
      {editing && (
        <Dialog title={editing === 'new' ? '生成 API Key' : '修改备注'} close={() => setEditing(undefined)}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              save.mutate({
                path: editing === 'new' ? 'api-keys' : 'api-keys/' + editing.id,
                method: editing === 'new' ? 'POST' : 'PATCH',
                body: values(e.currentTarget),
              });
            }}
          >
            <label>
              备注
              <input autoFocus name="note" maxLength={80} defaultValue={editing === 'new' ? '' : editing.note} />
            </label>
            <ErrorLine error={save.error} />
            <button disabled={save.isPending} className="primary">
              确认
            </button>
          </form>
        </Dialog>
      )}
      {token && (
        <Dialog title="密钥仅显示一次" close={() => setToken('')}>
          <div className="stack">
            <code>{token}</code>
            <CopyButton text={token} />
          </div>
        </Dialog>
      )}
    </section>
  );
}
function PasswordForm() {
  const change = useMutation({
    mutationFn: async ({ currentPassword, newPassword, confirmPassword }: Record<string, string>) => {
      if (newPassword !== confirmPassword) throw new Error('两次输入的新密码不一致。');
      await request('auth/password', 'POST', { currentPassword, newPassword });
    },
    onSuccess: () => {
      window.setTimeout(() => location.replace('/admin/login'), 1200);
    },
  });
  return (
    <section>
      <strong>登录密码</strong>
      <form
        className="password-form"
        onChange={() => change.reset()}
        onSubmit={(e) => {
          e.preventDefault();
          change.mutate(values(e.currentTarget));
        }}
      >
        <label>
          当前密码
          <input type="password" name="currentPassword" autoComplete="current-password" required />
        </label>
        <label>
          新密码
          <input
            type="password"
            name="newPassword"
            autoComplete="new-password"
            minLength={8}
            placeholder="至少 8 位"
            required
          />
        </label>
        <label>
          确认新密码
          <input type="password" name="confirmPassword" autoComplete="new-password" minLength={8} required />
        </label>
        <ErrorLine error={change.error} />
        <div className="actions">
          {change.isSuccess ? (
            <span role="status">密码已修改，请重新登录。</span>
          ) : (
            <button className="primary" disabled={change.isPending}>
              修改密码
            </button>
          )}
        </div>
      </form>
    </section>
  );
}
export function Settings({ settings }: { settings: RuleSettings }) {
  const [proxy, setProxy] = useState<string>();
  const save = useChange(() => setProxy(undefined));
  const [mirror, setMirror] = useState(settings.githubMirrorUrl);
  const file = useRef<HTMLInputElement>(null);
  const backup = useMutation({
    mutationFn: async () => {
      const data = await request('backup');
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
      link.download = 'proxy-rules-management-' + new Date().toISOString().slice(0, 10) + '.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    },
  });
  const restore = useMutation({
    mutationFn: async (input: File) => {
      const payload = JSON.parse(await input.text());
      const summary = await request<{ categories: number; rules: number; sources: number }>(
        'backup/validate',
        'POST',
        payload,
      );
      if (
        confirm(
          '覆盖当前数据并恢复 ' +
            summary.categories +
            ' 个分类、' +
            summary.rules +
            ' 条规则、' +
            summary.sources +
            ' 个来源？',
        )
      ) {
        await request('backup', 'PUT', payload);
        location.reload();
      }
    },
  });
  return (
    <div className="settings">
      <form
        onChange={() => save.reset()}
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate({
            path: 'settings',
            method: 'PATCH',
            body: { ...values(e.currentTarget), upstreamProxyUrl: proxy },
          });
        }}
      >
        <label>
          站点地址
          <input
            className="mono"
            type="url"
            name="baseUrl"
            placeholder={location.origin}
            defaultValue={settings.baseUrl}
          />
        </label>
        <label>
          GitHub 镜像
          <input
            className="mono"
            name="githubMirrorUrl"
            placeholder="留空使用原地址，如 https://fastly.jsdelivr.net"
            value={mirror}
            onChange={(e) => setMirror(e.target.value)}
          />
        </label>
        <div className="mirror-pills">
          {GITHUB_MIRROR_PRESETS.map((url) => (
            <button
              key={url}
              type="button"
              className="chip"
              onClick={() => {
                setMirror(url);
                save.reset();
              }}
            >
              {new URL(url).hostname}
            </button>
          ))}
          {mirror && (
            <button
              type="button"
              className="chip"
              onClick={() => {
                setMirror('');
                save.reset();
              }}
            >
              清空
            </button>
          )}
        </div>
        <div className="proxy-field">
          <div className="line">
            <label htmlFor="upstream-proxy">上游代理</label>
            {settings.upstreamProxyConfigured && (
              <button
                type="button"
                className="chip right"
                disabled={save.isPending}
                onClick={() => {
                  setProxy(proxy === '' ? undefined : '');
                  save.reset();
                }}
              >
                {proxy === '' ? '撤销清除' : '清除代理'}
              </button>
            )}
          </div>
          <input
            id="upstream-proxy"
            className="mono"
            type="url"
            autoComplete="off"
            disabled={save.isPending}
            value={proxy ?? ''}
            onChange={(e) => setProxy(e.target.value || undefined)}
            placeholder={
              proxy === ''
                ? '保存后清除代理'
                : settings.upstreamProxyConfigured
                  ? '已配置，输入新地址可替换'
                  : '如 http://127.0.0.1:7897'
            }
          />
        </div>
        <ErrorLine error={save.error} />
        <div className="actions">
          <button disabled={save.isPending} className="primary">
            {save.isSuccess ? '已保存' : '保存'}
          </button>
        </div>
      </form>
      <PasswordForm />
      <ApiKeys />
      <section>
        <div className="line">
          <strong>JSON 备份</strong>
          <div className="tools">
            <button disabled={backup.isPending} onClick={() => backup.mutate()}>
              <Download />
              导出
            </button>
            <button disabled={restore.isPending} onClick={() => file.current?.click()}>
              <Upload />
              恢复
            </button>
          </div>
        </div>
        <input
          ref={file}
          hidden
          type="file"
          accept=".json"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) restore.mutate(f);
            e.target.value = '';
          }}
        />
        <ErrorLine error={backup.error || restore.error} />
      </section>
    </div>
  );
}
