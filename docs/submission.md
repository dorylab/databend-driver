# Databend 0.2.0

| Catalog field        | Value                                |
| -------------------- | ------------------------------------ |
| App ID               | dory.databend-studio                 |
| Publisher            | dorylab                              |
| Driver ID            | databend                             |
| Minimum Dory version | 0.41.3                               |
| Platforms            | darwin-arm64, linux-x64, linux-arm64 |

[SQL Console](gallery/sql-console.png)

## Description

Connect Dory to Databend Cloud or a self-hosted query node. Choose a database, browse tables and views in Explorer, and open the SQL console against the same database.

## Release notes

Uses the shared Dory SSH tunnel and TLS settings. Includes SQL account authentication, Cloud warehouse selection, optional database and role, database and table discovery, column inspection, paginated row previews and single-statement SQL execution. The driver uses Dory's SQL Console and Explorer, streams results and supports table rename and batched create or append imports.

Verified against self-hosted v1.2.881. The driver checks the SQL HTTP endpoint on connection test and open. The endpoint must preserve SQL NULL separately from the string `NULL` with `format_null_as_str=0`. v1.2.250 fails this check.

## Permissions

The driver receives the connection selected in Dory and connects to that SQL endpoint. Catalog, schema and scan capabilities list accessible objects, describe columns and preview rows. SQL execution is available to users with a Dory read grant; the host permits a restricted read grammar. The separate SQL write grant admits statements outside that grammar, including DDL and DML. Databend enforces the credentials and role supplied on the connection. Dory provides the entire user interface. The package has no native driver dependencies.

## Review artifacts

The package job produces platform archives and checksums in dist. Release signing and catalog publication are performed separately.

[Databend logo](https://www.databend.com/img/logo.svg) from the official Databend website.
