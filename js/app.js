'use strict';
/* ============================================================
   期末刷题 · 通用刷题工具
   纯静态、无构建、无 CDN。题库数据与引擎分离：
   - 内置题库：banks/*.js（script 引入，file:// 打开也不被 CORS 拦）
   - 导入题库：用户选择的 JSON 文件（FileReader 读取，存 localStorage）
   题库格式见 README「题库格式」。
   ============================================================ */

const TYPE_LABEL = {
  single: '单选题',
  multi: '多选题',
  tf: '判断题',
  fill: '填空题',
  short: '简答题',
  calc: '计算大题'
};
const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'];
const BANKS_KEY = 'exam_quiz_imported_banks_v1';   // 导入的题库列表
const CURRENT_BANK_KEY = 'exam_quiz_current_bank'; // 当前题库 id
const PREFS_KEY = 'exam_quiz_prefs_v1';            // 全局偏好（主题等，跨题库）
const stateKey = bankId => 'exam_quiz_state::' + bankId; // 每题库独立进度

let QUESTIONS = [];      // 当前题库题目
let SECTIONS = [];       // 当前题库分区（含 all）
let QUESTION_MAP = {};   // uid -> question
let currentBank = null;  // 当前题库对象
let state = null;        // 当前题库进度
let view = {
  section: 'all',
  mode: 'practice', // practice | wrong_drill | recite | exam
  filter: 'all',    // all | core | unanswered | wrong | star
  search: '',
  shuffled: false,
  list: [],
  idx: 0,
  multiDraft: [],
  subjOpen: {},
  exam: null,
  wrongSession: null,
  autoNextTimer: null
};

/* ---------- 题库格式归一化 ----------
   兼容写法：type 可写 single/multi/tf(判断)/fill(填空)/short/calc，
   也兼容旧版 single_a 等（归为 single，section 保留原值）；
   多选 answer 可写 "AC" 或 ["A","C"]；判断 answer 可写 true/false、"对"/"错"、"A"/"B"。 */
const TYPE_ALIAS = {
  single: 'single', choice: 'single', danxuan: 'single',
  multi: 'multi', multiple: 'multi', duoxuan: 'multi',
  tf: 'tf', judge: 'tf', truefalse: 'tf', boolean: 'tf', panduan: 'tf',
  fill: 'fill', blank: 'fill', tiankong: 'fill',
  short: 'short', essay: 'short', jianda: 'short',
  calc: 'calc', compute: 'calc', jisuan: 'calc'
};

function normalizeQuestion(raw, idx, usedUids) {
  if (!raw || typeof raw !== 'object') return null;
  const qText = raw.q != null ? String(raw.q) : (raw.question != null ? String(raw.question) : '');
  if (!qText.trim()) return null;
  let type = String(raw.type || 'single').toLowerCase();
  let section = raw.section ? String(raw.section) : null;
  if (type.startsWith('single_')) { section = section || type; type = 'single'; }
  type = TYPE_ALIAS[type] || type;
  if (!TYPE_LABEL[type]) type = (raw.options && raw.options.length) ? 'single' : 'short';
  if (raw.multi && type === 'single') type = 'multi';
  section = section || type;

  let uid = raw.uid ? String(raw.uid) : (type + '_' + (idx + 1));
  let base = uid, n = 2;
  while (usedUids.has(uid)) uid = base + '_' + (n++);
  usedUids.add(uid);

  const item = {
    uid,
    id: raw.id != null ? raw.id : idx + 1,
    type,
    section,
    source: raw.source ? String(raw.source) : '',
    priority: raw.priority === 'core' ? 'core' : 'extra',
    q: qText,
    explain: raw.explain ? String(raw.explain) : '',
    keyPoints: Array.isArray(raw.keyPoints) ? raw.keyPoints.map(String) : undefined,
    mediaHtml: raw.mediaHtml ? String(raw.mediaHtml) : undefined,
    image: raw.image ? String(raw.image) : undefined
  };

  if (type === 'single' || type === 'multi' || type === 'tf') {
    item.options = Array.isArray(raw.options) && raw.options.length
      ? raw.options.map(String)
      : (type === 'tf' ? ['正确', '错误'] : []);
    if (type === 'multi') {
      let ans = raw.answer;
      if (typeof ans === 'string') ans = ans.toUpperCase().replace(/[^A-J]/g, '').split('');
      item.answer = Array.isArray(ans) ? ans.map(a => String(a).toUpperCase()).sort() : [];
    } else if (type === 'tf') {
      const a = raw.answer;
      item.answer = (a === true || a === 'A' || a === 'a' || a === '对' || a === '正确' || a === '√' || a === 1) ? 'A' : 'B';
    } else {
      item.answer = String(raw.answer || 'A').toUpperCase().trim();
    }
  } else if (type === 'fill') {
    item.answer = Array.isArray(raw.answer) ? raw.answer.map(String) : [String(raw.answer != null ? raw.answer : '')];
  } else {
    item.answer = raw.answer != null ? String(raw.answer) : '';
  }
  return item;
}

function normalizeBank(raw, fallbackName) {
  if (!raw || typeof raw !== 'object') throw new Error('题库文件不是有效的 JSON 对象');
  const rawQs = Array.isArray(raw) ? raw : raw.questions;
  if (!Array.isArray(rawQs) || !rawQs.length) throw new Error('题库里没有 questions 数组（或为空）');
  const usedUids = new Set();
  const questions = [];
  rawQs.forEach((rq, i) => {
    const item = normalizeQuestion(rq, i, usedUids);
    if (item) questions.push(item);
  });
  if (!questions.length) throw new Error('题库里没有可识别的题目');
  // 分区：优先用题库声明的 sections，缺失的分区按出现顺序补齐
  const sections = [];
  const seen = new Set();
  const declared = Array.isArray(raw.sections) ? raw.sections : [];
  for (const s of declared) {
    if (s && s.key && !seen.has(String(s.key))) {
      seen.add(String(s.key));
      sections.push({ key: String(s.key), name: String(s.name || s.key) });
    }
  }
  for (const q of questions) {
    if (!seen.has(q.section)) {
      seen.add(q.section);
      sections.push({ key: q.section, name: TYPE_LABEL[q.type] || q.section });
    }
  }
  const name = (raw.name && String(raw.name).trim()) || fallbackName || '未命名题库';
  let id = raw.id ? String(raw.id).trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-') : '';
  if (!id) id = 'bank-' + Math.abs([...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 7)).toString(36);
  return {
    id,
    name,
    description: raw.description ? String(raw.description) : '',
    sections,
    questions,
    builtin: !!raw.builtin
  };
}

function getBuiltinBanks() {
  return (window.BUILTIN_BANKS || []).map(b => {
    const nb = normalizeBank(b, b.name);
    nb.builtin = true;
    return nb;
  });
}

function getImportedBanks() {
  try {
    const arr = JSON.parse(localStorage.getItem(BANKS_KEY) || '[]');
    return Array.isArray(arr) ? arr.map(b => normalizeBank(b, b.name)) : [];
  } catch (err) { return []; }
}

function saveImportedBanks(banks) {
  // 只存导入题库的原始数据（归一化后的结构本身就是合法题库格式）
  const plain = banks.map(b => ({ id: b.id, name: b.name, description: b.description, sections: b.sections, questions: b.questions }));
  localStorage.setItem(BANKS_KEY, JSON.stringify(plain));
}

function getAllBanks() {
  return [...getBuiltinBanks(), ...getImportedBanks()];
}

function loadPrefs() {
  try { return JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') || {}; } catch (err) { return {}; }
}
function savePrefs() {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify({
      theme: state.theme, autoNext: state.autoNext, autoRemoveWrong: state.autoRemoveWrong
    }));
  } catch (err) {}
}

function isMultiItem(item) { return item.type === 'multi'; }
function isSingleItem(item) { return item.type === 'single' || item.type === 'tf'; }
function isObjectiveItem(item) {
  return item.type === 'single' || item.type === 'multi' || item.type === 'tf' || item.type === 'fill';
}
function normalizeFillText(s) {
  return String(s == null ? '' : s).trim().toLowerCase().replace(/[\s　]+/g, ' ').replace(/[。．.]$/, '');
}
function checkFillAnswer(item, val) {
  const v = normalizeFillText(val);
  return !!v && (item.answer || []).some(a => normalizeFillText(a) === v);
}

