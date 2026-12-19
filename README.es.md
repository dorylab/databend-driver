# ![Databend logo](assets/icon.png) Databend

[English](README.md) · [简体中文](README.zh.md) · [日本語](README.ja.md)

Dory 0.41.3 o posterior proporciona la consola SQL y el explorador. Los permisos determinan quién puede ejecutar SQL, exportar resultados, importar en tablas nuevas o existentes y cambiar el nombre de una tabla. La importación confirma los datos por lotes.

Para Databend Cloud, utiliza el endpoint HTTPS del tenant, el usuario SQL, su contraseña y el nombre del warehouse. En instalaciones locales, el puerto HTTP predeterminado es 8000. La base de datos y el rol son opcionales. Cada sentencia se ejecuta en una sesión independiente.

Verificado con Databend v1.2.881 autoalojado. El servicio SQL HTTP debe devolver SQL NULL como null de JSON al usar `format_null_as_str=0`. La comprobación rechaza versiones como v1.2.250 que codifican igual SQL NULL y el texto `NULL`. Actualiza el servicio si Dory indica esta incompatibilidad.

Con Node.js 24 ejecuta npm ci, npm test y npm run package:local. Instala el archivo desde el centro de aplicaciones de Dory. [README](README.md)

Para la versión de desarrollo de Dory con Explorer y SQL Console nativos, consulta [Databend Studio](studio/README.md).
