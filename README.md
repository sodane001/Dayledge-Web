# Dayledge Web

パソコン用の予定・To Do アプリ [Dayledge](https://github.com/sodane001/Dayledge) の Web 版です。
パソコンの Dayledge と同じ Google アカウントでログインすると、同じ予定と To Do をブラウザー（パソコン・スマホ）で見たり編集したりできます。

**使う：https://homesite.sodane001.workers.dev/dayledge-web/**
（ログインせずに画面だけ見る：[デモ](https://homesite.sodane001.workers.dev/dayledge-web/?demo)）

## できること

- 今日（件数、いまの予定・次の予定、To Do、今日の予定）
- スケジュール（1 日の時間割。重なる予定は横に並べる、現在時刻の線、空いている時間を押して追加）
- スケジュールのドラッグ操作（1.2.0）：予定の上下の端をドラッグして開始・終了時刻を、長押ししてから上下に動かして時刻を変える。5 分単位、画面の端では自動でスクロール。マウス・指どちらでも使える。キーボードでは予定を選んで Alt + ↑↓（Shift も押すと終了時刻）
- スマホ専用の画面（1.3.0 開発版）：スマホで開くと自動でスマホ用の画面になる（パソコン・タブレットは今までどおり）。上に題名と同期ボタン、下にタブ、右下の ＋ ボタンで追加、編集は下から開くシート、行を押すと編集。スケジュールは週の日付から日を選べて、左右のスワイプで前後の日、カレンダーは印（点）で表示し左右のスワイプで前後の月。「設定」で自動・スマホ用・パソコン用を切り替えられる（`?view=phone`・`?view=pc`・`?view=auto` でも可）
- To Do（状態・重要度で絞り込み）、カレンダー
- 予定と To Do の追加・編集・削除・完了、所要時間（終了時刻と連動）、「カレンダーだけ」に表示
- パソコンの Dayledge との同期（Web → PC、PC → Web）
- 同じブラウザーならログインを保存（ログアウトするまで。6 か月使わないと切れる）
- 狭い画面への対応、ライト・ダーク（端末の設定に合わせる）

タスクバー表示と通知領域のアイコンは、パソコンの Dayledge だけの機能です。

## しくみ

- **データ**：Google ドライブの、Dayledge 専用の隠しフォルダ（appDataFolder）に保存します。スコープは `https://www.googleapis.com/auth/drive.appdata` だけで、ほかのファイル・メール・カレンダーは見えません。
- **同期**：端末（PC 1 台、ブラウザー 1 つ）ごとに自分のファイル `daybook-sync-<端末ID>.json` だけを書き、ほかの端末のファイルを読んで合わせます。項目ごとに一番新しい変更が勝ち、削除も記録として残します。形式と合わせ方はパソコン版の `GoogleSync.cs` と同じです（`sync.js`）。
- **ログイン**：サイトの Cloudflare Worker（`サーバー/dayledge-web-auth.js`）が Google の OAuth（認可コード + PKCE）を行います。
  - 更新用トークンは AES-GCM で暗号化し、HttpOnly・Secure の Cookie に入れます。ページの JavaScript には渡りません。
  - ページは `/api/dayledge-web/token` から 1 時間のアクセストークンを受け取り、Google ドライブの API を直接呼びます。
  - サーバーにはデータもトークンも保存しません。

## ファイル

| ファイル | 内容 |
|---|---|
| `index.html`・`style.css`・`icon.svg` | ページ |
| `app.js` | 画面、Google ドライブとの同期、ログイン |
| `sync.js` | 同期ファイルの読み書きと合わせ方（パソコン版と同じ形式） |
| `config.js` | ログイン用 API の場所 |
| `サーバー/dayledge-web-auth.js` | Cloudflare Worker のログイン処理（`/api/dayledge-web/login`・`callback`・`token`・`logout`） |
| `テスト/` | `node テスト/sync-test.js`、`node テスト/auth-test.mjs` |

## 自分のサイトに置く場合

1. Google Cloud Console で、パソコン版と**同じプロジェクト**に OAuth クライアント（種類：ウェブ アプリケーション）を作る。プロジェクトが違うと隠しフォルダが別になり、パソコンのデータは見えません。
   - 承認済みの JavaScript 生成元：サイトのオリジン
   - 承認済みのリダイレクト URI：`https://<サイト>/api/dayledge-web/callback`
2. ページのファイルを `/dayledge-web/` に置く。
3. Worker に `サーバー/dayledge-web-auth.js` を入れ、`/api/dayledge-web/` で始まるリクエストを `dayledgeWebAuth(request, env)` に渡す。
4. Worker の設定：
   - 変数 `DAYLEDGE_WEB_CLIENT_ID`：クライアント ID
   - シークレット `DAYLEDGE_WEB_CLIENT_SECRET`：クライアント シークレット
   - シークレット `DAYLEDGE_WEB_COOKIE_KEY`：ランダムな 32 バイトを base64 にしたもの

クライアント シークレットや Cookie の鍵は、このリポジトリに入れないでください。

## テスト

```
node テスト/sync-test.js
node テスト/auth-test.mjs
```

Node.js 20 以降で動きます。
