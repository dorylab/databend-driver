export type Format = 'CSV' | 'NDJSON' | 'PARQUET';
export type Field = { name: string; type: string; nullable: boolean };
export type SourceFile = { stage: string; path: string; size: string; modified: string; checksum: string };
export type CsvFormat = { name: string; options: string };
export type FileOptions = SourceFile & { format: Format; header: boolean; csvFormat?: CsvFormat };
export type Result = { columns: { name: string; type: string }[]; rows: (string | boolean | number | null)[][]; truncated: boolean };
export type Inspection = { fields: Field[]; sample: Result; manual: boolean };
export type Snapshot = { id: string; time: string; rows: string; bytes: string };
export type Destination = { database: string; table: string };
export type Mapping = { source: string; name: string; type: string; nullable: boolean };
export type Receipt = { queryId: string; errorCode?: number; status: 'done' | 'unknown' | 'failed'; result?: Result };
export type ConnectionInfo = { version: string; role: string; database: string; warehouse: string };

export type ChangeKind = 'added' | 'removed' | 'modified';
type Cells = Result['rows'][number];
export type RowChange = { kind: ChangeKind; before: Cells | null; after: Cells | null };
export type SnapshotDiff =
    | { issue: 'invalidKey' | 'differentSchema' | 'tooWide' }
    | { columns: string[]; changes: RowChange[]; totals: Record<ChangeKind, string>; more: boolean };
