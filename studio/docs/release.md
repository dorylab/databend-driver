Databend Studio opens on Overview and uses Dory’s native Explorer and SQL Console. Install through App Center in Dory 0.45.0 or later on Apple silicon Macs or self-hosted Linux x64 and arm64.

- Query matching rows or run a grouped aggregate in Work with SQL read access. Reuse the ordered result in Chart and Report. Knowledge can read declared column types and nullability.
- Configure SSH tunnels, custom CA certificates or mutual TLS in Dory. Connection tests, queries and Stage uploads share these settings.
- Browse a Stage or upload a CSV, NDJSON or Parquet file. Preview the data, map columns and review the import before creating or appending to a table.
- Compare FUSE snapshots by unique, non-null fields. See inserted, deleted and modified rows with old and new values side by side. Restore a snapshot to a new table without overwriting the source.
- Dory checks SQL read and write permissions for each operation. Databend enforces the credentials and role of the connection.

Analysis, Stage uploads and snapshot recovery were verified against self-hosted Databend Server 1.2.881 on macOS and Linux. Databend Cloud was not tested for this release. A row comparison can scan both snapshots. See the [Studio guide](https://github.com/dorylab/databend-driver/blob/v0.4.0/studio/README.md) for limits and deployment details.
