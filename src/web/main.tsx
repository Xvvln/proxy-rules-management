import { createRoot } from 'react-dom/client';
import { useEffect, useState } from 'react';
import { QueryClient, QueryClientProvider, useQuery, useMutation } from '@tanstack/react-query';
import { LogOut, Moon, Sun } from 'lucide-react';
import { request, ErrorLine, values, type Library } from './common.js';
import { Rules } from './Rules.js';
import { Sources, Subscriptions } from './Subscriptions.js';
import { Settings } from './Settings.js';
import './style.css';

const cache = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false, staleTime: 30000 } },
});
const pages = [
  ['#rules', '规则'],
  ['#sources', '来源'],
  ['#subscriptions', '订阅'],
  ['#settings', '设置'],
] as const;
function currentTab() {
  return pages.find(([hash]) => hash === location.hash)?.[0] ?? '#rules';
}
function App() {
  const [tab, select] = useState(currentTab);
  useEffect(() => {
    if (new URLSearchParams(location.search).has('quickAdd')) {
      history.replaceState(null, '', location.pathname + location.search + '#rules');
    }
    function sync() {
      const hash = currentTab();
      if (location.hash !== hash) history.replaceState(null, '', location.pathname + location.search + hash);
      select(hash);
    }
    sync();
    window.addEventListener('hashchange', sync);
    return () => window.removeEventListener('hashchange', sync);
  }, []);
  const [theme, setTheme] = useState(document.documentElement.dataset.theme);
  const session = useQuery({ queryKey: ['session'], queryFn: () => request<{ authenticated: boolean }>('auth/me') });
  const logged = session.data?.authenticated;
  const library = useQuery({
    queryKey: ['library'],
    queryFn: () => request<Library>('rulesets?summary=1'),
    enabled: logged === true,
  });
  const auth = useMutation({
    mutationFn: (password?: string) =>
      request(password === undefined ? 'auth/logout' : 'auth/login', 'POST', { password }),
    onSuccess: () => {
      history.replaceState(null, '', (logged ? '/admin/login' : '/admin') + location.search + location.hash);
      location.reload();
    },
  });
  function toggle() {
    const next = theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    localStorage.theme = next;
    setTheme(next);
  }
  const logo = (
    <strong className="brand">
      <svg viewBox="0 0 32 32" aria-hidden="true">
        <rect width="32" height="32" rx="7" fill="#000" />
        <path fill="#fff" d="M10 9h17l-4 5H6zm-1 9h14l-4 5H5z" />
      </svg>
      <span>Proxy Rules Management</span>
    </strong>
  );
  if (session.error)
    return (
      <main>
        <ErrorLine error={session.error} />
      </main>
    );
  if (session.isPending) return null;
  if (!logged)
    return (
      <main className="login">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            auth.mutate(values(e.currentTarget).password);
          }}
        >
          {logo}
          <label>
            管理密码
            <input autoFocus type="password" name="password" required autoComplete="current-password" />
          </label>
          <ErrorLine error={auth.error} />
          <button className="primary" disabled={auth.isPending}>
            登录
          </button>
        </form>
      </main>
    );
  return (
    <>
      <header>
        <div className="bar">
          {logo}
          <nav>
            {pages.map(([hash, label]) => (
              <button
                key={hash}
                onClick={() => {
                  location.hash = hash;
                }}
                aria-current={tab === hash ? 'page' : undefined}
              >
                {label}
              </button>
            ))}
          </nav>
          <div className="tools">
            <button className="icon" aria-label="切换主题" onClick={toggle}>
              {theme === 'dark' ? <Sun /> : <Moon />}
            </button>
            <button className="icon" aria-label="退出" onClick={() => auth.mutate(undefined)}>
              <LogOut />
              <span className="desktop">退出</span>
            </button>
          </div>
        </div>
      </header>
      <main>
        <ErrorLine error={library.error || auth.error} />
        {library.data && (
          <>
            {tab === '#rules' && <Rules categories={library.data.data.categories} />}
            {tab === '#sources' && (
              <Sources
                categories={library.data.data.categories}
                githubMirrorUrl={library.data.data.settings.githubMirrorUrl}
              />
            )}
            {tab === '#subscriptions' && <Subscriptions {...library.data} />}
            {tab === '#settings' && <Settings settings={library.data.data.settings} />}
          </>
        )}
      </main>
    </>
  );
}
createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={cache}>
    <App />
  </QueryClientProvider>,
);
