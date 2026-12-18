# ROOMBA ARENA(仮称)

武装した円盤型掃除ロボットによる 2D トップダウンのオートバトル PvP 試作版です。
プレイヤーは公開されたマップに合わせて部隊を編成し、初期移動先と戦術を指定します。戦闘開始後の約60秒間は操作できず、
両陣営共通の戦術AIが清掃と戦闘を行います。**床を多く清掃・占有した陣営がラウンドに勝ちます**(全滅勝利は設定で切替)。

素材はすべて図形による仮素材です。実在製品のロゴや意匠は使用していません。有料サービスや外部アカウントは不要です。

## 必要環境

- Node.js 22.12 以上(テストの Vitest が 22.12 以上、ビルドの Vite が 20.19 以上を要求。開発は 22 で確認)
- PC 向けブラウザ(Chrome / Edge / Firefox の最新版)

## 起動方法

```bash
npm install
```

```bash
npm run dev
```

ブラウザで `http://localhost:5173/` を開きます。CPU対戦と AI vs AI 観戦はブラウザ内だけで動作します(サーバー不要)。

オンライン対戦を行う場合は、別のターミナルでサーバーを起動します(既定ポート 8787、環境変数 `PORT` で変更可)。

```bash
npm run server
```

ロビーの「オンライン対戦」で一方が「ルームを作成」し、表示された5文字のルームコードをもう一方が入力して「参加」します。
同一PCの2つのブラウザウィンドウでも試せます(タブを分ける場合はシークレットウィンドウなどで別セッションにしてください)。

本番ビルド:

```bash
npm run build
```

`dist/` が生成されます(`npm run preview` で確認可)。

URL パラメータ:

| パラメータ | 内容 |
|---|---|
| `?demo=1&seed=N` | 起動直後に AI vs AI 観戦を開始(動作確認用) |
| `?room=CODE` | ルームに参加(共有用リンク) |
| `?server=ws://host:port` | 接続先サーバーの既定値を変更 |

## 公開(レンタルサーバー / VPS、Ubuntu)

1台の Linux サーバーで、ゲーム本体の配信(nginx)とオンライン対戦サーバーを両方動かす構成です。設定ファイルは `deploy/` にあります。

| ファイル | 内容 |
|---|---|
| `deploy/nginx-roomba-arena.conf` | `dist/` を配信し、`/ws` を対戦サーバー(127.0.0.1:8787)へ WebSocket で中継 |
| `deploy/roomba-arena.service` | 対戦サーバーを systemd で常駐(ユーザー `roomba`、`/opt/roomba-arena`、127.0.0.1 だけで待ち受け) |
| `deploy/update.sh` | 最新版の取得・依存関係の導入・ビルド |

ビルド時に `VITE_SERVER_URL=same-origin` を指定すると、ページと同じホストの `/ws` に接続します
(http なら `ws://`、https なら `wss://`)。ドメインを書き込まないので、IP アドレスでも証明書導入後の https でも同じビルドで動きます。
サーバーの待ち受けアドレスは環境変数 `HOST`、ポートは `PORT` で指定します。手順はこの節の下の「サーバーでのコマンド」を参照してください。

### サーバーでのコマンド

Node.js 22 を NodeSource から入れます(Ubuntu 標準の nodejs は版が古いことがあります)。

