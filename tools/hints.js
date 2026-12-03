/* Quiz hints: for each quiz question, find the part of the lesson's notes that covers it, from
   both the For Exam notes (reviewer/short/<id>.txt) and the full notes (reviewer/notes/<id>.txt),
   and save it in the question as  "hint": {"tip": "...", "exam": [heading, line, ...], "notes": [heading, line, ...]}.
   The quiz shows the tip (a short written nudge) behind a "Show hint" button, and the notes behind "See notes".

   node tools/hints.js build [id ...]      add hints to questions that have none (all lessons if no id)
   node tools/hints.js build --redo [id]   replace the hints the script made before (hand-fixed ones stay)
   node tools/hints.js check               every saved hint line must still be in its notes file
   node tools/hints.js set <id> <question number> <exam|notes> "<words from a line>"
                                           point one hint at the line holding those words (marks it fixed)
   node tools/hints.js report [id ...]     list hints where another line of the notes fits better, to check by hand
   node tools/hints.js tips <id> <file>    save written tips: the file is a JSON list, one tip per question in quiz order
   node tools/hints.js tipcheck [id ...]   every question needs a tip that is short and doesn't give the answer away
   node tools/hints.js tipcopy             give a question the tip of the same question in another lesson
   How to write tips: tools/tip-rules.txt

   A hint you fix by hand: add "fixed": true inside it, so --redo and report leave it alone.
   The quiz files are edited in place as text, so their own formatting stays as it was. */
'use strict';
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..', 'reviewer');
const MAX_LINES = 4;   // a hint shows at most this many lines of a section, around the best one
/* sections that only list or drill things: fine as a hint when nothing else fits, but a rule line is better */
const DRILL = /^(EXAMPLE|WATCH OUT|COMMON MISTAKES|SELF[- ]TEST|EXAM TIPS|TRY THIS|LECTURE PROBLEMS)/i;
/* outline sections never make a hint */
const OUTLINE = /^(LECTURE TOPICS|MODULE OVERVIEW|OBJECTIVES|LEARNING OBJECTIVES|WHAT THE EXAM HAS)/i;
const isRule = l => /^\s*(★|EASIER:)/i.test(l);

/* ---------- notes: the same line kinds as reviewer.js ---------- */
const MATH = /\$([^\s$](?:[^$\n]*?[^\s$])?)\$(?!\d)/g;
function kind(t, i) {
  if (!t) return 'sp';
  if (i === 0) return 'skip';
  if (t[0] === '★') return 'def';
  if (t[0] === '⚙') return 'prac';
  if (/^EASIER:/i.test(t)) return 'easy';
  const words = t.replace(MATH, '');
  if ((words.match(/[A-Za-z]/g) || []).length >= 4 && words === words.toUpperCase() && t.length <= 100) return 'h';
  if (/^\d+\.\s/.test(t) && t.length <= 70 && !/[.:;]$/.test(t)) return 'h';
  return 'p';
}
/* sections: a heading and the lines under it (lines before the first heading are the title block) */
function sections(file) {
  if (!fs.existsSync(file)) return [];
  const out = []; let sec = null;
  fs.readFileSync(file, 'utf8').replace(/\r\n?/g, '\n').split('\n').forEach((raw, i) => {
    const t = raw.trim(), k = kind(t, i);
    if (k === 'h') { sec = { head: t, lines: [] }; out.push(sec); }
    else if (sec && k !== 'sp' && k !== 'skip') sec.lines.push(raw.replace(/\s+$/, ''));   // keep ⚙ code indentation
  });
  return out.filter(s => s.lines.length);
}

/* ---------- words ---------- */
const STOP = new Set(('a an the and or but nor of to in on at by for from with without into onto over under about as is are was were be been being ' +
  'it its this that these those there their they them he she his her we you your our i me my not no yes do does did done can could ' +
  'will would shall should may might must have has had having than then so such very more most less least also only just which what ' +
  'who whom whose when where why how all any both each few other others some same own too out up down if else while because ' +
  'following best describes describe statement statements true false correct incorrect example examples according lesson notes ' +
  'option options choice answer question one two three called refers refer term means mean meaning one\'s').split(' '));