function defaultState() {
  return {
    records: {},          // uid -> { answer, status: 'ok'|'err', ts }
    wrongBook: {},        // uid -> { count, lastTs }
    stars: {},            // uid -> true
    notes: {},            // uid -> string
    theme: 'light',
    autoNext: true,         // 答对自动下一题（默认开启）
    autoRemoveWrong: true   // 刷错题答对自动移出错题本（默认开启）
  };
}

function syncWrongBookFromRecords(st) {
  if (!st.wrongBook || typeof st.wrongBook !== 'object') st.wrongBook = {};
  for (const [uid, rec] of Object.entries(st.records || {})) {
    if (rec && rec.status === 'err' && QUESTION_MAP[uid] && !st.wrongBook[uid]) {
      st.wrongBook[uid] = { count: 1, lastTs: rec.ts || Date.now() };
    }
  }
  // Prune any uids no longer in QUESTION_MAP
  for (const uid of Object.keys(st.wrongBook)) {
    if (!QUESTION_MAP[uid]) delete st.wrongBook[uid];
  }
}

function loadState() {
  const prefs = loadPrefs();
  try {
    const raw = localStorage.getItem(stateKey(currentBank.id));
    if (!raw) {
      const st = defaultState();
      Object.assign(st, prefs);
      return st;
    }
    const st = Object.assign(defaultState(), JSON.parse(raw), prefs);
    syncWrongBookFromRecords(st);
    return st;
  } catch (err) {
    return Object.assign(defaultState(), prefs);
  }
}

function saveState() {
  try { localStorage.setItem(stateKey(currentBank.id), JSON.stringify(state)); } catch (err) {}
  savePrefs();
}

function getWrongUids(sectionKey) {
  const uids = Object.keys(state.wrongBook).filter(uid => {
    const q = QUESTION_MAP[uid];
    if (!q) return false;
    if (sectionKey && sectionKey !== 'all' && q.section !== sectionKey) return false;
    return true;
  });
  // Sort by most recently missed first, or stable question order
  uids.sort((a, b) => (state.wrongBook[b].lastTs || 0) - (state.wrongBook[a].lastTs || 0));
  return uids;
}

function clearAutoNextTimer() {
  if (view.autoNextTimer) {
    clearTimeout(view.autoNextTimer);
    view.autoNextTimer = null;
  }
}

function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove('show'), 2100);
}

function applyTheme() {
  document.documentElement.setAttribute('data-theme', state.theme);
  document.getElementById('btnTheme').textContent = state.theme === 'dark' ? '☀️' : '🌙';
}

function updateTogglePillsUI() {
  const anBtn = document.getElementById('btnAutoNext');
  if (anBtn) {
    anBtn.classList.toggle('active', !!state.autoNext);
    anBtn.textContent = state.autoNext ? '⚡ 答对自动下题：开' : '⚡ 答对自动下题：关';
  }
  const arBtn = document.getElementById('btnAutoRemoveWrong');
  if (arBtn) {
    arBtn.classList.toggle('active', !!state.autoRemoveWrong);
    arBtn.textContent = state.autoRemoveWrong ? '✓ 答对移出错题：开' : '✓ 答对移出错题：关';
  }
  const topWrongBtn = document.getElementById('btnTopWrongDrill');
  if (topWrongBtn) {
    topWrongBtn.classList.toggle('active', view.mode === 'wrong_drill');
  }
  document.querySelectorAll('#modeGroup .mode-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.mode === view.mode);
  });
}

