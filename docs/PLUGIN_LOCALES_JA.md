# 導入済みプラグインのローカル日本語辞書

**Plugin Locales JA** は保管庫内の JSON 辞書を読み込み、コミュニティプラグインの画面ラベルを日本語にします。辞書と本体は対象プラグインから独立しています。各プラグインや Translate が更新されても辞書は保持され、同じ原文の項目に引き続き適用されます。

## 導入

1. Obsidian の設定フォルダー内に `plugins/translate-plugin-locales/` を作り、[配布フォルダー](../dist/translate-plugin-locales/) の `main.js` と `manifest.json` をコピーします。
2. 同じ設定フォルダーの `translate-ui-locales/ja/` に、プラグイン ID ごとの `.json` を配置します。標準の設定フォルダーでは `.obsidian/translate-ui-locales/ja/` です。
3. Obsidian の **設定 → コミュニティプラグイン** を開いて **Plugin Locales JA** を有効にします。Obsidian の次回起動時も辞書が読み込まれます。
4. 辞書の編集後は、コマンドパレットで **プラグインの日本語辞書を再読み込み** を実行します。一時的に外す辞書には `"enabled": false` を設定します。すべての日本語表示を外すには **Plugin Locales JA** を無効にします。

既存の Translate の API キーやモデルは別設定です。ローカル辞書の読み込みや適用にはネットワーク接続が不要です。保管庫を移行するときは、辞書フォルダーと日本語化用プラグインをコピーします。

## 辞書の形式

ファイル名を `calendar.json` のようにプラグイン ID に合わせます。`description`、`text`、`commands`、`menu` は必要なものだけ指定できます。`testedVersion` は作成時に確認した版の記録です。

```json
{
  "schema": 1,
  "locale": "ja",
  "pluginId": "calendar",
  "testedVersion": "1.5.10",
  "description": {
    "source": "Calendar view of your daily notes",
    "ja": "デイリーノートをカレンダーで表示します。"
  },
  "text": {
    "General Settings": "一般設定",
    "Today": "今日"
  },
  "commands": {
    "open-weekly-note": {
      "source": "Calendar: Open Weekly Note",
      "ja": "Calendar: 週次ノートを開く"
    }
  }
}
```

`text` には表示上の原文と訳を記述します。前後の空白や連続する空白は照合時に整理されます。`commands` のキーはプラグイン ID の後に続くコマンド固有の ID です。`source` にはコマンドパレットに表示されるプラグイン名を含めます。Tag Wrangler の `menu` は `tag-rename`、`tag-page`、`tag-search` などのセクションをキーにします。例として `{"tag-rename":{"Rename {tag}":"{tag} の名前を変更"}}` と書くと、開いたタグの名前をそのまま表示します。

## 適用範囲

- 導入済みプラグイン一覧の説明、対象プラグインの設定ページと子ページ、辞書に定義したコマンド名に対応します。日本語が標準で表示される画面は、その表示を引き継ぎます。
- 専用ビューは Calendar、Recent Files、Style Settings、Translate、専用ダイアログは Importer と Omnisearch、タグの右クリックメニューは Tag Wrangler に対応します。
- 元のプラグインファイル、ノート、タグの値、入力値、リンク先、コマンド ID は保持されます。固有名詞、辞書に載っていない文言、更新で原文が変わった項目はプラグインが表示する文言のままです。訳文はプレーンテキストで挿入します。
- Windows の Obsidian 1.15.1 で検証しています。設定ページ、メニュー、専用ビューの識別には Obsidian や各プラグインの内部構造を使うため、画面構造が変わると対応の見直しが必要です。

```sh
npm run build:plugin-locales
npm run test:offline
```
