# Databend Studio 0.4.0

Databend Studio opens on Overview. Use Stage for imports, Time Travel for historical data, or open Dory’s native Explorer and SQL Console. Overview only queries the server for connection details when requested. The reported warehouse is the configured name.

This App API v2 workspace requires Dory 0.45.0 or later and builds with Dory App Kit 1.2.0. The [driver-only build](../README.md) has its own release and protocol dependencies.

## Connect

On Desktop, install the matching archive in App Center and create a Databend connection. The API v2 editor requires credentials again when editing. On self-hosted Web, a platform admin assigns the remote data source to an organization. Members with access select the assigned resource when creating a connection.

Use the HTTPS tenant endpoint and warehouse from the Cloud Connect dialog or the SQL HTTP endpoint of a self-hosted query node, usually port 8000. Set the SQL username and password and optionally the database and role. Use HTTPS outside a trusted local environment. On Desktop, use **SSH Tunnel** and **TLS/SSL** in the connection dialog. In self-hosted Web, a platform administrator configures these options on the remote source assignment. The default uses the endpoint scheme. For HTTPS, use system trust, supply a PEM CA, or select mutual TLS with a client certificate and private key. Explicit TLS modes require an `https://` endpoint. For SSH, supply the bastion host key fingerprint (SHA256) and a password or private key. Keep the database hostname in the endpoint so certificate verification uses the correct name.

Dory handles the tunnel and certificates for connection tests, Explorer, SQL, Stage uploads and Time Travel. The endpoint must distinguish a SQL null from the string `NULL`.

## Work, Chart, Report and Knowledge

Knowledge reads the declared column names, types and nullability through `describeMetadata`. It shares the selected database and the `DESCRIBE TABLE` result with Explorer. A failed or truncated description is an error.

With SQL read access, Work can query a table or view and reuse the result in Chart and Report. The driver accepts structured inputs for these two reads. Use the host’s authorized SQL path for a SQL statement.

- `sqlRead_analyze` groups and aggregates all matching source rows in Databend. For example, `{"table":"orders","groupBy":["period"],"measures":[{"op":"sum","column":"amount","as":"revenue"}],"filter":{"status":"valid"}}` returns revenue by period. Supported operations are `sum`, `avg`, `min`, `max` and `count`. Omit `column` for a row count. Omit `groupBy` for a single result row.
- `sqlRead_rows` returns details. For example, `{"table":"orders","columns":["id","amount"],"filter":{"status":"valid","note":null}}` selects valid orders with a SQL null note. Omitting `columns` selects every declared column.

Both methods accept an optional `database` and combine equality filters with AND. Use exact field names. Large integers and decimals remain strings. The driver orders results by all selected detail fields or grouping keys. Each page recomputes the bounded result. FUSE reads use the latest snapshot when available. If the snapshot, query or ordered result changes between pages, start again from the first page. A refresh reads the current version.

Pages contain up to 50 rows. The driver marks incomplete results as partial and disables replay when a result exceeds 5,000 rows, the 2 MiB wire limit or 8 MiB after expanding column names. Oversized rows may fail. Narrow the selection or use a source aggregate for larger data sets.

## Stage

Follow the four steps across the top of the page. Choose a file, preview the data, configure the target table and review the import. The Back button keeps the current mapping when the file and parsing options stay the same. Only the final Import button writes table data. A local upload writes the file to Stage separately.

Select the user Stage `~` or a visible named Stage, then click Browse to navigate folders and open a staged file. You can also enter a relative folder path and press Enter to browse it. Select an existing file or drop one file to upload. Uploads use a unique `dory/<transfer-id>/` folder and a single multipart [Databend HTTP request](https://docs.databend.com/developer/apis/http). The progress indicator tracks bytes accepted by the driver. Only a successful server response and file lookup open the preview. After cancellation or a lost response, check the Stage before resubmitting. Other users of the same SQL account may see the file.

- CSV supports a header switch for comma-separated files. Select an existing Databend CSV file format for custom delimiters and header skipping. That format controls both preview and load.
- NDJSON and JSONL map top-level keys. Use nullable columns for missing fields and VARIANT for nested values.
- Parquet maps named columns. Large integers and decimal values remain text in the preview.

Review the sample, choose a database and create a table or append to an existing one. You can adjust new column names, types and nullability or map fields to existing columns. The driver checks the selected file, saved format and mapped columns before [COPY INTO](https://docs.databend.com/sql/sql-commands/dml/dml-copy-into-table). The load keeps the source file, stops on error and leaves Databend duplicate detection enabled. A fresh upload creates a new path.

Creating the table and copying data are separate writes. If creation succeeds and copying fails, check the error code, query ID and file history, then continue in append mode. A timeout or lost reply may mean a write completed. Check the destination and query history before retrying. The UI never automatically retries writes.

## Time Travel

Choose a FUSE table, select a [snapshot](https://docs.databend.com/sql/sql-functions/system-functions/fuse_snapshot) and preview it. Optionally compare two versions on the same history page. The change column subtracts the baseline from the selected version. Swap versions to change which one will be restored. Review the source snapshot and destination, then click Confirm restore. The preview reads up to 50 rows using the full snapshot ID.

Row changes match records by a unique, non-null key. Studio suggests common ID names. Verify that the key identifies the same entity across versions or choose up to eight fields. Changing a key value counts as a deletion and an addition. The driver checks both snapshots for duplicate or null keys before joining them. The totals cover all changed rows, with up to 100 changes per page. For more than 100,000 rows across both snapshots, confirm the scan before running it. Each page can scan both snapshots. Row comparison requires matching column layouts with at most 254 columns. Sample data remains available separately.

Recovery uses a plain CREATE TABLE AS SELECT with the selected [historical version](https://docs.databend.com/guides/data-management/time-travel). Choose a database and an unused name. Existing tables are never overwritten. The new table contains the visible data. Review its grants, policies and storage settings separately.

## Limits

- SQL read permission enables the custom queries. Writes also require Dory SQL write permission and the corresponding Databend privileges. The uploader uses the login role. It refuses an explicitly configured role that differs from the login role.
- Lists show 100 entries per page. Named Stages use simple names with letters, digits, underscores and hyphens. Choose a supported extension and a simple file name. Unsupported paths and column types are rejected.
- Inference samples at most 1,000 records from one file and accepts up to 256 columns. Above 100,000,000 bytes or if inference fails, check the fields manually. CSV fallback previews the first position. Explicitly add further positions. Large rows may exceed the driver’s 2 MiB result limit.
- File identity checks use available size, timestamp and checksum. They cannot lock the file or table against concurrent changes. Snapshot retention and server permissions still apply.

## Development

Use Node.js 24 from this directory.

    npm ci
    npm run dev
    npm run typecheck
    npm run lint
    npm test
    npm run check
    npm run package
    npm run package:local

The App Kit preview uses synthetic HTTP responses and discards uploads. The live tests are opt-in. Set STUDIO_TEST_ENDPOINT, STUDIO_TEST_USER and STUDIO_TEST_PASSWORD for a disposable account that can manage a temporary database, Stage and file format. The analysis test uses its own temporary database and verifies aggregation, view reads, typed filtering, continuations and refresh. Never commit those variables. Run the root driver tests separately.

The adapter copies shared sources from ../driver/src during builds. Edit the shared source or the Studio adapter directly. For upgrades keep the original identity. Local packages use local.databend-studio and catalog packages use dory.databend-studio. Rolling back the app keeps the data written to Databend. See the [validation record](VALIDATION.md).
