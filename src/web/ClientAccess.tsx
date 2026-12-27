import {
  defaultTarget,
  type ClashSubscription,
  type ShadowrocketConfig,
  type ShadowrocketSubscription,
  type RuleCategory,
} from '../contract.js';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, Download, Smartphone } from 'lucide-react';
import { CopyButton, ErrorLine, request } from './common.js';
import './client-access.css';

const clients = ['Clash Verge Rev', 'Shadowrocket', 'FlClash'] as const;
type Client = (typeof clients)[number];
type Subscription = ClashSubscription | ShadowrocketSubscription;
type Config = ShadowrocketConfig & { interval?: number };
const intervals = new Map([
  [900, '15 分钟'],
  [1800, '30 分钟'],
  [3600, '1 小时'],
  [21600, '6 小时'],
]);

function PolicyInput({
  label,
  value,
  proxy,
  allowKeep = false,
  onChange,
}: {
  label: string;
  value: string;
  proxy: 'AUTO' | 'PROXY';
  allowKeep?: boolean;
  onChange: (value: string) => void;
}) {
  const [typing, setTyping] = useState(false);
  const custom =
    typing || !(value === proxy || value === 'DIRECT' || value === 'REJECT' || (allowKeep && value === ''));
  const short = !custom && (value === 'AUTO' ? 'AUTO·主策略组' : value === '' ? '保留原规则' : '');
  return (
    <div className="policy-input">
      <div className={short ? 'short-policy' : undefined}>
        <select
          aria-label={label + '出口'}
          className="mono"
          value={custom ? 'custom' : value}
          onChange={(e) => {
            const next = e.target.value;
            setTyping(next === 'custom');
            onChange(next === 'custom' ? '' : next);
          }}
        >
          <option value={proxy}>{proxy === 'AUTO' ? 'AUTO（自动识别主节点组）' : 'PROXY'}</option>
          <option>DIRECT</option>
          <option>REJECT</option>
          {allowKeep && <option value="">留空（保留原订阅规则）</option>}
          <option value="custom">自定义策略组</option>
        </select>
        {short && (
          <span className="mono" aria-hidden="true">
            {short}
          </span>
        )}
      </div>
      {custom && (
        <input
          className="mono"
          aria-label={label + '自定义策略组'}
          placeholder="策略组名"
          required
          value={value}
          autoCapitalize="none"
          onChange={(e) => {
            setTyping(true);
            onChange(e.target.value);
          }}
        />
      )}
    </div>
  );
}

