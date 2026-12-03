/* Hive navigation + reviewer.
   - First open: "Review or Upload?" (asked once, remembered).
   - Header icon: Upload <-> Review.
   - Review: subjects by course or Everything -> a subject -> lesson -> Notes | Quiz tabs.
   Notes and quizzes live in reviewer/ (lessons.json, notes/<id>.txt, quiz/<id>.json). */
(() => {
'use strict';
const CFG = window.APP_CONFIG || {};
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* own storage, so it never fights with the upload page's saved settings */
const KEY = 'hive.review.v1';
let st = {};
try { st = JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { st = {}; }
st.best = st.best || {}; st.quiz = st.quiz || {};
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(st)); } catch (e) {} };
const uploadCourse = () => { try { return (JSON.parse(localStorage.getItem('hive.prefs.v1')) || {}).course || ''; } catch (e) { return ''; } };

const COURSES = CFG.courses || [];
const SUBJECTS = CFG.subjects || [];
const isShared = s => !s.courses || s.courses === 'all';
let LESSONS = null;

const ICON_UP = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 18.5h-.6A4.4 4.4 0 0 1 6 9.7a6 6 0 0 1 11.6 1.1h.4a3.9 3.9 0 0 1 0 7.7h-1"/><path d="M12 20.5v-9"/><path d="m8.6 14.6 3.4-3.4 3.4 3.4"/></svg>';
const ICON_BOOK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 6.5c-2-1.6-4.6-2.2-8-2v13.2c3.4-.2 6 .4 8 2"/><path d="M12 6.5c2-1.6 4.6-2.2 8-2v13.2c-3.4-.2-6 .4-8 2V6.5Z"/></svg>';

/* ---------------- data ---------------- */
/* A lesson with "until": "YYYY-MM-DD" (like a short-lived exam pointers reviewer) is hidden after that day */
function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
async function lessons() {
  if (LESSONS) return LESSONS;
  try { LESSONS = (await (await fetch('./reviewer/lessons.json')).json()).filter(l => !l.until || l.until >= today()); }
  catch (e) { LESSONS = []; }
  return LESSONS;
}
const cache = {};
async function getText(path) {
  if (cache[path] !== undefined) return cache[path];
  const r = await fetch(path); if (!r.ok) throw new Error(r.status);
  return (cache[path] = path.endsWith('.json') ? await r.json() : await r.text());
}
const subjectInfo = id => SUBJECTS.find(s => s.id === id) || { id, name: '', courses: 'all' };

/* ---------------- views + routing ---------------- */
/* Course / exam changes: the page itself swaps instantly (no whole-screen fade); only the
   subject cells move, sliding quickly from their old spot to their new one. */
function swap(update) {
  if (!document.startViewTransition || document.hidden) return Promise.resolve(update());
  const t = document.startViewTransition(update);
  return t.updateCallbackDone.catch(() => {});
}
const VIEWS = ['viewChoose', 'viewReview', 'viewSubject', 'viewUpload'];
function show(id) {
  VIEWS.forEach(v => $('#' + v).classList.toggle('hidden', v !== id));
  const onUpload = id === 'viewUpload';
  const sw = $('#switchMode');
  sw.classList.toggle('hidden', id === 'viewChoose');
  sw.href = onUpload ? '#/review' : '#/upload';
  sw.innerHTML = (onUpload ? ICON_BOOK : ICON_UP) + `<span>${onUpload ? 'Review' : 'Upload'}</span>`;
  sw.setAttribute('aria-label', onUpload ? 'Go to the reviewer' : 'Upload your lessons');
  $('#net').classList.toggle('hidden', id !== 'viewUpload');
  $('#backBtn').classList.toggle('hidden', id !== 'viewSubject');
}
async function route() {
  const parts = location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent).filter(Boolean);
  if (!parts.length) {
    if (st.mode) { location.replace('#/' + st.mode); return; }
    show('viewChoose'); return;
  }
  if (parts[0] === 'upload') { remember('upload'); show('viewUpload'); return; }
  /* fill the page first, then show it, so it never appears half-built */
  if (parts[0] === 'review') { remember('review'); await renderReview(); show('viewReview'); return; }
  if (parts[0] === 's' && parts[1]) { remember('review'); await renderSubject(parts[1], parts[2], parts[3]); show('viewSubject'); return; }
  location.replace('#/');
}
/* the first choice is asked once; after that Hive opens where you last were */
function remember(mode) { if (st.mode !== mode) { st.mode = mode; save(); } }
window.addEventListener('hashchange', async () => { await route(); window.scrollTo(0, 0); });

/* ---------------- review: subjects ---------------- */
const EXAM_ORDER = ['Prelim', 'Midterm', 'Finals', 'Pointers'];
/* Short-lived tabs (like exam Pointers): shown only while they have lessons, with only those subjects */
const TEMP_EXAMS = ['Pointers'];
const examLabel = e => ({ Prelim: 'Prelims', Midterm: 'Midterms', Finals: 'Finals' }[e] || e);
/* The exam the school is in now: set on the admin page, saved by the upload page. */
function currentExam() {
  try { const e = (JSON.parse(localStorage.getItem('hive.prefs.v1')) || {}).exam; if (EXAM_ORDER.includes(e)) return e; } catch (e) {}
  return CFG.defaultExamPeriod || 'Finals';
}
let examSel = '';   // not saved: every visit opens on the current exam
function scope() {
  const c = st.course !== undefined ? st.course : uploadCourse();
  return COURSES.includes(c) ? c : 'all';
}
const lessonFits = (l, sc, ex) => l.exam === ex && (sc === 'all' || !l.course || l.course === sc);

