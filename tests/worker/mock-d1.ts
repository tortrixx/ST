type Row = Record<string, unknown>;

interface TableStore {
  app_settings: Row[];
  subscriptions: Row[];
  payment_records: Row[];
  notification_channels: Row[];
  reminder_dedupe: Row[];
  delivery_logs: Row[];
  scheduler_runs: Row[];
  exchange_rates_cache: Row[];
}

type TableName = keyof TableStore;

function cloneStore(store: TableStore): TableStore {
  return {
    app_settings: store.app_settings.map((r) => ({ ...r })),
    subscriptions: store.subscriptions.map((r) => ({ ...r })),
    payment_records: store.payment_records.map((r) => ({ ...r })),
    notification_channels: store.notification_channels.map((r) => ({ ...r })),
    reminder_dedupe: store.reminder_dedupe.map((r) => ({ ...r })),
    delivery_logs: store.delivery_logs.map((r) => ({ ...r })),
    scheduler_runs: store.scheduler_runs.map((r) => ({ ...r })),
    exchange_rates_cache: store.exchange_rates_cache.map((r) => ({ ...r })),
  };
}

function normalizeSql(sql: string): string {
  return sql.replace(/\s+/g, ' ').trim();
}

function splitTopLevelComma(input: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let inSingleQuote = false;
  let current = '';
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === "'" && input[i - 1] !== '\\') {
      inSingleQuote = !inSingleQuote;
      current += ch;
      continue;
    }
    if (!inSingleQuote) {
      if (ch === '(') depth += 1;
      else if (ch === ')') depth -= 1;
      else if (ch === ',' && depth === 0) {
        parts.push(current.trim());
        current = '';
        continue;
      }
    }
    current += ch;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function compareValues(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (a === null || a === undefined) return -1;
  if (b === null || b === undefined) return 1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b));
}

function likeMatch(value: unknown, pattern: string): boolean {
  const text = String(value ?? '').toLowerCase();
  const escaped = pattern
    .toLowerCase()
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/%/g, '.*')
    .replace(/_/g, '.');
  return new RegExp(`^${escaped}$`).test(text);
}

const PRIMARY_KEY: Record<TableName, string> = {
  app_settings: 'key',
  subscriptions: 'id',
  payment_records: 'id',
  notification_channels: 'id',
  reminder_dedupe: 'dedupe_key',
  delivery_logs: 'id',
  scheduler_runs: 'id',
  exchange_rates_cache: 'base_currency',
};

