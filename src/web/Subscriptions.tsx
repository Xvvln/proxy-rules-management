import {
  categoryPolicy,
  SOURCE_SYNC_INTERVALS,
  syncIntervalSchema,
  rewriteGithubUrl,
  type RuleCategory,
  type RuleSource,
} from '../contract.js';
import { Fragment, useState } from 'react';
import { rawGithubUrl } from './domains.js';
import { HelpCircle, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { CopyButton, Dialog, ErrorLine, useChange, values, type Library } from './common.js';

import { ClientAccess } from './ClientAccess.js';

const DEFAULT_MIRROR = 'https://fastly.jsdelivr.net';
function presetMirrorUrl(preset: Preset, githubMirrorUrl = '') {
  const raw =
    preset.type === 'geosite'
      ? `https://raw.githubusercontent.com/v2fly/domain-list-community/master/data/${encodeURIComponent(preset.identifier)}`
      : preset.type === 'geoip'
        ? `https://raw.githubusercontent.com/Loyalsoldier/geoip/release/text/${encodeURIComponent(preset.identifier)}.txt`
        : preset.identifier;
  return rewriteGithubUrl(raw, githubMirrorUrl.trim() || DEFAULT_MIRROR);
}
function period(minutes: number) {
  if (minutes % 1440 === 0) return minutes / 1440 + ' 天';
  return minutes % 60 === 0 ? minutes / 60 + ' 小时' : minutes + ' 分钟';
}
const fields = {
  url: { label: 'URL', key: 'url', placeholder: 'https://' },
  geosite: { label: 'GeoSite', key: 'geositeName', placeholder: 'cn、geolocation-!cn' },
  geoip: { label: 'GeoIP', key: 'geoipName', placeholder: 'cn' },
} as const;
type SourceType = keyof typeof fields;
function geoIdentifier(source: RuleSource) {
  const type = source.sourceType;
  if (!type || type === 'url') return;
  const field = fields[type];
  return field.label + ' · ' + source[field.key];
}
const loyal = 'https://raw.githubusercontent.com/Loyalsoldier/clash-rules/release/';
const meta = 'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/';
type Preset = {
  policy: 'DIRECT' | 'PROXY' | 'REJECT';
  name: string;
  type: SourceType;
  identifier: string;
  repo: string;
  summary: string;
  description: string;
};
const clashRepo = 'Loyalsoldier/clash-rules';
const metaRepo = 'MetaCubeX/meta-rules-dat';
const siteRepo = 'v2fly/domain-list-community';
const groups: { label: string; items: Preset[] }[] = [
  {
    label: '白名单国内直连（推荐入门）',
    items: [
      {
        name: '国内直连域名（Loyalsoldier）',
        policy: 'DIRECT',
        type: 'url',
        identifier: loyal + 'direct.txt',
        repo: clashRepo,
        summary: '白名单用这份国内域名即可，无需重复添加。',
        description: '白名单模式下让常用国内网站直连，选了这份就不用再加 MetaCubeX 或 GeoSite 的国内域名。',
      },
      {
        name: '国内 IP 段（Loyalsoldier）',
        policy: 'DIRECT',
        type: 'url',
        identifier: loyal + 'cncidr.txt',
        repo: clashRepo,
        summary: '国内 IPv4 网段，和其他国内 IP 名单选一份。',
        description: '白名单模式下让国内 IPv4 地址直连，可补充域名名单，和其他国内 IP 名单选一份即可。',
      },
      {
        name: '局域网与私有地址（Loyalsoldier）',
        policy: 'DIRECT',
        type: 'url',
        identifier: loyal + 'private.txt',
        repo: clashRepo,
        summary: '用于本地设备域名直连，可搭配局域网 IP 规则。',
        description: '两种模式都可用它直连路由器和本地设备的常用域名，局域网 IP 仍由 IP 规则处理。',
      },
    ],
  },
  {
    label: '黑名单代理与广告拦截',
    items: [
      {
        name: '国外代理域名（Loyalsoldier）',
        policy: 'PROXY',
        type: 'url',
        identifier: loyal + 'proxy.txt',
        repo: clashRepo,
        summary: '黑名单常用代理域名，和非国内名单选一份。',
        description: '黑名单模式下让清单中的国外网站走代理，范围和非国内域名名单有重叠，选一份即可。',
      },
      {
        name: '广告拦截（Loyalsoldier）',
        policy: 'REJECT',
        type: 'url',
        identifier: loyal + 'reject.txt',
        repo: clashRepo,
        summary: '广告与追踪域名，单独放入拒绝分类。',
        description: '两种模式都可用它拦截常见广告和追踪域名，放到拒绝分类，别和代理名单混用。',
      },
    ],
  },
  {
    label: '备选同源（MetaCubeX / GeoSite / GeoIP，与上组二选一即可）',
    items: [
      {
        name: '国内域名（MetaCubeX）',
        policy: 'DIRECT',
        type: 'url',
        identifier: meta + 'geosite/cn.yaml',
        repo: metaRepo,
        summary: '国内域名文件，和其他国内域名名单选一份。',
        description: '白名单模式可用这份现成的国内域名文件，已选 Loyalsoldier 国内域名或 GeoSite cn 就跳过。',
      },
      {
        name: '非国内域名（MetaCubeX）',
        policy: 'PROXY',
        type: 'url',
        identifier: meta + 'geosite/geolocation-!cn.yaml',
        repo: metaRepo,
        summary: '非国内网站文件，和同类代理名单选一份。',
        description: '黑名单模式可用这份范围较广的非国内网站名单，和 GeoSite 非国内版或国外代理域名选一份即可。',
      },
      {
        name: '国内 IP（MetaCubeX）',
        policy: 'DIRECT',
        type: 'url',
        identifier: meta + 'geoip/cn.yaml',
        repo: metaRepo,
        summary: '国内 IP 文件，和其他国内 IP 名单选一份。',
        description:
          '白名单模式可用这份国内 IP 网段文件补充域名规则，和 Loyalsoldier 国内 IP 段或 GeoIP cn 选一份即可。',
      },
      {
        name: 'GeoSite · 国内（cn）',
        policy: 'DIRECT',
        type: 'geosite',
        identifier: 'cn',
        repo: siteRepo,
        summary: '按 cn 分类直连，已选国内域名文件可跳过。',
        description: '白名单模式按 cn 分类加载国内网站，已有国内直连域名文件就不用再加。',
      },
      {
        name: 'GeoSite · 非国内（geolocation-!cn）',
        policy: 'PROXY',
        type: 'geosite',
        identifier: 'geolocation-!cn',
        repo: siteRepo,
        summary: '按非国内分类代理，已选同类文件可跳过。',
        description: '黑名单模式按分类加载非国内网站，覆盖面比精选代理名单广，和 MetaCubeX 非国内版选一份即可。',
      },
      {
        name: 'GeoIP · 国内（cn）',
        policy: 'DIRECT',
        type: 'geoip',
        identifier: 'cn',
        repo: 'Loyalsoldier/geoip',
        summary: '按地区直连国内 IP，已选同类文件可跳过。',
        description: '白名单模式按地区加载国内 IP 网段，已添加国内 IP 文件就不用再加。',
      },
    ],
  },
];
const presets = groups.flatMap((group) => group.items);

function PresetDetails({
  preset,
  githubMirrorUrl = '',
  brief = false,
  onUseMirror,
}: {
  preset: Preset;
  githubMirrorUrl?: string;
  brief?: boolean;
  onUseMirror?: (url: string) => void;
}) {
  const mirrorUrl = presetMirrorUrl(preset, githubMirrorUrl);
  return (
    <div className="preset">
      {brief ? preset.summary : preset.description}
      <div className="preset-links">
        <span>
          GitHub：
          <a className="mono" href={'https://github.com/' + preset.repo} target="_blank" rel="noopener noreferrer">
            github.com/{preset.repo}
          </a>
        </span>
        <span>
          国内镜像：
          <a className="mono" href={mirrorUrl} target="_blank" rel="noopener noreferrer">
            {mirrorUrl}
          </a>
        </span>
        {onUseMirror && preset.type === 'url' && (
          <button type="button" className="chip" onClick={() => onUseMirror(mirrorUrl)}>
            填入国内镜像地址
          </button>
        )}
      </div>
    </div>
  );
}
function PresetHelp({ githubMirrorUrl = '', close }: { githubMirrorUrl?: string; close: () => void }) {
  return (
    <Dialog title="常用预设说明" close={close}>
      <div className="preset-guide">
        {groups.map((group) => (
          <section key={group.label}>
            <strong>{group.label}</strong>
            {group.items.map((preset) => (
              <div key={preset.name}>
                <strong>{preset.name}</strong>
                <PresetDetails preset={preset} githubMirrorUrl={githubMirrorUrl} />
              </div>
            ))}
          </section>
        ))}
      </div>
    </Dialog>
  );
}

function IntervalField({ minutes }: { minutes: number }) {
  const [custom, setCustom] = useState(!SOURCE_SYNC_INTERVALS.some((m) => m === minutes));
  const initialUnit = minutes % 1440 === 0 ? 1440 : minutes % 60 === 0 ? 60 : 1;
  const [unit, setUnit] = useState(initialUnit);
  return (
    <>
      <label>
        同步间隔
        <select
          name={custom ? undefined : 'interval'}
          defaultValue={custom ? 'custom' : minutes}
          onChange={(e) => setCustom(e.target.value === 'custom')}
        >
          {SOURCE_SYNC_INTERVALS.map((m) => (
            <option value={m} key={m}>
              {m === 1440 ? '24 小时' : period(m)}
            </option>
          ))}
          <option value="custom">自定义</option>
        </select>
      </label>
      {custom && (
        <div className="interval">
          <input
            type="number"
            className="mono"
            name="interval"
            required
            aria-label="间隔数值"
            min={5 / unit}
            max={43200 / unit}
            step={unit === 1 ? 1 : 'any'}
            defaultValue={minutes / initialUnit}
            inputMode="decimal"
          />
          <select name="unit" aria-label="间隔单位" value={unit} onChange={(e) => setUnit(Number(e.target.value))}>
            <option value={1}>分钟</option>
            <option value={60}>小时</option>
            <option value={1440}>天</option>
          </select>
        </div>
      )}
    </>
  );
}
type EditSource = { categoryId: string; source?: RuleSource };
function SourceEditor({
  edit,
  categories,
  githubMirrorUrl = '',
  close,
}: {
  edit: EditSource;
  categories: RuleCategory[];
  githubMirrorUrl?: string;
  close: () => void;
}) {
  const { source, categoryId } = edit;
  const [category, setCategory] = useState(categoryId);
  const [sourceType, setType] = useState<SourceType>(source?.sourceType ?? 'url');
  const [preset, setPreset] = useState<Preset>();
  const [identifierOverride, setIdentifierOverride] = useState<string>();
  const [help, setHelp] = useState(false);
  const [intervalError, setIntervalError] = useState('');
  const field = fields[sourceType];
  const autoName = source && source.name === geoIdentifier(source);
  const save = useChange(close);
  return (
    <>
      <Dialog title={source ? '编辑来源' : '添加来源'} close={close}>
        <form
          className="source-form"
          onChange={() => setIntervalError('')}
          onSubmit={(e) => {
            e.preventDefault();
            const { name, identifier, interval, unit } = values(e.currentTarget);
            const minutes = Number(interval) * Number(unit ?? 1);
            if (!syncIntervalSchema.safeParse(minutes).success) {
              setIntervalError('同步间隔应为 5 分钟到 30 天，换算后须为整数分钟。');
              return;
            }
            save.mutate({
              path: 'rulesets/' + (source ? categoryId : category) + '/sources' + (source ? '/' + source.id : ''),
              method: source ? 'PATCH' : 'POST',
              body: {
                name,
                targetCategoryId: source && category !== categoryId ? category : undefined,
                sourceType,
                [field.key]: sourceType === 'url' ? rawGithubUrl(identifier) : identifier.trim(),
                enabled: source?.enabled,
                syncIntervalMinutes: minutes,
                userAgent: source?.userAgent,
              },
            });
          }}
        >
          {!source && (
            <div className="preset-field">
              <div className="line">
                <label htmlFor="preset">常用预设</label>
                <button type="button" aria-label="常用预设说明" className="icon" onClick={() => setHelp(true)}>
                  <HelpCircle />
                </button>
              </div>
              <select
                id="preset"
                value={preset?.name ?? ''}
                onChange={(e) => {
                  const next = presets.find((item) => item.name === e.target.value);
                  setPreset(next);
                  setIdentifierOverride(undefined);
                  setType(next?.type ?? 'url');
                  if (next) {
                    const match = categories.find((c) => categoryPolicy(c) === next.policy);
                    if (match) setCategory(match.id);
                  }
                  save.reset();
                }}
              >
                <option value="">自定义</option>
                {groups.map((group) => (
                  <optgroup label={group.label} key={group.label}>
                    {group.items.map((item) => (
                      <option key={item.name}>{item.name}</option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </div>
          )}
          {preset && (
            <div className="report">
              <PresetDetails
                preset={preset}
                githubMirrorUrl={githubMirrorUrl}
                brief
                onUseMirror={(mirrorUrl) => {
                  setType('url');
                  setIdentifierOverride(mirrorUrl);
                  save.reset();
                }}
              />
            </div>
          )}
          <label>
            分类
            <select value={category} onChange={(e) => setCategory(e.target.value)}>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          <Fragment key={preset?.name}>
            <label>
              来源类型
              <select value={sourceType} onChange={(e) => setType(e.target.value as SourceType)}>
                {Object.entries(fields).map(([key, f]) => (
                  <option key={key} value={key}>
                    {f.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {sourceType === 'url' ? '来源地址' : field.label + ' 名称'}
              <input
                key={sourceType + ':' + (identifierOverride ?? '')}
                className="mono"
                type={sourceType === 'url' ? 'url' : 'text'}
                name="identifier"
                onBlur={(e) => {
                  if (sourceType === 'url') e.currentTarget.value = rawGithubUrl(e.currentTarget.value);
                }}
                onPaste={(e) => {
                  if (sourceType !== 'url') return;
                  const raw = e.clipboardData.getData('text');
                  const url = rawGithubUrl(raw);
                  if (url !== raw) {
                    e.preventDefault();
                    e.currentTarget.value = url;
                  }
                }}
                required
                placeholder={field.placeholder}
                defaultValue={
                  identifierOverride ?? (sourceType === preset?.type ? preset.identifier : source?.[field.key])
                }
                autoCapitalize="none"
              />
            </label>
            <label>
              名称
              <input name="name" defaultValue={preset?.name ?? (autoName ? '' : source?.name)} placeholder="自动识别" />
            </label>
            <IntervalField minutes={preset ? 1440 : (source?.syncIntervalMinutes ?? 60)} />
          </Fragment>
          {intervalError && (
            <div className="error" role="alert">
              {intervalError}
            </div>
          )}
          <ErrorLine error={save.error} />
          <button className="primary" disabled={save.isPending}>
            保存
          </button>
        </form>
      </Dialog>
      {help && <PresetHelp githubMirrorUrl={githubMirrorUrl} close={() => setHelp(false)} />}
    </>
  );
}

export function Sources({
  categories,
  githubMirrorUrl = '',
}: {
  categories: RuleCategory[];
  githubMirrorUrl?: string;
}) {
  const [edit, setEdit] = useState<EditSource>();
  const change = useChange();
  if (!categories.length) return <div className="empty">请先在规则页新建分类</div>;
  const entries = categories.flatMap((c) => c.sources!.map((s) => ({ category: c, s })));
  return (
    <>
      <div className="toolbar">
        <button className="primary right" onClick={() => setEdit({ categoryId: categories[0].id })}>
          <Plus />
          添加来源
        </button>
      </div>
      <ErrorLine error={change.error} />
      {!entries.length && <div className="empty">暂无远程来源</div>}
      {entries.map(({ category, s }) => {
        const identifier = geoIdentifier(s) ?? s.url;
        const path = 'rulesets/' + category.id + '/sources/' + s.id;
        return (
          <section key={s.id}>
            <div className="line">
              <strong className={s.name === identifier ? 'mono' : undefined}>{s.name}</strong>
              <small>{category.name}</small>
              <div className="tools">
                <button
                  className="icon"
                  disabled={change.isPending}
                  onClick={() => change.mutate({ path: path + '/sync' })}
                >
                  <RefreshCw />
                  {change.isPending && change.variables.path === path + '/sync' ? '同步中' : '同步'}
                </button>

                <button
                  className="icon"
                  aria-label="编辑来源"
                  onClick={() => setEdit({ categoryId: category.id, source: s })}
                >
                  <Pencil />
                </button>
                <button
                  className="icon"
                  aria-label="删除来源"
                  onClick={() => {
                    if (confirm('删除该来源及其同步规则？')) change.mutate({ path, method: 'DELETE' });
                  }}
                >
                  <Trash2 />
                </button>
              </div>
            </div>
            {s.name !== identifier && <code className="url">{identifier}</code>}
            <div className="line">
              <button
                role="switch"
                aria-label="启用来源"
                aria-checked={s.enabled}
                disabled={change.isPending}
                onClick={() => change.mutate({ path: path + '/toggle', body: { enabled: !s.enabled } })}
              />
              <small>每 {period(s.syncIntervalMinutes)}</small>
              <small>
                {s.lastStatus === 'success' ? s.lastCount + ' 条' : s.lastStatus === 'error' ? '同步失败' : '待同步'}{' '}
                {s.lastSyncedAt && new Date(s.lastSyncedAt).toLocaleString('zh-CN')}
              </small>
            </div>
            {s.lastStatus === 'error' && <div className="error">{s.lastError}</div>}
          </section>
        );
      })}
      {edit && (
        <SourceEditor
          edit={edit}
          categories={categories}
          githubMirrorUrl={githubMirrorUrl}
          close={() => setEdit(undefined)}
        />
      )}
    </>
  );
}

export function Subscriptions({ data, links }: Library) {
  const change = useChange();
  const subscriptions = data.categories.map((category) => {
    const items = links[category.id];
    return {
      category,
      yaml: items.find((l) => l.id === 'yaml-classical')!.recommendedUrl,
      list: items.find((l) => l.id === 'shadowrocket')!.recommendedUrl,
    };
  });
  return (
    <>
      <ClientAccess categories={data.categories} busy={change.isPending} />
      <div className="collection-title">
        <strong>单分类规则集</strong>
        <span className="mono">{subscriptions.length}</span>
      </div>
      {!subscriptions.length && <div className="empty">请先在规则页新建分类</div>}
      <ErrorLine error={change.error} />
      {subscriptions.map(({ category, yaml, list }) => {
        const access = category.tokenLinksEnabled ? 'token' : category.publicLinksEnabled ? 'public' : 'off';
        return (
          <section key={category.id}>
            <div className="line">
              <strong>{category.name}</strong>
              <select
                className="access right"
                aria-label={category.name + ' 订阅权限'}
                value={access}
                disabled={change.isPending}
                onChange={(e) => {
                  const value = e.target.value;
                  change.mutate({
                    path: 'rulesets/' + category.id,
                    method: 'PATCH',
                    body: { tokenLinksEnabled: value === 'token', publicLinksEnabled: value === 'public' },
                  });
                }}
              >
                <option value="token">私密</option>
                <option value="public">公开</option>
                <option value="off">关闭</option>
              </select>
            </div>
            {yaml ? (
              [
                ['Mihomo', yaml],
                ['Shadowrocket', list],
              ].map(([client, url]) => (
                <div key={client} className="link">
                  <span>{client}</span>
                  <input
                    className="mono"
                    aria-label={client + ' 订阅链接'}
                    readOnly
                    value={url}
                    onFocus={(e) => e.target.select()}
                  />
                  <CopyButton text={url} />
                </div>
              ))
            ) : (
              <small>
                {access === 'off'
                  ? '已关闭订阅'
                  : category.enabled === false
                    ? '分类已停用'
                    : access === 'token'
                      ? '未配置 RULE_TOKEN，无法生成私密链接'
                      : '无可用订阅链接'}
              </small>
            )}
          </section>
        );
      })}
    </>
  );
}