async function renderReview() {
  const L = await lessons(), sc = scope(), now = currentExam();
  /* tabs: exams that have notes, plus the current one (even when it's still empty) */
  const exams = EXAM_ORDER.filter(e => e === now ||
    (TEMP_EXAMS.includes(e) ? L.some(l => lessonFits(l, sc, e)) : L.some(l => l.exam === e)));
  if (!exams.includes(examSel)) examSel = now;

  paintCoursePick(sc);
  $('#examTabs').innerHTML = exams.map(e =>
    `<button type="button" role="tab" class="doodle" data-exam="${e}" aria-selected="${e === examSel}">${examLabel(e)}${e === now ? '<i>now</i>' : ''}</button>`).join('');

  const ids = [...new Set([...SUBJECTS.map(s => s.id), ...L.map(l => l.subject)])];
  const visible = ids.map(subjectInfo)
    .filter(s => sc === 'all' || isShared(s) || s.courses.includes(sc))
    .filter(s => !s.exams || s.exams.includes(examSel))   // e.g. NSTP1 has no Midterm exam
    .filter(s => !TEMP_EXAMS.includes(examSel) || L.some(l => l.subject === s.id && lessonFits(l, sc, examSel)));
  /* Subjects are cells in a hive: rows nest into each other's gaps, and the shape is
     mirror-symmetric (same rule as the course picker). Subjects with notes come first;
     ones with nothing yet are empty dashed cells that lead to Upload. */
  const count = s => L.filter(l => l.subject === s.id && lessonFits(l, sc, examSel)).length;
  const list = [...visible.filter(count), ...visible.filter(s => !count(s))];
  const cell = (s, i) => {
    const n = count(s);
    return `<a class="hcell${n ? '' : ' empty'}" style="view-transition-name:hc-${s.id.replace(/[^\w-]/g, '_')}" href="${n ? '#/s/' + encodeURIComponent(s.id) : '#/upload'}"
        aria-label="${esc(s.id + (s.name ? ', ' + s.name : '') + (n ? `, ${n} lessons` : ', no reviewer yet'))}">
        ${window.Doodle ? Doodle.cell(i) : ''}<span class="hc-in"><b class="doodle">${esc(s.id)}</b>${s.name ? `<span>${esc(s.name)}</span>` : ''}</span></a>`;
  };
  const SHAPES = { 1: [1], 2: [2], 3: [2, 1], 4: [1, 2, 1], 5: [3, 2], 6: [2, 3, 1], 7: [2, 3, 2], 8: [3, 2, 3], 9: [2, 3, 2, 2], 10: [3, 2, 3, 2] };
  const rows = SHAPES[list.length] || list.map((_, r) => r % 2 ? 2 : 3);
  let html = '';
  for (let i = 0, r = 0; i < list.length; r++) { const n = rows[r]; html += `<div class="hive-row">${list.slice(i, i + n).map((s, k) => cell(s, i + k)).join('')}</div>`; i += n; }
  $('#subjectGrid').innerHTML = html || '<p class="meta center">No subjects for this course yet.</p>';

  const filled = list.filter(count).length;
  const who = sc === 'all' ? '' : sc + ' ';
  $('#hiveHint').innerHTML = !filled
    ? `<p><b>No ${esc(who + examLabel(examSel))} reviewers yet.</b> Send your ${esc(examLabel(examSel))} lessons and they'll be turned into notes and quizzes.</p>
       <a class="btn" href="#/upload">Upload lessons</a>`
    : filled < list.length ? '<p class="meta">Dashed cells have no notes yet. Tap one to upload lessons for it.</p>'
    : '<p class="meta">Tap a subject to open its notes and quiz.</p>';
}
/* Course picker: one hex. Tap it and the other courses roll out of it into a little honeycomb.
   Cells sit on real hex-grid neighbour spots (left, lower-left, lower-left-left), so the open
   menu is itself a piece of comb. Each cell spins in from the centre, one after another. */
const HEX_D = 48;                                  // centre-to-centre distance of neighbouring cells
/* The current course is the middle cell and stays exactly where the button is. The others spin
   out of it to comb spots on its left and below (the button sits at the screen's right edge):
   left, down-left, down-left-left, then further left if more courses are added. */
