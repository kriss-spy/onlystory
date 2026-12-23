export function loadSqlJs(): Promise<{
  Database: new (data?: Uint8Array) => {
    exec(sql: string): { columns: string[]; values: unknown[][] }[];
    prepare(sql: string): {
      step(): boolean;
      get(): unknown[];
      free(): void;
    };
    close(): void;
  };
}>;
export function canDecryptDatabase(
  bytes: Uint8Array,
  keyHex: string,
): Promise<boolean>;
export function decryptDatabase(
  bytes: Uint8Array,
  keyHex: string,
  progress?: (done: number, total: number) => void,
): Promise<Uint8Array>;
export function decodeRow(
  bytes: Uint8Array,
  typeName: string,
  selectedSchema?: unknown,
): Record<string, unknown>;
export function exportDatabaseChapter(
  bytes: Uint8Array | null,
  config: Record<string, unknown>,
  group: number,
  progress?: (done: number, total: number) => void,
): Promise<{
  source: { GroupId: number; content: Record<string, unknown>[] };
  names: { DataList: Record<string, unknown>[] };
}>;
