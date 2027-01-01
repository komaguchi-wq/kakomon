/* ===== 過去問アプリ ロジック ===== */
'use strict';

const state = {
  schools: [],        // schools.json
  schoolCache: {},    // id -> data/{id}.json
  school: null,       // 現在の学校データ
  exam: null,         // 現在の試験（年度・回）
  subject: null,      // 現在の教科
  view: 'question',   // 'question' | 'expl' | 'kaisetsu'（解説タブ。subjects[].kaisetsu がある教科だけ）
  homeScroll: 0,      // トップの離脱時スクロール位置（もどる時に復元）
  schoolScroll: 0,    // 学校ページの離脱時スクロール位置
  screen: 'home',     // 'home' | 'school' | 'info' | 'detail'
};

const $ = (sel) => document.querySelector(sel);

// 画像repoのベースURL（ローカル開発時は隣のディレクトリを参照）
// 有名中など大きい学校は試験（=学校）単位のimgBaseで画像repoを分割できる
const IMG_V = 16; // 画像を全差し替えしたら+1（キャッシュ破棄用）
function imgBase(school, exam) {
  const local = ['localhost', '127.0.0.1'].includes(location.hostname);
  if (exam && exam.imgBaseProd) return local ? exam.imgBaseLocal : exam.imgBaseProd;
  return local ? school.imgBaseLocal : school.imgBaseProd;
}
function imgUrl(p) { return `${imgBase(state.school, state.exam)}/${p}?v=${IMG_V}`; }

// ---- 初期化 ----
async function init() {
  try {
    const res = await fetch('schools.json', { cache: 'no-store' });
    state.schools = await res.json();
    // 全学校のデータを並列に読み、トップに試験一覧まで展開する
    const datas = await Promise.all(state.schools.map((s) =>
      fetch(`data/${s.id}.json`, { cache: 'no-store' }).then((r) => r.json())));
    state.schools.forEach((s, i) => { state.schoolCache[s.id] = datas[i]; });
    // ★2026-12-02 本番形式のA3冊子PDF（別repo）。無くてもアプリは動く
    try { state.booklets = await fetch('data/booklets.json', { cache: 'no-store' }).then((r) => r.ok ? r.json() : {}); } catch (e) { state.booklets = {}; }
    // ★2026-12-26 入試結果（学校公表の合格最低点・平均点など）。無くてもアプリは動く。作る道具 = scripts/kakomon/results/build_results.py
    try { state.results = await fetch('data/results.json', { cache: 'no-store' }).then((r) => r.ok ? r.json() : {}); } catch (e) { state.results = {}; }
    // ★2026-12-28 今年の受験形式（当日の時間割）。無くてもアプリは動く。作る道具 = scripts/kakomon/jikan/build_jikan.py
    try { state.jikan = await fetch('data/jikan.json', { cache: 'no-store' }).then((r) => r.ok ? r.json() : {}); } catch (e) { state.jikan = {}; }
    loadMatome();     // ★2026-12-24 全教科まとめPDF（別repo）の対応表。待たない＝無くてもアプリは動く
    renderHome();
    openFromHash();   // #school/exam/subject で直接その教科を開く（正誤提案の案内URL用）
  } catch (e) {
    $('#school-list').innerHTML = '<p class="loading">学校一覧の読み込みに失敗しました。</p>';
    console.error(e);
  }
  $('#back-btn').addEventListener('click', goBack);
  document.querySelectorAll('#detail .tab').forEach((t) =>
    t.addEventListener('click', () => switchView(t.dataset.view)));
  $('#lightbox-close').addEventListener('click', closeLightbox);
  document.querySelectorAll('#target-modebar .tmode-btn').forEach((b) =>
    b.addEventListener('click', () => setTargetMode(b.dataset.tmode)));
  $('#info-print-btn').addEventListener('click', () => printInfo());
  // ○×表のクラウド同期（表示中の教科があれば取り込み後に再描画）
  gradeSyncInit(() => {   // 同期取り込み後は棒グラフも更新
    if (state.subject) renderDetail();
    else if (state.screen === 'school') renderSchool();
    else renderHome();
  });
}