function validateRowConstraints(table: TableName, row: Row, store: TableStore, excludeIdx = -1): void {
  const pkCol = PRIMARY_KEY[table];
  if (row[pkCol] === null || row[pkCol] === undefined) {
    throw new Error(`NOT NULL constraint failed: ${table}.${pkCol}`);
  }
  const existingRows = store[table];
  for (let i = 0; i < existingRows.length; i++) {
    if (i === excludeIdx) continue;
    if (existingRows[i][pkCol] === row[pkCol]) {
      throw new Error(`UNIQUE constraint failed: ${table}.${pkCol}`);
    }
  }

  if (table === 'subscriptions') {
    if (!['active', 'paused', 'canceled'].includes(String(row.status))) {
      throw new Error(`CHECK constraint failed: subscriptions.status (${String(row.status)})`);
    }
    if (!['auto_advance', 'manual_renew', 'reset_on_pay'].includes(String(row.renewal_policy))) {
      throw new Error(`CHECK constraint failed: subscriptions.renewal_policy`);
    }
    if (!['solar', 'lunar'].includes(String(row.calendar_type))) {
      throw new Error(`CHECK constraint failed: subscriptions.calendar_type`);
    }
    const iv = Number(row.interval_value);
    if (!Number.isInteger(iv) || iv < 1 || iv > 1000) {
      throw new Error(`CHECK constraint failed: subscriptions.interval_value`);
    }
    if (!['day', 'month', 'year'].includes(String(row.interval_unit))) {
      throw new Error(`CHECK constraint failed: subscriptions.interval_unit`);
    }
    if (![0, 1].includes(Number(row.end_of_month))) {
      throw new Error(`CHECK constraint failed: subscriptions.end_of_month`);
    }
    if (row.overdue_repeat_hours !== null && row.overdue_repeat_hours !== undefined) {
      const h = Number(row.overdue_repeat_hours);
      if (!Number.isInteger(h) || h < 1 || h > 168) {
        throw new Error(`CHECK constraint failed: subscriptions.overdue_repeat_hours`);
      }
    }
  }

  if (table === 'payment_records') {
    if (!['initial', 'manual', 'auto'].includes(String(row.kind))) {
      throw new Error(`CHECK constraint failed: payment_records.kind`);
    }
    const subExists = store.subscriptions.some((s) => s.id === row.subscription_id);
    if (!subExists) {
      throw new Error(`FOREIGN KEY constraint failed: payment_records.subscription_id`);
    }
    if (row.kind === 'auto') {
      for (let i = 0; i < store.payment_records.length; i++) {
        if (i === excludeIdx) continue;
        const other = store.payment_records[i];
        if (
          other.kind === 'auto' &&
          other.subscription_id === row.subscription_id &&
          other.period_start === row.period_start &&
          other.period_end === row.period_end
        ) {
          throw new Error(`UNIQUE constraint failed: idx_payments_auto_idempotent`);
        }
      }
    }
  }

  if (table === 'notification_channels') {
    if (![0, 1].includes(Number(row.enabled))) {
      throw new Error(`CHECK constraint failed: notification_channels.enabled`);
    }
  }

  if (table === 'delivery_logs') {
    if (!['sent', 'failed'].includes(String(row.status))) {
      throw new Error(`CHECK constraint failed: delivery_logs.status`);
    }
  }

  if (table === 'scheduler_runs') {
    if (![0, 1].includes(Number(row.in_window))) {
      throw new Error(`CHECK constraint failed: scheduler_runs.in_window`);
    }
    if (!['ok', 'error'].includes(String(row.status))) {
      throw new Error(`CHECK constraint failed: scheduler_runs.status`);
    }
  }
}

class MockD1PreparedStatement implements D1PreparedStatement {
  private readonly params: unknown[];

  constructor(
    private readonly db: MockD1Database,
    private readonly query: string,
    params: unknown[] = [],
  ) {
    this.params = params;
  }

  bind(...values: unknown[]): D1PreparedStatement {
    return new MockD1PreparedStatement(this.db, this.query, values);
  }

  async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
    const res = await this.all<Record<string, unknown>>();
    if (res.results.length === 0) return null;
    const row = res.results[0];
    if (colName) {
      return (row[colName] as T) ?? null;
    }
    return row as T;
  }

  async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    return this.db._execute<T>(this.query, this.params);
  }

  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    return this.db._execute<T>(this.query, this.params);
  }

  async raw<T = unknown[]>(options?: { columnNames?: boolean }): Promise<T[]> {
    const res = await this.all<Record<string, unknown>>();
    const rows = res.results.map((r) => Object.values(r));
    if (options?.columnNames && res.results.length > 0) {
      return [Object.keys(res.results[0]), ...rows] as unknown as T[];
    }
    return rows as unknown as T[];
  }

  _getQueryAndParams(): { query: string; params: unknown[] } {
    return { query: this.query, params: this.params };
  }
}

export class MockD1Database implements D1Database {
  private store: TableStore = {
    app_settings: [],
    subscriptions: [],
    payment_records: [],
    notification_channels: [],
    reminder_dedupe: [],
    delivery_logs: [],
    scheduler_runs: [],
    exchange_rates_cache: [],
  };

  prepare(query: string): D1PreparedStatement {
    return new MockD1PreparedStatement(this, query);
  }