function stem(w) {
  if (w.length > 4 && w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (w.length > 4 && /(s|x|ch|sh)es$/.test(w)) w = w.slice(0, -2);
  else if (w.length > 3 && w.endsWith('s') && !/(ss|us|is)$/.test(w)) w = w.slice(0, -1);
  else if (w.length > 5 && w.endsWith('ing')) w = w.slice(0, -3);
  else if (w.length > 4 && w.endsWith('ed')) w = w.slice(0, -2);
  return w.length > 4 && w.endsWith('e') ? w.slice(0, -1) : w;
}
const words = s => String(s || '').toLowerCase()
  .replace(/\\[a-z]+/g, ' ').replace(/[’']s\b/g, '')
  .match(/[a-z0-9]+(?:\.[0-9]+)?/g)?.filter(w => !STOP.has(w) && (w.length > 2 || /\d/.test(w))).map(stem) || [];

/* ---------- matching ---------- */
/* BM25 over a list of texts: how well each text fits a weighted list of words */
function bm25(docs, k1 = 1.2, b = 0.75) {
  const toks = docs.map(words), N = docs.length, avg = toks.reduce((a, t) => a + t.length, 0) / (N || 1);
  const df = new Map();
  toks.forEach(t => new Set(t).forEach(w => df.set(w, (df.get(w) || 0) + 1)));
  const tf = toks.map(t => t.reduce((m, w) => m.set(w, (m.get(w) || 0) + 1), new Map()));
  return query => toks.map((t, d) => {
    let s = 0;
    for (const [w, qw] of query) {
      const f = tf[d].get(w); if (!f) continue;
      const idf = Math.log(1 + (N - df.get(w) + 0.5) / (df.get(w) + 0.5));
      s += qw * idf * f * (k1 + 1) / (f + k1 * (1 - b + b * t.length / (avg || 1)));
    }
    return s;
  });
}
/* "Which is NOT ...?" questions: the right answer is the one thing the notes don't say,
   and the other options are the true facts from the notes */
const negative = item => /\b(NOT|EXCEPT|FALSE|INCORRECT)\b|misconception|mismatched/.test(item.q);
/* the question's words. Normal question: the right answer counts double, the explanation's first
   sentence fully and the rest (which often talks about the wrong options) a little, and words only
   in wrong options little. NOT question: the question and the other (true) options lead instead. */
function queryOf(item) {
  const q = new Map(), add = (s, w) => words(s).forEach(x => q.set(x, Math.max(q.get(x) || 0, w)));
  const neg = negative(item), ex = String(item.explanation || ''), cut = ex.search(/[.!?]\s/);
  item.options.forEach((o, i) => { if (i !== item.answer) add(o, neg ? 1 : 0.25); });
  add(cut < 0 ? '' : ex.slice(cut), 0.3); add(cut < 0 ? ex : ex.slice(0, cut), neg ? 0.5 : 1);
  add(item.q, neg ? 1.5 : 1); add(item.code, 1); add(item.options[item.answer], neg ? 0.2 : 2);
  return q;
}
function matcher(secs) {
  const lines = [];
  secs.forEach((s, si) => { if (!OUTLINE.test(s.head)) s.lines.forEach((l, li) => lines.push({ si, li, text: s.head + ' ' + l, rule: isRule(l) && !DRILL.test(s.head) })); });
  const byLine = bm25(lines.map(l => l.text)), bySec = bm25(secs.map(s => s.head + ' ' + s.lines.join(' ')));
  return item => {
    if (!lines.length) return null;
    const q = queryOf(item), ls = byLine(q), ss = bySec(q), top = Math.max(...ss) || 1;
    /* the best line overall, and the best rule line (★ or Easier, not in an example or drill section);
       the rule line wins unless it fits much worse, so the card explains instead of only showing an example */
    let best = -1, score = -1, rule = -1, rscore = -1;
    lines.forEach((l, i) => {
      if (solves(item, l.text)) return;
      const s = ls[i] + 0.25 * (ss[l.si] / top) * Math.max(...ls);
      if (s > score) { score = s; best = i; }
      if (l.rule && s > rscore) { rscore = s; rule = i; }
    });
    if (best < 0) return null;
    if (rule >= 0 && rscore >= 0.4 * score) best = rule;
    return { hint: around(secs[lines[best].si], lines[best].li, item) };
  };
}
/* the section's heading and up to MAX_LINES of its lines, with line li in the middle,
   leaving out any line that works out this very question */
function around(sec, li, item) {
  const gone = i => i < sec.lines.length && solves(item, sec.lines[i]);
  /* a lead-in line like "Decimal example:" goes too when the line it leads into is left out */
  const keep = sec.lines.map((l, i) => i).filter(i => !gone(i) && !(/:\s*$/.test(sec.lines[i]) && gone(i + 1)));
  let at = keep.findIndex(i => i >= li); if (at < 0) at = keep.length - 1;
  let from = Math.max(0, at - Math.floor((MAX_LINES - 1) / 2));
  const to = Math.min(keep.length, from + MAX_LINES);
  from = Math.max(0, to - MAX_LINES);
  return [sec.head, ...keep.slice(from, to).map(i => sec.lines[i])];
}
/* A worked example of the same problem gives the answer away: a line that has the question's own
   numbers (like 10101) and every number of the right answer (like 21) together. */
const nums = s => String(s || '').replace(/\\[a-zA-Z]+/g, ' ').replace(/(\d)\{?,\}?(?=\d{3}\b)/g, '$1').match(/\d+(?:\.\d+)?/g) || [];
function solves(item, line) {
  const a = nums(item.options[item.answer]); if (!a.length) return false;
  const q = [...nums(item.q), ...nums(item.code)].filter(n => n.length > 1 && !a.includes(n)); if (!q.length) return false;
  const have = new Set(nums(line));
  return a.every(n => have.has(n)) && q.some(n => have.has(n));
}
/* how much of the right answer (on a NOT question: of the true options) the hint holds: a rough sign that it points at the right place */
function cover(item, hint) {
  const right = negative(item) ? item.options.filter((_, i) => i !== item.answer).join(' ') : item.options[item.answer];
  const have = new Set(words(hint.join(' '))), want = [...new Set(words(right))];
  return want.length ? want.filter(w => have.has(w)).length / want.length : 1;
}

/* ---------- quiz files, edited as text ---------- */
/* where each top-level {...} question starts and ends in the file */
function objects(raw) {
  const out = []; let depth = 0, str = false, start = 0;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (str) { if (c === '\\') i++; else if (c === '"') str = false; continue; }
    if (c === '"') str = true;
    else if (c === '{' || c === '[') { if (c === '{' && depth === 1) start = i; depth++; }
    else if (c === '}' || c === ']') { depth--; if (c === '}' && depth === 1) out.push([start, i]); }
  }
  return out;
}
const HINT_TEXT = /,\s*"hint":\s*\{[^\n]*\}(?=\s*\}$)/;
function writeHints(file, hints) {   // hints[i]: the hint object for question i, or null to leave it
  let raw = fs.readFileSync(file, 'utf8');
  const objs = objects(raw);
  for (let i = objs.length - 1; i >= 0; i--) {
    if (!hints[i]) continue;
    const [a, b] = objs[i];
    let obj = raw.slice(a, b + 1).replace(HINT_TEXT, '');
    const nl = obj.includes('\r\n') ? '\r\n' : obj.includes('\n') ? '\n' : '';
    const close = obj.match(/\s*\}$/)[0];
    obj = obj.slice(0, obj.length - close.length) + ',' + nl + `"hint":${nl ? ' ' : ''}` + JSON.stringify(hints[i]) + close;
    raw = raw.slice(0, a) + obj + raw.slice(b + 1);
  }
  JSON.parse(raw);   // never write a broken file
  /* Windows can lock a file for a moment (a server or virus scan reading it), so try a few times */
  for (let t = 0; ; t++) {
    try { fs.writeFileSync(file, raw); return; }
    catch (e) { if (t >= 20) throw e; const until = Date.now() + 150; while (Date.now() < until); }
  }
}