// ---- ディープリンク（#school/exam/subject）----
function openFromHash() {
  const raw = decodeURIComponent(location.hash.replace(/^#/, ''));
  if (!raw) return;
  const [schoolId, examId, subjectId] = raw.split('/');
  const data = state.schoolCache[schoolId];
  if (!data) return;
  state.school = Object.assign({ id: schoolId }, data);
  if (!examId || !data.exams.some((e) => e.id === examId)) { openSchool(schoolId); return; }
  openExam(examId);
  if (subjectId) {
    const sub = state.exam.subjects.find((s) => s.id === subjectId);
    if (sub) { state.subject = sub; renderSubjectTabs(); renderResults(); renderJikan(); renderDetail(); }
  }
}

// ---- 画面遷移 ----
function showScreen(id) {
  for (const s of ['home', 'school', 'info', 'detail']) $('#' + s).hidden = (s !== id);
  $('#back-btn').hidden = (id === 'home');
  state.screen = id;
  if (id === 'home') window.scrollTo(0, state.homeScroll);
  else if (id === 'school') window.scrollTo(0, state.schoolScroll);
  else window.scrollTo(0, 0);
}
function leaveHome() { state.homeScroll = window.scrollY; }
function leaveSchool() { state.schoolScroll = window.scrollY; }
// もどる: 試験詳細/学校情報 → 学校ページ、学校ページ → トップ
function goBack() {
  if (state.screen === 'school' || !state.school) {
    state.school = null; state.exam = null; state.subject = null;
    renderHome();   // 採点後の棒グラフを反映
    showScreen('home');
    return;
  }
  state.exam = null; state.subject = null;
  renderSchool();
  showScreen('school');
}

// ---- 試験グループ分け（年度 or 編） ----
function examGroupsOf(data) {
  if (data.exams.some((e) => e.group)) {
    // 有名中形式: exam.group（男子校編など）で出現順にグループ化
    const groups = [];
    const byLabel = {};
    for (const ex of data.exams) {
      const g = ex.group || 'その他';
      if (!byLabel[g]) { byLabel[g] = { label: g, exams: [] }; groups.push(byLabel[g]); }
      byLabel[g].exams.push(ex);
    }
    return groups;
  }
  // 通常: 年度降順×回順
  const byYear = {};
  for (const ex of data.exams) (byYear[ex.year] || (byYear[ex.year] = [])).push(ex);
  const roundOrder = (r) => ({ '1': 1, '2': 2, '3': 3 }[String(r)] || 9);
  for (const y in byYear) byYear[y].sort((a, b) => roundOrder(a.round) - roundOrder(b.round));
  return Object.keys(byYear).sort().reverse()
    .map((y) => ({ label: y + '年度', exams: byYear[y] }));
}

// ---- 試験カードの正誤棒グラフ（全教科の小問を合算。緑=正答率50%以上 / 黄=50%未満 / 灰=未） ----
const GOOD_RATE = 0.5;   // ★2026-10-05 ユーザー確定 50%に変更（旧0.6=2026-08-23）・全アプリ共通
// ★2026-12-24 解き直しの記録 g.redo[q] = [{d, r:'o'|'x'}]: 理科・社会アプリ「総仕上げ問題」で同じ問題を解いた○×（1〜3回目の列とは別）
function redoOf(g, q) { return (g && g.redo && Array.isArray(g.redo[q])) ? g.redo[q] : []; }
function redoCellHTML(g, q) {
  const l = redoOf(g, q);
  return `<td class="redo-cell">${l.map((e) => `<span class="redo-${e.r}" title="${String(e.d).slice(0, 10)}">${e.r === 'o' ? '○' : '×'}</span>`).join('')}</td>`;
}
function examBarStats(schoolId, ex) {
  let total = 0, attempted = 0, good = 0;
  for (const sub of ex.subjects || []) {
    const qs = sub.questions || [];
    if (!qs.length) continue;
    let g = null;
    try { g = JSON.parse(localStorage.getItem(`kakomon:${schoolId}:${ex.id}:${sub.id}`)); } catch (e) {}
    const attempts = (g && Array.isArray(g.attempts)) ? g.attempts : [];
    for (const q of qs) {
      total++;
      let n = 0, ok = 0;
      for (const a of attempts) {
        const m = a && a.marks ? a.marks[q] : '';
        if (m === 'o') { n++; ok++; } else if (m === 'x') { n++; }
      }
      for (const e of redoOf(g, q)) { n++; if (e.r === 'o') ok++; }
      if (n > 0) { attempted++; if (ok / n >= GOOD_RATE) good++; }
    }
  }
  return { total, attempted, good, low: attempted - good, unanswered: total - attempted };
}
function unitBarBlock(st) {
  if (!(st.total > 0)) return '';
  const pct = (n) => (n / st.total * 100);
  const donePct = Math.round(st.attempted / st.total * 100);
  return `
      <div class="unit-card-row">
        <div class="unit-card-info">
          <div class="unit-card-bar" title="緑=正答率50%以上 / 黄=50%未満 / 灰=未回答">
            <div class="unit-card-bar-good" style="width:${pct(st.good)}%"></div>
            <div class="unit-card-bar-low" style="width:${pct(st.low)}%"></div>
          </div>
          <div class="unit-card-legend">
            <span class="lg-good">○ ${st.good}</span>
            <span class="lg-low">△ ${st.low}</span>
            <span class="lg-none">未 ${st.unanswered}</span>
          </div>
        </div>
        <div class="unit-card-stats">
          <div class="unit-card-accuracy">${donePct}%</div>
          <div class="unit-card-detail">完了 ${st.attempted}/${st.total}</div>
        </div>
      </div>`;
}

// ---- トップ: 学校カード一覧（学校を選ぶ → 学校ページ） ----
function schoolBarStats(schoolId, data) {
  const t = { total: 0, attempted: 0, good: 0, low: 0, unanswered: 0 };
  for (const ex of data.exams) {
    const st = examBarStats(schoolId, ex);
    for (const k in t) t[k] += st[k];
  }
  return t;
}
function renderHome() {
  if (!state.schools.length) {
    $('#school-list').innerHTML = '<p class="loading">まだ学校がありません。</p>';
    return;
  }
  let html = '<div class="school-grid">';
  for (const s of state.schools) {
    const data = state.schoolCache[s.id];
    if (!data) continue;
    html += `
      <div class="exam-card school-card" data-school="${s.id}">
        <div class="school-card-head"><span class="school-icon">🏫</span>
          <div><div class="exam-name">${s.name}</div>
          <div class="exam-sub">${s.yearsLabel || ''}${data.exams.length ? `　${data.exams.length}回` : ''}</div></div></div>
        ${unitBarBlock(schoolBarStats(s.id, data))}
      </div>`;
  }
  html += '</div>';
  const list = $('#school-list');
  list.innerHTML = html;
  list.querySelectorAll('.school-card').forEach((c) =>
    c.addEventListener('click', () => { leaveHome(); openSchool(c.dataset.school); }));
}

// ---- 学校ページ: 学校情報カード＋年度（編）別の試験一覧 ----
function openSchool(schoolId) {
  state.school = Object.assign({ id: schoolId }, state.schoolCache[schoolId]);
  state.exam = null; state.subject = null;
  state.schoolScroll = 0;
  renderSchool();
  showScreen('school');
}
function renderSchool() {
  const s = state.schools.find((x) => x.id === state.school.id) || state.school;
  const data = state.schoolCache[s.id];
  let html = `
    <section class="school-section" data-school="${s.id}">
      <h2 class="school-head">
        <span class="school-icon">🏫</span>
        <span class="school-head-name">${s.name}</span>
        <span class="school-head-sub">${s.yearsLabel || ''}</span>
      </h2>`;
  if (data.info && data.info.pages.length) {
    html += `
      <div class="exam-card info-card" data-info="${s.id}">
        <span class="info-icon">📋</span>
        <div>
          <div class="exam-name">${data.info.title || '学校情報・出題傾向&対策'}</div>
          <div class="exam-sub">${data.info.subtitle || '受験情報・教科別の出題分析'}</div>
        </div>
      </div>`;
  }
  for (const g of examGroupsOf(data)) {
    html += `<div class="year-group"><h3 class="year-head">${g.label}</h3><div class="exam-grid">`;
    for (const ex of g.exams) {
      const subs = ex.subjects.map((sub) => sub.name).join('・');
      html += `
        <div class="exam-card" data-school="${s.id}" data-id="${ex.id}">
          <div class="exam-name">${ex.label}</div>
          <div class="exam-sub">${ex.roundNote ? ex.roundNote + '／' : ''}${subs}</div>${resultsCardLine(s.id, ex.id)}${unitBarBlock(examBarStats(s.id, ex))}
        </div>`;
    }
    html += '</div></div>';
  }
  html += '</section>';
  const body = $('#school-body');
  body.innerHTML = html;
  body.querySelectorAll('.exam-card[data-info]').forEach((c) =>
    c.addEventListener('click', () => { leaveSchool(); openInfo(); }));
  body.querySelectorAll('.exam-card[data-id]').forEach((c) =>
    c.addEventListener('click', () => { leaveSchool(); openExam(c.dataset.id); }));
}

// ---- 学校情報・出題傾向 ----
function openInfo() {
  state.exam = null;  // 学校レベルのimgBaseを使う（試験単位imgBase上書きの解除）
  $('#info-title').textContent = `📋 ${state.school.name} ${state.school.info.title || '学校情報・出題傾向&対策'}`;
  $('#info-stack').innerHTML = pagePairsHTML(state.school.info.pages, 'ページ', false);
  bindLightbox($('#info-stack'));
  showScreen('info');
}

// ---- 試験詳細 ----
function openExam(examId) {
  state.exam = state.school.exams.find((e) => e.id === examId);
  state.subject = state.exam.subjects[0];
  state.view = 'question';
  const schoolLabel = state.school.shortName || state.school.name;
  $('#detail-title').textContent = `${schoolLabel} ${state.exam.label}${state.exam.roundNote ? '（' + state.exam.roundNote + '）' : ''}`;
  renderSubjectTabs();
  renderMatomeButtons();
  renderResults();
  renderJikan();
  syncViewTabs();
  showScreen('detail');
  renderDetail();
}

// ★2026-12-24 全教科まとめて印刷（A3冊子／解答一覧／解説）。先に作ったPDFを別タブで開く＝印刷はブラウザから。
// PDF と対応表 manifest.json は別repo kakomon-matome（解答一覧・解説）と kakomon-booklet4-{学校}（A3冊子）。
// 作る道具 = scripts/kakomon/matome/build.py（教科の頭が前の教科の裏にならないよう、奇数ページの教科の後ろに白紙を入れてある）
const MATOME_BASE = ['localhost', '127.0.0.1'].includes(location.hostname) ? '../kakomon-matome' : 'https://komaguchi-wq.github.io/kakomon-matome';
async function loadMatome() {
  try {
    const r = await fetch(`${MATOME_BASE}/manifest.json`, { cache: 'no-store' });
    state.matome = r.ok ? await r.json() : {};
  } catch (e) { state.matome = {}; }
  if (state.exam) renderMatomeButtons();
}
const MATOME_KINDS = [
  ['a3', '📖 A3冊子', 'A3・両面・短辺とじで印刷して、教科ごとに二つ折りにしてください'],
  ['sheet', '解答用紙（B4）', 'B4縦・白紙の解答用紙を1面1枚。両面で刷っても教科の頭が裏に来ないよう白紙を入れてあります'],
  ['kaito', '解答一覧', 'A4縦。両面で刷っても教科の頭が裏に来ないよう白紙を入れてあります'],
  ['kaisetsu', '解説', 'B4横。両面で刷っても教科の頭が裏に来ないよう白紙を入れてあります'],
];
function renderMatomeButtons() {
  const g = $('#matome-group');
  if (!g) return;
  g.innerHTML = ''; g.hidden = true;
  const m = state.matome, ex = state.exam;
  const it = m && m.items && state.school && ex && (m.items[state.school.id] || {})[ex.id];
  if (!it) return;
  const local = ['localhost', '127.0.0.1'].includes(location.hostname);
  const all = ex.subjects.length;
  let html = '';
  for (const [kind, text, tip] of MATOME_KINDS) {
    const e = it[kind];
    if (!e) continue;
    const base = local ? e.local : e.base;
    // 全教科そろっていない回（解説がまだ無い教科がある等）は、入っている教科を書く
    const names = e.subs.map((id) => (ex.subjects.find((s) => s.id === id) || {}).name || id);
    const part = e.subs.length < all ? `（${names.join('・')}）` : '';
    html += `<a class="print-btn print-btn-booklet matome-btn" data-kind="${kind}" href="${base}/${e.file}?t=${e.t}" target="_blank" rel="noopener" title="${names.join('→')} の順・${e.pages}ページ。${tip}">${text}${part}</a>`;
  }
  if (!html) return;
  g.innerHTML = `<span class="matome-label">🖨 ${all >= 4 ? '4科' : '全教科'}まとめて印刷</span>${html}`;
  g.hidden = false;
}

// ★2026-12-26 入試結果（学校が公表した数字だけ）。data/results.json = { schools: { 学校id: { sources, note, exams: { 回id: {total, subjects, n, variants, note, src} } } } }
const RES_COLS = [['max', '満点'], ['jukenAvg', '受験者平均'], ['gokakuAvg', '合格者平均'], ['gokakuMin', '合格者最低点'], ['gokakuMax', '合格者最高点'], ['jukenMax', '受験者最高点'], ['anyMax', '最高点'], ['jukenMin', '受験者最低点']];
const RES_SUBJ = { sansu: '算数', kokugo: '国語', rika: '理科', shakai: '社会' };
const RES_N = [['boshu', '募集'], ['shigan', '志願者'], ['juken', '受験者'], ['gokaku1', '1次合格'], ['juken2', '2次受験'], ['gokaku', '合格者'], ['bairitsu', '実質倍率']];
function resultsOf(schoolId, examId) {
  const sc = state.results && state.results.schools && state.results.schools[schoolId];
  return sc ? { school: sc, r: (sc.exams || {})[examId] || null } : null;
}
function resultsCardLine(schoolId, examId) {
  const o = resultsOf(schoolId, examId);
  const txt = o && o.r && resMinText(o.r);
  return txt ? `<div class="exam-res">${txt}</div>` : '';
}
// 合格最低点の1行（全体に無く、男女別・コース別だけにある学校はそれを並べる）
function resMinText(r) {
  const t = r.total || {};
  if (t.gokakuMin != null) return `合格最低点 <b>${t.gokakuMin}</b>${t.max ? ' / ' + t.max : ''}点`;
  const vs = (r.variants || []).filter((v) => v.total && v.total.gokakuMin != null);
  if (!vs.length) return '';
  const mx = vs[0].total.max || t.max;
  const same = vs.every((v) => (v.total.max || t.max) === mx);
  return '合格最低点 ' + vs.map((v) => `${v.label} <b>${v.total.gokakuMin}</b>${!same && v.total.max ? '/' + v.total.max : ''}`).join('・') + (same && mx ? ` / ${mx}点` : '点');
}
function resTableHTML(blk, curSub) {
  const rows = [];
  if (blk.total && Object.keys(blk.total).length) rows.push(['total', '合計', blk.total]);
  const subs = blk.subjects || {};
  const order = ['sansu', 'kokugo', 'rika', 'shakai'].filter((k) => subs[k]).concat(Object.keys(subs).filter((k) => !RES_SUBJ[k]));
  for (const k of order) rows.push([k, subs[k].name || RES_SUBJ[k] || k.replace(/^([a-z]+)(\d+)$/, (m, a, n) => (RES_SUBJ[a] || a) + n), subs[k]]);
  const cols = RES_COLS.filter(([k]) => k !== 'max' && rows.some((r) => r[2][k] != null));
  if (!cols.length) return '';
  const cell = (d, k) => {
    if (d[k] == null) return '<td class="res-none">—</td>';
    const pct = (d.max && typeof d[k] === 'number') ? `<span class="res-pct">${Math.round(d[k] / d.max * 100)}%</span>` : '';
    return `<td>${d[k]}${pct}</td>`;
  };
  return `<table class="res-table"><thead><tr><th></th><th>満点</th>${cols.map(([, l]) => `<th>${l}</th>`).join('')}</tr></thead><tbody>${
    rows.map(([k, name, d]) => `<tr class="${k === 'total' ? 'res-total' : ''}${k === curSub ? ' res-cur' : ''}"><th>${name}</th><td>${d.max != null ? d.max : '—'}</td>${cols.map(([c]) => cell(d, c)).join('')}</tr>`).join('')
  }</tbody></table>`;
}
function resNHTML(n) {
  if (!n) return '';
  const parts = RES_N.filter(([k]) => n[k] != null).map(([k, l]) => `${l} <b>${n[k]}</b>${k === 'bairitsu' ? '倍' : '人'}`);
  return parts.length ? `<div class="res-n">${parts.join('　')}</div>` : '';
}
function renderResults() {
  const box = $('#results-box');
  if (!box) return;
  box.hidden = true; box.innerHTML = '';
  if (!state.school || !state.exam) return;
  const o = resultsOf(state.school.id, state.exam.id);
  if (!o || (!o.r && !o.school.note)) return;
  const r = o.r || {};
  const cur = state.subject && state.subject.id;
  const t = r.total || {};
  const head = [];
  if (r.label) head.push(r.label);
  const minTxt = resMinText(r);
  if (minTxt) head.push(minTxt);
  if (t.gokakuAvg != null) head.push(`合格者平均 <b>${t.gokakuAvg}</b>点`);
  else if (t.jukenAvg != null) head.push(`受験者平均 <b>${t.jukenAvg}</b>点`);
  let body = resTableHTML(r, cur) + resNHTML(r.n);
  for (const v of r.variants || []) {
    const tb = resTableHTML(v, cur) + resNHTML(v.n);
    if (tb) body += `<div class="res-variant">${v.label || ''}</div>${tb}`;
  }
  const subMin = [r].concat(r.variants || []).some((b) => Object.values(b.subjects || {}).some((d) => d.gokakuMin != null));
  const notes = [(subMin && !/合格者最低点|最低点は合格者の中/.test(r.note || '')) ? '教科別の「合格者最低点」は、合格した人の中でその教科がいちばん低かった点です（その点で受かるという意味ではありません）。' : '', r.note, (r.unpublished && r.unpublished.length) ? '公表なし：' + r.unpublished.join('・') : '', o.school.note].filter(Boolean);
  if (notes.length) body += `<div class="res-note">${notes.join('<br>')}</div>`;
  const src = r.src || (o.school.sources && o.school.sources[0] && o.school.sources[0].url) || '';
  const known = (o.school.sources || []).find((x) => x.url === src);
  const srcLabel = r.srcLabel || (known && known.label) || (/web\.archive\.org/.test(src) ? '学校公式ページ（保存版）' : (r.src ? '学校公式の発表' : ((o.school.sources && o.school.sources[0] && o.school.sources[0].label) || '学校公表')));
  body += `<div class="res-src">出どころ：${/^https?:/.test(src) ? `<a href="${src}" target="_blank" rel="noopener">${srcLabel}</a>` : (r.srcLabel || src || srcLabel)}</div>`;
  const open = sessionStorage.getItem('kakomon-results-open') === '1';
  box.innerHTML = `<details class="results-details"${open ? ' open' : ''}><summary>📊 入試結果（学校公表）${head.length ? '　' + head.join('　') : '　得点は公表なし'}</summary>${body}</details>`;
  box.querySelector('details').addEventListener('toggle', (e) => sessionStorage.setItem('kakomon-results-open', e.target.open ? '1' : '0'));
  box.hidden = false;
}

// ★2026-12-28 今年の受験形式（当日の時間割）。data/jikan.json = { year, checked, schools: { 学校id: { src, srcLabel, rounds: [{label, match, date, place, rows, note, first, last, testMin, order, maxTotal}] } } }
//   rows の k = sub（教科）/ rest（休み時間・昼休み）/ etc（集合など）。match = 回id の末尾（"-1" など）
function jikanTableHTML(r, curName) {
  const rows = r.rows.map((x) => {
    const time = x.s ? `${x.s}${x.e ? '〜' + x.e : ''}` : '';
    if (x.k === 'sub') {
      const cur = curName && x.t.split('・').includes(curName);
      return `<tr class="jk-sub${cur ? ' jk-cur' : ''}"><td class="jk-time">${time}</td><th>${x.t}</th><td>${x.min}分</td><td>${x.max != null ? x.max + '点' : '—'}</td></tr>`;
    }
    if (x.k === 'rest') return `<tr class="jk-rest"><td class="jk-time">${time}</td><td colspan="3">${x.t} <b>${x.min}分</b></td></tr>`;
    return `<tr class="jk-etc"><td class="jk-time">${time}</td><td colspan="3">${x.t}${x.note ? `<span class="jk-sm">（${x.note}）</span>` : ''}</td></tr>`;
  }).join('');
  return `<table class="jk-table"><thead><tr><th>時間</th><th>内容</th><th>試験時間</th><th>配点</th></tr></thead><tbody>${rows}</tbody></table>`;
}
function jikanRoundHTML(r, curName, isCur) {
  const sum = `${r.order.join(' → ')}　試験 計${r.testMin}分${r.maxTotal ? '・' + r.maxTotal + '点満点' : ''}`;
  return `<div class="jk-round${isCur ? ' jk-round-cur' : ''}"><div class="jk-head"><b>${r.label}</b>　${r.date}${isCur ? '<span class="jk-badge">この回</span>' : ''}</div>`
    + `<div class="jk-sum">${sum}${r.place ? '　会場：' + r.place : ''}</div>${jikanTableHTML(r, curName)}${r.note ? `<div class="res-note">${r.note}</div>` : ''}</div>`;
}
function renderJikan() {
  const box = $('#jikan-box');
  if (!box) return;
  box.hidden = true; box.innerHTML = '';
  if (!state.school || !state.exam) return;
  const sc = state.jikan && state.jikan.schools && state.jikan.schools[state.school.id];
  if (!sc || !sc.rounds || !sc.rounds.length) return;
  const suf = state.exam.id.slice(4);
  const cur = sc.rounds.find((r) => (r.match || []).includes(suf));
  const curName = state.subject && state.subject.name;
  const y = state.jikan.year;
  const head = cur ? `${cur.label} ${cur.date}　<b>${cur.first}</b> ${cur.order[0]} 開始 → <b>${cur.last}</b> 終了` : sc.rounds.map((r) => r.label).join('・');
  let body = '';
  if (cur) body += jikanRoundHTML(cur, curName, true);
  const rest = sc.rounds.filter((r) => r !== cur);
  if (rest.length) body += `${cur ? '<div class="res-variant">ほかの回</div>' : ''}<div class="jk-others">${rest.map((r) => jikanRoundHTML(r, curName, false)).join('')}</div>`;
  body += `<div class="res-note">${y}年度（今年受ける入試）の募集要項の時間割です。開いている過去問の年度とは、時間・配点・教科の順がちがうことがあります。${cur ? '' : 'この回にあたる入試は' + y + '年度の要項にありません。'}</div>`;
  body += `<div class="res-src">出どころ：<a href="${sc.src}" target="_blank" rel="noopener">${sc.srcLabel}</a>${state.jikan.checked ? '（' + state.jikan.checked + ' 確認）' : ''}</div>`;
  const open = sessionStorage.getItem('kakomon-jikan-open') === '1';
  box.innerHTML = `<details class="results-details jikan-details"${open ? ' open' : ''}><summary>🕘 ${y}年度の受験形式（当日の時間割）　${head}</summary>${body}</details>`;
  box.querySelector('details').addEventListener('toggle', (e) => sessionStorage.setItem('kakomon-jikan-open', e.target.open ? '1' : '0'));
  box.hidden = false;
}

function renderSubjectTabs() {
  $('#subject-tabs').innerHTML = state.exam.subjects.map((s) => `
    <button class="subject-tab ${s.id === state.subject.id ? 'on-' + s.id : ''}" data-id="${s.id}">${s.name}</button>
  `).join('');
  document.querySelectorAll('.subject-tab').forEach((b) =>
    b.addEventListener('click', () => {
      state.subject = state.exam.subjects.find((s) => s.id === b.dataset.id);
      renderSubjectTabs();
      renderResults();
      renderJikan();
      renderDetail();
    }));
}

function switchView(view) {
  if (!state.exam || view === state.view) return;
  state.view = view;
  syncViewTabs();
  window.scrollTo(0, 0);
  renderDetail();
}
function syncViewTabs() {
  document.querySelectorAll('#detail .tab').forEach((t) =>
    t.classList.toggle('active', t.dataset.view === state.view));
  const tk = $('#tab-kaisetsu');
  if (tk) tk.hidden = !(state.subject && state.subject.kaisetsu);
}

// ---- 詳細描画 ----
// qpage=true（問題ページ）は、対象問題モード用に左上ラベル（.q-tlabel）と赤丸レイヤー（.q-trings）を重ねる
function pageImg(p, i, label, qpage) {
  if (qpage) return `
    <div class="page-item">
      <div class="page-imgwrap" data-qidx="${i}">
        <img src="${imgUrl(p.small)}" data-full="${imgUrl(p.full)}" data-qidx="${i}" alt="${label}${i + 1}" loading="lazy">
        <div class="q-trings"></div>
        <div class="q-tlabel" hidden></div>
      </div>
    </div>`;
  return `
    <div class="page-item">
      <img src="${imgUrl(p.small)}" data-full="${imgUrl(p.full)}" alt="${label}${i + 1}" loading="lazy">
    </div>`;
}

// 縦長ページ列の見開き表示: 印刷のB4横2面付け（printDuo/composePair）と同じ並びで
// 画面にも2ページずつ横に並べる。rtl=true（国語）はペア内で右→左。
// landscape:true のページ（学校情報の横長面）は1枚で1行。
// 縦ページを1枚ずつ横幅いっぱいに出すと拡大されすぎるため（2026-09-07 ユーザー要望）。
function pagePairsHTML(pages, label, rtl, qpage) {
  let html = '';
  for (let i = 0; i < pages.length; ) {
    if (pages[i].landscape) { html += pageImg(pages[i], i, label, qpage); i += 1; continue; }
    const pair = (i + 1 < pages.length && !pages[i + 1].landscape)
      ? [pages[i], pages[i + 1]] : [pages[i]];
    const items = pair.map((p, j) => pageImg(p, i + j, label, qpage));
    // 1枚だけ余った場合は印刷と同じく読み進む側に寄せ、他方は空白
    if (pair.length === 1) items.push('<div class="page-duo-empty"></div>');
    html += `<div class="page-duo${rtl ? ' rtl' : ''}">${items.join('')}</div>`;
    i += pair.length;
  }
  return html;
}

// ---- 解答一覧（解答用紙に答えを書き込んだ状態のサマリ）----
// data の subjects[].nanido.answers（声教の解答ボックス転記。分数は {分子/分母}）を、
// 大問ごとの解答らん風グリッドで表示。各らんに A/B/C・配点、コベツバがあれば正答率・🎥。
function fracHTML(s) {
  return String(s).replace(/\{(\d+)\/(\d+)\}/g,
    '<span class="frac"><sup>$1</sup>⁄<sub>$2</sub></span>');
}
// 大問の切り出し: 「一 問1(a)」「1 問4」→ 空白の前、「2Ⅰ(2)」「3(2)ア」→ 先頭の数字（漢数字・ローマ数字も）
function daimonOf(q) {
  const sp = q.indexOf(' ');
  if (sp > 0) return q.slice(0, sp);
  const m = /^([0-9０-９一二三四五六七八九十]+|[ⅠⅡⅢⅣⅤⅥ]+)/.exec(q);
  return m ? m[1] : q;
}
function subLabelOf(q, daimon) {
  const rest = q.slice(daimon.length).replace(/^ /, '');
  return rest || q;
}
function ytLink(id, text, title) {
  const t = (title || text).replace(/"/g, '&quot;');
  return `<button type="button" class="ans-vid" data-yt="${id}" data-title="${t}">${text}</button>`;
}
function renderAnswerSummary() {
  const sub = state.subject, n = sub.nanido;
  if (!n || !n.answers) return '';
  const groups = [];
  for (const q of sub.questions || []) {
    const d = daimonOf(q);
    let g = groups[groups.length - 1];
    if (!g || g.d !== d) { g = { d, qs: [] }; groups.push(g); }
    g.qs.push(q);
  }
  let body = '';
  for (const grp of groups) {
    body += `<div class="ans-daimon"><div class="ans-dnum">${grp.d}</div><div class="ans-cells">`;
    for (const q of grp.qs) {
      const v = n.q[q] || [];
      const cls = v[0], pts = v[1], rate = v[2], vids = v[3];
      const subLabel = subLabelOf(q, grp.d);
      let meta = '';
      if (rate) meta += `<span class="ans-rate">正答率${rate}</span>`;
      if (vids) meta += vids.map((id, i) => ytLink(id, `🎥解説${vids.length > 1 ? i + 1 : ''}`,
        `${sub.name} ${q} の解説${vids.length > 1 ? `（${i + 1}）` : ''}`)).join('');
      const ansText = String(n.answers[q] ?? '');
      // ★2027-01-01 記述に2つの版を並べる: nanido.answersFable[q] があれば、上=声の教育社版／下=Fable版
      const fb = n.answersFable && n.answersFable[q];
      // 長い記述は1行幅に広げて左寄せ（狭い縦長セルを避ける）
      const wide = ansText.length > 22 ? ' wide' : '';
      body += `<div class="ans-cell${wide}">
        <div class="ans-head"><span class="ans-sub">${subLabel}</span>
          ${cls ? `<span class="lv lv-${cls.toLowerCase()}">${cls}</span>` : ''}
          ${pts != null ? `<span class="ans-pts">${pts}点</span>` : ''}</div>
        <div class="ans-val">${fb ? '<span class="ans-src">声の教育社版</span>' : ''}${fracHTML(ansText)}</div>
        ${fb ? `<div class="ans-val ans-val2"><span class="ans-src">Fable版</span>${fracHTML(String(fb))}</div>` : ''}
        ${meta ? `<div class="ans-meta">${meta}</div>` : ''}
      </div>`;
    }
    body += '</div></div>';
  }
  const pv = (n.pointVideos && n.pointVideos.length)
    ? `<div class="ans-points">🎥 ポイント解説（コベツバ）: ${n.pointVideos.map((p) => ytLink(p.youtubeId, p.title, `ポイント解説: ${p.title}`)).join('　')}</div>`
    : '';
  const src = n.src === 'kobetsuba' ? '難易度=コベツバ過去問DB' : n.src === 'claude' ? '難易度=Claude分類' : '難易度は未整備';
  return `<div class="ans-summary" id="ans-summary">
    <div class="ans-title">解答一覧 <span class="note">${state.school.name} ${state.exam.label} ${sub.name}${sub.maxScore ? `（${sub.maxScore}点）` : ''}　${src}</span></div>
    ${nanidoBarHTML()}
    ${body}${pv}
  </div>`;
}

// ---- 解説ページの教科範囲クリップ ----
// 声教の解説は教科をまたいで1ページに同居する（例: 算数の末尾と社会の冒頭）。
// explPages[i].clip=[top,bottom]（高さ比）があれば、その範囲だけを表示・印刷する。
function pageImgClip(p, i, label) {
  if (!p.clip) return pageImg(p, i, label);
  return `
    <div class="page-item clip" data-top="${p.clip[0]}" data-bot="${p.clip[1]}">
      <img src="${imgUrl(p.small)}" data-full="${imgUrl(p.full)}" alt="${label}${i + 1}" loading="lazy">
    </div>`;
}
function fitClip(wrap) {
  const im = wrap.querySelector('img');
  if (!im || !im.naturalHeight) return;
  const h = im.clientWidth * im.naturalHeight / im.naturalWidth;
  const t = +wrap.dataset.top, b = +wrap.dataset.bot;
  wrap.style.height = `${h * (b - t)}px`;
  im.style.marginTop = `${-h * t}px`;
}
function applyClips(root) {
  root.querySelectorAll('.page-item.clip').forEach((w) => {
    const im = w.querySelector('img');
    if (im.complete && im.naturalHeight) fitClip(w);
    else im.addEventListener('load', () => fitClip(w), { once: true });
  });
}
window.addEventListener('resize', () =>
  document.querySelectorAll('#page-stack .page-item.clip').forEach(fitClip));

// clip範囲をcanvasで切り出す（印刷用）
async function cropImage(p) {
  const im = await loadImage(imgUrl(p.full));
  const [t, b] = p.clip;
  const y0 = Math.round(im.naturalHeight * t), h = Math.round(im.naturalHeight * (b - t));
  const c = document.createElement('canvas');
  c.width = im.naturalWidth; c.height = h;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, h);
  ctx.drawImage(im, 0, y0, im.naturalWidth, h, 0, 0, im.naturalWidth, h);
  const url = c.toDataURL('image/jpeg', 0.9);
  c.width = 0; c.height = 0;
  return url;
}

// 解答解説の印刷: A4縦。1枚目=解答一覧（あれば）、以降=教科範囲の解説を1面ずつ
async function printExpl(btn) {
  const pages = state.subject.explPages || [];
  const label = btn ? btn.textContent : '';
  try {
    setPageStyle('@media print { @page { size: A4 portrait; margin: 8mm; } }');
    const container = $('#print-container');
    container.innerHTML = '';
    const summary = document.getElementById('ans-summary');
    if (summary) {
      const div = document.createElement('div');
      div.className = 'print-page a4 a4-html';
      div.innerHTML = summary.outerHTML.replace('id="ans-summary"', '');
      container.appendChild(div);
    }
    for (let i = 0; i < pages.length; i++) {
      if (btn) btn.textContent = `準備中… ${i + 1}/${pages.length}`;
      const div = document.createElement('div');
      div.className = 'print-page a4';
      const im = document.createElement('img');
      im.src = await simplifyForPrint(pages[i].clip ? await cropImage(pages[i]) : imgUrl(pages[i].full));
      div.appendChild(im);
      container.appendChild(div);
    }
    await firePrint(container);
  } finally {
    if (btn) btn.textContent = label;
  }
}

function renderDetail() {
  const sub = state.subject;
  const note = $('#view-note');
  const stack = $('#page-stack');
  // 解説が無い教科に切り替えたら解答解説タブへ
  if (state.view === 'kaisetsu' && !sub.kaisetsu) { state.view = 'expl'; }
  syncViewTabs();
  syncTargetBar();
  let html = renderGrading();
  if (state.view === 'question') {
    const specs = [sub.minutes ? sub.minutes + '分' : '', sub.maxScore ? '満点' + sub.maxScore + '点' : ''].filter(Boolean);
    note.textContent = `${sub.name}${specs.length ? '（' + specs.join('・') + '）' : ''}問題と解答用紙です。画像タップで拡大。`;
    html += `<h3 class="section-head">問題</h3>`;
    html += `<div class="q-target-note" id="q-target-note" hidden></div>`;
    html += pagePairsHTML(sub.questionPages, '問題', sub.rtl, true);
    if (sub.sheetPages && sub.sheetPages.length) {
      html += `<h3 class="section-head">解答用紙</h3>`;
      html += sub.sheetPages.map((p, i) => pageImg(p, i, '解答用紙')).join('');
    }
  } else if (state.view === 'kaisetsu') {
    note.textContent = `${sub.name}の解説です。○×表の 📖 でその問題の解説へ。`;
    html += renderKaisetsuView();
  } else {
    note.textContent = state.exam.ansOnly
      ? `${sub.name}の解答です（この回は解答のみ収録・全教科分をまとめて表示しています）。`
      : `${sub.name}の解答解説です。画像タップで拡大。`;
    // 1枚目=解答一覧（解答用紙風サマリ。nanido.answers がある教科のみ）
    html += renderAnswerSummary();
    // 解説は教科に属する範囲だけを1列・大きく（印刷もA4縦1面ずつ）
    html += `<h3 class="section-head">解説</h3>`;
    html += sub.explPages.map((p, i) => pageImgClip(p, i, '解説')).join('');
    // 解いた解答用紙（原本・赤採点そのまま・追加日付入り）を解答タブ末尾に
    if (sub.solvedPages && sub.solvedPages.length) {
      html += `<h3 class="section-head">解いた解答用紙</h3>`;
      html += sub.solvedPages.map((p, i) => `
    <div class="page-item">
      ${p.date || p.note ? `<div class="page-date">${p.note ? p.note + '・' : ''}${p.date ? p.date + ' 追加' : ''}</div>` : ''}
      <img src="${imgUrl(p.small)}" data-full="${imgUrl(p.full)}" alt="解いた解答用紙${i + 1}" loading="lazy">
    </div>`).join('');
    }
    // ★2026-11-10 解答メモ（計算用紙・問題用紙への書き込み）。解いた解答用紙と同じく原本のまま・印刷できる
    if (sub.memoPages && sub.memoPages.length) {
      html += `<h3 class="section-head">解答メモ（計算用紙・書き込み）</h3>`;
      html += sub.memoPages.map((p, i) => `
    <div class="page-item">
      ${p.date || p.note ? `<div class="page-date">${p.note ? p.note + '・' : ''}${p.date ? p.date + ' 追加' : ''}</div>` : ''}
      <img src="${imgUrl(p.small)}" data-full="${imgUrl(p.full)}" alt="解答メモ${i + 1}" loading="lazy">
    </div>`).join('');
    }
  }
  stack.innerHTML = html;
  if (state.view === 'kaisetsu') loadKaisetsu();
  bindLightbox(stack);
  applyClips(stack);
  stack.querySelectorAll('.ans-vid').forEach((b) =>
    b.addEventListener('click', () => openVideoModal(b.dataset.yt, b.dataset.title)));
  bindGrading();
  renderPrintButtons();
  loadProposal();
  if (state.view === 'question') { updateTargetOverlays(); loadQpos().then((r) => { if (r) updateTargetOverlays(); }); }
}

// ---- AI正誤提案（proposals/{school}/{exam}/{subject}.json: 解答用紙の赤○✓を読み取った○×）----
// 「仮入力する」→ 空いている回（1〜3回目の最初の未入力列）に仮の○×を表示 → 直して「確定」で保存。
// 確定/閉じる後は同じ提案（id）を再表示しない（kakomon-proposal-done:{id}）。
let proposalState = null;   // { id, t, grades:{q:bool}, score, date, review:false }
function proposalDoneKey(id) { return `kakomon-proposal-done:${id}`; }
async function loadProposal() {
  proposalState = null;
  const box = document.getElementById('proposal-banner');
  if (box) box.remove();
  if (!state.school || !state.exam || !state.subject || !(state.subject.questions || []).length) return;
  const sch = state.school.id, ex = state.exam.id, sub = state.subject.id;
  let prop = null;
  try {
    const r = await fetch(`proposals/${sch}/${ex}/${sub}.json`, { cache: 'no-cache' });
    if (!r.ok) return;
    prop = await r.json();
  } catch (e) { return; }
  if (!state.exam || state.exam.id !== ex || state.subject.id !== sub) return;
  if (!prop || !prop.grades) return;
  const id = prop.id || `${sch}/${ex}/${sub}:${prop.created || ''}`;
  try { if (localStorage.getItem(proposalDoneKey(id)) === '1') return; } catch (e) {}
  const qs = new Set(state.subject.questions || []);
  const grades = {};
  for (const q of Object.keys(prop.grades)) {
    const v = prop.grades[q];
    if (qs.has(q) && (v === true || v === false)) grades[q] = v;
  }
  if (!Object.keys(grades).length) return;
  // 入れる回: 1〜3回目のうち最初の「○×が1つも無い」列（全部埋まっていれば3回目）
  const g = loadGrades();
  let t = g.attempts.findIndex((a) => !Object.values(a.marks || {}).some((v) => v));
  if (t < 0) t = 2;
  proposalState = { id, t, grades, score: prop.score != null ? String(prop.score) : '', date: prop.created || '', review: false };
  renderProposalBanner();
}
function renderProposalBanner() {
  let box = document.getElementById('proposal-banner');
  const grading = document.querySelector('.grading');
  if (!proposalState || !grading) { if (box) box.remove(); return; }
  if (!box) {
    box = document.createElement('div');
    box.id = 'proposal-banner';
    box.className = 'proposal-banner';
    grading.insertBefore(box, grading.querySelector('.grade-table-wrap'));
  }
  const ps = proposalState;
  const vals = Object.values(ps.grades);
  const nOk = vals.filter((v) => v).length;
  if (!ps.review) {
    box.innerHTML = `
      <span class="pb-text">🤖 解答用紙から読み取った○×提案があります（${vals.length}件: ○${nOk} ×${vals.length - nOk}${ps.score ? '・合計' + ps.score + '点' : ''}）→ <b>${ps.t + 1}回目</b>に入れます</span>
      <span class="pb-btns">
        <button class="pb-btn pb-primary" id="pb-apply">仮入力する</button>
        <button class="pb-btn" id="pb-dismiss">閉じる</button>
      </span>`;
    box.querySelector('#pb-apply').addEventListener('click', applyProposal);
    box.querySelector('#pb-dismiss').addEventListener('click', dismissProposal);
  } else {
    box.innerHTML = `
      <span class="pb-text">✏️ ${ps.t + 1}回目に仮入力しました。違うものは○×をタップして直し、最後に「確定」を押してください（確定まで保存されません）</span>
      <span class="pb-btns">
        <button class="pb-btn pb-primary" id="pb-confirm">確定</button>
        <button class="pb-btn" id="pb-cancel">取り消し</button>
      </span>`;
    box.querySelector('#pb-confirm').addEventListener('click', confirmProposal);
    box.querySelector('#pb-cancel').addEventListener('click', cancelProposal);
  }
}
function applyProposal() {
  if (!proposalState) return;
  const ps = proposalState;
  ps.review = true;
  ps.pending = Object.assign({}, ps.grades);   // {q: bool} 画面上の仮の値（タップで反転）
  for (const q of Object.keys(ps.pending)) {
    const btn = document.querySelector(`.mark-btn[data-q="${CSS.escape(q)}"][data-t="${ps.t}"]`);
    if (!btn) continue;
    const v = ps.pending[q] ? 'o' : 'x';
    btn.className = `mark-btn pend ${v}`;
    btn.textContent = v === 'o' ? '○' : '×';
  }
  const wrap = document.querySelector('.grade-table-wrap');
  if (wrap && wrap.hidden) { wrap.hidden = false; sessionStorage.setItem('kakomon-grading-open', '1'); const tm = document.querySelector('#grading-toggle .toggle-mark'); if (tm) tm.textContent = '▲ とじる'; }
  const si = document.querySelector(`.score-input[data-t="${ps.t}"]`);
  if (si && ps.score && !si.value) { si.value = ps.score; si.classList.add('pend'); }
  const di = document.querySelector(`.date-input[data-t="${ps.t}"]`);
  if (di && ps.date && !di.value) { di.value = ps.date; di.classList.add('pend'); }
  renderProposalBanner();
}
function confirmProposal() {
  const ps = proposalState;
  if (!ps || !ps.review) return;
  const g = loadGrades();
  for (const q of Object.keys(ps.pending)) g.attempts[ps.t].marks[q] = ps.pending[q] ? 'o' : 'x';
  const si = document.querySelector(`.score-input[data-t="${ps.t}"]`);
  if (si && si.value) g.attempts[ps.t].score = si.value;
  const di = document.querySelector(`.date-input[data-t="${ps.t}"]`);
  if (di && di.value) g.attempts[ps.t].date = di.value;
  saveGrades(g);
  try { localStorage.setItem(proposalDoneKey(ps.id), '1'); } catch (e) {}
  proposalState = null;
  renderDetail();
}
function cancelProposal() {
  proposalState = null;
  renderDetail();   // 画面の仮の値を捨てて描き直し（保存はしていない）
}
function dismissProposal() {
  if (proposalState) { try { localStorage.setItem(proposalDoneKey(proposalState.id), '1'); } catch (e) {} }
  proposalState = null;
  renderProposalBanner();
}

// ★2026-12-02 本番形式のA3冊子PDF（data/booklets.json にある 学校×回×教科 だけ）。PDFを別タブで開き、印刷はブラウザから
function bookletUrl() {
  const bk = (state.booklets || {})[state.school.id];
  if (!bk || !state.exam || !state.subject) return null;
  if (!(bk.items[state.exam.id] || []).includes(state.subject.id)) return null;
  const local = ['localhost', '127.0.0.1'].includes(location.hostname);
  return `${local ? bk.local : bk.base}/${state.exam.id}_${state.subject.id}.pdf`;
}

function renderPrintButtons() {
  const g = $('#print-group');
  if (state.view === 'question') {
    g.innerHTML = `
      <button class="print-btn" id="pr-q">🖨 問題（B4横 2面）</button>
      <button class="print-btn" id="pr-s">🖨 解答用紙（B4拡大）</button>`;
    $('#pr-q').addEventListener('click', async (e) => { const b = e.currentTarget; await loadQpos(); printDuo(state.subject.questionPages, state.subject.rtl, b, true); });
    $('#pr-s').addEventListener('click', () => printSheets(state.subject.sheetPages));
    const bu = bookletUrl();
    if (bu) {
      const l = document.createElement('a');
      l.className = 'print-btn print-btn-booklet'; l.id = 'pr-booklet'; l.href = bu; l.target = '_blank'; l.rel = 'noopener';
      l.textContent = '📖 A3冊子印刷';
      l.title = '本番の冊子の形のPDFを開きます。A3・両面・短辺とじで印刷して二つ折りにしてください';
      g.appendChild(l);
    }
  } else if (state.view === 'kaisetsu') {
    // ★2026-09-24 対象問題（上のモードバー）を選んでいるときは「対象だけ」と「全体」の2本、全ての問題なら「全体」だけ
    const mode = targetMode();
    const label = TARGET_MODE_LABEL[mode] || '';
    g.innerHTML = mode === 'all'
      ? `<button class="print-btn" id="pr-k-all">🖨 解説（全体・B4横）</button>`
      : `<button class="print-btn print-btn-target" id="pr-k-target">🖨 解説（${label}だけ）</button>
         <button class="print-btn" id="pr-k-all">🖨 解説（全体）</button>`;
    const bt = $('#pr-k-target');
    if (bt) bt.addEventListener('click', (e) => printKaisetsu(e.currentTarget, 'target'));
    $('#pr-k-all').addEventListener('click', (e) => printKaisetsu(e.currentTarget, 'all'));
  } else {
    g.innerHTML = `<button class="print-btn" id="pr-e">🖨 解答一覧＋解説（A4縦）</button>`;
    $('#pr-e').addEventListener('click', (e) => printExpl(e.currentTarget));
  }
  addSolvedPrintButtons(g);
}

// ★2026-11-10 解いた解答用紙・解答メモの印刷ボタン（どのタブでも、添付があるときだけ出す）
function addSolvedPrintButtons(g) {
  const sub = state.subject;
  const solved = sub.solvedPages || [], memo = sub.memoPages || [];
  const add = (id, text, pages) => {
    const b = document.createElement('button');
    b.className = 'print-btn print-btn-solved'; b.id = id; b.textContent = text;
    b.addEventListener('click', (e) => printSolved(pages, e.currentTarget));
    g.appendChild(b);
  };
  if (solved.length) add('pr-solved', `🖨 解いた解答用紙（${solved.length}枚）`, solved);
  if (memo.length) add('pr-memo', `🖨 解答メモ（${memo.length}枚）`, memo);
  if (solved.length && memo.length) add('pr-solved-memo', '🖨 解答用紙＋メモ', solved.concat(memo));
}

// ---- 解説タブ（★2026-09-20）----
// data/{school}.json の subjects[].kaisetsu = "kaisetsu/{school}/{exam}/{subject}.html"（HTML断片。scripts/kaisetsu/kakomon/assemble.py が置く）。
// 問題／解答解説／解説 の3タブ。上部の「対象問題」モードバー（★2026-09-24 他アプリと同じ 正答率50%未満／50%未満＆未解答／
// 66%未満／未解答 ＋ 過去問固有の 最新の回で×／A帯で×）で対象の問題を決め、○×表の行と解説カードを赤で示す。
// 右上の印刷は「対象だけ」「全体」を選べる（kaisetsu_filter.js・他アプリと共通）。
const KAISETSU_V = 3;   // 断片を全面差し替えしたら+1
// 対象問題モード。キー below50/below50u/below67/unanswered は他アプリと同じ（memory accuracy-filter-thresholds.md）＝リネーム禁止
const TARGET_MODES = [
  ['all', '全ての問題'],
  ['below50', '正答率50%未満'],
  ['below50u', '50%未満＆未解答'],
  ['below67', '正答率66%未満'],
  ['unanswered', '未解答問題'],
  ['latest-x', '最新の回で×'],
  ['a-x', 'A帯で×'],
];
const TARGET_MODE_LABEL = Object.fromEntries(TARGET_MODES);
const TARGET_MODE_KEY = 'kakomon-target-mode';   // sessionStorage（他アプリ同様、永続化しない）
// 旧「絞り込み」select の値（〜2026-09-23・sessionStorage 'kakomon-kaisetsu-filter'）を新モードへ読み替え
const _OLD_FILTER_MAP = { 'latest-x': 'latest-x', 'latest-xu': 'below50u', 'any-x': 'below67', 'a-x': 'a-x' };
function targetMode() {
  let m = sessionStorage.getItem(TARGET_MODE_KEY);
  if (!m) {
    const old = sessionStorage.getItem('kakomon-kaisetsu-filter');
    if (old && _OLD_FILTER_MAP[old]) m = _OLD_FILTER_MAP[old];
  }
  if (!m || !TARGET_MODE_LABEL[m]) m = 'all';
  // A帯の無い教科（模試など）で a-x が残っていたら全問扱い
  if (m === 'a-x' && !hasNanidoCls()) m = 'all';
  return m;
}
function hasNanidoCls() {
  const n = state.subject && state.subject.nanido;
  return !!(n && n.q && Object.values(n.q).some((v) => v && v[0]));
}
// 小問ごとの正答率（3回分のうち ○×が入っている回だけを分母に。未入力の回は数えない）
function questionRate(g, q) {
  let attempts = 0, correct = 0;
  for (const a of g.attempts) {
    const v = a.marks[q];
    if (v === 'o' || v === 'x') { attempts++; if (v === 'o') correct++; }
  }
  for (const e of redoOf(g, q)) { attempts++; if (e.r === 'o') correct++; }   // 総仕上げ問題での解き直し
  return { attempts, correct, pct: attempts ? Math.round(correct / attempts * 100) : null };
}
// モードの対象になる小問か（below50/below67=解答済みのみ・below50u=未解答も含む。他アプリの xyzSubMatchesMode と同じ判定）
function questionMatchesMode(g, q, mode) {
  if (mode === 'all') return true;
  const r = questionRate(g, q);
  if (mode === 'unanswered') return r.attempts === 0;
  if (mode === 'below50') return r.pct !== null && r.pct < 50;
  if (mode === 'below50u') return r.pct === null || r.pct < 50;
  if (mode === 'below67') return r.pct !== null && r.pct < 66;
  if (mode === 'latest-x') return (g.attempts[latestAttemptIndex(g)].marks[q] || '') === 'x';
  if (mode === 'a-x') { const d = nanidoOf(q); return !!d && d.cls === 'A' && g.attempts.some((a) => a.marks[q] === 'x'); }
  return true;
}
// モードの対象小問の Set（全ての問題なら null）
function targetIdsForMode(mode) {
  if (mode === 'all') return null;
  const qs = state.subject.questions || [];
  const g = loadGrades();
  return new Set(qs.filter((q) => questionMatchesMode(g, q, mode)));
}
function setTargetMode(mode) {
  if (!TARGET_MODE_LABEL[mode]) mode = 'all';
  sessionStorage.setItem(TARGET_MODE_KEY, mode);
  syncTargetBar();
  refreshTargetMarks();
  if (state.view === 'kaisetsu') applyKaisetsuMarks();
  renderPrintButtons();
}
// モードバーの見た目（active・A帯ボタンの表示）を state に合わせる
function syncTargetBar() {
  const mode = targetMode();
  document.querySelectorAll('#target-modebar .tmode-btn').forEach((b) => b.classList.toggle('active', b.dataset.tmode === mode));
  const ax = document.getElementById('tmode-ax');
  if (ax) ax.hidden = !hasNanidoCls();
}
// ○×表の対象行（赤い左帯）と件数表示を更新（描画し直さずに差し替え）
function refreshTargetMarks() {
  const mode = targetMode();
  const target = targetIdsForMode(mode);
  const qs = state.subject ? (state.subject.questions || []) : [];
  document.querySelectorAll('.grade-table tr[data-row]').forEach((tr) => {
    tr.classList.toggle('row-target', !!target && target.has(tr.dataset.row));
  });
  const el = document.querySelector('.target-count');
  if (el) {
    el.hidden = !target;
    if (target) el.textContent = `対象 ${target.size} / ${qs.length} 問（${TARGET_MODE_LABEL[mode]}）`;
  }
  updateTargetOverlays();
}

// ---- 対象問題を問題ページの上に示す（★2026-09-28 他アプリと同じ: 左上に対象番号＋小問番号に赤い丸）----
// 位置は qpos/{school}/{exam}/{subject}.json（scripts/kakomon/kakomon_qpos.py が OCR で作る）。
//   subs[q]   = {p: ページ添字, x, y, rx, ry}（丸の中心と半径。ページの幅・高さに対する比）
//   daimons[d]= 大問の見出し（小問の位置が取れなかったときは見出しに丸）
//   pageOf[q] = 位置は無いがページだけ分かる小問（ラベルだけ）
//   after[q]  = 同じ大問の前の小問があるページ（その後ろにある＝ラベルに「この後」と出す）
// どれも無い小問は、問題の上の「ページ不明の対象」に出す（誤った場所は囲まない）。
const QPOS_V = 1;   // qpos を作り直したら+1
const _qposCache = {};
function qposKey() {
  return (state.school && state.exam && state.subject) ? `${state.school.id}/${state.exam.id}/${state.subject.id}` : '';
}
async function loadQpos() {
  const key = qposKey();
  if (!key) return null;
  if (key in _qposCache) return _qposCache[key];
  _qposCache[key] = null;
  try {
    const r = await fetch(`qpos/${key}.json?v=${QPOS_V}`);
    if (r.ok) _qposCache[key] = await r.json();
  } catch (e) { console.warn('qpos 読み込み失敗', e); }
  return qposKey() === key ? _qposCache[key] : null;
}
// 対象小問 → ページ（分からなければ null）と丸
function targetPlacement(q) {
  const qp = _qposCache[qposKey()];
  if (!qp) return { page: null, ring: null };
  const s = qp.subs && qp.subs[q];
  if (s) return { page: s.p, ring: s };
  const d = qp.daimons && qp.daimons[daimonOf(q)];
  const po = qp.pageOf ? qp.pageOf[q] : undefined;
  if (po != null) return { page: po, ring: (d && d.p === po) ? d : null };
  const af = qp.after ? qp.after[q] : undefined;   // 前の小問があるページ「以降」（このページか次のページ）
  if (af != null) return { page: af, ring: null, after: true };
  if (d) return { page: d.p, ring: d };
  return { page: null, ring: null };
}
// 対象の小問を「1-(1),(2)　/　2-問3」の形に（同じ大問はまとめる）
function targetLabelText(list) {
  const runs = [];
  for (const q of list) {
    const d = daimonOf(q);
    const sub = d === q ? '' : subLabelOf(q, d);
    const last = runs[runs.length - 1];
    if (last && last.d === d) last.subs.push(sub);
    else runs.push({ d, subs: [sub] });
  }
  return runs.map((r) => { const ss = r.subs.filter(Boolean); return ss.length ? `${r.d}-${ss.join(',')}` : r.d; }).join('　/　');
}
function targetMarksForPage(idx) {
  const mode = targetMode();
  const target = state.subject ? targetIdsForMode(mode) : null;
  if (!target) return null;
  const list = [], later = [], rings = [], seen = new Set();
  for (const q of state.subject.questions || []) {
    if (!target.has(q)) continue;
    const pl = targetPlacement(q);
    if (pl.page !== idx) continue;
    if (pl.after) { later.push(q); continue; }
    list.push(q);
    if (pl.ring) {
      const k = `${pl.ring.x},${pl.ring.y}`;
      if (!seen.has(k)) { seen.add(k); rings.push(pl.ring); }
    }
  }
  let text = list.length ? '対象 ' + targetLabelText(list) : '';
  if (later.length) text += `${text ? '　' : '対象 '}（この後 ${targetLabelText(later)}）`;
  return { text, rings };
}
function ringsHTML(rings) {
  return rings.map((r) =>
    `<span class="q-tring" style="left:${((r.x - r.rx) * 100).toFixed(2)}%;top:${((r.y - r.ry) * 100).toFixed(2)}%;width:${(r.rx * 200).toFixed(2)}%;height:${(r.ry * 200).toFixed(2)}%"></span>`).join('');
}
function updateTargetOverlays() {
  const note = document.getElementById('q-target-note');
  if (!note || !state.subject) return;
  document.querySelectorAll('#page-stack .page-imgwrap').forEach((w) => {
    const m = targetMarksForPage(parseInt(w.dataset.qidx, 10));
    const lb = w.querySelector('.q-tlabel');
    lb.hidden = !(m && m.text);
    lb.textContent = m ? m.text : '';
    w.querySelector('.q-trings').innerHTML = m ? ringsHTML(m.rings) : '';
  });
  const mode = targetMode();
  const target = targetIdsForMode(mode);
  const lost = target ? (state.subject.questions || []).filter((q) => target.has(q) && targetPlacement(q).page == null) : [];
  note.hidden = !target;
  if (target) {
    note.textContent = !target.size ? `対象の問題はありません（${TARGET_MODE_LABEL[mode]}）`
      : lost.length ? `対象（ページが決められない問題）: ${targetLabelText(lost)}`
      : `対象 ${target.size} 問（${TARGET_MODE_LABEL[mode]}）は、各ページの左上の番号と赤い丸で示しています`;
  }
}
// 印刷用: canvas に左上ラベルと赤丸を焼き込む（x0,y0,w,h = そのページを描いた範囲）
function drawTargetMarks(ctx, idx, x0, y0, w, h) {
  const m = targetMarksForPage(idx);
  if (!m || (!m.text && !m.rings.length)) return;
  ctx.save();
  ctx.strokeStyle = '#ff3b30';
  ctx.lineWidth = Math.max(4, Math.round(w * 0.0032));
  m.rings.forEach((r) => {
    ctx.beginPath();
    ctx.ellipse(x0 + r.x * w, y0 + r.y * h, r.rx * w, r.ry * h, 0, 0, Math.PI * 2);
    ctx.stroke();
  });
  if (m.text) {
    const fs = Math.round(w * 0.021);
    ctx.font = `700 ${fs}px sans-serif`;
    ctx.textBaseline = 'middle';
    const pad = Math.round(fs * 0.45);
    const tw = Math.min(ctx.measureText(m.text).width, w * 0.9 - pad * 2);
    const bx = x0 + w * 0.012, by = y0 + h * 0.006, bh = fs + pad * 2;
    ctx.fillStyle = '#fff';
    ctx.fillRect(bx, by, tw + pad * 2, bh);
    ctx.lineWidth = Math.max(2, Math.round(w * 0.0016));
    ctx.strokeRect(bx, by, tw + pad * 2, bh);
    ctx.fillStyle = '#ff3b30';
    ctx.fillText(m.text, bx + pad, by + bh / 2, tw);
  }
  ctx.restore();
}
const _kaisetsuCache = {};
function kaisetsuURL() {
  const sub = state.subject;
  if (!sub || !sub.kaisetsu) return null;
  const p = typeof sub.kaisetsu === 'string' ? sub.kaisetsu : `kaisetsu/${state.school.id}/${state.exam.id}/${sub.id}.html`;
  return `${p}?v=${KAISETSU_V}`;
}
// 「最新の回」= ○×・日付・点数のどれかが入っている最後の列（無ければ1回目）
function latestAttemptIndex(g) {
  let idx = 0;
  g.attempts.forEach((a, i) => { if (Object.values(a.marks).some(Boolean) || a.date || a.score) idx = i; });
  return idx;
}
// 正誤表の小問 → kaisetsu_filter.js の形（id=○×キー・dm=大問・label=小問）。カードの qid は「1 (1)」「3 問2」「一 問五」
function kaisetsuQuestions() {
  return (state.subject.questions || []).map((q) => {
    const dm = daimonOf(q);
    return { id: q, dm, dmLabel: dm, group: '', label: subLabelOf(q, dm) };
  });
}
function renderKaisetsuView() {
  return `
    <div class="kaisetsu-toolbar kk-toolbar">
      <span class="kaisetsu-toolbar-title">上の「対象問題」で選んだ問題のカードを赤帯で示します。右上の印刷は「対象だけ」（大問の見出し・全体像は残ります）と「全体」を選べます</span>
    </div>
    <div class="kaisetsu-target-note" id="kk-note" hidden></div>
    <div class="kaisetsu" id="kk-body"><p class="kaisetsu-loading">解説を読み込み中…</p></div>`;
}
async function loadKaisetsu() {
  const url = kaisetsuURL();
  const body = document.getElementById('kk-body');
  if (!url || !body) return;
  try {
    if (!_kaisetsuCache[url]) {
      const res = await fetch(url, { cache: 'no-cache' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      _kaisetsuCache[url] = await res.text();
    }
    if (document.getElementById('kk-body') !== body) return;
    body.innerHTML = _kaisetsuCache[url];
    // 目次リンク: location.hash（ディープリンク）を変えずにカードへスクロール
    body.querySelectorAll('.toc a[href^="#"]').forEach((a) => a.addEventListener('click', (ev) => {
      ev.preventDefault();
      const t = body.querySelector(`[id="${CSS.escape(a.getAttribute('href').slice(1))}"]`);
      if (t) t.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }));
    applyKaisetsuMarks();
    if (_kaisetsuJumpQ) { const q = _kaisetsuJumpQ; _kaisetsuJumpQ = null; scrollToKaisetsuCard(q); }
  } catch (e) {
    body.innerHTML = `<p class="kaisetsu-loading">解説を読み込めませんでした（${e.message}）</p>`;
  }
}
function applyKaisetsuMarks() {
  const body = document.getElementById('kk-body'), note = document.getElementById('kk-note');
  if (!body || !window.KaisetsuFilter) return;
  const mode = targetMode();
  const target = targetIdsForMode(mode);
  const r = KaisetsuFilter.markCards(body, kaisetsuQuestions(), target);
  if (note) {
    const label = TARGET_MODE_LABEL[mode] || '';
    note.hidden = !target;
    if (target) note.textContent = `対象の解説 ${r.kept} / ${r.total} 問（${label}）。対象外のカードは薄く表示。右上「🖨 解説（${label}だけ）」で対象だけ印刷できます`;
  }
}
// ○×表の 📖: 解説タブに切り替えてその問題のカードへ
let _kaisetsuJumpQ = null;
function jumpToKaisetsu(q) {
  if (state.view !== 'kaisetsu') { _kaisetsuJumpQ = q; switchView('kaisetsu'); return; }
  scrollToKaisetsuCard(q);
}
function scrollToKaisetsuCard(q) {
  const body = document.getElementById('kk-body');
  if (!body || !window.KaisetsuFilter || typeof KaisetsuFilter.coveredIds !== 'function') return;
  const qs = kaisetsuQuestions();
  const cards = [...body.querySelectorAll('.card')];
  const hit = cards.find((c) => {
    const el = c.querySelector('.qid');
    if (!el || c.classList.contains('card-overview') || c.classList.contains('card-summary')) return false;
    const ids = KaisetsuFilter.coveredIds(el.textContent, qs, KaisetsuFilter.dmIndex(qs));
    return ids && ids.includes(q);
  });
  if (hit) { hit.scrollIntoView({ block: 'start', behavior: 'smooth' }); hit.classList.add('k-flash'); setTimeout(() => hit.classList.remove('k-flash'), 1800); }
}
// 解説の印刷: B4横2段組（他アプリの解説印刷と同じ紙）。scope='target' は対象問題のカードだけ／'all' は全体
async function printKaisetsu(btn, scope) {
  const url = kaisetsuURL();
  if (!url) return;
  if (!_kaisetsuCache[url]) await loadKaisetsu();
  let html = _kaisetsuCache[url];
  if (!html) { alert('解説がまだ読み込めていません'); return; }
  const mode = targetMode();
  const target = scope === 'all' ? null : targetIdsForMode(mode);
  let sub = '';
  if (target && window.KaisetsuFilter) {
    const r = KaisetsuFilter.filterHTML(html, kaisetsuQuestions(), target);
    if (!r.kept) { alert(`「${TARGET_MODE_LABEL[mode]}」の対象になる問題がありません。○×表で○×を付けるか、「🖨 解説（全体）」で印刷してください`); return; }
    html = r.html;
    sub = `<div class="kp-sub">${TARGET_MODE_LABEL[mode]} の解説（${r.kept} / ${r.total} 問）</div>`;
  }
  const schoolLabel = state.school.shortName || state.school.name;
  const title = `${schoolLabel} ${state.exam.label} ${state.subject.name} 解説`;
  setPageStyle('@media print { @page { size: B4 landscape; margin: 12mm; } }');
  const container = $('#print-container');
  container.innerHTML = `<div class="kp"><div class="kp-title">${title}</div>${sub}<div class="kaisetsu kaisetsu-print">${html}</div></div>`;
  await firePrint(container);
}

// ---- 家族共有クラウド同期（○×表を端末非依存にする） ----
// GAS（grade-sync.gs）を「アクセス: 全員」でデプロイし、/exec URL を下の "" に入れると有効になる。
// 未設定の間は従来通り端末内保存のみ。データはキー単位で「更新時刻が新しい方」を採用してマージ。
const GRADE_SYNC_URL = localStorage.getItem('grade-sync-url') || 'https://script.google.com/macros/s/AKfycbwvfaMQjYIL56_EodEPWsTU27IRHz4FIkkU9GKt2wwSI1bRNEcK5M1tia3VGGwEQVmy/exec';
const GRADE_SYNC_APP = 'kakomon';
const GRADE_SYNC_PREFIXES = ['kakomon:'];
const GRADE_SYNC_META = 'kakomon-sync-t';   // キーごとの最終更新時刻(ms)

let _gsTimer = null, _gsBusy = false;
function _gsMeta() { try { return JSON.parse(localStorage.getItem(GRADE_SYNC_META)) || {}; } catch (e) { return {}; } }
function _gsSetMeta(m) { try { localStorage.setItem(GRADE_SYNC_META, JSON.stringify(m)); } catch (e) {} }
function _gsKeys() {
  const out = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (GRADE_SYNC_PREFIXES.some((p) => k === p || k.startsWith(p))) out.push(k);
  }
  return out;
}
// 採点の保存時に呼ぶ: 更新時刻を記録し、0.8秒後にまとめて送信
function gradeSyncTouch(key) {
  if (!GRADE_SYNC_URL) return;
  const m = _gsMeta(); m[key] = Date.now(); _gsSetMeta(m);
  clearTimeout(_gsTimer);
  _gsTimer = setTimeout(gradeSyncPush, 800);
}
async function gradeSyncPush() {
  if (!GRADE_SYNC_URL) return;
  const m = _gsMeta();
  let metaChanged = false;
  const entries = {};
  for (const k of _gsKeys()) {
    const v = localStorage.getItem(k);
    if (v == null) continue;
    if (!m[k]) { m[k] = Date.now(); metaChanged = true; }  // 同期導入前からのデータに時刻を付与
    entries[k] = { v, t: m[k] };
  }
  if (metaChanged) _gsSetMeta(m);
  if (!Object.keys(entries).length) return;
  try {
    await fetch(GRADE_SYNC_URL, {
      method: 'POST', mode: 'cors',
      headers: { 'Content-Type': 'text/plain' },  // GASのpreflight回避
      body: JSON.stringify({ app: GRADE_SYNC_APP, entries }),
    });
  } catch (e) { console.warn('gradeSyncPush failed:', e); }
}
// クラウドの新しいキーだけ取り込み → 変化があれば画面更新
async function gradeSyncPull(onUpdate) {
  if (!GRADE_SYNC_URL || _gsBusy) return;
  _gsBusy = true;
  try {
    const res = await fetch(GRADE_SYNC_URL + '?app=' + encodeURIComponent(GRADE_SYNC_APP), { mode: 'cors' });
    const json = await res.json();
    if (json.status !== 'ok' || !json.entries) return;
    const m = _gsMeta();
    let changed = false;
    for (const k in json.entries) {
      if (!GRADE_SYNC_PREFIXES.some((p) => k === p || k.startsWith(p))) continue;
      const e = json.entries[k];
      if (!e || typeof e.v !== 'string') continue;
      if (localStorage.getItem(k) == null || (e.t || 0) > (m[k] || 0)) {
        localStorage.setItem(k, e.v);
        m[k] = e.t || 0;
        changed = true;
      }
    }
    if (changed) { _gsSetMeta(m); if (onUpdate) onUpdate(); }
  } catch (e) { console.warn('gradeSyncPull failed:', e); }
  finally { _gsBusy = false; }
}
function gradeSyncInit(onUpdate) {
  if (!GRADE_SYNC_URL) return;
  gradeSyncPull(onUpdate);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') { gradeSyncPush(); gradeSyncPull(onUpdate); }
  });
  window.addEventListener('online', () => gradeSyncPush());
}

// ---- ○×表（小問×3回＋合計点） ----
function gradeKey() {
  return `kakomon:${state.school.id}:${state.exam.id}:${state.subject.id}`;
}
function loadGrades() {
  try {
    const g = JSON.parse(localStorage.getItem(gradeKey()));
    if (g && Array.isArray(g.attempts) && g.attempts.length === 3) {
      g.attempts.forEach((a) => { if (a.date === undefined) a.date = ''; });
      return g;
    }
  } catch (e) {}
  return { attempts: [
    { marks: {}, score: '', date: '' },
    { marks: {}, score: '', date: '' },
    { marks: {}, score: '', date: '' }] };
}
function saveGrades(g) {
  try { localStorage.setItem(gradeKey(), JSON.stringify(g)); } catch (e) {}
  gradeSyncTouch(gradeKey());
}

// ---- 難易度マップ（A=全部正解したい / B=3〜4割取りたい / C=捨ててよい）----
// data/{school}.json の subjects[].nanido に焼き込み済み
// （scripts/kakomon/burn_nanido_levels.py が 04_learning/.../nanido/ から生成）
// 国理社=Claudeが全問読んで分類、算数=コベツバ過去問データベース由来。
const B_TARGET_RATE = 0.35;   // 目標点 = A合計 ＋ Bの3〜4割（ユーザー確定基準の中央値）

function nanidoOf(q) {
  const n = state.subject && state.subject.nanido;
  const v = n && n.q && n.q[q];
  return v ? { cls: v[0], points: v[1] } : null;
}
function levelChip(q) {
  const d = nanidoOf(q);
  // 難易度が無いデータ（模試: 配点だけ）は空のチップを出さない
  return (d && d.cls) ? `<span class="lv lv-${d.cls.toLowerCase()}">${d.cls}</span>` : '';
}
// A帯の到達状況（1回ごとに「Aの何問を○にできたか」）
function aStats(attempt, qs) {
  const aQs = qs.filter((q) => { const d = nanidoOf(q); return d && d.cls === 'A'; });
  const done = aQs.filter((q) => attempt.marks[q]);
  const ok = aQs.filter((q) => attempt.marks[q] === 'o');
  return { total: aQs.length, done: done.length, ok: ok.length };
}
function aCellHTML(attempt, qs) {
  const st = aStats(attempt, qs);
  if (!st.total) return '<td class="a-cell">—</td>';
  if (!st.done) return '<td class="a-cell">—</td>';
  const miss = st.done - st.ok;
  return `<td class="a-cell${miss ? ' miss' : ' full'}">${st.ok}/${st.total}${miss ? `<br><span class="a-miss">×${miss}</span>` : ''}</td>`;
}
function nanidoBarHTML() {
  const n = state.subject && state.subject.nanido;
  if (!n || !n.sums) return '';
  // 学校別の目標式（data の nanido.bRate / bLabel。無ければ既定=Bの3〜4割）
  const rate = (n.bRate != null) ? n.bRate : B_TARGET_RATE;
  const bLabel = n.bLabel || 'Bの3〜4割';
  const target = Math.round(n.sums.A + n.sums.B * rate);
  const avg = (n.avg && n.avg.gokakusha != null)
    ? `　合格者平均 <b>${n.avg.gokakusha}点</b>`
    : ((n.avg && n.avg.jukensha != null) ? `　受験者平均 <b>${n.avg.jukensha}点</b>` : '')
      + (n.goal ? `　<span class="nanido-goal">${n.goal}</span>` : '');
  const src = n.src === 'kobetsuba' ? 'コベツバ過去問DB' : 'Claude分類';
  return `
    <div class="nanido-bar">
      <span class="lv lv-a">A</span>${n.sums.A}点
      <span class="lv lv-b">B</span>${n.sums.B}点
      <span class="lv lv-c">C</span>${n.sums.C}点
      ／ 目標 <b>${target}点</b>（Aを全部＋${bLabel}）${avg}
      <span class="nanido-src">${src}</span>
    </div>
    <div class="nanido-help">
      <span class="lv lv-a">A</span>全部正解したい（×は必ず直す）
      <span class="lv lv-b">B</span>${n.bRate === 0.5 ? '半分は取りたい' : '3〜4割取りたい'}（惜しい×だけ直す）
      <span class="lv lv-c">C</span>捨ててよい（解説を一読）
    </div>`;
}

function renderGrading() {
  const qs = state.subject.questions || [];
  if (!qs.length) return '';
  const g = loadGrades();
  const hasRedo = !!g.redo && qs.some((q) => redoOf(g, q).length);
  const redoTd = hasRedo ? '<td></td>' : '';
  const counts = g.attempts.map((a) => {
    const marks = Object.values(a.marks).filter((v) => v);
    const o = marks.filter((v) => v === 'o').length;
    return `${o}/${qs.length}`;
  });
  // 難易度（A/B/C）が1つも無いデータ（模試: 配点だけ）では「A帯の正解」行を出さない
  const hasNanido = hasNanidoCls();
  // 対象問題モード（上のモードバー）: 対象の行に赤い左帯
  const tmode = targetMode();
  const targetSet = targetIdsForMode(tmode);
  let rows = '';
  for (const q of qs) {
    const d = nanidoOf(q);
    // Aの×＝最優先で直す問題。行ごと色を付けて目立たせる
    const mustFix = d && d.cls === 'A'
      && g.attempts.some((a) => a.marks[q] === 'x');
    const isTarget = !!targetSet && targetSet.has(q);
    rows += `<tr class="${mustFix ? 'row-mustfix' : ''}${isTarget ? ' row-target' : ''}" data-row="${q}">`;
    rows += `<td class="q-label">${levelChip(q)}${q}${state.subject.kaisetsu ? ` <button class="kk-jump" data-q="${q}" title="この問題の解説へ">📖</button>` : ''}</td>`;
    for (let t = 0; t < 3; t++) {
      const v = g.attempts[t].marks[q] || '';
      rows += `<td><button class="mark-btn ${v}" data-q="${q}" data-t="${t}">${v === 'o' ? '○' : v === 'x' ? '×' : '・'}</button></td>`;
    }
    if (hasRedo) rows += redoCellHTML(g, q);
    rows += '</tr>';
  }
  let aRow = '';
  if (hasNanido) {
    aRow = `<tr class="a-row"><td class="q-label">A帯の正解</td>`
      + g.attempts.map((a) => aCellHTML(a, qs)).join('') + redoTd + '</tr>';
  }
  let dateCells = '';
  for (let t = 0; t < 3; t++) {
    dateCells += `<td><input class="date-input" type="date" data-t="${t}" value="${g.attempts[t].date || ''}"></td>`;
  }
  let scoreCells = '';
  for (let t = 0; t < 3; t++) {
    scoreCells += `<td><input class="score-input" type="number" inputmode="numeric" data-t="${t}" value="${g.attempts[t].score}" placeholder="点"></td>`;
  }
  const open = sessionStorage.getItem('kakomon-grading-open') !== '0';
  return `
    <div class="grading">
      <div class="grading-head" id="grading-toggle">
        📊 ○×表（${state.subject.name}）
        <span class="grade-count">正解数 ${counts.join(' ／ ')}</span>
        <span class="target-count" ${targetSet ? '' : 'hidden'}>${targetSet ? `対象 ${targetSet.size} / ${qs.length} 問（${TARGET_MODE_LABEL[tmode]}）` : ''}</span>
        <span class="toggle-mark">${open ? '▲ とじる' : '▼ ひらく'}</span>
      </div>
      <div class="grade-table-wrap" ${open ? '' : 'hidden'}>
        ${nanidoBarHTML()}
        <table class="grade-table">
          <thead><tr><th>問題</th><th>1回目</th><th>2回目</th><th>3回目</th>${hasRedo ? '<th title="理科・社会アプリの総仕上げ問題で解き直した○×">解き直し</th>' : ''}</tr></thead>
          <tbody>
            <tr><td class="q-label">取り組んだ日</td>${dateCells}${redoTd}</tr>
            ${rows}
            ${aRow}
            <tr><td class="q-label">合計点${state.subject.maxScore ? `（/${state.subject.maxScore}）` : ''}</td>${scoreCells}${redoTd}</tr>
          </tbody>
        </table>
      </div>
    </div>`;
}

function bindGrading() {
  const toggle = $('#grading-toggle');
  if (!toggle) return;
  toggle.addEventListener('click', () => {
    const wrap = toggle.parentElement.querySelector('.grade-table-wrap');
    const nowOpen = wrap.hidden;
    wrap.hidden = !nowOpen;
    sessionStorage.setItem('kakomon-grading-open', nowOpen ? '1' : '0');
    toggle.querySelector('.toggle-mark').textContent = nowOpen ? '▲ とじる' : '▼ ひらく';
  });
  document.querySelectorAll('.mark-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const { q, t } = btn.dataset;
      // 提案レビュー中は、その回の列だけ仮の値を反転（保存しない）
      if (proposalState && proposalState.review && Number(t) === proposalState.t) {
        const cur = proposalState.pending[q];
        const next = cur === true ? false : cur === false ? null : true;   // ○→×→・→○
        if (next === null) delete proposalState.pending[q]; else proposalState.pending[q] = next;
        const v = next === true ? 'o' : next === false ? 'x' : '';
        btn.className = `mark-btn pend ${v}`;
        btn.textContent = v === 'o' ? '○' : v === 'x' ? '×' : '・';
        return;
      }
      const g = loadGrades();
      const cur = g.attempts[t].marks[q] || '';
      const next = cur === '' ? 'o' : cur === 'o' ? 'x' : '';  // ・→○→×→・
      g.attempts[t].marks[q] = next;
      saveGrades(g);
      btn.className = `mark-btn ${next}`;
      btn.textContent = next === 'o' ? '○' : next === 'x' ? '×' : '・';
      const qsAll = state.subject.questions || [];
      const counts = g.attempts.map((a) => {
        const o = Object.values(a.marks).filter((v) => v === 'o').length;
        return `${o}/${qsAll.length}`;
      });
      const el = document.querySelector('.grade-count');
      if (el) el.textContent = `正解数 ${counts.join(' ／ ')}`;
      // 難易度マップ由来の表示（A帯の到達状況・Aの×の行ハイライト）も更新
      const aRow = document.querySelector('.a-row');
      if (aRow) {
        aRow.innerHTML = '<td class="q-label">A帯の正解</td>'
          + g.attempts.map((a) => aCellHTML(a, qsAll)).join('')
          + (document.querySelector('.redo-cell') ? '<td></td>' : '');
      }
      const tr = document.querySelector(`tr[data-row="${CSS.escape(q)}"]`);
      const d = nanidoOf(q);
      if (tr) {
        tr.classList.toggle('row-mustfix', !!d && d.cls === 'A'
          && g.attempts.some((a) => a.marks[q] === 'x'));
      }
      refreshTargetMarks();
      if (state.view === 'kaisetsu') applyKaisetsuMarks();
    });
  });
  document.querySelectorAll('.kk-jump').forEach((b) =>
    b.addEventListener('click', (ev) => { ev.stopPropagation(); jumpToKaisetsu(b.dataset.q); }));
  document.querySelectorAll('.score-input').forEach((inp) => {
    inp.addEventListener('change', () => {
      const g = loadGrades();
      g.attempts[inp.dataset.t].score = inp.value;
      saveGrades(g);
    });
  });
  document.querySelectorAll('.date-input').forEach((inp) => {
    inp.addEventListener('change', () => {
      const g = loadGrades();
      g.attempts[inp.dataset.t].date = inp.value;
      saveGrades(g);
    });
  });
}

