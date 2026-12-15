// YR çıkış garantisi (15 animasyonlu_mimari.html): YR1'in çıkış şeridini tutan robot güvenlik şeridine çekilip yol açıyor mu
const { chromium } = require('playwright');
const path = require('path');
const { pathToFileURL } = require('url');
const ROOT = path.resolve(__dirname, '..', '..', '..');
const OUT = path.join(__dirname, 'out');
require('fs').mkdirSync(OUT, { recursive: true });
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage();
  const errs = [];
  p.on('pageerror', e => errs.push(e.message));
  await p.goto(pathToFileURL(process.env.PAGE || path.join(ROOT, 'docs', '15_Animasyonlu_Mimari', 'animasyonlu_mimari.html')).href);
  const out = await p.evaluate(() => {
    document.getElementById('d-auto').checked = false;
    document.getElementById('d-dead').click();          // demo modu: otomatik iş yok
    document.getElementById('d-reset').click();
    const W = DEPO.world();
    W.demo = true;
    W.jobs = [];
    const LR = MAP.LR;
    const mv = (r, pose) => { const x = r.pose.k === 'node' ? r.pose.n : 0; W.rs[x] = 'FREE'; W.ro[x] = 0; r.pose = pose; const y = pose.k === 'node' ? pose.n : LR(pose.e, pose.k === 'lane' ? pose.d : 2); W.rs[y] = 'OCCUPIED'; W.ro[y] = r.id; if (r.park >= 0) { delete W.parkClaim[r.park]; r.park = -1; } };
    const r2 = W.robots[2];
    mv(r2, { k: 'node', n: 8 });                         // C0'da yüklemede (60 s)
    r2.job = { id: 99, pickup: 8, drop: 12, prio: 0, state: 'ASSIGNED', enq: 0 }; r2.state = 'LOADING'; r2.timer = 60;
    const r1 = W.robots[1];
    mv(r1, { k: 'lane', e: 9, d: 0, c: MAP.edges[9].ll });  // e9 B0→C0 durma çizgisinde, C0'ı bekliyor
    r1.job = { id: 98, pickup: 8, drop: 4, prio: 0, state: 'ASSIGNED', enq: 0 }; r1.state = 'TO_PICKUP'; r1.goal = 8; r1.path = [];
    // e0 ve e4'e engel: YR1'in en yakın işi
    const add = (e) => { const id = W.obsSeq++; W.obst.push({ id, e, pos: 0.5, kind: 'item', rack: e === 0 ? 0 : 2 }); W.eobs[e] = id; W.yrTasks.push(id); };
    add(4);                                              // C0–C1: YR1 B0→C0 yönünden gider (e9 çıkışı)
    add(0);
    const y1 = W.robots[7];
    let leftBase = -1, onCorr = -1;
    const log = [];
    for (let i = 0; i < 40 / 0.02; i++) {
      DEPO.step(1);
      if (leftBase < 0 && !(y1.pose.k === 'node' && y1.pose.n === 19) ) { leftBase = W.t; }
      if (onCorr < 0 && !y1.move && y1.pose.k === 'lane' && [8, 9].includes(y1.pose.e)) { onCorr = W.t; }
    }
    return { leftBase: leftBase, onCorr: onCorr, y1task: y1.task, cleared: W.stats.cleared, pulls: W.stats.pulls, yields: W.stats.yields, viol: W.stats.viol,
      log: [...document.querySelectorAll('#d-log div')].map(d => d.textContent).reverse().slice(0, 14) };
  });
  console.log(JSON.stringify(out, null, 1));
  console.log('ERRORS', errs.length, errs.join('\n'));
  await b.close();
})();