const SPOTS = [[-1, 0], [-0.5, 0.866], [-1.5, 0.866], [-2, 0], [-1, 1.732], [-2, 1.732]];
const shortName = c => c === 'all' ? 'All' : c;
function paintCoursePick(sc) {
  const btn = $('#courseBtn');
  btn.innerHTML = (window.Doodle ? Doodle.cell() : '') + `<span>${esc(shortName(sc))}</span>`;
  btn.setAttribute('aria-label', 'Course: ' + (sc === 'all' ? 'Everything' : sc) + '. Change course');
  const opts = ['all', ...COURSES];
  const order = [sc, ...opts.filter(c => c !== sc)];   // the current one is the middle cell
  $('#coursePop').innerHTML = order.map((c, i) => {
    const [x, y] = i ? SPOTS[i - 1] || [-i, 0] : [0, 0];   // everyone else starts inside the middle cell
    return `<button type="button" role="menuitemradio" aria-checked="${c === sc}" data-course="${esc(c)}"
      style="--x:${Math.round(x * HEX_D)}px;--y:${Math.round(y * HEX_D)}px;--i:${i}" aria-label="${c === 'all' ? 'Everything' : esc(c)}" tabindex="-1">
      ${window.Doodle ? Doodle.cell() : ''}<span>${esc(shortName(c))}</span></button>`;
  }).join('');
}
let closeTimer = 0, readyTimer = 0;
function openCourses(on) {
  const box = $('#coursePick');
  if (!on && !box.classList.contains('open')) return;
  clearTimeout(closeTimer); clearTimeout(readyTimer);
  box.classList.remove('ready');
  /* Taps only count once every cell has landed, so a fast double-tap can't pick a course by accident */
  if (on) readyTimer = setTimeout(() => box.classList.add('ready'), 340);
  box.classList.toggle('open', on);
  /* closing floats the cells back in, then they are hidden */
  box.classList.toggle('closing', !on);
  if (!on) closeTimer = setTimeout(() => box.classList.remove('closing', 'picking'), 240);
  $('#courseBtn').setAttribute('aria-expanded', String(on));
  box.querySelectorAll('.ch-pop button').forEach(b => { b.tabIndex = on ? 0 : -1; });
  if (on) setTimeout(() => box.querySelector('.ch-pop button:nth-child(2)')?.focus({ preventScroll: true }), 250);
}
$('#courseBtn').addEventListener('click', e => {
  e.stopPropagation();
  const box = $('#coursePick');
  if (box.classList.contains('open') && !box.classList.contains('ready')) return;   // still spinning out: ignore
  openCourses(!box.classList.contains('open'));
});
$('#coursePop').addEventListener('click', e => {
  const b = e.target.closest('[data-course]'); if (!b) return;
  e.stopPropagation();
  if (!$('#coursePick').classList.contains('ready')) return;   // cells still moving
  const changed = b.dataset.course !== scope();
  st.course = b.dataset.course; save();
  const box = $('#coursePick');
  if (changed) {
    /* the picked cell floats into the middle; once it lands the button takes its place and settles */
    b.classList.add('picked'); box.classList.add('picking');
    setTimeout(() => {
      swap(async () => {
        clearTimeout(closeTimer); box.classList.remove('closing', 'picking');
        paintCoursePick(scope());                        // paint the button now, so the old course never flashes
        box.classList.remove('landed'); void box.offsetWidth; box.classList.add('landed');
        await renderReview();
      });
    }, 230);
  }
  openCourses(false);
  $('#courseBtn').focus({ preventScroll: true });
});
document.addEventListener('click', e => { if (!e.target.closest('#coursePick')) openCourses(false); });
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && $('#coursePick').classList.contains('open')) { openCourses(false); $('#courseBtn').focus(); }
});
$('#examTabs').addEventListener('click', e => {
  const b = e.target.closest('[data-exam]'); if (!b) return;
  swap(() => { examSel = b.dataset.exam; return renderReview(); });
});