// ---- ライトボックス ----
function bindLightbox(root) {
  root.querySelectorAll('.page-item img').forEach((img) =>
    img.addEventListener('click', () => openLightbox(img.dataset.full, img.dataset.qidx)));
}
function openLightbox(fullSrc, qidx) {
  $('#lightbox-img').src = fullSrc;
  // 問題ページの拡大にも対象の赤丸・ラベルを重ねる
  const m = (qidx != null && qidx !== '') ? targetMarksForPage(parseInt(qidx, 10)) : null;
  $('#lightbox-rings').innerHTML = m ? ringsHTML(m.rings) : '';
  const lb = $('#lightbox-tlabel');
  lb.hidden = !(m && m.text);
  lb.textContent = m ? m.text : '';
  $('#lightbox').hidden = false;
  $('.lightbox-scroll').scrollTo(0, 0);
}
function closeLightbox() {
  $('#lightbox').hidden = true;
  $('#lightbox-img').src = '';
}

// ---- 印刷 ----
function setPageStyle(css) {
  let st = document.getElementById('print-page-style');
  if (!st) {
    st = document.createElement('style');
    st.id = 'print-page-style';
    document.head.appendChild(st);
  }
  st.textContent = css;
}

// ---- 印刷用のスキャン画像単純化（2026-09-15: 画像ページの印刷が1枚ずつ遅い対策）----
// 切り分けで「グレーの細かい点が多いほどプリンターが遅い」と判明（完全2色は明らかに速い）。
// ★ユーザー確定（2026-09-15）: 見やすさ優先で **解答解説の印刷だけ** mix を適用。問題・解答用紙・学校情報は元画像のまま。
//   mix = 白い紙の上の文字・線は完全2色、平らなグレーの塗りと暗い所（濃い表の行・地図・写真）だけ4段グレーで残す。
//         うすい長い細線（グラフ目盛り線・罫線）は黒で残す。PNG（JPEGはにじみが再発する）
// ?print=orig で解答解説も元画像のまま印刷（切り分け用）。
// 濃さ補正（理社国アプリの toMonoWhite）は過去問では地図・網かけ表・写真が暗くつぶれ、グレーも減らず速くならないので不採用。
const PRINT_ORIG = /[?&]print=orig\b/.test(location.search);
const PRINT_CLEAN_LEVELS = [0, 100, 150, 200, 228, 255];
// mix 用: グレーを残す画素のマスク（1=4段グレー / 0=完全2色）。3x3ブロックに縮めて判定（iPadのメモリ対策）
//  平らなグレー: 9px四方の標準偏差<25 かつ 平均60〜225（網かけ・塗り）
//  暗い所      : 21px四方の平均<170（濃い表の行・地図・写真の中の文字や線もグレー扱いで潰さない）
// 判定したブロックは周囲1ブロック広げる。
function _boxMean(src, w, h, r) {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h), k = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    const o = y * w; let acc = 0;
    for (let x = -r; x <= r; x++) acc += src[o + Math.min(w - 1, Math.max(0, x))];
    for (let x = 0; x < w; x++) {
      tmp[o + x] = acc / k;
      acc += src[o + Math.min(w - 1, x + r + 1)] - src[o + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let y = -r; y <= r; y++) acc += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = acc / k;
      acc += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
    }
  }
  return out;
}
function grayKeepMask(d, w, h) {
  const B = 3, sw = Math.ceil(w / B), sh = Math.ceil(h / B);
  const m1 = new Float32Array(sw * sh), m2 = new Float32Array(sw * sh);
  for (let by = 0; by < sh; by++) {
    for (let bx = 0; bx < sw; bx++) {
      let s1 = 0, s2 = 0;
      for (let yy = 0; yy < B; yy++) {
        const y = Math.min(h - 1, by * B + yy);
        for (let xx = 0; xx < B; xx++) {
          const x = Math.min(w - 1, bx * B + xx), p = (y * w + x) * 4;
          const L = (d[p] * 299 + d[p + 1] * 587 + d[p + 2] * 114) / 1000 | 0;
          s1 += L; s2 += L * L;
        }
      }
      m1[by * sw + bx] = s1 / (B * B); m2[by * sw + bx] = s2 / (B * B);
    }
  }
  const M1 = _boxMean(m1, sw, sh, 1), M2 = _boxMean(m2, sw, sh, 1), Mw = _boxMean(m1, sw, sh, 3);
  const k0 = new Uint8Array(sw * sh);
  for (let i = 0; i < sw * sh; i++) {
    const sd = Math.sqrt(Math.max(M2[i] - M1[i] * M1[i], 0));
    k0[i] = ((sd < 25 && M1[i] >= 60 && M1[i] < 225) || Mw[i] < 170) ? 1 : 0;
  }
  const k1 = new Uint8Array(sw * sh);   // 周囲1ブロック広げる
  for (let by = 0; by < sh; by++) for (let bx = 0; bx < sw; bx++) {
    let v = 0;
    for (let dy = -1; dy <= 1 && !v; dy++) for (let dx = -1; dx <= 1; dx++) {
      const yy = by + dy, xx = bx + dx;
      if (yy >= 0 && yy < sh && xx >= 0 && xx < sw && k0[yy * sw + xx]) { v = 1; break; }
    }
    k1[by * sw + bx] = v;
  }
  const keep = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = ((y / B) | 0) * sw, o = y * w;
    for (let x = 0; x < w; x++) keep[o + x] = k1[row + ((x / B) | 0)];
  }
  return keep;
}
// mix 用: 長く続く細い線（グラフの目盛り線・表の罫線など）のマスク。うすいグレーの線は
// 2値化(160)で途切れるので、明るさ245未満が「3pxまでの切れ目を埋めて40px以上続き、太さ5px以下」なら線とみなし黒で残す。
// （2026-09-15 ユーザー指摘: 渋幕2024-1理科 図6 のグラフ横線が印刷で半分消える）
function longThinLineMask(d, w, h) {
  const LT = 245, RUN = 40, GAP = 3, THICK = 5, n = w * h;
  const m = new Uint8Array(n);
  for (let i = 0, p = 0; i < n; i++, p += 4) m[i] = ((d[p] * 299 + d[p + 1] * 587 + d[p + 2] * 114) / 1000 | 0) < LT ? 1 : 0;
  const th = new Uint16Array(n), tw = new Uint16Array(n);   // 縦・横の太さ（連続長）
  for (let y = 0; y < h; y++) {
    const o = y * w;
    for (let x = 0; x < w; ) {
      if (!m[o + x]) { x++; continue; }
      const s = x; while (x < w && m[o + x]) x++;
      for (let k = s; k < x; k++) tw[o + k] = Math.min(x - s, 65535);
    }
  }
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; ) {
      if (!m[y * w + x]) { y++; continue; }
      const s = y; while (y < h && m[y * w + x]) y++;
      for (let k = s; k < y; k++) th[k * w + x] = Math.min(y - s, 65535);
    }
  }
  const line = new Uint8Array(n);
  const rowC = new Uint8Array(w);
  for (let y = 0; y < h; y++) {           // 横の線
    const o = y * w;
    for (let x = 0; x < w; x++) {
      let v = m[o + x];
      for (let k = 1; k <= GAP && !v; k++) if (x - k >= 0 && x + k < w && m[o + x - k] && m[o + x + k]) v = 1;
      rowC[x] = v;
    }
    for (let x = 0; x < w; ) {
      if (!rowC[x]) { x++; continue; }
      const s = x; while (x < w && rowC[x]) x++;
      if (x - s >= RUN) for (let k = s; k < x; k++) if (th[o + k] <= THICK) line[o + k] = 1;
    }
  }
  const colC = new Uint8Array(h);
  for (let x = 0; x < w; x++) {           // 縦の線
    for (let y = 0; y < h; y++) {
      let v = m[y * w + x];
      for (let k = 1; k <= GAP && !v; k++) if (y - k >= 0 && y + k < h && m[(y - k) * w + x] && m[(y + k) * w + x]) v = 1;
      colC[y] = v;
    }
    for (let y = 0; y < h; ) {
      if (!colC[y]) { y++; continue; }
      const s = y; while (y < h && colC[y]) y++;
      if (y - s >= RUN) for (let k = s; k < y; k++) if (tw[k * w + x] <= THICK) line[k * w + x] = 1;
    }
  }
  return line;
}
async function simplifyForPrint(src) {
  if (PRINT_ORIG) return src;
  const c = document.createElement('canvas');
  try {
    const im = await loadImage(src);
    const w = im.naturalWidth, h = im.naturalHeight;
    c.width = w; c.height = h;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
    ctx.drawImage(im, 0, 0, w, h);
    const id = ctx.getImageData(0, 0, w, h);
    const d = id.data;
    const lut = new Uint8ClampedArray(256);   // グレーを残す所の4段化
    for (let v = 0; v < 256; v++) {
      if (v >= 232) { lut[v] = 255; continue; }
      if (v <= 60) { lut[v] = 0; continue; }
      let best = 0;
      for (const L of PRINT_CLEAN_LEVELS) if (Math.abs(L - v) < Math.abs(best - v)) best = L;
      lut[v] = best;
    }
    const keep = grayKeepMask(d, w, h);
    const line = longThinLineMask(d, w, h);
    for (let p = 0, i = 0; p < d.length; p += 4, i++) {
      const r = d[p], g = d[p + 1], b = d[p + 2];
      const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
      const mi = r < g ? (r < b ? r : b) : (g < b ? g : b);
      if (mx - mi >= 80) continue;   // 赤ペン・色刷りなど色の付いた画素はそのまま（カラーで刷れば色が出る）
      const L = (r * 299 + g * 587 + b * 114) / 1000 | 0;
      const v = keep[i] ? lut[L] : ((L < 160 || (line[i] && L < 245)) ? 0 : 255);
      d[p] = d[p + 1] = d[p + 2] = v; d[p + 3] = 255;
    }
    ctx.putImageData(id, 0, 0);
    const url = c.toDataURL('image/png');
    return (url && url.length > 1000) ? url : src;   // iOS が空の "data:," を返したら元画像
  } catch (e) {
    console.warn('print simplify failed, using original', e);
    return src;
  } finally {
    c.width = 0; c.height = 0;   // iOS の canvas メモリを早めに解放
  }
}

