# 上流のリリース workflow

`release.yml.disabled` は、基準となる公式版から移動した未変更の資料です。
この場所では GitHub Actions の workflow として実行されません。

この改修ブランチでは自動ビルドやタグによる自動リリースを有効にしていません。
ビルドとオフラインテストは開発環境で実行し、配布物を `dist/translate/` へ揃えます。
Actions の設定変更、タグのプッシュ、Release や Pages の公開は通常のコード保存に含めません。
