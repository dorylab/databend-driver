# Databend

Use the public Dory App SDK, App UI and App Driver interfaces with Node.js 24. See the [project guide](README.md) for development commands and the [submission notes](docs/submission.md) for the release scope.

Keep connection credentials, HTTP requests and query cleanup in the Node driver. Submit each SQL statement once. Retain the database chosen in Dory when listing, describing or scanning objects. Preserve column order, NULL and numeric precision across the driver protocol. Exercise query lifecycle changes with a multi-page response, cancellation and a lost write response.

Use App UI components, host theme tokens and English, simplified Chinese, Japanese and Spanish messages. Pass the selected database to the host when opening Explorer or the SQL console. Use the App Kit preview and the synthetic HTTP fixture in the Playwright test. Release images can be regenerated with `DATABEND_GALLERY_PATH=docs/gallery/databases.png npm run test:e2e`. Keep real credentials and private configuration files outside the project.