/* ---------- commands ---------- */
const lessonIds = () => JSON.parse(fs.readFileSync(path.join(ROOT, 'lessons.json'), 'utf8')).filter(l => l.quiz).map(l => l.id);
function run(cmd, args) {
  const redo = args.includes('--redo'), ids = args.filter(a => !a.startsWith('--'));
  const list = ids.length ? ids : lessonIds();
  const weak = []; let added = 0, bad = 0;
  for (const id of list) {
    const file = path.join(ROOT, 'quiz', id + '.json');
    const qs = JSON.parse(fs.readFileSync(file, 'utf8'));
    const src = { exam: sections(path.join(ROOT, 'short', id + '.txt')), notes: sections(path.join(ROOT, 'notes', id + '.txt')) };
    if (cmd === 'check') {
      const have = Object.fromEntries(Object.entries(src).map(([k, s]) => [k, new Set(s.flatMap(x => [x.head, ...x.lines]))]));
      qs.forEach((it, n) => {
        if (!it.hint) { bad++; console.log(`${id} #${n + 1}: no hint`); return; }
        for (const k of ['exam', 'notes']) (it.hint[k] || []).forEach(l => {
          if (!have[k].has(l)) { bad++; console.log(`${id} #${n + 1} ${k}: line not in the notes any more: ${l.slice(0, 70)}`); }
        });
      });
      continue;
    }
    const m = { exam: matcher(src.exam), notes: matcher(src.notes) };
    const out = qs.map((it, n) => {
      if (cmd === 'build' && it.hint && (!redo || it.hint.fixed)) return null;
      const h = {};
      if (it.hint?.tip) h.tip = it.hint.tip;   // a rebuild keeps the written tip
      for (const k of ['exam', 'notes']) { const r = m[k](it); if (r) h[k] = r.hint; }
      if (cmd === 'report') {
        /* weak: some other line of the same notes holds clearly more of the answer than the hint does */
        const shown = it.hint || h;
        for (const k of ['exam', 'notes']) {
          if (!shown[k] || it.hint?.fixed) continue;
          const c = cover(it, shown[k]);
          let alt = 0, where = null;
          src[k].forEach(s => s.lines.forEach(l => { if (solves(it, l)) return; const a = cover(it, [s.head, l]); if (a > alt) { alt = a; where = [s.head, l]; } }));
          if (alt - c >= 0.5 && alt >= 0.6) weak.push({ id, n: n + 1, k, gap: alt - c, it, hint: shown[k], where });
        }
        return null;
      }
      added++;
      return h;
    });
    if (cmd === 'build' && out.some(Boolean)) writeHints(file, out);
  }
  if (cmd === 'build') console.log(`hints written: ${added}`);
  if (cmd === 'check') { console.log(bad ? `${bad} problem(s)` : 'all hints ok'); process.exitCode = bad ? 1 : 0; }
  if (cmd === 'report') {
    weak.sort((x, y) => y.gap - x.gap);
    console.log(`${weak.length} hint(s) where another line fits the answer clearly better
`);
    weak.slice(0, +(process.env.N || 1e9)).forEach(w => console.log(`${w.id} #${w.n} ${w.k}
  Q: ${w.it.q.slice(0, 150)}
  A: ${w.it.options[w.it.answer].slice(0, 110)}
` +
      `  hint:  ${w.hint[0]} | ${w.hint.slice(1).map(l => l.slice(0, 60)).join(' / ')}
  maybe: ${w.where[0]} | ${w.where[1].slice(0, 120)}
`));
  }
}
function set(id, n, k, find) {
  const file = path.join(ROOT, 'quiz', id + '.json'), qs = JSON.parse(fs.readFileSync(file, 'utf8')), it = qs[n - 1];
  if (!it || !['exam', 'notes'].includes(k)) throw new Error('no such question or kind');
  const secs = sections(path.join(ROOT, k === 'exam' ? 'short' : 'notes', id + '.txt'));
  for (const sec of secs) {
    const li = sec.lines.findIndex(l => l.includes(find));
    if (li < 0) continue;
    const h = { ...(it.hint || {}), [k]: around(sec, li, it), fixed: true };
    writeHints(file, qs.map((_, i) => i === n - 1 ? h : null));
    return console.log(`${id} #${n} ${k}: ${sec.head}`);
  }
  throw new Error(`"${find}" is not in ${id} ${k}`);
}