function download(text: string, filename: string) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function Output({
  client,
  data,
  dirty,
  pending,
}: {
  client: Client;
  data: Subscription;
  dirty: boolean;
  pending: boolean;
}) {
  const [yaml, setYaml] = useState(false);
  const blocked = dirty || pending;
  const fl = client === 'FlClash';
  const sr = 'preview' in data;
  const url = sr ? data.url : yaml ? data.yamlUrl : data.scriptUrl;
  const text = sr ? data.preview : yaml ? data.yaml : data.script;
  const label = sr ? '完整配置订阅链接' : fl ? (yaml ? '远程规则片段链接' : '远程覆写脚本链接') : '远程扩展脚本链接';
  const guide = sr
    ? [
        '点击一键导入，或将链接粘贴到「配置 → ＋」。',
        '选择下载的文件，点击「使用配置」。',
        '回到首页，将「全局路由」切为「配置」。',
      ]
    : fl
      ? yaml
        ? [
            '复制规则片段，将 PROXY 换为已有策略组名。',
            '将规则提供者和规则合并到现有配置。',
            '切到「规则」模式，规则集按间隔刷新。',
          ]
        : [
            '在「覆写」中新建脚本，粘贴代码并保存。',
            '将覆写脚本绑定到现有节点配置。',
            '切到「规则」模式，规则集按间隔刷新。',
          ]
      : [
          '复制远程脚本链接或脚本代码。',
          '新建远程 Script 并绑定订阅，或将代码粘贴到订阅扩展脚本。',
          '保存并将代理模式切为「规则」。',
        ];
  return (
    <div className="client-output">
      {fl && (
        <div className="format-tabs">
          {['覆写脚本 (JS)', '规则片段 (YAML)'].map((item, i) => (
            <button key={item} aria-pressed={yaml === Boolean(i)} onClick={() => setYaml(Boolean(i))}>
              {item}
            </button>
          ))}
        </div>
      )}
      {url ? (
        <div className="client-link">
          <span>{label}</span>
          <div>
            <input className="mono" aria-label={label} readOnly value={url} onFocus={(e) => e.target.select()} />
            <CopyButton text={url} disabled={blocked} />
          </div>
        </div>
      ) : (
        <small>未配置 RULE_TOKEN，无法生成远程链接或引用私密规则集</small>
      )}
      <div className="delivery-actions">
        {sr ? (
          blocked || !url ? (
            <button className="primary" disabled>
              <Smartphone />
              一键导入小火箭
            </button>
          ) : (
            <a className="primary import-client" href={data.importUrl}>
              <Smartphone />
              一键导入小火箭
            </a>
          )
        ) : (
          <>
            <CopyButton key={label} text={text} label={fl ? '复制代码' : '复制扩展脚本'} primary disabled={blocked} />
            <button disabled={blocked} onClick={() => download(text, yaml ? 'mihomo-rules.yaml' : 'clash-override.js')}>
              <Download />
              {fl ? '下载文件' : '下载 .js'}
            </button>
          </>
        )}
      </div>
      {dirty ? (
        <small role="status">请先保存配置再{sr ? '导入' : '复制或下载'}</small>
      ) : (
        <details className="preview" key={label}>
          <summary>
            <ChevronDown />
            {sr ? '预览配置' : fl ? '预览代码' : '预览脚本'}
          </summary>
          <pre tabIndex={0}>{text}</pre>
        </details>
      )}
      <ol>
        {guide.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
    </div>
  );
}

function Editor({ client, categories, busy }: { client: Client; categories: RuleCategory[]; busy: boolean }) {
  const sr = client === 'Shadowrocket';
  const proxy = sr ? 'PROXY' : 'AUTO';
  const path = 'client-config/' + (sr ? 'shadowrocket' : 'clash');
  const cache = useQueryClient();
  const [draft, setDraft] = useState<Config>();
  const [resetKey, reset] = useState(0);
  const query = useQuery({ queryKey: [path], queryFn: () => request<Subscription>(path), staleTime: 0 });
  const save = useMutation({
    mutationFn: (input: Config) => request<Subscription>(path, 'PUT', input),
    onSuccess(result) {
      cache.setQueryData([path], result);
      setDraft(undefined);
      reset((i) => i + 1);
    },
  });
  if (query.error) return <ErrorLine error={query.error} />;
  if (!query.data) return <div className="empty">加载中…</div>;
  const { config: saved } = query.data;
  const config: Config = draft ?? saved;
  const active = categories.filter((c) => Object.hasOwn(saved.targets, c.id));
  const targets = Object.fromEntries(active.map((c) => [c.id, config.targets[c.id] ?? saved.targets[c.id]]));
  const dirty =
    config.fallback !== saved.fallback ||
    config.directIp !== saved.directIp ||
    config.interval !== ('interval' in saved ? saved.interval : undefined) ||
    active.some((c) => targets[c.id] !== saved.targets[c.id]);
  const pending = save.isPending || busy || query.isFetching;
  const defaults = Object.fromEntries(active.map((c) => [c.id, defaultTarget(c, proxy)]));
  const inferred = active.every((c) => targets[c.id] === defaults[c.id]);
  function edit(next: Config) {
    save.reset();
    setDraft(next);
  }
  return (
    <div className="client-columns">
      <form
        className="client-config"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate({ ...config, targets });
        }}
      >
        <fieldset disabled={pending} key={resetKey}>
          <div className="presets">
            {[true, false].map((white) => {
              const fallback = white ? proxy : 'DIRECT';
              return (
                <button
                  type="button"
                  key={fallback}
                  aria-pressed={inferred && config.fallback === fallback && config.directIp === white}
                  onClick={() => {
                    reset((i) => i + 1);
                    edit({ ...config, targets: defaults, fallback, directIp: white });
                  }}
                >
                  {white ? '白名单（国内直连）' : '黑名单（国外代理）'}
                </button>
              );
            })}
          </div>
          {!sr && (config.fallback === 'AUTO' || Object.values(targets).includes('AUTO')) && (
            <small className="auto-hint">
              <code>AUTO</code> 优先使用主策略组，无可用组时使用首个节点。
              {client === 'FlClash' && (
                <>
                  静态 YAML 中会写成 <code>PROXY</code>。
                </>
              )}
            </small>
          )}
          <div className="routes">
            {active.map((c, index) => {
              const value = targets[c.id];
              const policy = value === 'DIRECT' ? 'direct' : value === 'REJECT' ? 'reject' : 'proxy';
              return (
                <div className="route-row" key={c.id}>
                  <div className="route-name">
                    <code>{String(index + 1).padStart(2, '0')}</code>
                    <span data-policy={policy}>{c.name}</span>
                  </div>
                  <PolicyInput
                    label={c.name}
                    value={value}
                    proxy={proxy}
                    onChange={(target) => edit({ ...config, targets: { ...targets, [c.id]: target } })}
                  />
                </div>
              );
            })}
          </div>
          <div className="route-row">
            <span>默认兜底出口</span>
            <PolicyInput
              label="默认兜底"
              proxy={proxy}
              allowKeep={!sr}
              value={config.fallback}
              onChange={(fallback) => edit({ ...config, fallback })}
            />
          </div>
          <div className="route-row">
            <span>附加局域网与国内 IP 直连</span>
            <button
              type="button"
              className="right"
              role="switch"
              aria-label="附加局域网与国内 IP 直连"
              disabled={!config.fallback}
              aria-checked={!!config.fallback && config.directIp}
              onClick={() => edit({ ...config, directIp: !config.directIp })}
            />
          </div>
          {config.interval !== undefined && (
            <label className="route-row">
              <span>规则刷新间隔</span>
              <select
                aria-label="规则刷新间隔"
                value={config.interval}
                onChange={(e) => edit({ ...config, interval: Number(e.target.value) })}
              >
                {!intervals.has(config.interval) && <option value={config.interval}>{config.interval} 秒</option>}
                {[...intervals].map(([seconds, label]) => (
                  <option value={seconds} key={seconds}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          )}
        </fieldset>
        <ErrorLine error={save.error} />
        <div className="save-row">
          <small aria-live="polite">{dirty ? '有未保存修改' : save.isSuccess ? '已保存' : ''}</small>
          <button className="right" disabled={!dirty || pending}>
            {save.isPending ? '保存中…' : '保存配置'}
          </button>
        </div>
      </form>
      <Output key={client} client={client} data={query.data} dirty={dirty} pending={pending} />
    </div>
  );
}

export function ClientAccess({ categories, busy }: { categories: RuleCategory[]; busy: boolean }) {
  const [client, setClient] = useState<Client>(clients[0]);
  const sr = client === 'Shadowrocket';
  return (
    <div className="client-access">
      <div className="client-header">
        <strong>客户端接入</strong>
        <div className="client-tabs">
          {clients.map((name) => (
            <button key={name} aria-pressed={client === name} onClick={() => setClient(name)}>
              {name}
            </button>
          ))}
        </div>
      </div>
      <div hidden={sr}>
        <Editor client={client === 'FlClash' ? client : 'Clash Verge Rev'} categories={categories} busy={busy} />
      </div>
      <div hidden={!sr}>
        <Editor client="Shadowrocket" categories={categories} busy={busy} />
      </div>
    </div>
  );
}
