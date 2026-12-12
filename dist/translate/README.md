# Translate の個人用 OpenAI 対応版

このフォルダーには Obsidian Translate の差替え用ファイルを収めています。
ソースは [kokagegegegege/obsidian-translate](https://github.com/kokagegegegege/obsidian-translate/tree/codex/community-browser-ja)、
元のプラグインは [Fevol/obsidian-translate](https://github.com/Fevol/obsidian-translate) です。
元の MIT ライセンスと著作権表示は同梱の `LICENSE` に保持しています。

プラグイン ID とバージョンは公式版と同じ `translate` / `1.4.9` です。
改修版の識別にはソースのブランチ・コミットと Luna のモデル選択肢を使用してください。

1. Translate の `Automatic translate` を OFF にして保存し、Translate を無効にして Obsidian を終了する。
2. 既存プラグインのフォルダーを Git 管理・共有の対象外へバックアップする。
3. `main.js`、`manifest.json`、`styles.css` を `SHA256SUMS` と照合し、異なるファイルを保管庫の `.obsidian/plugins/translate/` へコピーする。
4. Obsidian を起動し、モデル・自動翻訳・キーの保存方式を確認する。

既存の `data.json` は配布物に含めていません。端末上の設定をこのフォルダーへコピーしないでください。
API キー入力や接続試験は、API クレジットの付与・残高・期限と既存の課金経路を確認した後に行います。
このコードだけで追加課金がゼロになるとは保証できません。

導入・復元・課金確認の詳細は、ソースの [運用説明](https://github.com/kokagegegegege/obsidian-translate/blob/codex/community-browser-ja/docs/LOCAL_OPENAI_JA.md) を参照してください。

コミュニティプラグインの閲覧画面では、表示中の一覧の説明、詳細の短い説明と README を英日翻訳できます。Windows の Obsidian `1.15.1` の通常画面と別ウィンドウで、モックを使用して動作を確認しました。 [閲覧画面の操作と制限](https://github.com/kokagegegegege/obsidian-translate/blob/codex/community-browser-ja/docs/COMMUNITY_BROWSER_JA.md)