```bash
sudo apt update && sudo apt install -y git nginx curl
```

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt install -y nodejs
```

実行ユーザーを作り、取得・ビルドします。

```bash
sudo useradd --system --no-create-home --home-dir /opt/roomba-arena --shell /usr/sbin/nologin roomba
```

```bash
sudo git clone https://github.com/kogayoshihiro/DeathRoombaWar2.git /opt/roomba-arena && sudo chown -R roomba:roomba /opt/roomba-arena
```

```bash
cd /opt/roomba-arena && sudo -u roomba npm ci --no-audit --no-fund && sudo -u roomba env VITE_SERVER_URL=same-origin npm run build
```

対戦サーバーを常駐させます。

```bash
sudo cp deploy/roomba-arena.service /etc/systemd/system/ && sudo systemctl daemon-reload && sudo systemctl enable --now roomba-arena
```

nginx を設定します(`server_name _;` のままなら IP アドレスで接続できます)。

```bash
sudo cp deploy/nginx-roomba-arena.conf /etc/nginx/sites-available/roomba-arena && sudo ln -sf /etc/nginx/sites-available/roomba-arena /etc/nginx/sites-enabled/ && sudo rm -f /etc/nginx/sites-enabled/default && sudo nginx -t && sudo systemctl reload nginx
```

ファイアウォールを開けます(8787 番は開けません。nginx 経由だけで接続します)。

```bash
sudo ufw allow OpenSSH && sudo ufw allow 'Nginx Full' && sudo ufw enable
```

ドメインがある場合は HTTPS にします(`server_name` をドメインに書き換えてから)。

```bash
sudo apt install -y certbot python3-certbot-nginx && sudo certbot --nginx -d your-domain.example
```

更新するときは、取得とビルドのあとに対戦サーバーを再起動します。

```bash
sudo -u roomba /opt/roomba-arena/deploy/update.sh && sudo systemctl restart roomba-arena
```

- 対戦サーバーはルームをメモリに持つため、再起動すると進行中のルームは消えます(更新は対戦していない時に)。
- ログは `sudo journalctl -u roomba-arena -f` で見られます。
- この構成(nginx の設定、`/ws` の中継、`HOST=127.0.0.1` での待ち受け、2つのブラウザでの対戦と再接続)は開発環境で動作を確認しています。
  systemd での常駐と certbot は実機では未確認です。

## 公開(Firebase Hosting)

ゲーム本体は静的ファイル(`dist/`)なので Firebase Hosting で配信できます。**CPU対戦と AI vs AI 観戦はこれだけで遊べます。**
オンライン対戦の WebSocket サーバーは Firebase Hosting では動かないため、使う場合は別に置きます(下の「オンライン対戦サーバー」)。

1. Firebase のコンソールでプロジェクトを作成し、Firebase CLI でログインしてプロジェクトを選びます(`.firebaserc` が作られます)。

   ```bash
   npx firebase-tools login
   ```

   ```bash
   npx firebase-tools use --add
   ```

2. ビルドしてデプロイします(`firebase.json` は `dist/` を配信し、全パスを `index.html` に返す設定です)。

   ```bash
   npm run deploy:hosting
   ```

   公開URL(`https://<プロジェクトID>.web.app/`)が表示されます。

### オンライン対戦サーバー(任意)

`Dockerfile` はサーバーだけを動かすコンテナです(`PORT` で待ち受け、既定 8080)。WebSocket を通せる環境
(例: Google Cloud Run。Firebase と同じ Google Cloud プロジェクトで使えますが、課金の有効化が必要です)に置き、
その URL(`wss://…`)を指定してビルドすると、公開ページの既定の接続先になります。

```bash
VITE_SERVER_URL=wss://your-server.example.com npm run deploy:hosting
```

接続先は「URL の `?server=`」→「ビルド時の `VITE_SERVER_URL`」→「ページと同じホストの 8787 番」の順で決まります。
サーバーを置かない場合、公開ページのロビーには「オンライン対戦サーバーが設定されていません」と表示され、CPU対戦・AI観戦だけが使えます。
サーバーはルームをメモリに持つため、1台(Cloud Run なら最大インスタンス数 1)で動かしてください。複数台に分けると同じルームに入れません。
Cloud Run は WebSocket 接続をリクエストのタイムアウト(既定5分)で切るため、タイムアウトを最大の 3600 秒にしてください
(切れてもクライアントは自動で再接続し、戦闘はサーバー側で続きます)。

## 遊び方・操作方法

