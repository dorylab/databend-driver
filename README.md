# ![Databend logo](assets/icon.png) Databend

[简体中文](README.zh.md) · [日本語](README.ja.md) · [Español](README.es.md)

A Dory Data Source App for Databend Cloud and self-hosted Databend. Browse visible databases, filter tables and views, inspect columns and projected rows in Explorer, and run individual statements in the SQL console. Requires Dory Desktop or self-hosted Dory 0.41.3 or later.

For the workbench with Overview, Stage uploads and Time Travel, see [Databend Studio](studio/README.md). It builds separately from this driver.

## Connect

Create a Databend connection in Dory. For Cloud use the HTTPS tenant endpoint, SQL username and password, database and warehouse from the Connect dialog. For a local query node the usual endpoint is HTTP on port 8000. Role and database are optional. Dory stores connection credentials and sends them only to the driver. Configure the Databend SQL role for the privileges this connection should exercise.

The SQL HTTP endpoint must return SQL NULL as JSON null when `format_null_as_str=0`. Verified with self-hosted Databend v1.2.881. The connection check rejects older endpoints such as v1.2.250 that encode SQL NULL and the text `NULL` identically. Upgrade the query service if Dory reports this incompatibility.

Open the connection to use Dory's SQL Console and Explorer. The driver has no frontend. Dory controls history, retained results, exports and Copilot access. Copilot tools may only submit permitted read queries. Users with write access can run individual statements, rename tables and import into a new or existing table. Import batches commit independently. Check the target before retrying an interrupted write. Cell editing and replace imports are unavailable. Each statement uses its own session, so select the database in the console.

The HTTP driver follows result pages, streams bounded pages, and keeps large integers and decimals as text. Explore pages use offset pagination; concurrent writes can change subsequent pages. Databend Cloud can resume a suspended warehouse when the app reads metadata or executes SQL.

[Databend SQL HTTP API](https://docs.databend.com/developer/apis/http) · [SQL connection settings](https://docs.databend.com/developer/drivers)

## Develop

Use Node.js 24. The vendor directory includes the matching Dory App Kit and protocol packages. For a local upgrade, use the same local app identity as the earlier preview. Choose the archive under dist/local-unified in App Center. Existing connections are stored by the host.

    npm ci
    npm run typecheck
    npm run lint
    npm test
    npm run check
    npm run package:local

For a catalog review build, run npm run package on the target platform. The catalog and local identities have separate connections. [Submission notes](docs/submission.md)

For the Dory development build with native Explorer and SQL Console, see [Databend Studio](studio/README.md).