  async batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
    const snapshot = cloneStore(this.store);
    const results: D1Result<T>[] = [];
    try {
      for (const stmt of statements) {
        const mockStmt = stmt as MockD1PreparedStatement;
        const { query, params } = mockStmt._getQueryAndParams();
        results.push(this._executeSync<T>(query, params));
      }
      return results;
    } catch (err) {
      this.store = snapshot;
      throw err;
    }
  }

  async exec(query: string): Promise<D1ExecResult> {
    const statements = query
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean);
    let count = 0;
    for (const s of statements) {
      this._executeSync(s, []);
      count += 1;
    }
    return { count, duration: 0 };
  }

  withSession(_constraintOrBookmark?: string): D1DatabaseSession {
    return this as unknown as D1DatabaseSession;
  }

  async dump(): Promise<ArrayBuffer> {
    return new ArrayBuffer(0);
  }

  _snapshot(): TableStore {
    return cloneStore(this.store);
  }

  async _execute<T>(sql: string, params: unknown[]): Promise<D1Result<T>> {
    return this._executeSync<T>(sql, params);
  }

  private _executeSync<T>(rawSql: string, params: unknown[]): D1Result<T> {
    const sql = normalizeSql(rawSql);
    const upper = sql.toUpperCase();

    if (upper.startsWith('SELECT ')) {
      const rows = this.execSelect(sql, params);
      return {
        results: rows as T[],
        success: true,
        meta: {
          duration: 0,
          size_after: 0,
          rows_read: rows.length,
          rows_written: 0,
          last_row_id: 0,
          changed_db: false,
          changes: 0,
        },
      };
    }

    if (upper.startsWith('INSERT ')) {
      const changes = this.execInsert(sql, params);
      return {
        results: [],
        success: true,
        meta: {
          duration: 0,
          size_after: 0,
          rows_read: 0,
          rows_written: changes,
          last_row_id: 0,
          changed_db: changes > 0,
          changes,
        },
      };
    }

    if (upper.startsWith('UPDATE ')) {
      const changes = this.execUpdate(sql, params);
      return {
        results: [],
        success: true,
        meta: {
          duration: 0,
          size_after: 0,
          rows_read: 0,
          rows_written: changes,
          last_row_id: 0,
          changed_db: changes > 0,
          changes,
        },
      };
    }

    if (upper.startsWith('DELETE ')) {
      const changes = this.execDelete(sql, params);
      return {
        results: [],
        success: true,
        meta: {
          duration: 0,
          size_after: 0,
          rows_read: 0,
          rows_written: changes,
          last_row_id: 0,
          changed_db: changes > 0,
          changes,
        },
      };
    }

    throw new Error(`Unsupported SQL in MockD1Database: ${sql}`);
  }

  private resolveValue(token: string, params: unknown[], paramIdx: { i: number }): unknown {
    const t = token.trim();
    if (t === '?') {
      return params[paramIdx.i++];
    }
    if (t.toUpperCase() === 'NULL') return null;
    if (t.startsWith("'") && t.endsWith("'")) {
      return t.slice(1, -1).replace(/''/g, "'");
    }
    if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t);
    return t;
  }

  private evaluateWhere(
    whereSql: string | undefined,
    row: Row,
    params: unknown[],
    paramIdx: { i: number },
  ): boolean {
    if (!whereSql) return true;
    const trimmed = whereSql.trim();

    // Support top-level OR
    const orParts = this.splitBooleanKeyword(trimmed, 'OR');
    if (orParts.length > 1) {
      const startIdx = paramIdx.i;
      let matched = false;
      // Consume all placeholders consistently
      let cursor = startIdx;
      for (const part of orParts) {
        const subIdx = { i: cursor };
        if (this.evaluateWhere(part, row, params, subIdx)) {
          matched = true;
        }
        cursor = subIdx.i;
      }
      paramIdx.i = cursor;
      return matched;
    }

    const andParts = this.splitBooleanKeyword(trimmed, 'AND');
    if (andParts.length > 1) {
      let allTrue = true;
      for (const part of andParts) {
        if (!this.evaluateWhere(part, row, params, paramIdx)) {
          allTrue = false;
        }
      }
      return allTrue;
    }

    let expr = trimmed;
    if (expr.startsWith('(') && expr.endsWith(')')) {
      return this.evaluateWhere(expr.slice(1, -1), row, params, paramIdx);
    }

    // Handle `col NOT IN (SELECT col FROM table ORDER BY ... LIMIT N)`
    const notInMatch = /^(\w+)\s+NOT\s+IN\s*\((SELECT\s+.+)\)$/i.exec(expr);
    if (notInMatch) {
      const col = notInMatch[1];
      const subSelectSql = notInMatch[2];
      const subRows = this.execSelect(subSelectSql, []);
      const subValues = new Set(subRows.map((r) => r[col] ?? Object.values(r)[0]));
      return !subValues.has(row[col]);
    }

    // Handle `col LIKE ?`
    const likeExpr = /^(\w+)\s+LIKE\s+(\?|'[^']*')$/i.exec(expr);
    if (likeExpr) {
      const val = this.resolveValue(likeExpr[2], params, paramIdx);
      return likeMatch(row[likeExpr[1]], String(val ?? ''));
    }

    // Handle binary comparisons: =, !=, <, <=, >, >=
    const cmpMatch = /^(\w+)\s*(=|!=|<=|>=|<|>)\s*(\?|NULL|'[^']*'|-?\d+(?:\.\d+)?)$/i.exec(expr);
    if (cmpMatch) {
      const [, col, op, rhsToken] = cmpMatch;
      const rhs = this.resolveValue(rhsToken, params, paramIdx);
      const lhs = row[col];
      switch (op) {
        case '=':
          return lhs === rhs;
        case '!=':
          return lhs !== rhs;
        case '<':
          return compareValues(lhs, rhs) < 0;
        case '<=':
          return compareValues(lhs, rhs) <= 0;
        case '>':
          return compareValues(lhs, rhs) > 0;
        case '>=':
          return compareValues(lhs, rhs) >= 0;
      }
    }

    throw new Error(`Unsupported WHERE expression in MockD1: ${expr}`);
  }

  private splitBooleanKeyword(expr: string, keyword: 'AND' | 'OR'): string[] {
    const parts: string[] = [];
    let depth = 0;
    let inSingleQuote = false;
    let lastCut = 0;
    const upper = expr.toUpperCase();
    const kw = ` ${keyword} `;

    for (let i = 0; i < expr.length; i++) {
      const ch = expr[i];
      if (ch === "'" && expr[i - 1] !== '\\') {
        inSingleQuote = !inSingleQuote;
        continue;
      }
      if (inSingleQuote) continue;
      if (ch === '(') depth += 1;
      else if (ch === ')') depth -= 1;
      else if (depth === 0 && upper.startsWith(kw, i)) {
        parts.push(expr.slice(lastCut, i).trim());
        lastCut = i + kw.length;
        i += kw.length - 1;
      }
    }
    parts.push(expr.slice(lastCut).trim());
    return parts;
  }

  private execSelect(sql: string, params: unknown[]): Row[] {
    const match =
      /^SELECT\s+(.+?)\s+FROM\s+(\w+)(?:\s+WHERE\s+(.+?))?(?:\s+ORDER\s+BY\s+(.+?))?(?:\s+LIMIT\s+(\?|\d+))?$/i.exec(
        sql,
      );
    if (!match) {
      throw new Error(`Unsupported SELECT SQL in MockD1: ${sql}`);
    }

    const [, colsRaw, tableRaw, whereRaw, orderRaw, limitRaw] = match;
    const table = tableRaw as TableName;
    if (!(table in this.store)) {
      throw new Error(`Unknown table: ${table}`);
    }

    // Separate LIMIT ? from WHERE params
    let whereParams = params;
    let limitVal: number | null = null;
    if (limitRaw) {
      if (limitRaw === '?') {
        limitVal = Number(params[params.length - 1]);
        whereParams = params.slice(0, -1);
      } else {
        limitVal = Number(limitRaw);
      }
    }

    let rows = this.store[table]
      .filter((row) => this.evaluateWhere(whereRaw, row, whereParams, { i: 0 }))
      .map((r) => ({ ...r }));

    if (orderRaw) {
      const orderSpecs = orderRaw.split(',').map((part) => {
        const [col, dir] = part.trim().split(/\s+/);
        return { col, desc: dir?.toUpperCase() === 'DESC' };
      });
      rows.sort((a, b) => {
        for (const spec of orderSpecs) {
          const cmp = compareValues(a[spec.col], b[spec.col]);
          if (cmp !== 0) return spec.desc ? -cmp : cmp;
        }
        return 0;
      });
    }

    if (limitVal !== null) {
      rows = rows.slice(0, limitVal);
    }

    if (colsRaw.trim() !== '*') {
      const cols = colsRaw.split(',').map((c) => c.trim());
      rows = rows.map((r) => {
        const projected: Row = {};
        for (const c of cols) {
          projected[c] = r[c];
        }
        return projected;
      });
    }

    return rows;
  }

  private execInsert(sql: string, params: unknown[]): number {
    // Conditional insert used by CAS renew / auto-advance: insert only when an EXISTS subquery
    // matches (i.e. the preceding conditional UPDATE in the same batch won the race).
    const conditionalMatch =
      /^INSERT(?:\s+(OR\s+IGNORE))?\s+INTO\s+(\w+)\s*\(([^)]+)\)\s*SELECT\s+(.+?)\s+WHERE\s+EXISTS\s*\(\s*SELECT\s+1\s+FROM\s+(\w+)\s+WHERE\s+(.+?)\s*\)$/i.exec(
        sql,
      );
    if (conditionalMatch) {
      const [, orIgnore, tableRaw, colsRaw, valsRaw, existsTableRaw, existsWhereRaw] =
        conditionalMatch;
      const table = tableRaw as TableName;
      const existsTable = existsTableRaw as TableName;
      const cols = colsRaw.split(',').map((c) => c.trim());
      const valTokens = splitTopLevelComma(valsRaw);
      if (cols.length !== valTokens.length) {
        throw new Error(`Column/value count mismatch in INSERT: ${sql}`);
      }
      const paramIdx = { i: 0 };
      const newRow: Row = {};
      for (let i = 0; i < cols.length; i++) {
        newRow[cols[i]] = this.resolveValue(valTokens[i], params, paramIdx);
      }
      const existsParams = params.slice(paramIdx.i);
      const exists = this.store[existsTable].some((row) =>
        this.evaluateWhere(existsWhereRaw, row, existsParams, { i: 0 }),
      );
      if (!exists) return 0;
      try {
        validateRowConstraints(table, newRow, this.store);
      } catch (err) {
        if (orIgnore && String(err).includes('UNIQUE constraint failed')) {
          return 0;
        }
        throw err;
      }
      this.store[table].push(newRow);
      return 1;
    }

    const match =
      /^INSERT(?:\s+(OR\s+IGNORE))?\s+INTO\s+(\w+)\s*\(([^)]+)\)\s*VALUES\s*\(([^)]+)\)(?:\s+ON\s+CONFLICT\s*\(([^)]+)\)\s+DO\s+UPDATE\s+SET\s+(.+))?$/i.exec(
        sql,
      );
    if (!match) {
      throw new Error(`Unsupported INSERT SQL in MockD1: ${sql}`);
    }

    const [, orIgnore, tableRaw, colsRaw, valsRaw, conflictColRaw, updateSetRaw] = match;
    const table = tableRaw as TableName;
    const cols = colsRaw.split(',').map((c) => c.trim());
    const valTokens = splitTopLevelComma(valsRaw);
    if (cols.length !== valTokens.length) {
      throw new Error(`Column/value count mismatch in INSERT: ${sql}`);
    }

    const paramIdx = { i: 0 };
    const newRow: Row = {};
    for (let i = 0; i < cols.length; i++) {
      newRow[cols[i]] = this.resolveValue(valTokens[i], params, paramIdx);
    }

    if (conflictColRaw && updateSetRaw) {
      const conflictCol = conflictColRaw.trim();
      const existingIdx = this.store[table].findIndex((r) => r[conflictCol] === newRow[conflictCol]);
      if (existingIdx !== -1) {
        const updated = { ...this.store[table][existingIdx] };
        const assignments = splitTopLevelComma(updateSetRaw);
        for (const assign of assignments) {
          const eqIdx = assign.indexOf('=');
          const targetCol = assign.slice(0, eqIdx).trim();
          const expr = assign.slice(eqIdx + 1).trim();
          if (expr.startsWith('excluded.')) {
            const srcCol = expr.slice('excluded.'.length).trim();
            updated[targetCol] = newRow[srcCol];
          } else {
            updated[targetCol] = this.resolveValue(expr, params, paramIdx);
          }
        }
        validateRowConstraints(table, updated, this.store, existingIdx);
        this.store[table][existingIdx] = updated;
        return 1;
      }
    }

    try {
      validateRowConstraints(table, newRow, this.store);
    } catch (err) {
      if (orIgnore && String(err).includes('UNIQUE constraint failed')) {
        return 0;
      }
      throw err;
    }

    this.store[table].push(newRow);
    return 1;
  }

  private execUpdate(sql: string, params: unknown[]): number {
    const match = /^UPDATE\s+(\w+)\s+SET\s+(.+?)(?:\s+WHERE\s+(.+))?$/i.exec(sql);
    if (!match) {
      throw new Error(`Unsupported UPDATE SQL in MockD1: ${sql}`);
    }

    const [, tableRaw, setRaw, whereRaw] = match;
    const table = tableRaw as TableName;
    const assignments = splitTopLevelComma(setRaw);

    const paramIdx = { i: 0 };
    const updates: Array<{ col: string; val: unknown }> = [];
    for (const assign of assignments) {
      const eqIdx = assign.indexOf('=');
      const col = assign.slice(0, eqIdx).trim();
      const rhs = assign.slice(eqIdx + 1).trim();
      updates.push({ col, val: this.resolveValue(rhs, params, paramIdx) });
    }

    const whereParams = params.slice(paramIdx.i);
    let changes = 0;
    for (let idx = 0; idx < this.store[table].length; idx++) {
      const row = this.store[table][idx];
      if (!this.evaluateWhere(whereRaw, row, whereParams, { i: 0 })) continue;
      const nextRow = { ...row };
      for (const u of updates) {
        nextRow[u.col] = u.val;
      }
      validateRowConstraints(table, nextRow, this.store, idx);
      this.store[table][idx] = nextRow;
      changes += 1;
    }
    return changes;
  }

  private execDelete(sql: string, params: unknown[]): number {
    const match = /^DELETE\s+FROM\s+(\w+)(?:\s+WHERE\s+(.+))?$/i.exec(sql);
    if (!match) {
      throw new Error(`Unsupported DELETE SQL in MockD1: ${sql}`);
    }
    const [, tableRaw, whereRaw] = match;
    const table = tableRaw as TableName;

    const kept: Row[] = [];
    const deletedIds: unknown[] = [];

    for (const row of this.store[table]) {
      const shouldDelete = this.evaluateWhere(whereRaw, row, params, { i: 0 });
      if (shouldDelete) {
        deletedIds.push(row[PRIMARY_KEY[table]]);
      } else {
        kept.push(row);
      }
    }

    this.store[table] = kept;

    // Enforce ON DELETE CASCADE from subscriptions -> payment_records
    if (table === 'subscriptions' && deletedIds.length > 0) {
      const idSet = new Set(deletedIds);
      this.store.payment_records = this.store.payment_records.filter(
        (p) => !idSet.has(p.subscription_id),
      );
    }

    return deletedIds.length;
  }
}
