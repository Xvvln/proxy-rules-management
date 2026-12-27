import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
export type Value = string | number | null;
export type Query = [string, ...Value[]];
export interface Db {
  paged?: boolean;
  all<T>(sql: string, ...args: Value[]): Promise<T[]>;
  batch(queries: Query[]): Promise<number[]>;
}
export interface Env {
  runtime: 'worker' | 'node';
  db: Db;
  ADMIN_PASSWORD: string;
  SESSION_SECRET: string;
  RULE_TOKEN?: string;
  BASE_URL?: string;
  address: string;
  origin: string;
  transport: (url: URL, proxy: string, agent: string, signal: AbortSignal) => Promise<Response>;
}
export type App = { Bindings: Env; Variables: { session: string } };
export type Ctx = Context<App>;
export function fail(message: string, status: 400 | 401 | 403 | 404 | 409 | 413 | 429 | 502 = 400): never {
  throw new HTTPException(status, { message });
}
export const id = () => crypto.randomUUID() as string;
export async function get(db: Db, key: string) {
  const [entry] = await db.all<{ value: string }>('SELECT value FROM settings WHERE key=?', key);
  return entry?.value ?? '';
}
export function put(key: string, value: string): Query {
  return ['INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)', key, value];
}
export function touch(...categoryIds: string[]): Query[] {
  return [...new Set(categoryIds.filter(Boolean))].map((cid) => put('rev:' + cid, id()));
}
export async function init(db: Db) {
  const schema = `
 CREATE TABLE IF NOT EXISTS categories(
 id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT NOT NULL UNIQUE COLLATE NOCASE,
 sortOrder INTEGER NOT NULL, enabled INTEGER NOT NULL, tokenLinksEnabled INTEGER NOT NULL, publicLinksEnabled INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS sources(
 id TEXT PRIMARY KEY, categoryId TEXT NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
 name TEXT NOT NULL,sourceType TEXT NOT NULL,url TEXT NOT NULL,geositeName TEXT NOT NULL,geoipName TEXT NOT NULL,
 enabled INTEGER NOT NULL,syncIntervalMinutes INTEGER NOT NULL,userAgent TEXT NOT NULL,
 lastStatus TEXT DEFAULT '',lastCount INTEGER DEFAULT 0,lastError TEXT DEFAULT '',lastSyncedAt INTEGER DEFAULT 0,
 lease INTEGER DEFAULT 0,UNIQUE(categoryId,sourceType,url,geositeName,geoipName));
 CREATE TABLE IF NOT EXISTS rules(
 id TEXT PRIMARY KEY, categoryId TEXT NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
 sourceId TEXT REFERENCES sources(id) ON DELETE CASCADE, type TEXT NOT NULL,value TEXT NOT NULL COLLATE NOCASE,
 note TEXT NOT NULL,enabled INTEGER NOT NULL);
 CREATE UNIQUE INDEX IF NOT EXISTS idx_identity ON rules(categoryId,type,value,ifnull(sourceId,''));
 CREATE INDEX IF NOT EXISTS idx_origin ON rules(sourceId);
 CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,expires INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS api_keys(id TEXT PRIMARY KEY,keyPrefix TEXT NOT NULL,secret TEXT NOT NULL UNIQUE,note TEXT NOT NULL,createdAt INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS rate_limits(ip TEXT PRIMARY KEY,attempts INTEGER NOT NULL,until INTEGER NOT NULL)`;
  await db.batch(schema.split(';').map((sql) => [sql]));
}
export async function pageRows<T>(db: Db, sql: string, ...params: Value[]) {
  // Stay below D1's per-response size limit even with large imported lists.
  if (!db.paged) return db.all<T>(sql, ...params);
  const result: T[] = [];
  for (;;) {
    const rows = await db.all<T>(sql + ' LIMIT 10000 OFFSET ?', ...params, result.length);
    result.push(...rows);
    if (rows.length < 10000) return result;
  }
}