async function firePrint(container) {
  const imgs = Array.from(container.querySelectorAll('img'));
  await Promise.all(imgs.map((im) =>
    im.decode ? im.decode().catch(() => {}) : Promise.resolve()));
  setTimeout(() => window.print(), 100);
}

// 画像1枚をロード
function loadImage(src) {
  return new Promise((resolve, reject) => {
    const im = new Image();
    im.onload = () => resolve(im);
    im.onerror = reject;
    im.src = src;
  });
}

// B5×2ページを1枚のB4横画像にcanvas合成する（iPad印刷対策:
// 2枚並びのCSSレイアウトはiOSが余白/@pageを無視して折り返すため、
// アプリ側で合成して「1画像=1ページ」の実績ある方式で刷る）
async function composePair(pair, rtl, qidx0) {
  const imgs = [];
  for (const p of pair) imgs.push(await loadImage(imgUrl(p.full)));
  const ordered = rtl ? imgs.slice().reverse() : imgs;
  const h = Math.max(...ordered.map((im) => im.naturalHeight));
  const widths = ordered.map((im) => Math.round(im.naturalWidth * h / im.naturalHeight));
  const fullW = pair.length === 1 ? widths[0] * 2 : widths.reduce((a, b) => a + b, 0);
  const canvas = document.createElement('canvas');
  canvas.width = fullW;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, fullW, h);
  // 1枚だけ余った場合: 読み進む側（LTR=左, RTL=右）に寄せ、他方は白のまま
  let x = (pair.length === 1 && rtl) ? fullW - widths[0] : 0;
  ordered.forEach((im, i) => {
    ctx.drawImage(im, x, 0, widths[i], h);
    // ★対象問題モード: 左上ラベルと赤丸を焼き込む（問題の印刷だけ。qidx0=このペアの先頭ページの添字）
    if (qidx0 != null) drawTargetMarks(ctx, qidx0 + (rtl ? ordered.length - 1 - i : i), x, 0, widths[i], h);
    x += widths[i];
  });
  const url = canvas.toDataURL('image/jpeg', 0.9);
  canvas.width = 0; canvas.height = 0;  // iOSのcanvasメモリを早めに解放
  return url;
}