/* ---------------- subject: lessons + Notes | Quiz ---------------- */
/* A plain mouse wheel only scrolls up/down, so over the lesson chips it scrolls them sideways instead. */
$('#lessonRow').addEventListener('wheel', e => {
  const row = e.currentTarget;
  if (Math.abs(e.deltaX) > Math.abs(e.deltaY) || row.scrollWidth <= row.clientWidth) return;
  const max = row.scrollWidth - row.clientWidth;
  if ((e.deltaY < 0 && row.scrollLeft <= 0) || (e.deltaY > 0 && row.scrollLeft >= max)) return; // at an end: let the page scroll
  e.preventDefault();
  row.scrollLeft += e.deltaY;
}, { passive: false });
let cur = { subj: '', lesson: '', tab: 'notes' };
async function renderSubject(subj, lessonId, tab) {
  const all = (await lessons()).filter(l => l.subject === subj), s = subjectInfo(subj);
  const sc = scope(), linked = all.find(l => l.id === lessonId);
  if (linked) examSel = linked.exam;                       // a shared link opens on that lesson's exam
  if (!examSel || !all.some(l => lessonFits(l, sc, examSel))) examSel = (all.find(l => sc === 'all' || l.course === sc) || all[0] || {}).exam || examSel;
  let L = all.filter(l => lessonFits(l, sc, examSel));
  if (!L.length) L = all.filter(l => l.exam === examSel);
  if (!L.length) { location.replace('#/review'); return; }
  const lesson = L.find(l => l.id === lessonId) || L.find(l => l.id === st.last?.[subj]) || L[0];
  /* "For Exam" is a shorter version of the notes, only on lessons that have one (short: true) */
  tab = tab === 'quiz' ? 'quiz' : tab === 'exam' && lesson.short ? 'exam' : 'notes';
  if (lesson.id !== lessonId || tab !== (location.hash.split('/')[4] || '')) {
    history.replaceState(null, '', `#/s/${encodeURIComponent(subj)}/${encodeURIComponent(lesson.id)}/${tab}`);
  }
  st.last = st.last || {}; st.last[subj] = lesson.id; save();
  cur = { subj, lesson: lesson.id, tab };

  $('#subjTitle').textContent = s.id;
  $('#subjName').textContent = [s.name, examLabel(examSel)].filter(Boolean).join(' · ');
  $('#lessonRow').innerHTML = L.map(l => `<a class="lesson-chip${l.id === lesson.id ? ' on' : ''}" href="#/s/${encodeURIComponent(subj)}/${encodeURIComponent(l.id)}/${tab}"
      ${l.id === lesson.id ? 'aria-current="page"' : ''}>${esc(l.tab)}${st.best[l.id] != null ? ` <i>${st.best[l.id]}%</i>` : ''}</a>`).join('');
  $('#lessonRow').querySelector('.on')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  $('#lessonTitle').textContent = lesson.title;
  document.querySelectorAll('#tabs [data-tab]').forEach(a => {
    a.href = `#/s/${encodeURIComponent(subj)}/${encodeURIComponent(lesson.id)}/${a.dataset.tab}`;
    a.setAttribute('aria-selected', String(a.dataset.tab === tab));
    if (a.dataset.tab === 'exam') a.hidden = !lesson.short;
  });
  const box = $('#lessonBody');
  box.innerHTML = '<p class="meta">Loading…</p>';
  try {
    if (tab === 'notes' || tab === 'exam') {
      box.innerHTML = notesHtml(await getText(`./reviewer/${tab === 'exam' ? 'short' : 'notes'}/${lesson.id}.txt`), lesson);
      renderMath(box);
    }
    else renderQuiz(await getText(`./reviewer/quiz/${lesson.id}.json`), lesson);
  } catch (e) {
    box.innerHTML = `<p class="meta">${navigator.onLine ? "Couldn't load this lesson." : 'This lesson isn’t saved on your phone yet. Open it once with signal.'}</p>`;
  }
}

/* Notes: plain text with a few markers.
   ★ key point · ⚙ practice · "EASIER:" plain-words explanation · ALL CAPS line = heading */
function kind(t, i) {
  if (!t) return 'sp';
  if (i === 0) return 'skip';                   // first line repeats the lesson title
  if (t[0] === '★') return 'def';
  if (t[0] === '⚙') return 'prac';
  if (/^EASIER:/i.test(t)) return 'easy';
  const words = t.replace(MATH, '');           // math like $a_n$ doesn't stop a line from being a heading
  if ((words.match(/[A-Za-z]/g) || []).length >= 4 && words === words.toUpperCase() && t.length <= 100) return 'h';
  if (/^\d+\.\s/.test(t) && t.length <= 70 && !/[.:;]$/.test(t)) return 'h';
  return 'p';
}
function lineHtml(t, k) {
  if (k === 'h') return `<h3 class="n-h">${txt(t, false)}</h3>`;
  if (k === 'def') return `<p class="n-def">${txt(t.replace(/^★\s*/, ''), 'own')}</p>`;
  if (k === 'prac') {
    /* spaces after "⚙ " are code indentation (Python blocks, nested tags), so keep them visible */
    const ind = (t.match(/^⚙ ( +)/) || ['', ''])[1].length;
    return `<p class="n-prac">${ind ? `<span class="ind" style="width:${ind / 2}em"></span>` : ''}${txt(t.replace(/^⚙\s*/, ''), 'own')}</p>`;
  }
  if (k === 'easy') return `<p class="n-easy"><b>Easier:</b> ${txt(t.replace(/^EASIER:\s*/i, ''), 'own')}</p>`;
  return `<p>${txt(t, 'own')}</p>`;
}
function notesHtml(text, lesson) {
  let h = '', lastSp = true;
  text.replace(/\r\n?/g, '\n').split('\n').forEach((raw, i) => {
    const t = raw.trim(), k = kind(t, i);
    if (k === 'skip') return;
    if (k === 'sp') { if (!lastSp) h += '<div class="sp"></div>'; lastSp = true; return; }
    lastSp = false;
    h += lineHtml(t, k);
  });
  return `<article class="notes">${h}</article>` +
    (lesson.quiz ? `<a class="primary hand doodle btn-block" href="#/s/${encodeURIComponent(lesson.subject)}/${encodeURIComponent(lesson.id)}/quiz">Take the quiz</a>` : '');
}

/* Quiz: one question at a time, answer shows right away with the explanation.
   Progress is kept per lesson, so leaving and coming back continues where you were. */
/* Code in quizzes: a question's "code" field is shown as a real code block,
   and `backticks` anywhere in a question, option or explanation become inline code. */
