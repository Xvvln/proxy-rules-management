import {
  categoryPolicy,
  suggestedSlug,
  parentDomain,
  RULE_TYPES,
  FRIENDLY_RULE_TYPE,
  type DomainRule,
  type ImportPreview,
  type RuleCategory,
  type PaginatedRulesResult,
} from '../contract.js';
import { useEffect, useState } from 'react';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Plus,
  Search,
  SlidersHorizontal,
  Import,
  Trash2,
  Pencil,
  ChevronDown,
  ArrowUp,
  ArrowDown,
  ScanSearch,
  ArrowDownUp,
  ArrowUpToLine,
} from 'lucide-react';
import { Dialog, ErrorLine, request, RequestError, useChange, values } from './common.js';
import { extract } from './domains.js';
import { RuleTest } from './RuleTest.js';
import { priorityChanges } from './priority.js';

const typeLabels = {
  ...FRIENDLY_RULE_TYPE,
  DOMAIN: '仅当前域名',
  'DOMAIN-SUFFIX': '含所有子域名',
  'DOMAIN-KEYWORD': '域名关键词',
  'DOMAIN-REGEX': '域名正则',
};
type Categories = { categories: RuleCategory[] };
type Panel =
  | { kind: 'category'; category?: RuleCategory }
  | { kind: 'rule'; rule?: DomainRule; initialValue?: string }
  | { kind: 'import' }
  | { kind: 'priority' }
  | { kind: 'bootstrap' }
  | { kind: 'test' };
function useMove(categories: RuleCategory[]) {
  const cache = useQueryClient();
  return useMutation({
    mutationFn: async ({ index, step }: { index: number; step: 1 | -1 | 'top' }) => {
      for (const { id, sortOrder } of priorityChanges(categories, index, step)) {
        await request('rulesets/' + id, 'PATCH', { sortOrder });
      }
    },
    onSettled: () =>
      cache.invalidateQueries({ predicate: (q) => q.queryKey[0] === 'library' || q.queryKey[0] === 'rules' }),
  });
}