// B4横に2面付け（事前合成方式）。rtl=true（国語）はペア内で右→左に配置
async function printDuo(pages, rtl, btn, withTarget) {
  if (!pages || !pages.length) return;
  const label = btn ? btn.textContent : '';
  try {
    setPageStyle('@media print { @page { size: B4 landscape; margin: 8mm; } }');
    const container = $('#print-container');
    container.innerHTML = '';
    for (let i = 0; i < pages.length; i += 2) {
      if (btn) btn.textContent = `準備中… ${Math.min(i + 2, pages.length)}/${pages.length}`;
      const url = await composePair(pages.slice(i, i + 2), rtl, withTarget ? i : null);
      const div = document.createElement('div');
      div.className = 'print-page duo';
      const im = document.createElement('img');
      im.src = url;
      div.appendChild(im);
      container.appendChild(div);
    }
    await firePrint(container);
  } finally {
    if (btn) btn.textContent = label;
  }
}

// 解答用紙: B4縦にB5→B4拡大で1面ずつ
function printSheets(pages) {
  if (!pages || !pages.length) return;
  // ★2026-12-11 横長の解答用紙（栄東の国語など）は canvas で90°回して B4縦いっぱいに刷る（printSolved と同じ処理）
  if (pages.some((p) => p.landscape)) return printSolved(pages);
  setPageStyle('@media print { @page { size: B4 portrait; margin: 8mm; } }');
  const container = $('#print-container');
  container.innerHTML = pages
    .map((p) => `<div class="print-page solo"><img src="${imgUrl(p.full)}"></div>`)
    .join('');
  firePrint(container);
}