const PY_KW = new Set('def return if elif else for while in not and or break continue pass import from as class try except finally with lambda None True False global is'.split(' '));
const PY_FN = new Set('print input range len int float str list dict tuple set sum min max abs type round sorted'.split(' '));
function pyHtml(src) {
  return src.replace(/(#.*$)|('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")|\b(\d+(?:\.\d+)?)\b|\b([A-Za-z_]\w*)\b|([^#'"\w]+|.)/gm, (m, com, str, num, word, other) => {
    if (com) return `<span class="t-com">${esc(com)}</span>`;
    if (str) return `<span class="t-str">${esc(str)}</span>`;
    if (num) return `<span class="t-num">${num}</span>`;
    if (word) return PY_KW.has(word) ? `<span class="t-kw">${word}</span>` : PY_FN.has(word) ? `<span class="t-fn">${word}</span>` : word;
    return esc(other);
  });
}
function htmlHtml(src) {   // HTML snippets: tags in honey, attribute values green, comments grey
  return src.replace(/(<!--.*?-->)|(<\/?[\w!-]+)((?:[^<>'"]|'[^']*'|"[^"]*")*?)(\/?>)|([^<]+|<)/g, (m, com, open, attrs, close, text) => {
    if (com) return `<span class="t-com">${esc(com)}</span>`;
    if (open) return `<span class="t-kw">${esc(open)}</span>` +
      esc(attrs).replace(/(&#39;.*?&#39;|&quot;.*?&quot;)/g, '<span class="t-str">$1</span>') + `<span class="t-kw">${esc(close)}</span>`;
    return esc(text);
  });
}
const codeBlock = src => {
  const hl = /^\s*</.test(src) ? htmlHtml : pyHtml;
  return `<pre class="code"><code>${src.replace(/\r\n?/g, '\n').replace(/\n+$/, '').split('\n')
    .map(l => `<span class="ln">${hl(l) || ' '}</span>`).join('')}</code></pre>`;
};
const rich = (s, stack = true) => withMath(s, x => esc(x).replace(/`([^`]+)`/g, '<code class="ic">$1</code>'), stack);

/* Math: $...$ in notes, questions, options and explanations is drawn by KaTeX (exponents,
   subscripts, fractions). A $ followed by a space or closed before a digit is left alone,
   so prices like $15 stay plain text. KaTeX only loads when a lesson has math. */
const MATH = /\$([^\s$](?:[^$\n]*?[^\s$])?)\$(?!\d)/g;
/* A worked chain like "b = (552 - 448) / 52 = 104 / 52 = 2" becomes one step per line,
   lined up on the = signs. Only = ≡ ≈ outside braces and \left...\right count, and short
   chains (like 11 = 10 + 1 = 11) stay on one line. */
const REL = /^(?:=|≡|≈|\\equiv(?![a-zA-Z])|\\approx(?![a-zA-Z]))/;
function relParts(src) {   // the pieces between the = signs that are not inside braces
  if (/\\begin|\\\\/.test(src)) return null;
  const parts = []; let depth = 0, last = 0;
  for (let i = 0; i < src.length; i++) {
    const rest = src.slice(i), rel = depth === 0 && rest.match(REL);
    if (rel) { parts.push(src.slice(last, i).trim()); last = i; i += rel[0].length - 1; }
    else if (src[i] === '\\') {
      const cmd = rest.match(/^\\(?:[a-zA-Z]+|.)/)[0];
      if (cmd === '\\left') depth++; else if (cmd === '\\right') depth--;
      i += cmd.length - 1;
    }
    else if (src[i] === '{') depth++;
    else if (src[i] === '}') depth--;
  }
  parts.push(src.slice(last).trim());
  return parts;
}
function mathSteps(src) {
  const parts = relParts(src);
  if (!parts || parts.length < 3 || !parts[0]) return null;
  const shown = src.replace(/\\[a-zA-Z]+/g, '').replace(/[{}^_\s]/g, '').length;
  if (shown < 22) return null;
  /* fractions get a little air between the steps so they don't touch */
  const gap = /\\d?frac/.test(src) ? ' \\\\[6pt] &' : ' \\\\[2pt] &';
  return `\\begin{aligned}${parts[0]} &${parts.slice(1).join(gap)}\\end{aligned}`;
}
/* the same equation stacked tighter, for when it is too long for a phone even at its smallest:
   the left side on a line of its own, then each "= ..." step on the lines below it */
function tallSteps(src) {
  const parts = relParts(src);
  if (!parts || parts.length < 2 || !parts[0]) return null;
  const gap = /\\d?frac/.test(src) ? ' \\\\[6pt] &\\quad ' : ' \\\\[2pt] &\\quad ';
  return `\\begin{aligned}&${parts[0]}${gap}${parts.slice(1).join(gap)}\\end{aligned}`;
}
/* An equation (it has = ≡ < ≤ and so on) is a statement of its own, so it gets its own space
   below the words instead of sitting inside the sentence. In notes and quizzes ('own') every
   equation does; elsewhere only one that ends the line does. Plain values like $1011_{2}$ or
   $x^{2}$ stay in the sentence like words. A line holding only math ("What is the sum?\n$1011_{2}
   + 110_{2}$") gets its own space too. Equations next to each other share one box, one per row. */
const RELATION = /[=≡≈≠<>≤≥]|\\(?:neq?|leq?|geq?|lt|gt|equiv|approx)(?![a-zA-Z])/;
function withMath(s, fmt, stack = true) {
  s = String(s ?? '').replace(/\r\n?/g, '\n');
  const own = stack === 'own', parts = [];   // text, then math, then text ...
  let i = 0;
  for (const m of s.matchAll(MATH)) {
    const end = m.index + m[0].length, lineEnd = s.indexOf('\n', end) < 0 ? s.length : s.indexOf('\n', end);
    const endsLine = !/\w/.test(s.slice(end, lineEnd).replace(MATH, ''));
    const alone = endsLine && !/\w/.test(s.slice(s.lastIndexOf('\n', m.index - 1) + 1, m.index).replace(MATH, ''));
    let src = m[1], big = false;
    const steps = stack && mathSteps(src);
    if (steps) { src = steps; big = true; }
    else if (stack && (RELATION.test(src) ? own || endsLine : own && alone)) { src = '\\displaystyle ' + src; big = true; }
    /* a fraction that ends the line gets a line of its own, drawn full size */
    else if (endsLine && (stack ? /\\d?frac/ : /\\dfrac/).test(src)) { src = '\\displaystyle ' + src; big = true; }
    parts.push(s.slice(i, m.index), { src, big, alt: big && tallSteps(m[1]) }); i = end;
  }
  parts.push(s.slice(i));
  /* A boxed equation takes the few words around it into its row, so they don't sit alone on a
     line between two boxes: a lead that starts its sentence ("so", "Check:", "Current sum =") and
     a tail that ends it ("years.", "which is W."). A line break before or after it stops this. */
  for (let k = 1; k < parts.length; k += 2) {
    const p = parts[k]; if (!p.big) continue;
    const before = parts[k - 1].replace(/[^\S\n]+$/, ''), sentence = k === 1 || parts[k - 2].big;
    const lm = before.match(/(?:^|[.!?]\s+|\n)([^.!?\n]*)$/), lead = lm && lm[1].replace(/^[\s,;:]+/, '');
    if (lead && (lm[0] !== lm[1] || sentence) && lead.length <= 24 && lead.split(' ').length <= 4) {
      parts[k - 1] = before.slice(0, before.length - lm[1].length);
      if (!/^and$/i.test(lead)) p.lead = lead;
    }
    const tm = parts[k + 1].match(/^[^\S\n]*[,:]?[^\S\n]*([^.!?\n,;:]{1,24}?[.!?])(?=\s|$)/);
    if (tm && tm[1].split(' ').length <= 3) { p.tail = tm[1].replace(/\.$/, ''); parts[k + 1] = parts[k + 1].slice(tm[0].length); continue; }
    /* or the short rest of its line, like "pixels", ", about 0.7" or ": dotted line, shade above" */
    const em = parts[k + 1].match(/^[^\S\n]*[,:]?[^\S\n]*([^\n]*?)\.?[^\S\n]*(?=\n|$)/), t = em && em[1];
    if (t && (k + 2 === parts.length || parts[k + 1].includes('\n')) && t.length <= 30 && t.split(' ').length <= 4 && !/[.!?;:]\s/.test(t)) {
      p.tail = t; parts[k + 1] = parts[k + 1].slice(em[0].length);
    }
  }
  let out = '', box = false;
  parts.forEach((p, k) => {
    if (typeof p === 'object') {
      const tex = `<span class="tex${p.big ? ' big' : ''}"${p.alt ? ` data-alt="${esc(p.alt)}"` : ''}>${esc(p.src)}</span>`;
      if (!p.big) { if (box) { out += '</span>'; box = false; } out += tex; return; }
      if (!box) { out += '<span class="mbox">'; box = true; }
      out += `<span class="mrow">${p.lead ? `<span class="mlead">${fmt(p.lead)}</span>` : ''}${tex}${
        p.tail ? `<span class="mtail">${fmt(p.tail)}</span>` : ''}</span>`;
      return;
    }
    /* a comma or period right after a boxed equation would sit alone at the start of the next line */
    if (parts[k - 1]?.big) p = p.replace(/^\s*[,.;:?!]*\s*/, '');
    if (parts[k + 1]?.big) p = p.replace(/\s+$/, '');
    if (box && parts[k + 1]?.big && /^(?:and)?$/i.test(p.trim())) return;   // "x = 1, y = 2 and z = 3" stays in one box
    if (box && p) { out += '</span>'; box = false; }
    out += fmt(p).replace(/\n/g, '<br>');
  });
  return out + (box ? '</span>' : '');
}
const txt = (s, stack) => withMath(s, esc, stack);
const KATEX = 'https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/';
let katexP = null;
function loadKatex() {
  if (window.katex) return Promise.resolve(window.katex);
  return katexP || (katexP = new Promise((ok, no) => {
    if (!document.getElementById('katexCss')) {
      document.head.append(Object.assign(document.createElement('link'), { id: 'katexCss', rel: 'stylesheet', href: KATEX + 'katex.min.css', crossOrigin: 'anonymous' }));
    }
    const js = Object.assign(document.createElement('script'), { src: KATEX + 'katex.min.js', crossOrigin: 'anonymous' });
    js.onload = () => ok(window.katex);
    js.onerror = () => { katexP = null; js.remove(); no(); };
    document.head.append(js);
  }));
}
async function renderMath(box) {
  const els = box.querySelectorAll('.tex:not(.done)'); if (!els.length) return;
  try {
    const lib = await loadKatex(), draw = (el, src) => { try { lib.render(src, el, { throwOnError: false, strict: false }); } catch (e) {} };
    els.forEach(el => { draw(el, el.textContent); el.classList.add('done'); });
    /* a formula too wide for a phone gets its own line that scrolls sideways (measured once the math fonts are in) */
    const inner = e => { const s = getComputedStyle(e); return e.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight); };
    const fit = () => {
      els.forEach(el => {
        el.style.fontSize = '';
        const k = el.querySelector('.katex'), mbox = el.closest('.mbox');
        if (k && mbox) {
          /* a boxed equation can use the box's whole column, less the words beside it in its row
             (the box hugs its content, so the equation's own width says nothing about the room) */
          const b = getComputedStyle(mbox), row = el.parentElement;
          const col = inner(mbox.parentElement) - parseFloat(b.paddingLeft) - parseFloat(b.paddingRight) - parseFloat(b.borderLeftWidth) * 2;
          const beside = () => row.classList.contains('stack') ? 0 :
            [...row.children].reduce((w, c) => c === el ? w : w + c.getBoundingClientRect().width + 10, 0);
          /* shrink it a little to fit when that's enough (true when it fits) */
          const shrink = (min = 0.72) => {
            el.style.fontSize = '';
            const w = el.querySelector('.katex').getBoundingClientRect().width, room = col - beside();
            if (w > room) el.style.fontSize = Math.max(min, room / w * 0.98).toFixed(3) + 'em';
            /* the words beside it can take back room once it shrinks, so check again */
            for (let s = parseFloat(el.style.fontSize) || 1, i = 0; i < 3 && s > min && el.scrollWidth > el.clientWidth + 4; i++) {
              s = Math.max(min, s * el.clientWidth / el.scrollWidth * 0.98);
              el.style.fontSize = s.toFixed(3) + 'em';
            }
            return el.scrollWidth <= el.clientWidth + 4;
          };
          if (shrink()) return;
          /* too long even at its smallest: break it into steps, one per line, */
          if (el.dataset.alt) { draw(el, el.dataset.alt); delete el.dataset.alt; if (shrink()) return; }
          /* then move the words beside it above and below it, then let it get a bit smaller (past that it scrolls) */
          if (row.children.length > 1 && !row.classList.contains('stack')) { row.classList.add('stack'); if (shrink()) return; }
          shrink(0.62);
          return;
        }
        /* inline math never splits across two lines, so one too long for the line gets its own */
        if (k && k.getBoundingClientRect().width > el.parentElement.clientWidth) el.classList.add('wide');
        for (let s = 1, i = 0; i < 4 && s > 0.72 && el.scrollWidth > el.clientWidth + 4; i++) {
          s = Math.max(0.72, s * el.clientWidth / el.scrollWidth * 0.98);
          el.style.fontSize = s.toFixed(3) + 'em';
        }
      });
      /* quiz options share one size, so a shrunk formula can't point at the answer;
         the rows of one equation box share one size too, so they read as one set */
      [[...box.querySelectorAll('.opt .tex')], ...[...box.querySelectorAll('.mbox')].map(b => [...b.querySelectorAll('.tex')])].forEach(set => {
        const min = Math.min(...set.map(el => parseFloat(el.style.fontSize) || 1));
        if (min < 1) set.forEach(el => { el.style.fontSize = min + 'em'; });
      });
    };
    fit(); document.fonts?.ready.then(fit);
  } catch (e) { els.forEach(el => el.classList.add('done', 'raw')); }   // offline with no copy saved: show the plain text
}

const shuffle = a => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
function quizState(lesson, qs, fresh) {
  let q = st.quiz[lesson.id];
  if (fresh || !q || q.n !== qs.length) q = st.quiz[lesson.id] = { n: qs.length, order: shuffle(qs.map((_, i) => i)), at: 0, score: 0, picked: null };
  return q;
}
function renderQuiz(qs, lesson, fresh) {
  const box = $('#lessonBody'), q = quizState(lesson, qs, fresh); save();
  if (q.at >= qs.length) {
    const pct = Math.round(q.score / qs.length * 100);
    const best = st.best[lesson.id];
    box.innerHTML = `<div class="quiz-end">
      <p class="doodle big">${q.score} / ${qs.length}</p>
      <p>${pct >= 80 ? 'Great work. You know this lesson.' : pct >= 50 ? 'Not bad. Read the notes once more, then try again.' : 'Read the notes first, then try again.'}</p>
      ${best != null ? `<p class="meta">Your best: ${best}%</p>` : ''}
      <button type="button" class="primary hand doodle" data-q="again">Try again</button>
      <a class="btn" href="#/s/${encodeURIComponent(lesson.subject)}/${encodeURIComponent(lesson.id)}/notes">Back to notes</a></div>`;
    return;
  }
  const item = qs[q.order[q.at]], answered = q.picked != null;
  /* options come in a fresh random order for each question, so the right letter can't be memorized */
  if (!q.perm || q.perm.length !== item.options.length) { q.perm = shuffle(item.options.map((_, i) => i)); save(); }
  box.innerHTML = `<div class="quiz">
    <div class="q-top"><span class="meta">Question ${q.at + 1} of ${qs.length}</span><span class="meta">Score ${q.score}</span></div>
    <div class="bar"><i style="width:${q.at / qs.length * 100}%"></i></div>
    <p class="q-text">${rich(item.q, 'own')}</p>
    ${item.code ? codeBlock(item.code) : ''}
    ${item.hint && !answered ? hintButton(q.hint) + `<div id="qHint">${q.hint ? hintHtml(item.hint, q.hint) : ''}</div>` : ''}
    <div class="opts">${q.perm.map((i, pos) => {
      const o = item.options[i], cls = !answered ? '' : i === item.answer ? ' right' : i === q.picked ? ' wrong' : ' dim';
      return `<button type="button" class="opt${cls}" data-opt="${i}" ${answered ? 'disabled' : ''}><span class="opt-l">${'ABCDEF'[pos]}</span><span>${rich(o, 'own')}</span></button>`;
    }).join('')}</div>
    ${answered ? `<div class="explain ${q.picked === item.answer ? 'ok' : 'no'}" role="status"><b>${q.picked === item.answer ? 'Correct!' : 'Not quite.'}</b> ${rich(item.explanation || '', 'own')}</div>
      <button type="button" class="primary hand doodle" data-q="next">${q.at + 1 < qs.length ? 'Next question' : 'See my score'}</button>` : ''}
  </div>`;
  renderMath(box);
  if (answered) box.querySelector('[data-q=next]').focus({ preventScroll: true });
}
/* Hint, in two steps (saved in the question as "hint" by tools/hints.js). It's free: opening it costs nothing.
   1. Show hint: a short written tip that points at the idea without giving the answer.
   2. See notes: the part of the For Exam notes and the full notes that covers it, drawn like the Notes tab.
   A question with no tip yet shows the notes straight away. q.hint is false, 'tip' or 'notes'. */
const hintButton = open => `<button type="button" class="q-hint-btn" data-q="hint" aria-expanded="${!!open}" aria-controls="qHint">${open ? 'Hide hint' : 'Show hint'}</button>`;
function hintNotes(hint) {
  const part = (label, lines) => lines && lines.length ? `<div class="q-hint-part"><p class="q-hint-l">${label}</p><div class="notes">${
    lines.map((l, i) => { const t = l.trim(); return lineHtml(t, i ? kind(t, 1) : 'h'); }).join('')}</div></div>` : '';
  return `<div class="q-hint-notes">${part('For Exam', hint.exam)}${part('Notes', hint.notes)}</div>`;
}
function hintHtml(hint, level) {
  if (!hint.tip) return `<div class="q-hint">${hintNotes(hint)}</div>`;
  return `<div class="q-hint"><p class="q-tip">${rich(hint.tip, 'own')}</p>${
    level === 'notes' ? hintNotes(hint) : (hint.exam || hint.notes) ? '<button type="button" class="q-notes-btn" data-q="notes">See notes</button>' : ''}</div>`;
}
$('#lessonBody').addEventListener('click', async e => {
  if (cur.tab !== 'quiz') return;
  const L = (await lessons()).find(l => l.id === cur.lesson); if (!L) return;
  const qs = await getText(`./reviewer/quiz/${L.id}.json`), q = st.quiz[L.id];
  const opt = e.target.closest('[data-opt]'), act = e.target.closest('[data-q]')?.dataset.q;
  if (opt && q && q.picked == null) {
    q.picked = +opt.dataset.opt;
    if (q.picked === qs[q.order[q.at]].answer) q.score++;
  } else if (act === 'hint' && q && q.picked == null) {
    /* only the hint changes, so the question and options stay exactly where they are */
    q.hint = q.hint ? false : 'tip'; save();
    const box = $('#qHint'), item = qs[q.order[q.at]];
    box.innerHTML = q.hint ? hintHtml(item.hint, q.hint) : '';
    e.target.closest('[data-q]').outerHTML = hintButton(q.hint);
    $('#lessonBody [data-q=hint]').focus({ preventScroll: true });
    if (q.hint) renderMath(box);
    return;
  } else if (act === 'notes' && q && q.picked == null) {
    /* the notes open under the tip; the tip itself stays put */
    q.hint = 'notes'; save();
    const btn = e.target.closest('[data-q]'), box = btn.parentElement;
    btn.outerHTML = hintNotes(qs[q.order[q.at]].hint);
    renderMath(box);
    return;
  } else if (act === 'next') {
    q.at++; q.picked = null; q.perm = null; q.hint = false;
    if (q.at >= qs.length) {
      const pct = Math.round(q.score / qs.length * 100);
      st.best[L.id] = Math.max(st.best[L.id] ?? 0, pct);
    }
    window.scrollTo({ top: $('#tabs').offsetTop - 8 });
  } else if (act === 'again') { renderQuiz(qs, L, true); return; }
  else return;
  save();
  if (act === 'next' && q.at >= qs.length) renderSubject(cur.subj, cur.lesson, 'quiz'); // also refreshes the best-score chips
  else renderQuiz(qs, L);
});

if (window.Doodle) document.querySelectorAll('[data-bgcomb]').forEach(el => { el.innerHTML = Doodle.comb({ honey: 'none', ink: '#FFC21A', sticker: '' }); });

/* ---------------- first open ---------------- */
$('#viewChoose').addEventListener('click', e => {
  const b = e.target.closest('[data-mode]'); if (!b) return;
  location.hash = '#/' + b.dataset.mode;
});

route();
})();
