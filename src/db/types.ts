export interface ColumnInfo {
  name: string;
  type: string;
  nullable: boolean;
  primaryKey: boolean;
}

export interface ForeignKeyInfo {
  column: string;
  referencesTable: string;
  referencesColumn: string;
}

export interface TableInfo {
  name: string;
  rowCount: number;
}

export interface TableDescription {
  name: string;
  columns: ColumnInfo[];
  foreignKeys: ForeignKeyInfo[];
}

export interface QueryResult {
  columns: string[];
  rows: Record<string, unknown>[];
  /** True when more rows existed than the row limit allowed. */
  truncated: boolean;
}

/** Read-only access to one database. Every implementation must refuse writes at the engine level. */
export interface SqlDatabase {
  readonly dialect: "sqlite" | "postgres";
  listTables(): Promise<TableInfo[]>;
  describeTable(table: string): Promise<TableDescription | undefined>;
  query(sql: string, opts: { maxRows: number; timeoutMs: number }): Promise<QueryResult>;
  close(): Promise<void>;
}