function escapeHtml(s) {
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

function shuffleArray(arr) {
  const copy = arr.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function buildList(keepUid) {
  clearAutoNextTimer();
  if (view.mode === 'exam' && view.exam) {
    view.list = view.exam.questions;
    if (view.idx >= view.list.length) view.idx = 0;
    return;
  }
  if (view.mode === 'wrong_drill' && view.wrongSession) {
    view.list = view.wrongSession.queue;
    if (keepUid) {
      const found = view.list.findIndex(x => x.uid === keepUid);
      view.idx = found >= 0 ? found : 0;
    } else if (view.idx >= view.list.length) {
      view.idx = 0;
    }
    view.multiDraft = [];
    return;
  }

  const q = view.search.trim().toLowerCase();
  let arr = QUESTIONS.filter(item => {
    if (view.section !== 'all' && item.section !== view.section) return false;
    const rec = state.records[item.uid];
    if (view.filter === 'core' && item.priority !== 'core') return false;
    if (view.filter === 'unanswered' && rec) return false;
    if (view.filter === 'wrong' && !state.wrongBook[item.uid]) return false;
    if (view.filter === 'star' && !state.stars[item.uid]) return false;
    if (q) {
      const hay = (item.q + ' ' + (item.options ? item.options.join(' ') : '') + ' ' + (item.explain || '') + ' ' + (Array.isArray(item.answer) ? item.answer.join('') : (item.answer || '')) + ' ' + (item.source || '')).toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  if (view.shuffled) {
    arr = shuffleArray(arr);
  }
  view.list = arr;
  if (keepUid) {
    const found = arr.findIndex(x => x.uid === keepUid);
    view.idx = found >= 0 ? found : 0;
  } else {
    view.idx = 0;
  }
  view.multiDraft = [];
}

function renderTabs() {
  const wrap = document.getElementById('sectionTabs');
  const counts = { all: QUESTIONS.length };
  for (const item of QUESTIONS) counts[item.section] = (counts[item.section] || 0) + 1;
  if (view.mode === 'wrong_drill') {
    const wCounts = { all: getWrongUids('all').length };
    for (const s of SECTIONS) {
      if (s.key !== 'all') wCounts[s.key] = getWrongUids(s.key).length;
    }
    wrap.innerHTML = SECTIONS.map(s => `
      <button class="tab-pill ${view.section === s.key ? 'active' : ''}" data-sec="${s.key}">
        ${s.name} <span class="cnt">${wCounts[s.key] || 0} 错</span>
      </button>
    `).join('');
  } else {
    wrap.innerHTML = SECTIONS.map(s => `
      <button class="tab-pill ${view.section === s.key ? 'active' : ''}" data-sec="${s.key}">
        ${s.name} <span class="cnt">${counts[s.key] || 0}</span>
      </button>
    `).join('');
  }
  wrap.querySelectorAll('.tab-pill').forEach(btn => {
    btn.onclick = () => {
      if (view.mode === 'exam') { showToast('请先交卷或退出模拟考场'); return; }
      view.section = btn.dataset.sec;
      if (view.mode === 'wrong_drill') {
        startWrongDrill(false, false);
      } else {
        buildList();
        renderAll();
      }
    };
  });
}

function updateStatsUI() {
  let done = 0, ok = 0, err = 0;
  for (const q of QUESTIONS) {
    const r = state.records[q.uid];
    if (r) {
      done++;
      if (r.status === 'ok') ok++;
      else err++;
    }
  }
  const wrongBookCnt = Object.keys(state.wrongBook).length;
  const starCnt = Object.keys(state.stars).filter(k => state.stars[k]).length;

  document.getElementById('wrongCntBadge').textContent = wrongBookCnt;
  document.getElementById('topWrongCnt').textContent = wrongBookCnt;
  document.getElementById('starCntBadge').textContent = starCnt;
  document.getElementById('stDone').textContent = done;
  document.getElementById('stOk').textContent = ok;
  document.getElementById('stErr').textContent = wrongBookCnt;
  document.getElementById('sideMastery').textContent = `总计 ${QUESTIONS.length} 题`;

  const total = view.list.length;
  const curPos = total ? view.idx + 1 : 0;
  document.getElementById('progressText').textContent = view.mode === 'wrong_drill'
    ? `错题第 ${curPos} / ${total} 题`
    : `第 ${curPos} / ${total} 题`;
  document.getElementById('progressFill').style.width = total ? `${(curPos / total) * 100}%` : '0%';

  if (view.mode === 'wrong_drill' && view.wrongSession) {
    const ws = view.wrongSession;
    const roundOk = Object.values(ws.answers).filter(a => a.status === 'ok').length;
    const roundDone = Object.keys(ws.answers).length;
    document.getElementById('accText').textContent = `本轮答对 ${roundOk} / ${total}`;
    document.getElementById('wrongMeta').textContent = `错题本剩余 ${wrongBookCnt} 题 · 本轮已练 ${roundDone} / ${total} 题（答对 ${roundOk} 题）`;
    document.getElementById('sideGridTitle').textContent = '错题本轮答题卡';
  } else {
    document.getElementById('accText').textContent = done ? `正确率 ${Math.round((ok / done) * 100)}%` : '正确率 --';
    document.getElementById('sideGridTitle').textContent = '答题卡';
  }
  updateTogglePillsUI();
}

function scrollToQuestion() {
  requestAnimationFrame(() => {
    const anchor = document.getElementById('questionAnchor') || document.getElementById('questionCard');
    if (!anchor) return;
    const isDesktop = window.innerWidth >= 960;
    const offset = isDesktop ? 66 : 6;
    const targetY = Math.max(0, anchor.getBoundingClientRect().top + window.scrollY - offset);
    window.scrollTo({ top: targetY, behavior: 'smooth' });
  });
}

function renderGrid(containerId) {
  const el = document.getElementById(containerId);
  if (!el) return;
  el.innerHTML = view.list.map((item, i) => {
    let cls = 'num-btn';
    if (i === view.idx) cls += ' current';
    if (view.mode === 'exam' && view.exam) {
      const ea = view.exam.answers[item.uid];
      if (view.exam.submitted) {
        const res = view.exam.results[item.uid];
        if (res === 'ok') cls += ' ok';
        else if (res === 'err') cls += ' err';
      } else if (ea !== undefined && ea !== '' && (!Array.isArray(ea) || ea.length > 0)) {
        cls += ' answered';
      }
    } else if (view.mode === 'wrong_drill' && view.wrongSession) {
      const wa = view.wrongSession.answers[item.uid];
      if (wa) cls += wa.status === 'ok' ? ' ok' : ' err';
    } else {
      const r = state.records[item.uid];
      if (r) cls += r.status === 'ok' ? ' ok' : ' err';
    }
    if (state.stars[item.uid]) cls += ' starred';
    const label = (view.section === 'all' || view.mode === 'exam' || view.mode === 'wrong_drill') ? (i + 1) : item.id;
    return `<button class="${cls}" data-i="${i}" title="${TYPE_LABEL[item.type]} 第${item.id}题">${label}</button>`;
  }).join('');
  el.querySelectorAll('.num-btn').forEach(btn => {
    btn.onclick = () => {
      clearAutoNextTimer();
      view.idx = Number(btn.dataset.i);
      view.multiDraft = [];
      if (view.wrongSession) view.wrongSession.doneRound = false;
      renderQuestion();
      renderGrids();
      updateStatsUI();
      document.getElementById('sheetOverlay').classList.remove('open');
      scrollToQuestion();
    };
  });
}

function renderGrids() {
  renderGrid('sideGrid');
  renderGrid('modalGrid');
}

function getActiveRecord(item) {
  if (view.mode === 'exam' && view.exam) {
    if (!view.exam.submitted) return null;
    return {
      answer: view.exam.answers[item.uid],
      status: view.exam.results[item.uid] || 'err'
    };
  }
  if (view.mode === 'wrong_drill' && view.wrongSession) {
    return view.wrongSession.answers[item.uid] || null;
  }
  return state.records[item.uid] || null;
}

/* Wrong-Question Drill Mode */
function startWrongDrill(fromTopButton, shuffleQueue) {
  clearAutoNextTimer();
  if (view.mode === 'exam') {
    showToast('请先交卷或退出模拟考场');
    return;
  }
  const allWrong = getWrongUids('all');
  if (!allWrong.length) {
    view.mode = 'wrong_drill';
    view.wrongSession = { queue: [], answers: {}, doneRound: false };
    document.getElementById('wrongBanner').style.display = 'flex';
    buildList();
    renderAll();
    showToast('错题本当前为空，真棒！');
    return;
  }
  let uids = fromTopButton ? allWrong : getWrongUids(view.section);
  if (fromTopButton) {
    view.section = 'all';
  } else if (!uids.length && view.section !== 'all') {
    view.section = 'all';
    uids = allWrong;
    showToast('当前题型无错题，已自动切换至全部错题');
  }
  let queue = uids.map(u => QUESTION_MAP[u]).filter(Boolean);
  if (shuffleQueue) queue = shuffleArray(queue);

  view.mode = 'wrong_drill';
  view.wrongSession = {
    queue,
    answers: {},
    doneRound: false
  };
  view.idx = 0;
  view.multiDraft = [];
  document.getElementById('wrongBanner').style.display = 'flex';
  buildList();
  renderAll();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function exitWrongDrill() {
  clearAutoNextTimer();
  view.wrongSession = null;
  view.mode = 'practice';
  document.getElementById('wrongBanner').style.display = 'none';
  buildList();
  renderAll();
}

function removeFromWrongBook(uid) {
  if (state.wrongBook[uid]) {
    delete state.wrongBook[uid];
    saveState();
    showToast('已移出错题本 ✓');
    renderQuestion();
    renderTabs();
    updateStatsUI();
  }
}

function scheduleAutoNext(expectedUid) {
  clearAutoNextTimer();
  if (!state.autoNext) return;
  if (view.mode !== 'practice' && view.mode !== 'wrong_drill') return;

  view.autoNextTimer = setTimeout(() => {
    view.autoNextTimer = null;
    const cur = view.list[view.idx];
    if (!cur || cur.uid !== expectedUid) return;

    if (view.mode === 'wrong_drill' && view.wrongSession) {
      const ws = view.wrongSession;
      // Find next unanswered question after current index, wrapping around
      let nextIdx = -1;
      for (let i = view.idx + 1; i < ws.queue.length; i++) {
        if (!ws.answers[ws.queue[i].uid]) { nextIdx = i; break; }
      }
      if (nextIdx === -1) {
        for (let i = 0; i < view.idx; i++) {
          if (!ws.answers[ws.queue[i].uid]) { nextIdx = i; break; }
        }
      }
      if (nextIdx !== -1) {
        view.idx = nextIdx;
        view.multiDraft = [];
        renderQuestion(); renderGrids(); updateStatsUI();
        scrollToQuestion();
      } else {
        // Completed the entire wrong-drill round!
        ws.doneRound = true;
        renderQuestion(); renderGrids(); updateStatsUI();
      }
    } else if (view.mode === 'practice') {
      if (view.idx < view.list.length - 1) {
        view.idx++;
        view.multiDraft = [];
        renderQuestion(); renderGrids(); updateStatsUI();
        scrollToQuestion();
      } else {
        showToast('🎉 本组最后一题已完成！');
        renderQuestion();
      }
    }
  }, 580);
}

function renderWrongRoundSummary() {
  const card = document.getElementById('questionCard');
  const ws = view.wrongSession;
  const total = ws.queue.length;
  const okCnt = Object.values(ws.answers).filter(a => a.status === 'ok').length;
  const stillWrongItems = ws.queue.filter(q => ws.answers[q.uid] && ws.answers[q.uid].status === 'err');
  const remainTotal = Object.keys(state.wrongBook).length;

  card.innerHTML = `
    <div class="empty-state">
      <div style="font-size:42px;margin-bottom:8px;">${stillWrongItems.length === 0 ? '🎉' : '💪'}</div>
      <h3>${stillWrongItems.length === 0 ? '本轮错题全部消灭！' : '本轮错题专项练习完成'}</h3>
      <p style="margin:8px 0 18px;">
        本轮共练 <strong>${total}</strong> 题，答对 <strong style="color:var(--ok)">${okCnt}</strong> 题，
        仍错 <strong style="color:var(--err)">${stillWrongItems.length}</strong> 题；
        当前错题本总剩余 <strong>${remainTotal}</strong> 题。
      </p>
      <div class="btn-row" style="justify-content:center;">
        ${stillWrongItems.length > 0 ? `<button class="btn btn-err" id="btnRetryStillWrong">🔁 继续只刷仍错的 ${stillWrongItems.length} 题</button>` : ''}
        ${remainTotal > 0 ? `<button class="btn btn-primary" id="btnDrillAllRemain">📕 刷剩余全部错题（${remainTotal} 题）</button>` : ''}
        <button class="btn btn-ghost" onclick="exitWrongDrill()">返回日常刷题</button>
      </div>
    </div>
  `;
  const btnRetry = document.getElementById('btnRetryStillWrong');
  if (btnRetry) btnRetry.onclick = () => {
    view.wrongSession = { queue: stillWrongItems.slice(), answers: {}, doneRound: false };
    view.idx = 0;
    buildList();
    renderAll();
  };
  const btnAll = document.getElementById('btnDrillAllRemain');
  if (btnAll) btnAll.onclick = () => startWrongDrill(true, false);
}

function renderQuestion() {
  const card = document.getElementById('questionCard');
  const mobStar = document.getElementById('mobStar');

  if (view.mode === 'wrong_drill' && view.wrongSession && view.wrongSession.doneRound) {
    renderWrongRoundSummary();
    return;
  }

  if (!view.list.length) {
    if (view.mode === 'wrong_drill') {
      card.innerHTML = `
        <div class="empty-state">
          <div style="font-size:44px;margin-bottom:8px;">🎉</div>
          <h3>太棒了！错题本目前是空的</h3>
          <p>日常刷题或模拟考中做错的题目会自动收录到这里，方便集中攻克。</p>
          <button class="btn btn-primary" onclick="exitWrongDrill()">返回日常刷题</button>
        </div>`;
    } else {
      card.innerHTML = `
        <div class="empty-state">
          <h3>没有符合条件的题目</h3>
          <p>试试切换筛选条件或清空搜索关键词</p>
          <button class="btn btn-primary" onclick="resetFilters()">显示全部题目</button>
        </div>`;
    }
    mobStar.textContent = '☆ 收藏';
    return;
  }

  const item = view.list[view.idx];
  const isStar = !!state.stars[item.uid];
  mobStar.textContent = isStar ? '★ 已收藏' : '☆ 收藏';
  const rec = getActiveRecord(item);
  const isRecite = view.mode === 'recite';
  const isExamOpen = view.mode === 'exam' && view.exam && !view.exam.submitted;
  const examDraft = isExamOpen ? view.exam.answers[item.uid] : undefined;
  const wbEntry = state.wrongBook[item.uid];

  let statusBadge = '';
  if (rec) {
    statusBadge = rec.status === 'ok'
      ? `<span class="badge badge-status-ok">✓ 已掌握</span>`
      : `<span class="badge badge-status-err">✕ 需复习</span>`;
  }
  const wrongCntBadge = wbEntry
    ? `<span class="badge badge-status-err" title="累计做错次数">错 ${wbEntry.count} 次</span>`
    : '';
  const multiBadge = isMultiItem(item)
    ? `<span class="badge badge-multi">多选题</span>`
    : '';

  let html = `
    <div class="q-meta">
      <div class="q-badges">
        <span class="badge badge-type">${escapeHtml(item.source || TYPE_LABEL[item.type])}</span>
        <span class="badge ${item.priority === 'core' ? 'badge-core' : 'badge-extra'}">${item.priority === 'core' ? '⭐ 核心必考' : '📚 拓展'}</span>
        ${multiBadge}
        <span class="badge badge-num">第 ${item.id} 题</span>
        ${wrongCntBadge}
        ${statusBadge}
      </div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;">
        <button class="icon-btn ${isStar ? 'active' : ''}" id="cardStar">${isStar ? '★ 已收藏' : '☆ 收藏'}</button>
        ${wbEntry && view.mode !== 'exam' ? `<button class="icon-btn" id="cardRemoveWrong" title="手动移出错题本">✓ 移出错题</button>` : ''}
        ${rec && !isExamOpen && view.mode !== 'exam' ? `<button class="icon-btn" id="cardRedo">↺ 重做</button>` : ''}
      </div>
    </div>
    <p class="q-text">${escapeHtml(item.q)}</p>
  `;

  if (item.mediaHtml) {
    html += `<div class="svg-box">${item.mediaHtml}</div>`;
  } else if (item.image) {
    html += `<div class="svg-box"><img class="q-img" src="${escapeHtml(item.image)}" alt="题目配图"></div>`;
  }

  // Render interactive body by kind
  if (isSingleItem(item)) {
    html += `<div class="options-list">`;
    item.options.forEach((opt, i) => {
      const L = LETTERS[i];
      let cls = 'opt-btn';
      let disabled = false;
      if (isRecite) {
        disabled = true;
        if (L === item.answer) cls += ' correct';
      } else if (isExamOpen) {
        if (examDraft === L) cls += ' selected';
      } else if (rec) {
        disabled = true;
        if (L === item.answer) cls += ' correct';
        else if (rec.answer === L) cls += ' wrong';
      }
      html += `<button class="${cls}" data-opt="${L}" ${disabled ? 'disabled' : ''}>
        <span class="opt-key">${L}</span><span>${escapeHtml(opt)}</span>
      </button>`;
    });
    html += `</div>`;
  } else if (isMultiItem(item)) {
    const selectedSet = new Set(
      isExamOpen ? (examDraft || []) : (rec ? (rec.answer || []) : view.multiDraft)
    );
    const ansSet = new Set(item.answer);
    html += `<div class="options-list">`;
    item.options.forEach((opt, i) => {
      const L = LETTERS[i];
      let cls = 'opt-btn';
      let disabled = false;
      if (isRecite) {
        disabled = true;
        if (ansSet.has(L)) cls += ' correct';
      } else if (isExamOpen) {
        if (selectedSet.has(L)) cls += ' selected';
      } else if (rec) {
        disabled = true;
        if (ansSet.has(L) && selectedSet.has(L)) cls += ' correct';
        else if (!ansSet.has(L) && selectedSet.has(L)) cls += ' wrong';
        else if (ansSet.has(L) && !selectedSet.has(L)) cls += ' missed';
      } else {
        if (selectedSet.has(L)) cls += ' selected';
      }
      html += `<button class="${cls}" data-opt="${L}" ${disabled ? 'disabled' : ''}>
        <span class="opt-key">${L}</span><span>${escapeHtml(opt)}</span>
      </button>`;
    });
    html += `</div>`;
    if (!isRecite && !rec && !isExamOpen) {
      html += `<div class="btn-row"><button class="btn btn-primary" id="btnMultiSubmit">确认提交多选（已选 ${selectedSet.size} 项）</button></div>`;
    }
  } else if (item.type === 'fill') {
    const fillVal = isExamOpen ? (examDraft || '') : (rec ? (rec.answer || '') : (state.notes[item.uid] || ''));
    const fillDisabled = isRecite || !!rec;
    html += `<div class="fill-row">
      <input type="text" class="fill-input" id="fillInput" placeholder="在此输入答案" value="${escapeHtml(fillVal)}" ${fillDisabled ? 'disabled' : ''} autocomplete="off">
      ${!fillDisabled && !isExamOpen ? '<button class="btn btn-primary" id="btnFillSubmit">提交答案</button>' : ''}
    </div>`;
  } else {
    // short / calc（主观题，自评）
    const draftNote = state.notes[item.uid] || '';
    if (!isRecite) {
      html += `<textarea class="subj-area" id="subjInput" placeholder="可在此草稿作答或默写要点（自动保存笔记）...">${escapeHtml(draftNote)}</textarea>`;
      const opened = !!view.subjOpen[item.uid] || !!rec;
      if (!isExamOpen) {
        html += `<div class="btn-row">
          <button class="btn btn-primary" id="btnToggleSubj">${opened ? '收起参考答案' : '查看参考答案与采分点'}</button>
          <button class="btn btn-ok" id="btnMarkOk">✓ 已掌握</button>
          <button class="btn btn-err" id="btnMarkErr">✕ 加入错题本</button>
        </div>`;
      }
    }
  }

  // Answer & Explanation block
  const showExplain =
    isRecite ||
    (rec && !isExamOpen) ||
    ((item.type === 'short' || item.type === 'calc') && view.subjOpen[item.uid]);

  if (showExplain) {
    let boxCls = 'explain-box';
    let headLabel = '参考答案与解析';
    if (rec && !isRecite) {
      boxCls += rec.status === 'ok' ? ' ok' : ' err';
      headLabel = rec.status === 'ok'
        ? (view.mode === 'wrong_drill' && state.autoRemoveWrong ? '✓ 回答正确 · 已移出错题本' : '✓ 回答正确 / 已掌握')
        : '✕ 回答有误 · 已收录至错题本';
    }
    let ansLine = '';
    if (item.type === 'tf') ansLine = `标准答案：${item.answer === 'A' ? '正确' : '错误'}`;
    else if (isSingleItem(item)) ansLine = `标准答案：${item.answer}`;
    else if (isMultiItem(item)) ansLine = `标准答案：${item.answer.join('、')}`;
    else if (item.type === 'fill') ansLine = `标准答案：${(item.answer || []).join(' / ')}`;

    html += `<div class="${boxCls}">
      <div class="explain-head">
        <span>${headLabel}</span>
        ${ansLine ? `<span style="color:var(--accent)">${escapeHtml(ansLine)}</span>` : ''}
      </div>`;

    if (item.keyPoints && item.keyPoints.length) {
      html += `<div style="font-size:12px;font-weight:700;color:var(--text-2);margin-top:4px;">核心采分点：</div>
        <ul class="kp-list">${item.keyPoints.map(k => `<li class="kp-item">${escapeHtml(k)}</li>`).join('')}</ul>`;
    }

    if (item.type === 'short' || item.type === 'calc') {
      if (item.answer) html += `<div class="explain-body">${escapeHtml(item.answer)}</div>`;
      if (item.explain) html += `<div class="explain-body">${escapeHtml(item.explain)}</div>`;
    } else if (item.explain) {
      html += `<div class="explain-body">${escapeHtml(item.explain)}</div>`;
    }

    if (view.autoNextTimer && rec && rec.status === 'ok') {
      html += `<div class="auto-next-hint">
        <span>⚡ 即将自动跳转下一题...</span>
        <button class="btn btn-ghost btn-sm" id="btnCancelAutoNext" style="padding:2px 8px;font-size:11px;">留在本题看解析</button>
      </div>`;
    }

    html += `</div>`;
  }

  card.innerHTML = html;
  bindCardEvents(item);
}

function recordAnswer(item, answer, isOk) {
  const now = Date.now();
  state.records[item.uid] = { answer, status: isOk ? 'ok' : 'err', ts: now };

  if (view.mode === 'wrong_drill' && view.wrongSession) {
    view.wrongSession.answers[item.uid] = { answer, status: isOk ? 'ok' : 'err' };
    if (isOk) {
      if (state.autoRemoveWrong && state.wrongBook[item.uid]) {
        delete state.wrongBook[item.uid];
      }
    } else {
      const prevCnt = (state.wrongBook[item.uid] && state.wrongBook[item.uid].count) || 0;
      state.wrongBook[item.uid] = { count: prevCnt + 1, lastTs: now };
    }
  } else {
    if (!isOk) {
      const prevCnt = (state.wrongBook[item.uid] && state.wrongBook[item.uid].count) || 0;
      state.wrongBook[item.uid] = { count: prevCnt + 1, lastTs: now };
    }
  }

  saveState();

  // Schedule auto-next BEFORE rendering so the "留在本题" button displays while timer is active
  if (isOk && state.autoNext && (view.mode === 'practice' || view.mode === 'wrong_drill')) {
    scheduleAutoNext(item.uid);
  } else {
    clearAutoNextTimer();
  }

  renderTabs();
  renderQuestion();
  renderGrids();
  updateStatsUI();
}

function bindCardEvents(item) {
  const isExamOpen = view.mode === 'exam' && view.exam && !view.exam.submitted;

  const starBtn = document.getElementById('cardStar');
  if (starBtn) starBtn.onclick = () => toggleStar(item.uid);

  const removeWrongBtn = document.getElementById('cardRemoveWrong');
  if (removeWrongBtn) removeWrongBtn.onclick = () => removeFromWrongBook(item.uid);

  const cancelAutoBtn = document.getElementById('btnCancelAutoNext');
  if (cancelAutoBtn) cancelAutoBtn.onclick = () => {
    clearAutoNextTimer();
    renderQuestion();
    showToast('已暂停自动跳转，可慢慢看解析');
  };

  const redoBtn = document.getElementById('cardRedo');
  if (redoBtn) redoBtn.onclick = () => {
    clearAutoNextTimer();
    if (view.mode === 'wrong_drill' && view.wrongSession) {
      delete view.wrongSession.answers[item.uid];
    } else {
      delete state.records[item.uid];
      saveState();
    }
    view.multiDraft = [];
    renderQuestion(); renderGrids(); updateStatsUI();
  };

  if (isSingleItem(item)) {
    document.querySelectorAll('#questionCard .opt-btn').forEach(btn => {
      btn.onclick = () => {
        const val = btn.dataset.opt;
        if (isExamOpen) {
          view.exam.answers[item.uid] = val;
          renderQuestion(); renderGrids();
        } else {
          recordAnswer(item, val, val === item.answer);
        }
      };
    });
  } else if (isMultiItem(item)) {
    document.querySelectorAll('#questionCard .opt-btn').forEach(btn => {
      btn.onclick = () => {
        const val = btn.dataset.opt;
        if (isExamOpen) {
          const cur = new Set(view.exam.answers[item.uid] || []);
          cur.has(val) ? cur.delete(val) : cur.add(val);
          view.exam.answers[item.uid] = Array.from(cur).sort();
          renderQuestion(); renderGrids();
        } else {
          const cur = new Set(view.multiDraft);
          cur.has(val) ? cur.delete(val) : cur.add(val);
          view.multiDraft = Array.from(cur).sort();
          renderQuestion();
        }
      };
    });
    const sub = document.getElementById('btnMultiSubmit');
    if (sub) sub.onclick = () => {
      if (!view.multiDraft.length) { showToast('请至少选择一个选项'); return; }
      const ok = view.multiDraft.length === item.answer.length && view.multiDraft.every((v, i) => v === item.answer[i]);
      recordAnswer(item, view.multiDraft.slice(), ok);
    };
  } else if (item.type === 'fill') {
    const inp = document.getElementById('fillInput');
    if (inp && isExamOpen) {
      inp.oninput = () => { view.exam.answers[item.uid] = inp.value; renderGrids(); };
    } else if (inp && !getActiveRecord(item) && view.mode !== 'recite') {
      inp.oninput = () => { state.notes[item.uid] = inp.value; saveState(); };
      const submitFill = () => {
        const val = inp.value.trim();
        if (!val) { showToast('请先输入答案'); return; }
        recordAnswer(item, val, checkFillAnswer(item, val));
      };
      const sub = document.getElementById('btnFillSubmit');
      if (sub) sub.onclick = submitFill;
      inp.onkeydown = ev => { if (ev.key === 'Enter') { ev.preventDefault(); submitFill(); } };
    }
  } else {
    const ta = document.getElementById('subjInput');
    if (ta) ta.oninput = () => {
      state.notes[item.uid] = ta.value;
      saveState();
    };
    const tog = document.getElementById('btnToggleSubj');
    if (tog) tog.onclick = () => {
      view.subjOpen[item.uid] = !view.subjOpen[item.uid];
      renderQuestion();
    };
    const okBtn = document.getElementById('btnMarkOk');
    if (okBtn) okBtn.onclick = () => {
      view.subjOpen[item.uid] = true;
      recordAnswer(item, 'self_ok', true);
      showToast('已标记为掌握 ✓');
    };
    const errBtn = document.getElementById('btnMarkErr');
    if (errBtn) errBtn.onclick = () => {
      view.subjOpen[item.uid] = true;
      recordAnswer(item, 'self_err', false);
      showToast('已加入错题本，便于后续集中复习');
    };
  }
}

function toggleStar(uid) {
  if (!uid) return;
  if (state.stars[uid]) { delete state.stars[uid]; showToast('已取消收藏'); }
  else { state.stars[uid] = true; showToast('已加入收藏夹 ★'); }
  saveState();
  renderQuestion(); renderGrids(); updateStatsUI();
}

function goDelta(d) {
  clearAutoNextTimer();
  if (!view.list.length) return;
  if (view.wrongSession && view.wrongSession.doneRound) {
    view.wrongSession.doneRound = false;
    renderQuestion(); return;
  }
  const next = view.idx + d;
  if (next < 0) { showToast('已经是第一题啦'); return; }
  if (next >= view.list.length) {
    if (view.mode === 'wrong_drill' && view.wrongSession) {
      view.wrongSession.doneRound = true;
      renderQuestion();
      return;
    }
    showToast('已经是最后一题啦');
    return;
  }
  view.idx = next;
  view.multiDraft = [];
  renderQuestion(); renderGrids(); updateStatsUI();
  scrollToQuestion();
}

function resetFilters() {
  clearAutoNextTimer();
  view.section = 'all';
  view.filter = 'all';
  view.search = '';
  document.getElementById('searchInput').value = '';
  document.querySelectorAll('#filterChips .chip[data-filter]').forEach(c => c.classList.toggle('active', c.dataset.filter === 'all'));
  buildList(); renderAll();
}

/* Mock Exam */
function openExamSetup() {
  const objective = QUESTIONS.filter(isObjectiveItem);
  const coreObj = objective.filter(x => x.priority === 'core');
  const wrongObjCnt = getWrongUids('all').filter(u => isObjectiveItem(QUESTION_MAP[u])).length;
  const n = Math.min(40, objective.length);
  const mins = Math.max(10, Math.round(n * 0.8));
  const body = `
    <p style="margin-top:0;color:var(--text-2);font-size:14px;">从当前题库「${escapeHtml(currentBank.name)}」的客观题（共 ${objective.length} 道：单选/多选/判断/填空）中随机抽题组成模拟试卷，限时作答并自动评分（错题自动加入错题本）：</p>
    <div style="display:flex;flex-direction:column;gap:10px;margin:14px 0;">
      <button class="btn btn-primary" onclick="startExam('full')">📄 全真模拟卷（随机抽 ${n} 题 · ${mins} 分钟）</button>
      ${coreObj.length ? `<button class="btn btn-ghost" onclick="startExam('core')">🔥 核心必考卷（从核心题随机抽 ${Math.min(40, coreObj.length)} 题 · ${Math.max(10, Math.round(Math.min(40, coreObj.length) * 0.75))} 分钟）</button>` : ''}
      <button class="btn btn-ghost" onclick="startExam('wrong')">⚡ 错题突击卷（抽取当前错题本客观题，现存 ${wrongObjCnt} 题）</button>
    </div>
  `;
  openInfoModal('📝 选择模拟考试试卷', body);
}

function pickRandom(arr, n) {
  return shuffleArray(arr).slice(0, Math.min(n, arr.length));
}

function startExam(kind) {
  clearAutoNextTimer();
  let qs = [];
  let mins = 30;
  const objective = QUESTIONS.filter(isObjectiveItem);
  if (kind === 'core') {
    qs = pickRandom(objective.filter(x => x.priority === 'core'), 40);
    mins = Math.max(10, Math.round(qs.length * 0.75));
  } else if (kind === 'wrong') {
    qs = getWrongUids('all').map(u => QUESTION_MAP[u]).filter(x => x && isObjectiveItem(x));
    if (!qs.length) { showToast('当前错题本没有客观错题，先去刷题吧！'); return; }
    qs = pickRandom(qs, 40);
    mins = Math.max(10, Math.ceil(qs.length * 0.8));
  } else {
    qs = pickRandom(objective, 40);
    mins = Math.max(10, Math.round(qs.length * 0.8));
  }
  if (!qs.length) { showToast('当前题库没有客观题，无法组卷'); return; }
  closeInfoModal();
  if (view.exam && view.exam.timerId) clearInterval(view.exam.timerId);
  view.wrongSession = null;
  document.getElementById('wrongBanner').style.display = 'none';
  view.mode = 'exam';
  view.exam = {
    questions: qs,
    answers: {},
    results: {},
    submitted: false,
    leftSec: mins * 60,
    timerId: null
  };
  view.idx = 0;
  document.getElementById('examBanner').style.display = 'flex';
  document.getElementById('examMeta').textContent = `共 ${qs.length} 题`;
  document.getElementById('btnSubmitExam').style.display = 'inline-flex';
  updateExamTimerUI();
  view.exam.timerId = setInterval(() => {
    if (!view.exam || view.exam.submitted) return;
    view.exam.leftSec--;
    updateExamTimerUI();
    if (view.exam.leftSec <= 0) submitExam();
  }, 1000);
  buildList();
  renderAll();
}

function updateExamTimerUI() {
  if (!view.exam) return;
  const s = Math.max(0, view.exam.leftSec);
  const mm = String(Math.floor(s / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  document.getElementById('examTimer').textContent = `${mm}:${ss}`;
}

function submitExam() {
  if (!view.exam || view.exam.submitted) return;
  clearInterval(view.exam.timerId);
  view.exam.submitted = true;
  let okCount = 0;
  const total = view.exam.questions.length;
  const now = Date.now();
  for (const item of view.exam.questions) {
    const ans = view.exam.answers[item.uid];
    let ok = false;
    if (isSingleItem(item)) ok = ans === item.answer;
    else if (isMultiItem(item)) ok = Array.isArray(ans) && ans.length === item.answer.length && ans.every((v, i) => v === item.answer[i]);
    else if (item.type === 'fill') ok = checkFillAnswer(item, ans);
    view.exam.results[item.uid] = ok ? 'ok' : 'err';
    if (ok) okCount++;
    else {
      const prevCnt = (state.wrongBook[item.uid] && state.wrongBook[item.uid].count) || 0;
      state.wrongBook[item.uid] = { count: prevCnt + 1, lastTs: now };
    }
    state.records[item.uid] = { answer: ans, status: ok ? 'ok' : 'err', ts: now };
  }
  saveState();
  document.getElementById('btnSubmitExam').style.display = 'none';
  const score = Math.round((okCount / total) * 100);
  renderAll();
  const wrongNum = total - okCount;
  openInfoModal('🏆 模拟考试成绩报告', `
    <div style="text-align:center;padding:12px 0;">
      <div style="font-size:44px;font-weight:900;color:${score >= 60 ? 'var(--ok)' : 'var(--err)'};">${score} 分</div>
      <p style="color:var(--text-2);margin:6px 0 14px;">共 ${total} 题，答对 ${okCount} 题，错题 ${wrongNum} 题（已自动加入错题本）</p>
      <div class="btn-row" style="justify-content:center;">
        <button class="btn btn-primary" onclick="closeInfoModal()">查看逐题解析</button>
        ${wrongNum > 0 ? `<button class="btn btn-err" onclick="exitExam();closeInfoModal();startWrongDrill(true,false)">📕 立即专项刷错题</button>` : ''}
        <button class="btn btn-ghost" onclick="exitExam();closeInfoModal()">返回日常刷题</button>
      </div>
    </div>
  `);
}

function exitExam() {
  if (view.exam && view.exam.timerId) clearInterval(view.exam.timerId);
  view.exam = null;
  view.mode = 'practice';
  document.getElementById('examBanner').style.display = 'none';
  buildList();
  renderAll();
}

/* Stats & Backup Modal */
function openStatsModal() {
  const rows = SECTIONS.filter(s => s.key !== 'all').map(s => {
    const qs = QUESTIONS.filter(q => q.section === s.key);
    let done = 0, ok = 0, wb = 0;
    qs.forEach(q => {
      const r = state.records[q.uid];
      if (r) { done++; if (r.status === 'ok') ok++; }
      if (state.wrongBook[q.uid]) wb++;
    });
    const pct = qs.length ? Math.round((done / qs.length) * 100) : 0;
    return `<div style="display:flex;align-items:center;justify-content:space-between;padding:8px 0;border-bottom:1px solid var(--border);font-size:13px;">
      <strong>${s.name}（${qs.length}题）</strong>
      <span>已做 ${done} · <span style="color:var(--ok)">对 ${ok}</span> · <span style="color:var(--err)">错题本 ${wb}</span> (${pct}%)</span>
    </div>`;
  }).join('');

  const totalWrong = Object.keys(state.wrongBook).length;
  const body = `
    <div>${rows}</div>
    <div style="margin-top:14px;padding-top:10px;">
      <div style="font-size:13px;font-weight:700;margin-bottom:8px;">错题本与进度管理（支持手机与电脑间同步）</div>
      <div class="btn-row">
        ${totalWrong > 0 ? `<button class="btn btn-err" onclick="closeInfoModal();startWrongDrill(true,false)">📕 立即刷错题（${totalWrong}）</button>` : ''}
        ${totalWrong > 0 ? `<button class="btn btn-ghost" onclick="clearWrongBookOnly()">清空错题本</button>` : ''}
        <button class="btn btn-primary" onclick="exportProgress()">导出刷题记录</button>
        <button class="btn btn-ghost" onclick="document.getElementById('importFile').click()">导入刷题记录</button>
        <button class="btn btn-ghost" style="color:var(--err);border-color:var(--err-border);" onclick="clearProgress()">清空全部记录</button>
      </div>
      <input type="file" id="importFile" accept=".json" style="display:none" onchange="importProgress(event)">
    </div>
  `;
  openInfoModal('📊 各题型刷题统计', body);
}

function clearWrongBookOnly() {
  if (!confirm('确定要清空错题本吗？（保留已做题记录与收藏）')) return;
  state.wrongBook = {};
  saveState();
  if (view.mode === 'wrong_drill') startWrongDrill(true, false);
  else { buildList(); renderAll(); }
  closeInfoModal();
  showToast('已清空错题本');
}

function exportProgress() {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `exam-quiz-progress-${currentBank.id}-${new Date().toISOString().slice(0,10)}.json`;
  a.click();
  showToast('刷题记录已导出');
}

function importProgress(ev) {
  const file = ev.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const parsed = JSON.parse(reader.result);
      state = Object.assign(defaultState(), parsed);
      syncWrongBookFromRecords(state);
      saveState(); applyTheme(); buildList(); renderAll(); closeInfoModal();
      showToast('刷题记录导入成功！');
    } catch (e) { showToast('导入失败：文件格式不正确'); }
  };
  reader.readAsText(file);
}

function clearProgress() {
  if (!confirm('确定要清空所有做题记录、错题本和收藏吗？此操作不可恢复。')) return;
  const { theme, autoNext, autoRemoveWrong } = state;
  state = defaultState();
  state.theme = theme;
  state.autoNext = autoNext;
  state.autoRemoveWrong = autoRemoveWrong;
  saveState();
  if (view.mode === 'wrong_drill') exitWrongDrill();
  else { buildList(); renderAll(); }
  closeInfoModal();
  showToast('已清空所有记录');
}

function openInfoModal(title, html) {
  document.getElementById('infoModalTitle').textContent = title;
  document.getElementById('infoModalBody').innerHTML = html;
  document.getElementById('infoOverlay').classList.add('open');
}
function closeInfoModal() {
  document.getElementById('infoOverlay').classList.remove('open');
}

function updateFilterToggleLabel() {
  const btn = document.getElementById('btnToggleFilters');
  if (!btn) return;
  const open = document.getElementById('collapsibleFilters').classList.contains('open');
  const tags = [];
  if (view.filter === 'core') tags.push('核心必考');
  else if (view.filter === 'unanswered') tags.push('未做');
  else if (view.filter === 'wrong') tags.push('错题本');
  else if (view.filter === 'star') tags.push('收藏');
  if (view.shuffled) tags.push('乱序');
  if (view.search.trim()) tags.push('搜索中');
  if (open) {
    btn.textContent = '🔍 收起筛选 ▴';
  } else {
    btn.textContent = tags.length ? `🔍 筛选(${tags.join('·')}) ▾` : '🔍 筛选 / 搜索 ▾';
  }
  btn.classList.toggle('active', open || tags.length > 0);
}

function renderAll() {
  renderTabs();
  renderQuestion();
  renderGrids();
  updateStatsUI();
  updateFilterToggleLabel();
}

/* Global bindings */
document.getElementById('btnTheme').onclick = () => {
  state.theme = state.theme === 'dark' ? 'light' : 'dark';
  saveState(); applyTheme();
};
document.getElementById('btnAutoNext').onclick = () => {
  state.autoNext = !state.autoNext;
  if (!state.autoNext) clearAutoNextTimer();
  saveState();
  updateTogglePillsUI();
  showToast(state.autoNext ? '⚡ 已开启：答对自动跳转下一题' : '已关闭：答对后停留在本题');
};
document.getElementById('btnAutoRemoveWrong').onclick = () => {
  state.autoRemoveWrong = !state.autoRemoveWrong;
  saveState();
  updateTogglePillsUI();
  showToast(state.autoRemoveWrong ? '✓ 刷错题答对时将自动移出错题本' : '刷错题答对后将保留在错题本中');
};
document.getElementById('btnTopWrongDrill').onclick = () => {
  if (view.mode === 'wrong_drill') exitWrongDrill();
  else startWrongDrill(true, false);
};
document.getElementById('sideWrongBox').onclick = () => {
  if (view.mode === 'exam') return;
  startWrongDrill(true, false);
};
document.getElementById('btnWrongShuffle').onclick = () => {
  startWrongDrill(false, true);
  showToast('已打乱错题顺序，开始新一轮重刷！');
};
document.getElementById('btnExitWrong').onclick = exitWrongDrill;

document.getElementById('btnToggleFilters').onclick = function() {
  document.getElementById('collapsibleFilters').classList.toggle('open');
  updateFilterToggleLabel();
};
document.getElementById('btnJumpTop').onclick = () => {
  window.scrollTo({ top: 0, behavior: 'smooth' });
};
document.getElementById('btnExam').onclick = openExamSetup;
document.getElementById('btnStats').onclick = openStatsModal;
document.getElementById('btnSubmitExam').onclick = submitExam;
document.getElementById('btnExitExam').onclick = exitExam;
document.getElementById('closeInfo').onclick = closeInfoModal;
document.getElementById('infoOverlay').onclick = e => { if (e.target.id === 'infoOverlay') closeInfoModal(); };

document.getElementById('mobSheet').onclick = () => document.getElementById('sheetOverlay').classList.add('open');
document.getElementById('closeSheet').onclick = () => document.getElementById('sheetOverlay').classList.remove('open');
document.getElementById('sheetOverlay').onclick = e => { if (e.target.id === 'sheetOverlay') e.target.classList.remove('open'); };

document.getElementById('deskPrev').onclick = () => goDelta(-1);
document.getElementById('deskNext').onclick = () => goDelta(1);
document.getElementById('mobPrev').onclick = () => goDelta(-1);
document.getElementById('mobNext').onclick = () => goDelta(1);
document.getElementById('mobStar').onclick = () => {
  if (view.list[view.idx]) toggleStar(view.list[view.idx].uid);
};

document.querySelectorAll('#modeGroup .mode-btn').forEach(btn => {
  btn.onclick = () => {
    if (view.mode === 'exam') { showToast('请先交卷或退出模拟考场'); return; }
    const targetMode = btn.dataset.mode;
    if (targetMode === 'wrong_drill') {
      startWrongDrill(false, false);
      return;
    }
    clearAutoNextTimer();
    view.wrongSession = null;
    document.getElementById('wrongBanner').style.display = 'none';
    view.mode = targetMode;
    buildList();
    renderAll();
  };
});

document.querySelectorAll('#filterChips .chip[data-filter]').forEach(btn => {
  btn.onclick = () => {
    if (view.mode === 'exam') { showToast('请先交卷或退出模拟考场'); return; }
    if (view.mode === 'wrong_drill') {
      view.wrongSession = null;
      document.getElementById('wrongBanner').style.display = 'none';
      view.mode = 'practice';
    }
    view.filter = btn.dataset.filter;
    document.querySelectorAll('#filterChips .chip[data-filter]').forEach(c => c.classList.toggle('active', c === btn));
    buildList(); renderAll();
  };
});

document.getElementById('btnShuffle').onclick = function() {
  if (view.mode === 'exam') return;
  if (view.mode === 'wrong_drill') {
    startWrongDrill(false, true);
    showToast('已打乱错题顺序');
    return;
  }
  view.shuffled = !view.shuffled;
  this.classList.toggle('active', view.shuffled);
  buildList(); renderAll();
  showToast(view.shuffled ? '已开启乱序刷题' : '已恢复顺序刷题');
};

document.getElementById('searchInput').oninput = e => {
  if (view.mode === 'exam') return;
  if (view.mode === 'wrong_drill') {
    view.wrongSession = null;
    document.getElementById('wrongBanner').style.display = 'none';
    view.mode = 'practice';
  }
  view.search = e.target.value;
  buildList(); renderAll();
};

/* Keyboard shortcuts (Desktop) */
document.addEventListener('keydown', e => {
  const tag = (e.target && e.target.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea') return;
  if (e.key === 'ArrowLeft') { e.preventDefault(); goDelta(-1); }
  else if (e.key === 'ArrowRight') { e.preventDefault(); goDelta(1); }
  else if (e.key.toLowerCase() === 'f') {
    if (view.list[view.idx]) toggleStar(view.list[view.idx].uid);
  } else if (/^[a-fA-F1-6]$/.test(e.key)) {
    const item = view.list[view.idx];
    if (!item || view.mode === 'recite') return;
    const map = { '1':'A','2':'B','3':'C','4':'D','5':'E','6':'F' };
    const L = map[e.key] || e.key.toUpperCase();
    const btn = document.querySelector(`#questionCard .opt-btn[data-opt="${L}"]:not(:disabled)`);
    if (btn) btn.click();
  } else if (e.key === 'Enter') {
    const sub = document.getElementById('btnMultiSubmit') || document.getElementById('btnToggleSubj');
    if (sub) sub.click();
    else goDelta(1);
  }
});

/* Touch swipe support (Mobile) */
let touchX = 0, touchY = 0;
document.getElementById('questionCard').addEventListener('touchstart', e => {
  if (e.touches.length === 1) { touchX = e.touches[0].clientX; touchY = e.touches[0].clientY; }
}, { passive: true });
document.getElementById('questionCard').addEventListener('touchend', e => {
  if (e.changedTouches.length !== 1) return;
  const dx = e.changedTouches[0].clientX - touchX;
  const dy = e.changedTouches[0].clientY - touchY;
  if (Math.abs(dx) > 65 && Math.abs(dx) > Math.abs(dy) * 1.5) {
    dx < 0 ? goDelta(1) : goDelta(-1);
  }
}, { passive: true });

/* ---------- 题库切换 / 导入 / 删除 ---------- */
function activateBank(bank) {
  currentBank = bank;
  QUESTIONS = bank.questions;
  QUESTION_MAP = Object.fromEntries(QUESTIONS.map(q => [q.uid, q]));
  SECTIONS = [{ key: 'all', name: '全部题目' }, ...bank.sections];
  try { localStorage.setItem(CURRENT_BANK_KEY, bank.id); } catch (err) {}
  state = loadState();
  // 重置视图
  clearAutoNextTimer();
  if (view.exam && view.exam.timerId) clearInterval(view.exam.timerId);
  view = {
    section: 'all', mode: 'practice', filter: 'all', search: '', shuffled: false,
    list: [], idx: 0, multiDraft: [], subjOpen: {}, exam: null, wrongSession: null, autoNextTimer: null
  };
  document.getElementById('examBanner').style.display = 'none';
  document.getElementById('wrongBanner').style.display = 'none';
  document.getElementById('searchInput').value = '';
  document.querySelectorAll('#filterChips .chip[data-filter]').forEach(c => c.classList.toggle('active', c.dataset.filter === 'all'));
  document.getElementById('btnShuffle').classList.remove('active');
  document.getElementById('brandSub').textContent =
    `${bank.name} · 共 ${QUESTIONS.length} 题`;
  document.title = `期末刷题 · ${bank.name}`;
  applyTheme();
  buildList();
  renderAll();
}

function openBankManager() {
  const banks = getAllBanks();
  const rows = banks.map(b => {
    const isCur = currentBank && b.id === currentBank.id;
    const typeSummary = Object.entries(
      b.questions.reduce((acc, q) => { acc[q.type] = (acc[q.type] || 0) + 1; return acc; }, {})
    ).map(([t, c]) => `${TYPE_LABEL[t] || t} ${c}`).join(' · ');
    return `<div class="bank-row">
      <div style="min-width:0;">
        <strong>${escapeHtml(b.name)}</strong>${isCur ? ' <span class="badge badge-status-ok">当前</span>' : ''}${b.builtin ? ' <span class="badge badge-extra">内置</span>' : ''}
        <div class="bank-meta">共 ${b.questions.length} 题 · ${typeSummary}</div>
        ${b.description ? `<div class="bank-meta">${escapeHtml(b.description)}</div>` : ''}
      </div>
      <div class="bank-actions">
        ${isCur ? '' : `<button class="btn btn-primary btn-sm" data-bank-switch="${escapeHtml(b.id)}">切换</button>`}
        ${b.builtin ? '' : `<button class="btn btn-ghost btn-sm" style="color:var(--err);border-color:var(--err-border);" data-bank-delete="${escapeHtml(b.id)}">删除</button>`}
      </div>
    </div>`;
  }).join('');
  const body = `
    <div>${rows}</div>
    <div class="drop-zone" id="bankDropZone">
      📥 把题库 JSON 文件拖到这里，或点击选择文件导入<br>
      <span style="font-size:12px;">支持单选 / 多选 / 判断 / 填空 / 简答 / 计算，格式见仓库 README「题库格式」，也可参考 banks/example.json</span>
    </div>
    <p style="font-size:12px;color:var(--text-3);margin:0;">导入的题库与各题库的刷题进度都保存在浏览器本地（localStorage），互不干扰；换设备可用「统计」里的导出/导入记录迁移进度。</p>
  `;
  openInfoModal('📚 题库管理', body);
  document.querySelectorAll('[data-bank-switch]').forEach(btn => {
    btn.onclick = () => {
      const bank = getAllBanks().find(b => b.id === btn.dataset.bankSwitch);
      if (bank) { activateBank(bank); closeInfoModal(); showToast(`已切换到题库「${bank.name}」`); }
    };
  });
  document.querySelectorAll('[data-bank-delete]').forEach(btn => {
    btn.onclick = () => {
      const id = btn.dataset.bankDelete;
      const imported = getImportedBanks();
      const target = imported.find(b => b.id === id);
      if (!target) return;
      if (!confirm(`确定删除导入的题库「${target.name}」吗？它的刷题进度也会一并删除。`)) return;
      saveImportedBanks(imported.filter(b => b.id !== id));
      try { localStorage.removeItem(stateKey(id)); } catch (err) {}
      if (currentBank && currentBank.id === id) {
        const fallback = getAllBanks()[0];
        if (fallback) activateBank(fallback);
      }
      openBankManager();
      showToast('题库已删除');
    };
  });
  const zone = document.getElementById('bankDropZone');
  zone.onclick = () => document.getElementById('bankFileInput').click();
  zone.ondragover = ev => { ev.preventDefault(); zone.classList.add('drag-over'); };
  zone.ondragleave = () => zone.classList.remove('drag-over');
  zone.ondrop = ev => {
    ev.preventDefault();
    zone.classList.remove('drag-over');
    const file = ev.dataTransfer.files && ev.dataTransfer.files[0];
    if (file) importBankFile(file);
  };
}

function importBankFile(file) {
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const raw = JSON.parse(reader.result);
      const fallbackName = file.name.replace(/\.json$/i, '');
      const bank = normalizeBank(raw, fallbackName);
      const imported = getImportedBanks();
      const all = getAllBanks();
      // id 冲突时自动改名，避免覆盖已有题库
      if (all.some(b => b.id === bank.id)) {
        bank.id = bank.id + '-' + Date.now().toString(36);
      }
      imported.push(bank);
      try {
        saveImportedBanks(imported);
      } catch (err) {
        showToast('导入失败：浏览器本地存储空间不足');
        return;
      }
      activateBank(bank);
      closeInfoModal();
      showToast(`题库「${bank.name}」导入成功，共 ${bank.questions.length} 题 🎉`);
    } catch (err) {
      showToast('导入失败：' + (err && err.message ? err.message : '文件格式不正确'));
    }
  };
  reader.onerror = () => showToast('导入失败：文件读取出错');
  reader.readAsText(file);
}

document.getElementById('btnBanks').onclick = openBankManager;
document.getElementById('bankFileInput').onchange = ev => {
  const file = ev.target.files && ev.target.files[0];
  if (file) importBankFile(file);
  ev.target.value = '';
};

/* 全局拖拽导入 */
let dragDepth = 0;
document.addEventListener('dragenter', ev => {
  if (ev.dataTransfer && [...ev.dataTransfer.types].includes('Files')) {
    dragDepth++;
    document.getElementById('dropOverlay').classList.add('show');
  }
});
document.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) document.getElementById('dropOverlay').classList.remove('show');
});
document.addEventListener('dragover', ev => ev.preventDefault());
document.addEventListener('drop', ev => {
  ev.preventDefault();
  dragDepth = 0;
  document.getElementById('dropOverlay').classList.remove('show');
  const file = ev.dataTransfer.files && ev.dataTransfer.files[0];
  if (file && /\.json$/i.test(file.name)) importBankFile(file);
  else if (file) showToast('请拖入题库 JSON 文件');
});

/* Init */
(function init() {
  const banks = getAllBanks();
  if (!banks.length) {
    document.getElementById('questionCard').innerHTML =
      '<div class="empty-state"><h3>没有可用题库</h3><p>点击右上角「📚 题库」导入你的题库 JSON。</p></div>';
    return;
  }
  let savedId = null;
  try { savedId = localStorage.getItem(CURRENT_BANK_KEY); } catch (err) {}
  activateBank(banks.find(b => b.id === savedId) || banks[0]);
})();