PC のブラウザのほか、スマホ・タブレット(縦・横)でも遊べます。幅に応じて画面が並び替わります
(PC: 横並び / 1100px 以下: 編成画面を2段 / 760px 以下: すべて1段で縦スクロール)。
スマホでは以下の「左」「右」は上下の並びになり、編成画面の予算・残り時間・準備完了は画面下に固定表示されます。

### ロビー
- 左: ルーム設定(先取ラウンド数、準備・戦闘・初期移動時間、予算、機体数、全滅勝利、累積占有の重み、マップ選択)。
  入力はブラウザに保存されます。オンラインではルーム作成時の設定がサーバーで検証され、開始後は固定されます。
- 右: CPU対戦 / AI vs AI 観戦(各陣営のAIと編成テンプレートを選択可) / オンライン対戦(作成・参加)。
- マップは8種: Open Arena、Corridor、Warehouse、Split Route、Crossroads、Pillars、Ring、Bastion。
- CPU の編成は、マップごとの計測で強かった編成の上位から抽選されます(「マップごとにCPUが選ぶ」)。

### 編成画面(準備時間中)
- 左の機体カードで、名前・装備・戦術・5種の性能(各1〜5段階)を編集します。
  強化費は段階が上がるほど高くなり、HP・攻撃は特に高価です(1段階ごとの費用は ± ボタンにマウスを重ねると表示)。
  戦術の「★」はその装備の推奨戦術です。「複製」「削除」「+ 機体を追加」で機体数を変更します。
- 装備は3スロットで、いずれも任意です(費用はチーム予算から): **メイン**(武器)、**サブ・支援**(スモーク / フラッシュ /
  モロトフ / デコイ / EMP)、**モジュール**(シールドジェネレーター)。メインなし+支援装備の支援専用機も組めます。
  選択中の装備の効果・範囲・時間・再使用はカードに表示されます。
- 中央のマップ:
  - 機体アイコンをクリックすると選択。
  - 床を **左クリック** で選択機体の初期移動先を指定、**右クリック** で解除。敵スポーン(斜線)や壁は指定できません。
  - スマホ・タブレットでは **タップ** で指定し、解除は機体カードの「解除」ボタンで行います。
  - 濃く塗られた範囲は、選択機体が初期移動時間内に到達できる目安です。破線の矢印は概算経路です。
- 右: 準備残り時間、予算バー、エラー、準備完了ボタン、テンプレート適用、ブラウザへの編成保存・読込。
- テンプレートは「推奨編成」「支援装備を使う編成」「比較・検証用(弱いものを含む)」に分かれています。推奨編成の相性の例:
  高速武装清掃 → 障壁前進 → レーザー戦線 → 高速武装清掃(矢印の向きに有利)。数値は docs/BALANCE_LOG.md「AI強化・プリセット再設計」。
- 準備時間が切れると、最後に有効だった編成(なければ前回編成、なければ既定編成)で開始します。
- 相手の編成と移動指示は戦闘開始まで表示されません(オンラインではサーバーが送信しません)。

### 戦闘画面(操作不可・観戦のみ)
- 上部 HUD: 残り時間、初期移動中の表示、占有率バー(BLUE=斜線 / 中立=灰 / RED=水玉)、各陣営の生存数、
  **累積確定点**(すでに確定した累積部分)、**現在占有率**、**参考値**(今の占有率のまま終了した場合の得点)。
- カメラ: マウスホイールで拡大縮小、ドラッグで移動、「全体表示」で戻す。スマホ・タブレットでは2本指ピンチで拡大縮小、
  1本指ドラッグで移動、タップで機体選択。
- 機体をクリック(または右の一覧をクリック)すると選択し、AIの役割・行動・理由・候補行動の効用内訳・経路を表示します
  (判断の表示はローカル対戦/観戦のみ)。