function PriorityRow({
  categories,
  index,
  move,
  disabled = false,
  compact = false,
}: Categories & { index: number; move: ReturnType<typeof useMove>; disabled?: boolean; compact?: boolean }) {
  const busy = disabled || move.isPending;
  const category = categories[index];
  const kind = category.sources?.length ? (category.manualRuleCount ? '混合' : '远程来源') : '纯手动';
  return (
    <div className="line priority">
      {compact ? (
        <>
          <code>{String(index + 1).padStart(2, '0')}</code>
          <span className="priority-meta">
            {category.name}
            <small>
              {kind} · {category.ruleCount!.toLocaleString('zh-CN')} 条
            </small>
          </span>
        </>
      ) : (
        <span>
          优先级 {index + 1} / {categories.length}
        </span>
      )}
      <div className="tools">
        {compact && categories.length >= 3 && index > 0 && (
          <button
            type="button"
            aria-label="置顶"
            title="置顶"
            disabled={busy}
            onClick={() => move.mutate({ index, step: 'top' })}
          >
            <ArrowUpToLine />
          </button>
        )}
        <button
          type="button"
          aria-label="上移"
          disabled={busy || index === 0}
          onClick={() => move.mutate({ index, step: -1 })}
        >
          <ArrowUp />
          {!compact && '上移'}
        </button>
        <button
          type="button"
          aria-label="下移"
          disabled={busy || index === categories.length - 1}
          onClick={() => move.mutate({ index, step: 1 })}
        >
          <ArrowDown />
          {!compact && '下移'}
        </button>
      </div>
    </div>
  );
}
function PriorityDialog({ categories, close }: Categories & { close: () => void }) {
  const move = useMove(categories);
  return (
    <Dialog title="分类优先级" close={close}>
      <div className="stack priorities">
        <small className="priority-note">
          从上到下依次匹配，命中即停；将手动分类排在远程来源分类前可覆盖上游规则。
        </small>
        {categories.map((category, index) => (
          <PriorityRow key={category.id} categories={categories} index={index} move={move} compact />
        ))}
        <ErrorLine error={move.error} />
      </div>
    </Dialog>
  );
}
function CategoryForm({
  category,
  categories,
  close,
  first = false,
}: {
  category?: RuleCategory;
  categories: RuleCategory[];
  close: () => void;
  first?: boolean;
}) {
  const [name, setName] = useState(category?.name ?? '');
  const [slug, setSlug] = useState<string>();
  const save = useChange(first ? undefined : close);
  const index = categories.findIndex((c) => c.id === category?.id);
  const move = useMove(categories);
  const path = category ? 'rulesets/' + category.id : 'rulesets';
  return (
    <Dialog title={category ? '管理分类' : '新建分类'} close={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const { slug } = values(e.currentTarget);
          save.mutate({
            path,
            method: category ? 'PATCH' : 'POST',
            body: {
              name,
              slug: slug || undefined,
              ...(!category && { publicLinksEnabled: false, tokenLinksEnabled: true }),
            },
          });
        }}
      >
        <label>
          名称
          <input
            autoFocus
            required
            maxLength={120}
            value={name}
            placeholder="直连"
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label>
          订阅标识
          <input
            className="mono"
            name="slug"
            disabled={!!category}
            value={category?.slug ?? slug ?? suggestedSlug(name.trim()).toLowerCase()}
            onChange={(e) => setSlug(e.target.value)}
            placeholder="自动生成"
            maxLength={80}
          />
        </label>
        {category && <PriorityRow categories={categories} index={index} move={move} disabled={save.isPending} />}
        <ErrorLine error={save.error || move.error} />
        <div className="actions">
          {category && (
            <button
              disabled={save.isPending || move.isPending}
              type="button"
              onClick={() => {
                if (confirm('删除「' + category.name + '」及其中的所有规则和来源？'))
                  save.mutate({ path, method: 'DELETE' });
              }}
            >
              删除分类
            </button>
          )}
          <button className="primary" disabled={save.isPending || move.isPending}>
            保存
          </button>
        </div>
      </form>
    </Dialog>
  );
}
function Editor({
  categories,
  selected,
  rule,
  initialValue = '',
  bulk,
  close,
}: Categories & { selected: string; rule?: DomainRule; initialValue?: string; bulk: boolean; close: () => void }) {
  const [category, setCategory] = useState(rule?.categoryId || selected || categories[0].id);
  const [value, setValue] = useState(rule?.value ?? initialValue);
  const [type, setType] = useState<string>(rule?.type ?? '');
  const domainInput = ['', 'DOMAIN', 'DOMAIN-SUFFIX'].includes(type);
  const parent = !rule && domainInput && /^[\p{L}\p{N}.-]+$/u.test(value) ? parentDomain(value) : '';
  const path = 'rulesets/' + category + '/rules';
  const preview = useMutation({
    mutationFn: () => request<{ preview: ImportPreview }>(path + '/import', 'POST', { text: value }),
  });
  const save = useChange(close);
  const report = preview.data?.preview;
  const conflicts = report?.conflicts ?? [];
  const replace = save.error instanceof RequestError && save.error.conflicts.length > 0 && !rule;
  return (
    <Dialog title={bulk ? '批量导入' : rule ? '编辑规则' : '快速添加'} close={close}>
      <form
        onChange={() => {
          preview.reset();
          save.reset();
        }}
        onSubmit={(e) => {
          e.preventDefault();
          if (bulk) {
            if (!report) return preview.mutate();
            return save.mutate({
              path: path + '/import',
              body: { text: value, confirm: true, replaceConflicts: conflicts.length > 0 },
            });
          }
          const body = {
            type: type || (/^[^,/:]+\.exe$/i.test(value.trim()) ? 'PROCESS-NAME' : undefined),
            value: domainInput ? extract(value) : value,
            note: values(e.currentTarget).note,
          };
          save.mutate(
            rule
              ? {
                  path: 'rulesets/' + rule.categoryId + '/rules/' + rule.id,
                  method: 'PATCH',
                  body: { ...body, targetCategoryId: category },
                }
              : { path, body: { ...body, replaceConflicts: replace } },
          );
        }}
      >
        {bulk ? (
          <label>
            每行一条
            <textarea
              className="mono"
              autoFocus
              required
              rows={7}
              placeholder={'example.com\nPROCESS-NAME,WeChat.exe'}
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          </label>
        ) : (
          <>
            <label>
              规则值
              <input
                autoCapitalize="none"
                autoCorrect="off"
                autoFocus
                required
                className="mono"
                placeholder="域名、网址、IP 或进程名"
                value={value}
                onChange={(e) => setValue(e.target.value)}
                onBlur={() => {
                  if (domainInput) setValue(extract(value));
                }}
                onPaste={(e) => {
                  if (!domainInput) return;
                  const raw = e.clipboardData.getData('text');
                  const normalized = extract(raw);
                  if (normalized === raw) return;
                  e.preventDefault();
                  setValue(normalized);
                  save.reset();
                }}
              />
            </label>
            {parent && (
              <button
                className="parent-domain"
                type="button"
                onClick={() => {
                  setValue(parent);
                  save.reset();
                }}
              >
                使用主域名 <code>{parent}</code>
              </button>
            )}
            <label>
              匹配类型
              <select className="mono" value={type} onChange={(e) => setType(e.target.value)}>
                {!rule && <option value="">自动识别</option>}
                {RULE_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {typeLabels[t]} · {t}
                  </option>
                ))}
              </select>
            </label>
          </>
        )}
        <label>
          分类
          <select value={category} onChange={(e) => setCategory(e.target.value)}>
            {categories.map((c) => (
              <option value={c.id} key={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        {!bulk && (
          <label>
            备注
            <input name="note" defaultValue={rule?.note} maxLength={500} placeholder="选填" />
          </label>
        )}
        {report && (
          <div className="report">
            有效 {report.rules.length} · 重复 {report.duplicateValues.length} · 无效 {report.invalidValues.length} ·
            冲突 {conflicts.length}
            {report.invalidValues.map((v, i) => (
              <div key={i}>
                无效 <code>{v}</code>
              </div>
            ))}
            {conflicts.map(({ rule, matches }) => (
              <div key={rule.id}>
                <code>{rule.value}</code> 与 {matches.map((c) => c.categoryName + ' / ' + c.value).join('、')} 冲突
              </div>
            ))}
          </div>
        )}
        <ErrorLine error={save.error || preview.error} />
        <div className="actions">
          <button className="primary" disabled={save.isPending || preview.isPending || report?.rules.length === 0}>
            {replace || conflicts.length ? '替换冲突并保存' : bulk ? (report ? '确认导入' : '预览') : '保存'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function BootstrapDialog({ close, finish }: { close: () => void; finish: (message: string) => void }) {
  const [white, setWhite] = useState(true);
  const [sync, setSync] = useState(true);
  const create = useChange<{ sync: { succeeded: number; failed: number } }>(({ sync }) => {
    finish(sync.failed ? '分类已创建，' + sync.failed + ' 个来源同步失败，可在「来源」重试。' : '');
  });
  return (
    <Dialog title="初始化推荐方案" close={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate({ path: 'bootstrap', body: { mode: white ? 'whitelist' : 'blacklist', sync } });
        }}
      >
        <div className="presets">
          <button type="button" aria-pressed={white} disabled={create.isPending} onClick={() => setWhite(true)}>
            白名单（国内直连）
          </button>
          <button type="button" aria-pressed={!white} disabled={create.isPending} onClick={() => setWhite(false)}>
            黑名单（国外代理）
          </button>
        </div>
        <div className="line">
          创建后立即同步远程源
          <button
            type="button"
            className="right"
            role="switch"
            aria-label="创建后立即同步远程源"
            aria-checked={sync}
            disabled={create.isPending}
            onClick={() => setSync(!sync)}
          />
        </div>
        <ErrorLine error={create.error} />
        <div className="actions">
          <button className="primary" disabled={create.isPending}>
            {create.isPending ? (sync ? '创建并同步中…' : '创建中…') : '确认创建'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

type BatchAction = 'move' | 'enable' | 'disable' | 'delete';
function BatchBar({
  categories,
  ids,
  clear,
}: {
  categories: RuleCategory[];
  ids: string[];
  clear: (message?: string) => void;
}) {
  const cache = useQueryClient();
  const batch = useMutation({
    mutationFn: async ({ action, targetCategoryId }: { action: BatchAction; targetCategoryId?: string }) => {
      let skipped = 0;
      for (let i = 0; i < ids.length; i += 200) {
        const result = await request<{ skipped: number }>('rules/batch', 'POST', {
          ids: ids.slice(i, i + 200),
          action,
          targetCategoryId,
        });
        skipped += result.skipped;
      }
      return skipped;
    },
    onSuccess(skipped, { action }) {
      clear(
        action === 'move' && skipped
          ? '已移动 ' + (ids.length - skipped) + ' 条，跳过 ' + skipped + ' 条已在目标分类中存在的规则。'
          : '',
      );
    },
    onSettled: () =>
      cache.invalidateQueries({ predicate: (q) => q.queryKey[0] === 'rules' || q.queryKey[0] === 'library' }),
  });
  return (
    <>
      <div className="line batch-bar">
        <span>已选 {ids.length} 条</span>
        <select
          aria-label="移动到分类"
          value=""
          disabled={batch.isPending}
          onChange={(e) => batch.mutate({ action: 'move', targetCategoryId: e.target.value })}
        >
          <option value="" disabled>
            移动到…
          </option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <div className="tools">
          <button disabled={batch.isPending} onClick={() => batch.mutate({ action: 'enable' })}>
            启用
          </button>
          <button disabled={batch.isPending} onClick={() => batch.mutate({ action: 'disable' })}>
            停用
          </button>
          <button
            disabled={batch.isPending}
            onClick={() => {
              if (confirm('删除选中的 ' + ids.length + ' 条手动规则？')) batch.mutate({ action: 'delete' });
            }}
          >
            删除
          </button>
          <button disabled={batch.isPending} onClick={() => clear()}>
            取消
          </button>
        </div>
      </div>
      <ErrorLine error={batch.error} />
    </>
  );
}

export function Rules({ categories }: Categories) {
  const [filter, setFilter] = useState('');
  const selected = categories.find((c) => c.id === filter);
  const [source, setSource] = useState('');
  const options = (selected ? [selected] : categories).flatMap((c) => c.sources ?? []);
  const specific = source.startsWith('id:') ? source.slice(3) : '';
  const active = specific && !options.some((s) => s.id === specific) ? '' : source;
  useEffect(() => {
    if (source !== active) setSource(active);
  }, [source, active]);
  const params: Record<string, string> = active.startsWith('id:')
    ? { sourceId: specific }
    : active
      ? { source: active }
      : {};
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [panel, show] = useState<Panel>();
  useEffect(() => {
    if (!categories.length || panel) return;
    const url = new URL(location.href);
    const target = url.searchParams.get('quickAdd');
    if (target === null) return;
    url.searchParams.delete('quickAdd');
    history.replaceState(null, '', url);
    const initialValue = extract(target);
    if (initialValue) show({ kind: 'rule', initialValue });
  }, [categories.length, panel]);
  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), 260);
    return () => clearTimeout(timer);
  }, [search]);
  const change = useChange();
  const { data, error, isPending, fetchNextPage, hasNextPage, isFetchingNextPage } = useInfiniteQuery({
    queryKey: ['rules', selected?.id, query, active],
    initialPageParam: '',
    queryFn: ({ pageParam }) =>
      request<PaginatedRulesResult>(
        'rules?' +
          new URLSearchParams({ ...params, categoryId: selected?.id ?? '', q: query, cursor: pageParam, limit: '40' }),
      ),
    getNextPageParam: (last) => last.nextCursor,
  });
  const rows = data?.pages.flatMap((p) => p.rules);
  const manualIds = (rows ?? []).filter((r) => !r.sourceId).map((r) => r.id);
  const hasActions = manualIds.length > 0;
  const [checked, setChecked] = useState(new Set<string>());
  const ids = manualIds.filter((id) => checked.has(id));
  const [notice, setNotice] = useState('');
  function clear(message = '') {
    setChecked(new Set());
    setNotice(message);
  }
  useEffect(() => clear(), [selected?.id, active, search, query]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 6000);
    return () => clearTimeout(timer);
  }, [notice]);
  function close() {
    show(undefined);
  }

  return (
    <>
      <div className="toolbar">
        <div className="search">
          <Search />
          <input
            type="search"
            aria-label="搜索规则"
            placeholder="搜索域名、IP、进程…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <button aria-label="命中测试" title="命中测试" onClick={() => show({ kind: 'test' })}>
          <ScanSearch />
          <span className="desktop">命中测试</span>
        </button>
        <button onClick={() => show({ kind: 'import' })} aria-label="批量导入">
          <Import />
          <span className="desktop">批量导入</span>
        </button>
        <button className="primary" onClick={() => show({ kind: 'rule' })}>
          <Plus />
          添加
        </button>
      </div>
      <div className="filters">
        <div className="scroll">
          <button aria-pressed={!selected} onClick={() => setFilter('')}>
            全部 <small>{categories.reduce((n, c) => n + c.ruleCount!, 0)}</small>
          </button>
          {categories.map((c) => (
            <button key={c.id} aria-pressed={selected?.id === c.id} onClick={() => setFilter(c.id)}>
              {c.name} <small>{c.ruleCount}</small>
            </button>
          ))}
        </div>
        <button className="icon" aria-label="新建分类" title="新建分类" onClick={() => show({ kind: 'category' })}>
          <Plus />
        </button>
        {!selected && categories.length >= 2 && (
          <button
            className="icon"
            title="分类优先级"
            aria-label="分类优先级"
            onClick={() => show({ kind: 'priority' })}
          >
            <ArrowDownUp />
          </button>
        )}
        {selected && (
          <button
            className="icon"
            aria-label="管理分类"
            title="管理分类"
            onClick={() => show({ kind: 'category', category: selected })}
          >
            <SlidersHorizontal />
          </button>
        )}
        <select className="source-filter" aria-label="来源" value={active} onChange={(e) => setSource(e.target.value)}>
          <option value="">全部来源</option>
          <option value="manual">手动添加</option>
          <option value="upstream">全部远程来源</option>
          {options.map((s) => (
            <option key={s.id} value={'id:' + s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </div>
      {ids.length > 0 && <BatchBar categories={categories} ids={ids} clear={clear} />}
      {notice && (
        <div role="status" className="rule-notice">
          {notice}
        </div>
      )}
      <ErrorLine error={change.error || error} />
      <div className={hasActions ? 'table' : 'table remote-only'}>
        <div className="rule headings">
          {hasActions && (
            <label className="check-all">
              <input
                type="checkbox"
                aria-label="全选已加载的手动规则"
                checked={ids.length === manualIds.length}
                ref={(input) => {
                  if (input) input.indeterminate = ids.length > 0 && ids.length < manualIds.length;
                }}
                onChange={(e) => setChecked(new Set(e.target.checked ? manualIds : []))}
              />
              <span>全选手动规则</span>
            </label>
          )}
          <span>规则值</span>
          <span>匹配类型</span>
          <span>分类</span>
          <span>启用</span>
          {hasActions && <span className="actions-heading">操作</span>}
        </div>
        {rows?.map((r) => {
          const path = 'rulesets/' + r.categoryId + '/rules/' + r.id;
          const cat = categories.find((c) => c.id === r.categoryId);
          const update = (body: object) => change.mutate({ path, method: 'PATCH', body });
          return (
            <div className="rule" key={r.id}>
              {hasActions && (
                <span className="rule-check">
                  {!r.sourceId && (
                    <input
                      type="checkbox"
                      aria-label={'选择 ' + r.value}
                      checked={checked.has(r.id)}
                      onChange={(e) => {
                        const next = new Set(checked);
                        if (e.target.checked) next.add(r.id);
                        else next.delete(r.id);
                        setChecked(next);
                      }}
                    />
                  )}
                </span>
              )}
              <div className="value">
                <code>{r.value}</code>
                {(r.note || r.sourceId) && <small>{r.sourceName || r.note}</small>}
              </div>
              <div className="type">
                <code>{r.type}</code>
                <small>{typeLabels[r.type]}</small>
              </div>
              <div className="strategy" data-policy={categoryPolicy(cat)?.toLowerCase()}>
                <select
                  aria-label={r.value + ' 分类'}
                  value={r.categoryId}
                  disabled={!!r.sourceId || change.isPending}
                  onChange={(e) => update({ targetCategoryId: e.target.value })}
                >
                  {categories.map((c) => (
                    <option value={c.id} key={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
                {!r.sourceId && <ChevronDown />}
              </div>
              <button
                role="switch"
                aria-label={r.value + ' 启用'}
                aria-checked={r.enabled}
                disabled={!!r.sourceId || change.isPending}
                onClick={() => update({ enabled: !r.enabled })}
              />
              {!r.sourceId && (
                <div className="tools">
                  <button className="icon" aria-label="编辑" onClick={() => show({ kind: 'rule', rule: r })}>
                    <Pencil />
                  </button>
                  <button
                    className="icon"
                    aria-label="删除"
                    disabled={change.isPending}
                    onClick={() => {
                      if (confirm('删除 ' + r.value + '？')) change.mutate({ path, method: 'DELETE' });
                    }}
                  >
                    <Trash2 />
                  </button>
                </div>
              )}
            </div>
          );
        })}
        {!rows?.length && !error && (
          <div className="empty">
            {isPending ? (
              '加载中…'
            ) : !categories.length ? (
              <div className="line first-actions">
                <button className="primary" onClick={() => show({ kind: 'bootstrap' })}>
                  一键初始化推荐方案
                </button>
                <button onClick={() => show({ kind: 'category' })}>
                  <Plus />
                  新建第一个分类
                </button>
              </div>
            ) : search ? (
              '没有匹配的规则'
            ) : (
              '暂无规则'
            )}
          </div>
        )}
      </div>
      {hasNextPage && (
        <button className="more" disabled={isFetchingNextPage} onClick={() => fetchNextPage()}>
          加载更多
        </button>
      )}
      {panel?.kind === 'bootstrap' ? (
        <BootstrapDialog
          close={close}
          finish={(message) => {
            close();
            clear(message);
          }}
        />
      ) : panel?.kind === 'priority' ? (
        <PriorityDialog categories={categories} close={close} />
      ) : panel?.kind === 'test' ? (
        <RuleTest close={close} />
      ) : panel?.kind === 'category' ? (
        <CategoryForm categories={categories} category={panel.category} close={close} />
      ) : (
        panel &&
        (!categories.length ? (
          <CategoryForm
            categories={categories}
            close={close}
            first={!new URLSearchParams(location.search).has('quickAdd')}
          />
        ) : (
          <Editor
            categories={categories}
            selected={selected?.id ?? ''}
            rule={panel.kind === 'rule' ? panel.rule : undefined}
            initialValue={panel.kind === 'rule' ? panel.initialValue : undefined}
            bulk={panel.kind === 'import'}
            close={close}
          />
        ))
      )}
    </>
  );
}
