import { useMutation } from '@tanstack/react-query';
import type { RuleTestResult } from '../contract.js';
import { extract } from './domains.js';
import { Dialog, ErrorLine, request, values } from './common.js';

export function RuleTest({ close }: { close: () => void }) {
  const test = useMutation({
    mutationFn: (target: string) => request<RuleTestResult>('rules/test', 'POST', { target }),
  });
  const result = test.data;
  return (
    <Dialog title="命中测试" close={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          test.mutate(extract(values(e.currentTarget).target));
        }}
      >
        <div className="line probe-input">
          <input
            autoFocus
            required
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            className="mono"
            aria-label="测试目标"
            name="target"
            placeholder="域名、网址、IP 或进程名"
            onPaste={(e) => {
              const raw = e.clipboardData.getData('text');
              const host = extract(raw);
              if (host !== raw) {
                e.preventDefault();
                e.currentTarget.value = host;
                test.reset();
              }
            }}
            onBlur={(e) => {
              e.currentTarget.value = extract(e.currentTarget.value);
            }}
            onChange={() => test.reset()}
          />
          <button className="primary" disabled={test.isPending}>
            {test.isPending ? '测试中' : '测试'}
          </button>
        </div>
        <ErrorLine error={test.error} />
        {result &&
          (result.first ? (
            <div>
              {[result.first, ...result.covered].map((hit, i) => (
                <div key={i} className="hit">
                  <div className="line">
                    <small>{i ? '被覆盖' : '首个命中'}</small>
                    <strong>{hit.categoryName}</strong>
                    <small className="right">{hit.source}</small>
                  </div>
                  <code>
                    {hit.type},{hit.value}
                  </code>
                </div>
              ))}
            </div>
          ) : (
            <span>未命中已管理的规则集</span>
          ))}
      </form>
    </Dialog>
  );
}