- 表示切替: HP、清掃範囲、名前、AI目的地、危険度マップ(BLUE視点/RED視点)。
- ローカル(CPU対戦・観戦)のみ: 一時停止、0.5x/1x/2x/4x、結果までスキップ。オンラインでは不可。
- 陣営は色だけでなく形でも区別しています: BLUE 機体は一重の太い輪郭、RED 機体は二重輪郭。床は BLUE=斜線、RED=水玉。
  機体中央の記号は装備(○なし B刃 S=SMG A=AR R=SR G=SG L=LMG Z=レーザー D=ドローン +=回復 T=タレット M=地雷)。
  設置物: ドローン=三角、タレット=四角、地雷=菱形(起動前は灰色)。残骸は灰色の×。
- 支援装備の表示(凡例は操作バーの下): 煙幕=灰色の雲(縁の弧は残り時間)、炎=橙の床と炎(破線の輪郭が投げた陣営の色)、
  閃光=白い炸裂と、妨害中の機体の周りに回る黄色の放射線、デコイ=半透明の破線の機体に「囮」(見破られると「囮×」)、
  EMP=水色の電撃の輪と、妨害中の機体の水色の火花、シールド=機体を囲む水色の膜(外周の白い弧が耐久、EMP停止中は灰色の破線)。
  投擲・展開の瞬間は機体の上に「スモーク!」等の吹き出し、右上の「支援装備」欄に使用者と目的(煙幕前進・閃光突入など)を表示します。
  右の一覧の装備欄は残り回数です(例: 煙×2 盾×1)。
- SR の照準: 照準中の SR から目標へ照準線が伸び、機体の周りの白い弧が一周すると照準完了(黄色・銃口が光る)。SR は止まっている間だけ照準でき、照準前の射撃は大きく散ります。

### 結果画面
- 決着理由(全滅勝利 / 清掃スコア判定 / 同時全滅 / 引き分け)、スコア内訳(平均占有率・終了時占有率・累積点・終了時点)、
  占有率の推移グラフ(ホバーで数値、「数値で見る」で表)、機体別成績(与/被ダメージ、回復、撃破、奪取セル、清掃寄与、生存時間)。
- 奪取セル・清掃寄与は分析値で、チーム得点とは別です。

## ルール概要

- マップは 16 ワールド単位のセルに分割。各セルは NEUTRAL / BLUE / RED。
- 清掃範囲内のセルへ清掃速度に応じて進捗を加え、1.0 に達すると所有権が移ります。両陣営が同じセルを清掃した場合は差分で進みます。
  壁越しは清掃できません。破壊された機体はそのtickから清掃しません。初期移動中も清掃します。
- スコア = 10000 × (累積重み × 平均占有率 + 終了時重み × 終了時占有率)。標準は 80% / 20%。勝敗は丸め前の整数値で比較します。
- 全滅勝利 ON(標準): 敵主力機体の全滅で即勝利。同時全滅はその時点までのスコアで判定。
  OFF: 全滅しても床は残り、時間切れでスコア判定。双方全滅時は占有状態を固定して残り時間を一括計算します。
- 規定ラウンド先取でマッチ勝利(最大ラウンド数到達時は勝利数で判定)。

## テスト

```bash
npm test
```

```bash
npm run typecheck
```

テスト(Vitest)は次を確認します。