// ★2026-11-10 解いた解答用紙・解答メモ: 原本（赤採点・日付入り）をカラーのまま B4縦に1枚ずつ。
// 横長の用紙は canvas で90°回して縦にそろえる（@page を途中で変えるのは iOS で効かないため・1画像=1ページ方式）
async function printSolved(pages, btn) {
  if (!pages || !pages.length) return;
  const label = btn ? btn.textContent : '';
  try {
    setPageStyle('@media print { @page { size: B4 portrait; margin: 8mm; } }');
    const container = $('#print-container');
    container.innerHTML = '';
    for (let i = 0; i < pages.length; i++) {
      if (btn) btn.textContent = `準備中… ${i + 1}/${pages.length}`;
      const src = imgUrl(pages[i].full);
      let url = src;
      try {
        const im = await loadImage(src);
        if (im.naturalWidth > im.naturalHeight) {
          const c = document.createElement('canvas');
          c.width = im.naturalHeight; c.height = im.naturalWidth;
          const ctx = c.getContext('2d');
          ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
          ctx.translate(c.width, 0); ctx.rotate(Math.PI / 2);
          ctx.drawImage(im, 0, 0);
          const u = c.toDataURL('image/jpeg', 0.9);
          if (u && u.length > 1000) url = u;
          c.width = 0; c.height = 0;   // iOS の canvas メモリを早めに解放
        }
      } catch (e) { console.warn('solved rotate failed, using original', e); }
      const div = document.createElement('div');
      div.className = 'print-page solo';
      const img = document.createElement('img');
      img.src = url;
      div.appendChild(img);
      container.appendChild(div);
    }
    await firePrint(container);
  } finally {
    if (btn) btn.textContent = label;
  }
}