/* ---------- tips: one short written nudge per question, shown before the notes ---------- */
/* what's wrong with a tip, if anything: missing, too long, or it gives the answer away */
const TIP_MAX = 160;
function tipProblems(it) {
  const tip = it.hint?.tip, out = [];
  if (!tip || !String(tip).trim()) return ['no tip'];
  if (tip.length > TIP_MAX) out.push(`too long (${tip.length} characters, max ${TIP_MAX})`);
  if (/\b(answer|correct option|hint:)/i.test(tip)) out.push('talks about "the answer" instead of the idea');
  const ans = it.options[it.answer], others = it.options.filter((_, i) => i !== it.answer);
  /* the answer's own words: in the right option but not in the question or any wrong option */
  const common = new Set(words(it.q + ' ' + others.join(' '))), have = new Set(words(tip));
  const own = [...new Set(words(ans))].filter(w => !common.has(w));
  if (own.length && own.filter(w => have.has(w)).length / own.length >= 0.6) out.push(`names the answer (${own.join(', ')})`);
  const an = nums(ans), qn = new Set([...nums(it.q), ...nums(it.code)]);
  if (an.length && an.some(n => !qn.has(n)) && an.every(n => nums(tip).includes(n))) out.push(`gives the answer's number (${an.join(', ')})`);
  for (const o of it.options) if (o.length >= 8 && tip.toLowerCase().includes(o.toLowerCase().replace(/\.$/, ''))) out.push('copies an option word for word');
  return out;
}
/* save tips from a JSON file: an array with one tip per question, in quiz order */
function tipsIn(id, from) {
  const file = path.join(ROOT, 'quiz', id + '.json'), qs = JSON.parse(fs.readFileSync(file, 'utf8'));
  const tips = JSON.parse(fs.readFileSync(from, 'utf8'));
  if (!Array.isArray(tips) || tips.length !== qs.length) throw new Error(`${id}: need ${qs.length} tips, got ${Array.isArray(tips) ? tips.length : 'no list'}`);
  writeHints(file, qs.map((it, i) => { const { tip, ...rest } = it.hint || {}; return { tip: String(tips[i] || '').trim(), ...rest }; }));
  console.log(`${id}: ${tips.length} tips saved`);
}
/* the same question in two lessons (a BSIT copy of a BSCS lesson, a pointers lesson) shares its tip */
function tipCopy() {
  const key = it => it.q + '\n' + it.options[it.answer], known = new Map(), all = lessonIds().map(id => {
    const file = path.join(ROOT, 'quiz', id + '.json');
    return { id, file, qs: JSON.parse(fs.readFileSync(file, 'utf8')) };
  });
  all.forEach(l => l.qs.forEach(it => { if (it.hint?.tip && !known.has(key(it))) known.set(key(it), it.hint.tip); }));
  let n = 0;
  for (const l of all) {
    const out = l.qs.map(it => {
      if (it.hint?.tip || !known.has(key(it))) return null;
      n++; const { tip, ...rest } = it.hint || {}; return { tip: known.get(key(it)), ...rest };
    });
    if (out.some(Boolean)) writeHints(l.file, out);
  }
  console.log(`tips copied: ${n}`);
}
function tipCheck(ids) {
  let bad = 0;
  for (const id of ids.length ? ids : lessonIds()) {
    JSON.parse(fs.readFileSync(path.join(ROOT, 'quiz', id + '.json'), 'utf8')).forEach((it, n) => {
      const p = tipProblems(it);
      if (p.length) { bad++; console.log(`${id} #${n + 1}: ${p.join('; ')}\n  Q: ${it.q.slice(0, 120)}\n  A: ${it.options[it.answer].slice(0, 80)}\n  tip: ${it.hint?.tip || ''}`); }
    });
  }
  console.log(bad ? `${bad} tip(s) to fix` : 'all tips ok');
  process.exitCode = bad ? 1 : 0;
}

const [cmd, ...args] = process.argv.slice(2);
if (cmd === 'set') set(args[0], +args[1], args[2], args[3]);
else if (cmd === 'tips') tipsIn(args[0], args[1]);
else if (cmd === 'tipcheck') tipCheck(args);
else if (cmd === 'tipcopy') tipCopy();
else if (['build', 'check', 'report'].includes(cmd)) run(cmd, args);
else { console.log('use: node tools/hints.js build|check|report [--redo] [id ...], set <id> <n> <exam|notes> "<words>", tips <id> <file.json>, tipcheck [id ...]'); process.exit(1); }