| ファイル | 内容 |
|---|---|
| `tests/territory.test.ts` | 中立清掃、敵床上書き、同時清掃、範囲・速度、壁越し禁止、破壊後停止、初期移動中の清掃、進捗保持/減衰 |
| `tests/scoring-victory.test.ts` | 既知ケース(平均40%・最終50%で4200pt等)、重み0/100%、時間切れ、厳密比較、全滅ON/OFF、同時全滅、最終tick全滅、双方全滅後の累積、引き分け、同一seed一致、陣営処理順の非依存 |
| `tests/maps-validation.test.ts` | マップの対称性・到達可能性・スポーン8機配置・単一狭路封鎖の回避、予算超過・機体数違反・不正値・初期移動先の拒否、ルーム設定の検証 |
| `tests/safety.test.ts` | 壁抜け・マップ外・負HP・射線(壁越しの攻撃/回復)・設置物の上限と寿命の防止、到達不能な初期移動先 |
| `tests/aim.test.ts` | SRの照準: 停止中だけ照準が進む、照準完了まで撃たない、動きながらの射撃は腰だめで外れやすい、装填・目標切替で照準が解ける、戦術AIのSRが止まって照準してから撃つ |
| `tests/ai-scenarios.test.ts` | 劣勢時の清掃攻勢、優勢時の保持、清掃機の危険回避、護衛、SRの距離維持、回復優先、待機AIへの対処、初期移動(被弾・到達・未到達・迂回経路・3秒遷移)、ミラー戦の公平性 |
| `tests/match.test.ts` | ラウンド進行の状態遷移、準備時間切れの編成フォールバック、先取・最大ラウンド |
| `tests/support.test.ts` | 支援装備 第1段: 煙幕の視界・射線遮断、投擲の回数・クールダウン・距離・壁、閃光の妨害(見える敵だけ・距離減衰・射撃停止)、炎の継続ダメージ、費用・検証、知覚(壁・最終確認位置・忘却・共有の有無・煙)、見えない敵を撃たない、閃光突入・煙幕前進の連携、単独使用AI、決定性 |
| `tests/support2.test.ts` | 支援装備 第2段: デコイの誤認(外見・全知AI)と露見(近距離・被弾)、AIが囮を狙うこと、EMPの減速・電子装備停止・壁と味方への非作用、シールドの射撃遮断・内側からの射撃・近接の非遮断・耐久・回数、AIのシールド展開、費用、決定性と陣営順非依存 |
| `tests/server.test.ts` | オンライン: 編成秘匿、不正入力の拒否、2クライアントの同期と同一結果(オフライン再計算とも一致)、準備時間切れ、再接続、WebSocket 実通信 |

## ベンチマーク(ヘッドレス比較)

描画なしでシミュレーションを実行し CSV/JSON を出力します。

単一の対戦条件:

```bash
npm run headless -- --map all --a clean_escort --b all_attack --games 100 --swap --annihilation off --cum 80 --out bench-results/x.csv
```

オプション: `--map <id|all>` `--a/--b <プリセット>` `--ai-a/--ai-b <tactical|cleanOnly|fightOnly|turtle|nearest>` `--games <seed数>` `--seed <開始seed>`
`--swap`(陣営入替込み) `--annihilation on|off` `--cum <0-100>` `--time <秒>` `--out <file.csv|.json>`

支援装備の調整値は `src/data/equipment.json` にあります(各装備の費用・使用回数・クールダウン・範囲・効果時間・投擲距離など、
索敵の視界距離・忘却時間)。比較実験では環境変数 `ROOMBA_EQUIPMENT` に同じ形のJSONを渡すと部分的に上書きできます
(例: `ROOMBA_EQUIPMENT='{"items":{"smoke":{"duration":6}}}'`)。
武器の数値(`src/data/weapons.ts`)も同様に `ROOMBA_WEAPONS` で上書きできます(例: SR の照準をなくす `ROOMBA_WEAPONS='{"sr":{"aimTime":0,"reloadTime":2.6}}'`)。

強化費表を変えて比較する場合は、環境変数 `ROOMBA_LEVEL_COSTS`(例: `'{"hp":[5,10,15,20]}'`)で上書きし、
`ROOMBA_FIT_PRESETS=1` でプリセットを予算内に自動調整できます(実験用。通常プレイには影響しません)。

一括比較(ワーカースレッドで並列実行。結果は `bench-results/<suite>-<日時>.{md,json}` と `-games.csv` / `-summary.csv`):

