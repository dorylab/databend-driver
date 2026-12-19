# Databend Studio

This App API v2 package requires a Dory development build that accepts native-only remote workspaces. Opening a connection goes directly to Dory Explorer. The sidebar contains SQL Console and Explorer. The App Kit still requires a static HTML file for packaging. No custom page or frontend script runs.

With Node.js 24, run these commands from this directory.

    npm ci
    npm run check
    npm test
    npm run package:local

Install the archive from dist/local through App Center. The local ID remains local.databend-studio so saved connections survive upgrades. Use the SQL HTTP endpoint (typically port 8000), username, password and optional database, role and warehouse. Use HTTPS for hosted instances.

Test the native views in Dory Desktop. Open a connection, inspect a table in Explorer and run Quick Query to open SQL Console. The driver tests use a synthetic HTTP fixture.

The adapter stages the shared Databend sources from ../driver/src at build time. Each SDK has its own protocol types. Studio exposes the host's supported metadata, scan and SQL methods. Streaming, imports, table rename and managed tunnel settings remain in the [driver-only build](../README.md). No credentials are packaged.
