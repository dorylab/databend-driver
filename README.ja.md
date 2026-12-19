# ![Databend logo](assets/icon.png) Databend

[English](README.md) · [简体中文](README.zh.md) · [Español](README.es.md)

Dory 0.41.3 以降で、共通の SQL コンソールとエクスプローラーを使用します。権限に応じて SQL 実行、結果のエクスポート、新規テーブルへのインポート、追記、テーブル名の変更が可能です。書き込みはバッチごとに確定します。

セルフホストの既定ポートは HTTP 8000 です。Databend Cloud にはテナントの HTTPS エンドポイント、SQL ユーザー、パスワード、ウェアハウスを指定します。データベースとロールは任意です。各 SQL 文は独立したセッションで実行されます。

セルフホストの Databend v1.2.881 で動作を確認しました。SQL HTTP サービスが `format_null_as_str=0` で SQL NULL を JSON の null として返す必要があります。v1.2.250 は SQL NULL と文字列 `NULL` を区別できないため、接続時にエラーが表示された場合はサービスを更新してください。

Node.js 24 で npm ci、npm test、npm run package:local を実行し、Dory のアプリセンターからインストールしてください。 [README](README.md)

Dory 開発版の標準 Explorer と SQL Consoleは [Databend Studio](studio/README.md) を参照してください。