```bash
npm run bench -- --suite comps --games 100
```

| suite | 内容 |
|---|---|
| `comps` | 10種の比較編成(均衡型・全機清掃・高速少数・多数低コスト・少数重装・全機攻撃・SR待ち・地雷タレット防衛・回復耐久・清掃機+護衛)を均衡型と対戦。全滅ON/OFF × 全マップ |
| `rules` | 全滅ON/OFF × 累積比率 0/50/80/100% |
| `ai` | 戦術AI と比較用AI(清掃のみ / 戦闘のみ / 自陣待機 / 最寄り優先)の対戦 |
| `rr` | 総当たり: `--comps a,b,...` の全ペア × 全マップ × 全滅ON/OFF(累積80%) |
| `cross` | 交差比較: `--comps`(A) × `--vs`(B) × A側AI `--aiA tactical,tacticalNoGear,...` × 全マップ × 全滅ON/OFF |
| `duel` | AI同士の比較: `--comps` の全組合せ(同編成対決を含む)を A側 `--aiA`(既定 tactical)、B側 `--aiB`(既定 tacticalLegacy)で対戦。`npx tsx scripts/duel-report.ts <games.csv>` で全体・マップ別・編成別に集計 |
| `all` | comps・rules・ai |

記録項目: 勝率、引き分け率、試合時間、全滅勝利比率、平均/最終占有率、点差、初回交戦時間、無行動時間、清掃重複率、逆転率、
機体数別・マップ別勝率、AI処理時間。支援装備: 使用回数(種類別)、効果なしの使用、閃光の妨害数、妨害・炎上中の敵への追撃ダメージ、
炎のダメージ・追い出し数、煙幕が遮った射線、デコイが狙われた時間、EMPの妨害数、シールドが止めたダメージ、平均使用時刻、
作戦の計画数・中止数・種類別内訳、煙幕前進の接近量。`--games` は seed 数で、陣営入替込みのため試合数はその2倍です。

比較用AI(`--aiA` など): `tactical`(既定)、`tacticalLegacy`(部隊・方針・遮蔽の位置取りを追加する前の戦術AI)、`tacticalSolo`(支援装備を連携せず各機が単独で使う)、`tacticalNoShare`(索敵情報を共有しない)、
`tacticalNoGear`(支援装備を使わない)、`omniscient`(知覚制限なし・デコイに騙されない)、`cleanOnly` / `fightOnly` / `turtle` / `nearest`。

プリセット探索(候補編成 `scripts/preset-candidates.ts` と既存プリセットを、基準の編成群と全マップで対戦させて順位を出す)と、CPUの編成選択表の更新:

```bash
npx tsx scripts/preset-search.ts --games 1
```

```bash
npx tsx scripts/cpu-table.ts bench-results/preset-search/search-<日時>-games.csv
```

`--cands` と `--pool` に同じ一覧を渡すと総当たりになります。`cpu-table.ts` は総当たりの結果から `src/data/cpu-presets.json`(マップごとの各編成の勝ち点)を書き出します。

1試合の経過(投擲・炸裂・妨害・撃破と、各機の行動)を表示:

```bash
npm run trace -- smoke_push sr_camp open_arena 3
```

試合別CSVを任意の列で集計(勝率に95%信頼区間を付与):

```bash
npm run bench:report -- bench-results/<suite>-<日時>-games.csv --by annihilation,compA
```

計測済みの結果と所見は [docs/BALANCE_LOG.md](docs/BALANCE_LOG.md) にあります(標本数・条件つき。未計測の勝率は記載しません)。

## ディレクトリ構成

