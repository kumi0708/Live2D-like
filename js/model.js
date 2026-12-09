// モデル定義：パーツ画像の配置と、変形（リグ）に使う座標
// 座標はすべて「各パーツ画像のピクセル座標」で指定する（画像は 756x1344）。
// 配置は scene = p + 回転(r) * s * (画像座標 - a) で計算される。
window.DEFAULT_MODEL = {
  version: 2,
  // 見本の一枚絵。シーン座標はこの画像のピクセル座標と一致させている
  reference: { src: 'all.png', w: 1086, h: 1448 },
  // 描画順（先頭が奥）。s/r/a/p は all.png に重なるよう自動推定した値
  layers: [
    { id: 'tail',  name: '尻尾',         src: 'img/01.png', crop: [0, 690, 756, 1040], s: 1.0736, r: -0.04, a: [368.5, 859.0], p: [526.2, 925.5], step: 10, bone: 'body' },
    { id: 'wingL', name: '羽（左）',     src: 'img/01.png', crop: [0, 440, 380, 690],  s: 1.0745, r: -0.16, a: [168.0, 573.0], p: [311.1, 616.9], step: 10, bone: 'body' },
    { id: 'wingR', name: '羽（右）',     src: 'img/01.png', crop: [380, 440, 756, 690], s: 1.0736, r: 0.12, a: [620.0, 560.0], p: [796.2, 602.9], step: 10, bone: 'body' },
    { id: 'head',  name: '顔',           src: 'img/04.png', s: 0.5255, r: -0.43, a: [398.0, 604.0], p: [565.7, 374.0], step: 6,  bone: 'head' },
    { id: 'body',  name: '胴体・腕',     src: 'img/03.png', s: 0.8558, r: 0.11,  a: [423.5, 687.5], p: [617.7, 599.4], step: 8,  bone: 'body' },
    { id: 'legs',  name: '脚・スカート', src: 'img/02.png', s: 1.0769, r: -0.05, a: [360.5, 954.0], p: [506.9, 1027.5], step: 10, bone: 'root' },
    { id: 'hair',  name: '髪',           src: 'img/05.png', s: 1.0742, r: 0,     a: [377.5, 272.0], p: [533.4, 292.0], step: 8,  bone: 'head' }
  ],
  rig: {
    // 骨の回転中心（どのレイヤーの画像座標か）
    waist: { layer: 'legs', pt: [390, 615] },
    neck:  { layer: 'head', pt: [455, 765] },
    head: {
      sphere: { c: [385, 480], r: [260, 300] },  // 顔の向き用の球
      neckFade: [700, 780],                      // この範囲で首は動かなくなる
      eyeL: { c: [265, 617], r: [84, 46], rot: -12, lid: 0.35 },
      eyeR: { c: [512, 527], r: [84, 46], rot: -20, lid: 0.35 },
      mouth: { c: [417, 668], r: [46, 40], rot: -12, lid: -0.3, falloff: 1.3 }
    },
    hair: {
      sphere: { c: [390, 260], r: [310, 300] },
      depth: 1.15,                                 // 前髪は顔より少し大きく動く（手前にあるため）
      tailL: { root: [175, 205], x: [250, 195], y: [150, 230], len: 340 },
      tailR: { root: [560, 150], x: [525, 575], y: [100, 180], len: 380 },
      bangs: { pivot: [390, 120], y: [200, 420], x: [230, 540] }
    },
    body: {
      sphere: { c: [400, 640], r: [200, 230] },
      breathY: [780, 540],
      armL: { pivot: [230, 565], c: [228, 505], r: [60, 110] },
      armR: { shoulder: [500, 640], hand: [700, 860], wrist: [612, 805] }
    },
    legs: { skirtY: [600, 790, 830] },
    wingL: { base: [310, 540], len: 300, dir: 1 },
    wingR: { base: [500, 530], len: 260, dir: -1 },
    tail:  { root: [250, 705], len: 400 }
  }
};

// パラメータ一覧（スライダーに表示される）
window.PARAMS = [
  { id: 'angleX',   name: '顔の向き 左右', min: -30, max: 30, def: 0 },
  { id: 'angleY',   name: '顔の向き 上下', min: -30, max: 30, def: 0 },
  { id: 'angleZ',   name: '顔の傾き',      min: -30, max: 30, def: 0 },
  { id: 'eyeLOpen', name: '左目 開閉',     min: 0,   max: 1,  def: 1 },
  { id: 'eyeROpen', name: '右目 開閉',     min: 0,   max: 1,  def: 1 },
  { id: 'eyeBallX', name: '目玉 左右',     min: -1,  max: 1,  def: 0 },
  { id: 'eyeBallY', name: '目玉 上下',     min: -1,  max: 1,  def: 0 },
  { id: 'mouthOpen',name: '口 開閉',       min: 0,   max: 1,  def: 1 },
  { id: 'bodyX',    name: '体の向き',      min: -10, max: 10, def: 0 },
  { id: 'bodyZ',    name: '体の傾き',      min: -10, max: 10, def: 0 },
  { id: 'breath',   name: '呼吸',          min: 0,   max: 1,  def: 0 },
  { id: 'armL',     name: '指さし手',      min: -1,  max: 1,  def: 0 },
  { id: 'armR',     name: '広げた腕',      min: -1,  max: 1,  def: 0 },
  { id: 'hairSway', name: 'ツインテ揺れ',  min: -1,  max: 1,  def: 0 },
  { id: 'bangs',    name: '前髪揺れ',      min: -1,  max: 1,  def: 0 },
  { id: 'wing',     name: '羽ばたき',      min: -1,  max: 1,  def: 0 },
  { id: 'tail',     name: '尻尾',          min: -1,  max: 1,  def: 0 },
  { id: 'skirt',    name: 'スカート揺れ',  min: -1,  max: 1,  def: 0 }
];
