import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, X } from 'lucide-react';
import type { RulesData, ClientLink, RuleConflict } from '../contract.js';

export type Library = { data: RulesData; links: Record<string, ClientLink[]> };
export class RequestError extends Error {
  constructor(
    message: string,
    readonly conflicts: RuleConflict[] = [],
  ) {
    super(message);
  }
}
export async function request<T = unknown>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const result = await fetch('/api/' + path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!result.ok) {
    const data = (await result.json()) as { error: string; details?: { conflicts?: RuleConflict[] } };
    if (result.status === 401 && path !== 'auth/login') location.replace('/admin/login');
    throw new RequestError(data.error, data.details?.conflicts);
  }
  return result.json() as Promise<T>;
}
type Change = { path: string; method?: string; body?: unknown };
export function useChange<T = unknown>(done?: (result: T) => void) {
  const cache = useQueryClient();
  return useMutation({
    mutationFn: ({ path, method = 'POST', body }: Change) => request<T>(path, method, body),
    async onSuccess(result) {
      await cache.invalidateQueries({ predicate: (q) => q.queryKey[0] !== 'session' });
      done?.(result);
    },
  });
}
export function ErrorLine({ error }: { error: Error | null }) {
  if (!error) return null;
  return (
    <div className="error" role="alert">
      {error.message}
      {error instanceof RequestError &&
        error.conflicts.map((c) => (
          <div key={c.id}>
            {c.categoryName} · <code>{c.value}</code> · {c.reason}
          </div>
        ))}
    </div>
  );
}
export function Dialog({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog ref={ref} onCancel={close} aria-label={title}>
      <div className="dialogTitle">
        <strong>{title}</strong>
        <button type="button" className="icon" aria-label="关闭" onClick={close}>
          <X />
        </button>
      </div>
      {children}
    </dialog>
  );
}
export function CopyButton({
  text,
  label = '复制',
  primary = false,
  disabled = false,
}: {
  text: string;
  label?: string;
  primary?: boolean;
  disabled?: boolean;
}) {
  const [state, set] = useState('');
  return (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      className={primary ? 'primary' : 'copy'}
      onClick={() =>
        navigator.clipboard.writeText(text).then(
          () => {
            set('已复制');
            setTimeout(() => set(''), 1600);
          },
          () => set('请手动复制'),
        )
      }
    >
      {state ? (
        <>
          <Check />
          {state}
        </>
      ) : (
        <>
          <Copy />
          {label}
        </>
      )}
    </button>
  );
}
export function values(form: HTMLFormElement) {
  return Object.fromEntries(new FormData(form)) as Record<string, string>;
}