```
src/
  simulation/  戦闘シミュレーション(描画・通信に依存しない。固定30Hz・seed付き乱数で決定的)
               battle.ts 戦闘本体 / territory.ts 床面 / scoring.ts 得点 / match.ts ラウンド進行 /
               snapshot.ts 描画・通信用の状態 / headless.ts, benchmark.ts 比較実験
  ai/          戦術AI(チーム層・機体層・実行層・ナビゲーション)と比較用AI
  data/        ルール・性能・武器・プリセット・マップ(JSON)など調整値
  shared/      型、検証、通信プロトコル
  client/      ブラウザ UI(ロビー・編成・Phaser 戦闘描画・結果)とローカル/オンラインのセッション
  server/      WebSocket 権威サーバー(ルーム管理)
scripts/       ヘッドレスCLI、ベンチマーク、マップ生成(gen-maps.ts)、開発用の調査スクリプト(dev/)
tests/         Vitest
docs/          設計判断・暫定値(DESIGN.md)、バランス計測記録(BALANCE_LOG.md)
```

マップは `scripts/gen-maps.ts` で半面を定義して鏡映/回転し、`src/data/maps/*.json` を生成しています(`npm run gen:maps`)。
ナビゲーショングリッドは読み込み時に壁から生成します。

## 設計判断(要点)

詳細と各暫定値の設定箇所・理由は [docs/DESIGN.md](docs/DESIGN.md) を参照してください。

- シミュレーション・AI・描画・編成UI・通信を分離。ローカルとオンラインは同じ `Session` インターフェースで画面を共有します。
- 決定性: 固定30Hz、seed 付き乱数(機体・AI・マップ選択ごとに派生)、HP・清掃進捗・押し出しを整数で集計し、
  陣営の処理順を入れ替えても結果が変わらないことをテストで確認しています。
- オンラインはサーバー権威。クライアントは入力(編成・準備完了・次へ)のみ送り、サーバーが戦闘を計算してスナップショット
  (床面は差分)を約15Hzで配信、クライアントが補間して描画します。
- 両陣営は同じ戦術AIを使います。ミラー戦で片側が常に勝つ偏りを避けるため、AIの効用値に seed 付きの小さな揺らぎ(±3%+1)を加えています。

## 未実装・既知の制限

- 仕様の対象外: 3D、課金、アカウント、ランキング、正式素材、充電スタンド、マップエディタ、複数勝利ルールの混在、別モード(エリア占領など)。
- 観戦者(第三者)のオンライン参加は未実装。オンラインの観戦は対戦者2名のみ。
- 再接続はブラウザタブ単位(sessionStorage のトークン)。サーバー再起動でルームは失われます(永続化なし)。
- オンライン対戦サーバーは1台構成のみ(ルームはメモリ内)。Firebase Hosting だけでは動かせません(上の「公開」)。
- バランスの既知の課題: 推奨編成の中では高速武装清掃が全体 79%(全滅OFF 88%)と最も強く、レーザー戦線にだけ大きく負け越します。高速少数型は旧来の編成相手には全滅OFFで 95% 勝ちます(docs/BALANCE_LOG.md「AI強化・プリセット再設計」「SR待ちの調査」)。
- サウンド、アニメーション素材、チュートリアルは未実装。
- スマホ対応はブラウザの端末エミュレーション(iPhone 13 / Pixel 7 / iPad Mini、横画面)で確認しただけで、実機では未確認です。
  高解像度画面では戦闘マップの描画がやや粗く見えます(描画解像度を端末の画素密度に合わせていないため)。
- オンラインでは AI 判断のデバッグ表示はありません(サーバーで計算するため)。
- 武器・性能・支援装備の数値は暫定で、均衡は保証しません。計測結果は docs/BALANCE_LOG.md を参照。
- 支援装備: タレット・子機はデコイに騙されません(機体のAIの知覚だけが騙されます)。投擲物は壁で止まりますが、跳ね返りはありません。
  プレイヤーが支援装備の使用タイミングを指示する手段はありません(戦術プリセットとAIが判断します)。
- 勝敗判定と得点評価は `scoring.ts` と `Battle.checkVictory` にまとまっていますが、別モード用のインターフェース分離までは行っていません。
