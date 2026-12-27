import SQLite from 'better-sqlite3';
import { init, type Db, type Value, type Query } from './db.js';
export async function openDb(path: string) {
  const file = new SQLite(path);
  file.pragma('foreign_keys = ON');
  file.pragma('journal_mode = WAL');
  const execute = file.transaction((queries: Query[]) =>
    queries.map(([query, ...params]) => file.prepare(query).run(...params).changes),
  );
  const db: Db = {
    async all<T>(sql: string, ...params: Value[]) {
      return file.prepare(sql).all(...params) as T[];
    },
    async batch(queries) {
      return execute(queries);
    },
  };
  await init(db);
  return { ...db, close: () => file.close() };
}