// 学校情報の印刷: 縦長ページはB4横2面付け、横長ページ（landscape:true）は1枚で1面
async function printInfo() {
  const pages = state.school.info.pages;
  if (!pages || !pages.length) return;
  const btn = $('#info-print-btn');
  const label = btn.textContent;
  try {
    setPageStyle('@media print { @page { size: B4 landscape; margin: 8mm; } }');
    const container = $('#print-container');
    container.innerHTML = '';
    let i = 0;
    while (i < pages.length) {
      btn.textContent = `準備中… ${i + 1}/${pages.length}`;
      let src;
      if (pages[i].landscape) {
        src = imgUrl(pages[i].full);
        i += 1;
      } else {
        const pair = (i + 1 < pages.length && !pages[i + 1].landscape)
          ? pages.slice(i, i + 2) : pages.slice(i, i + 1);
        src = await composePair(pair, false);
        i += pair.length;
      }
      const div = document.createElement('div');
      div.className = 'print-page duo';
      const im = document.createElement('img');
      im.src = src;
      div.appendChild(im);
      container.appendChild(div);
    }
    await firePrint(container);
  } finally {
    btn.textContent = label;
  }
}

init();

// ---- 解説動画モーダル（YouTube IFrame API・算数アプリ daily-support と同じ挙動）----
// YouTubeアプリへ遷移せずその場で再生。速度は 1x/1.5x/2x（既定1.5x）。
let ytPlayer = null, ytPlayerReady = false, pendingVideo = null, currentVideoSpeed = 1.5;
function onYouTubeIframeAPIReady() {
  ytPlayerReady = true;
  if (pendingVideo) { createPlayer(pendingVideo); pendingVideo = null; }
}
function createPlayer(videoId) {
  const wrap = document.getElementById('video-player-wrap');
  wrap.innerHTML = '<div id="yt-player"></div>';
  ytPlayer = new YT.Player('yt-player', {
    videoId, width: '100%', height: '100%',
    playerVars: { autoplay: 1, playsinline: 1, rel: 0, vq: 'hd720' },
    events: {
      onReady: (e) => e.target.setPlaybackRate(currentVideoSpeed),
      onPlaybackRateChange: (e) => { currentVideoSpeed = e.data; updateSpeedButtons(); },
    },
  });
}
function openVideoModal(videoId, label) {
  currentVideoSpeed = 1.5;
  document.getElementById('video-modal-title').textContent = label || '';
  document.getElementById('video-modal').classList.add('active');
  updateSpeedButtons();
  if (ytPlayerReady && window.YT && YT.Player) createPlayer(videoId);
  else pendingVideo = videoId;
}
function closeVideoModal(e) {
  if (e && e.target !== e.currentTarget && !e.target.classList.contains('video-modal-close')) return;
  document.getElementById('video-modal').classList.remove('active');
  if (ytPlayer && ytPlayer.destroy) { ytPlayer.destroy(); ytPlayer = null; }
  document.getElementById('video-player-wrap').innerHTML = '';
}
function setVideoSpeed(speed) {
  currentVideoSpeed = speed;
  if (ytPlayer && ytPlayer.setPlaybackRate) ytPlayer.setPlaybackRate(speed);
  updateSpeedButtons();
}
function updateSpeedButtons() {
  document.querySelectorAll('.video-speed-btn').forEach((btn) =>
    btn.classList.toggle('active', parseFloat(btn.textContent) === currentVideoSpeed));
}
