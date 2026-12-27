const fileSaver = { async save({filename, data}) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([data], {type: 'text/plain;charset=utf-8'}));
  a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}};

const $ = id => document.getElementById(id);
let book, rendition, data, current, here, toc = [];
const marks = [];
const THEMES = [['#f4f6f3','#17231f'],['#f1e4c8','#3b2f1e'],['#0f1412','#cfd8d3']];
let set = {size:100, line:1.7, theme: matchMedia('(prefers-color-scheme: dark)').matches ? 2 : 0, scrolled:false};
try { Object.assign(set, JSON.parse(localStorage.getItem('rc-set'))); } catch(e) {}
const COLORS = ['#ff9500', '#9aad72', '#d49ac4', '#9a9a9a', '#4da3cc'];
let color = 0;
const bars = show => { $('top').hidden = $('bottom').hidden = !show; $('fontbox').hidden = $('lightbox').hidden = true; };
const FONTS = 'https://fonts.googleapis.com/css2?family=Noto+Serif&family=Noto+Serif+Devanagari&family=Noto+Serif+Bengali&family=Noto+Nastaliq+Urdu&display=swap';

function fail(msg){ $('panel').hidden = false; $('picked').textContent = msg; $('context').textContent = ''; }

let db, bookInfo;
const note = msg => $('note').textContent = msg;
const hex = async buf => [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map(b => b.toString(16).padStart(2,'0')).join('');

async function thumbnail(b){
  try {
    await b.loaded.cover;
    if (!b.cover) return '';
    const img = await createImageBitmap(await b.archive.getBlob(b.cover));
    const c = document.createElement('canvas');
    c.width = 240; c.height = Math.round(240 * img.height / img.width);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', .8);
  } catch(e) { return ''; }
}

$('file').onchange = async e => {
  const failed = [];
  for (const file of [...e.target.files]) {
    note('Adding ' + file.name + '…');
    let b;
    try {
      const buf = await file.arrayBuffer(), id = await hex(buf);
      if (await db.files.get(id)) continue;
      const old = await db.books.get(id);
      b = ePub(buf.slice(0));
      await b.ready;
      const m = await b.loaded.metadata;
      const info = {id, title: m.title || file.name, author: m.creator || '', cover: await thumbnail(b), lastOpened: Date.now(), progress: 0};
      await db.transaction('rw', db.books, db.files, async () => {
        await db.files.put({bookId: id, data: file});
        await db.books.put({...info, ...old, cover: info.cover || (old && old.cover) || ''});
      });
    } catch (err) {
      failed.push(file.name + (err.name === 'QuotaExceededError' ? ' (storage full)' : ''));
    } finally { if (b) b.destroy(); }
  }
  e.target.value = '';
  await shelf();
  note(failed.length ? 'Could not add: ' + failed.join(', ') : '');
};

function button(label, run, cls){
  const b = document.createElement('button');
  b.textContent = label; b.onclick = run; if (cls) b.className = cls;
  return b;
}

async function shelf(){
  const all = await db.books.toArray();
  const q = $('search').value.trim().toLocaleLowerCase(), key = $('sort').value;
  all.sort((a,b) => key === 'lastOpened' ? b.lastOpened - a.lastOpened : a[key].localeCompare(b[key]));
  $('shelf').textContent = '';
  all.filter(x => (x.title + ' ' + x.author).toLocaleLowerCase().includes(q)).forEach(x => {
    const card = document.createElement('article'); card.className = 'book';
    const cover = button(x.cover ? '' : x.title, () => openBook(x.id), x.cover ? 'cover pic' : 'cover');
    cover.setAttribute('aria-label', x.title); cover.dir = 'auto';
    if (x.cover) { const img = new Image(); img.src = x.cover; img.alt = x.title; cover.append(img); }
    const row = document.createElement('div');
    row.append(Math.round(x.progress) + '%', button('⋮', () => askRemove(x)));
    card.append(cover, row); $('shelf').append(card);
  });
  $('counts').textContent = await db.vocabulary.count() + ' words · ' + await db.sentences.count() + ' sentences';
  const last = all.slice().sort((a,b) => b.lastOpened - a.lastOpened)[0];
  $('resume').hidden = !last;
  if (last) $('resume').onclick = () => openBook(last.id);
  if (!all.length) note('Your shelf is empty. Tap Add books.');
}

function askRemove(x){
  const d = $('drawer'); d.textContent = '';
  const p = document.createElement('p'); p.dir = 'auto';
  p.textContent = 'Remove “' + x.title + '”? Collected words and sentences will be kept.';
  d.append(p, button('Remove book', async () => {
    await db.transaction('rw', db.books, db.files, async () => { await db.books.delete(x.id); await db.files.delete(x.id); });
    d.hidden = true; note(''); shelf();
  }), button('Cancel', () => d.hidden = true));
  d.hidden = false;
}

async function openBook(id, at){
  try {
    const file = await db.files.get(id);
    bookInfo = await db.books.get(id);
    if (!file) throw new Error('add its EPUB file again with Add books.');
    data = await file.data.arrayBuffer();
    marks.length = 0;
    (await db.vocabulary.where('bookId').equals(id).toArray()).forEach(r => marks.push({type:'underline', cfi:r.cfi, color:r.color}));
    (await db.sentences.where('bookId').equals(id).toArray()).forEach(r => marks.push({type:'highlight', cfi:r.cfi, color:r.color}));
    here = null; $('library').hidden = true; bars(false);
    await open(at || bookInfo.lastCfi);
    await db.books.update(id, {lastOpened: Date.now()});
  } catch (err) {
    $('library').hidden = false; note('This book could not be opened: ' + err.message);
  }
}

$('back').onclick = () => { close(); $('library').hidden = false; note(''); shelf(); };
$('search').oninput = $('sort').onchange = () => shelf();

async function open(cfi){
  if (book) book.destroy();
  $('view').textContent = ''; $('panel').hidden = true; current = null;
  book = ePub(data.slice(0));
  await book.ready;
  const meta = await book.loaded.metadata;
  toc = (await book.loaded.navigation).toc;
  $('title').textContent = meta.title || 'Untitled book';
  const [bg, ink] = THEMES[set.theme];
  document.body.style.background = bg; document.body.style.color = ink;
  const root = document.documentElement.style;
  root.setProperty('--bg', bg); root.setProperty('--ink', ink);
  root.setProperty('--bar', ['#e3e9e4','#e4d3ab','#1d2723'][set.theme]);
  $('mode').textContent = set.scrolled ? 'Page mode' : 'Scroll mode';
  // Pixel sizes: percentage sizes can break page layout on phones.
  rendition = book.renderTo('view', {width:$('view').clientWidth, height:$('view').clientHeight,
    flow: set.scrolled ? 'scrolled-doc' : 'paginated', spread:'none'});
  rendition.hooks.content.register(contents => {
    contents.document.querySelectorAll('p,li,h1,h2,h3,h4,blockquote').forEach(el => {
      if (!el.closest('[dir]')) el.dir = 'auto';
      if (/[\u0600-\u06FF]/.test(el.textContent)) el.style.lineHeight = '2.4';
    });
    // The book's own frame must not slide sideways either.
    contents.window.addEventListener('scroll', () => {
      if (set.scrolled) return;
      for (const e of [contents.document.scrollingElement, contents.document.body]) if (e && e.scrollLeft) e.scrollLeft = 0;
    });
    let x, y;
    contents.document.addEventListener('touchstart', e => { x = e.touches[0].screenX; y = e.touches[0].screenY; }, {passive:true});
    contents.document.addEventListener('touchend', e => {
      const dx = e.changedTouches[0].screenX - x, dy = e.changedTouches[0].screenY - y;
      if (!set.scrolled && !current && contents.window.getSelection().isCollapsed &&
          Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) dx < 0 ? rendition.next() : rendition.prev();
    });
    // Text moves when fonts or images arrive, so reposition the marks afterwards.
    const doc = contents.document;
    doc.fonts.addEventListener('loadingdone', redraw);
    contents.window.addEventListener('load', redraw);
    return contents.addStylesheet(FONTS).then(() => doc.fonts.ready).then(later);
  });
  rendition.themes.default({
    html:{background: bg + ' !important', margin:'0 !important', padding:'0 !important'},
    body:{'max-width':'none !important', 'margin':'0 !important', color: ink + ' !important', background: bg + ' !important'},
    'body, p, li, blockquote':{'font-family':"'Noto Serif','Noto Serif Devanagari','Noto Serif Bengali','Noto Nastaliq Urdu',serif !important",'line-height': set.line + ' !important'}
  });
  rendition.themes.fontSize(set.size + '%');
  rendition.on('click', e => {
    const win = e.view;
    if (current) { if (win.getSelection().isCollapsed) close(); return; }
    if (!win.getSelection().isCollapsed || e.target.closest('a')) return;
    const x = e.clientX + win.frameElement.getBoundingClientRect().left;
    const w = window.innerWidth;
    if (!set.scrolled && x < w * .3) rendition.prev();
    else if (!set.scrolled && x > w * .7) rendition.next();
    else bars($('top').hidden);
  });
  rendition.on('relocated', loc => {
    here = loc.start;
    showPlace();
    db.books.update(bookInfo.id, {lastCfi: here.cfi, progress: percent()});
  });
  rendition.on('selected', onSelect);
  rendition.on('rendered', later);
  rendition.on('relocated', later);
  await rendition.display(cfi);
  let timer;
  const box = rendition.manager.container;
  pageX = box.scrollLeft;
  box.addEventListener('scroll', () => {
    clearTimeout(timer);
    // While text is selected the page stays put.
    if (!set.scrolled && selecting()) { if (box.scrollLeft !== pageX) box.scrollLeft = pageX; }
    else timer = setTimeout(snap, 200);
  });
  marks.forEach(draw);
  locate(book, bookInfo);
}

// A page must start on a whole column; bring it back if it has drifted.
let pageX = 0;
const selecting = () => !!current || rendition.getContents().some(c => !c.window.getSelection().isCollapsed);
function snap(){
  const m = rendition && rendition.manager;
  if (!m || set.scrolled || !m.layout.delta || selecting()) return;
  const c = m.container, x = Math.round(c.scrollLeft / m.layout.delta) * m.layout.delta;
  if (Math.abs(x - c.scrollLeft) > 1) c.scrollLeft = x;
  pageX = c.scrollLeft;
}
function redraw(){
  snap();
  if (rendition && rendition.manager) rendition.views().forEach(v => v.pane && v.pane.render());
}
function later(){ [100, 600, 2000].forEach(ms => setTimeout(redraw, ms)); }

// Exact positions take a while for big books; they are worked out once and saved.
async function locate(b, info){
  try {
    if (info.locations) b.locations.load(info.locations);
    else {
      await b.locations.generate(1200);
      if (b !== book) return;
      info.locations = b.locations.save();
      await db.books.update(info.id, {locations: info.locations});
    }
    showPlace();
  } catch (e) {}
}
function percent(){
  if (book.locations.length()) return 100 * book.locations.percentageFromCfi(here.cfi);
  return Math.min(100, 100 * (here.index + here.displayed.page / here.displayed.total) / book.spine.length);
}
function chapterName(){
  const all = [], walk = l => l.forEach(t => { all.push(t); walk(t.subitems || []); });
  walk(toc);
  const hit = all.find(t => t.href.split('#')[0].endsWith(here.href.split('/').pop()));
  return hit ? hit.label.trim() : 'Chapter ' + (here.index + 1);
}
function showPlace(){
  if (!here || !book) return;
  const pc = percent(), shown = (book.locations.length() ? '' : '≈') + pc.toFixed(1) + '%';
  let name = chapterName();
  if (name.length > 22) name = name.slice(0, 21) + '…';
  $('status').textContent = new Date().toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'}) + ' · ' + name +
    (set.scrolled ? '' : ' (' + here.displayed.page + '/' + here.displayed.total + ')') + ' · ' + shown;
  $('pct').textContent = shown; $('slider').value = pc;
  markState();
}
setInterval(showPlace, 30000);

// Apply a settings change and return to the same place.
async function change(edit){
  edit();
  try { localStorage.setItem('rc-set', JSON.stringify(set)); } catch(e) {}
  if (data) await open(here && here.cfi);
}

// Sentence(s) around the selection, taken from its paragraph.
function sentenceAround(range){
  let el = range.startContainer.parentElement;
  el = el.closest('p,li,blockquote,h1,h2,h3,h4,div') || el;
  const before = range.cloneRange();
  before.selectNodeContents(el);
  before.setEnd(range.startContainer, range.startOffset);
  const start = before.toString().length, end = start + range.toString().length;
  const text = el.textContent;
  if (!window.Intl || !Intl.Segmenter) return text.trim();
  return [...new Intl.Segmenter(undefined, {granularity:'sentence'}).segment(text)]
    .filter(s => s.index < end && s.index + s.segment.length > start)
    .map(s => s.segment).join('').trim();
}

function onSelect(cfi, contents){
  const sel = contents.window.getSelection();
  if (!sel.rangeCount || !sel.toString().trim()) return;
  const range = sel.getRangeAt(0);
  current = {cfi, text: sel.toString().trim(), context: sentenceAround(range), contents};
  $('picked').textContent = '';
  bars(false);
  const box = $('panel'); box.hidden = false;
  // Below the selection if it fits, because Android's own menu usually sits above.
  const r = range.getBoundingClientRect(), f = contents.window.frameElement.getBoundingClientRect();
  let top = f.top + r.bottom + 36;
  if (top + box.offsetHeight > innerHeight) top = f.top + r.top - box.offsetHeight - 64;
  box.style.top = Math.max(8, top) + 'px';
  box.style.left = Math.max(2, Math.min(f.left + r.left, innerWidth - box.offsetWidth - 2)) + 'px';
}

function draw(m){
  const c = m.color || 0;
  if (m.type === 'underline') rendition.annotations.add(m.type, m.cfi, {}, null, 'u' + c, {});
  else rendition.annotations.add(m.type, m.cfi, {}, null, 'rc-highlight', {fill: COLORS[c], 'fill-opacity':'0.38'});
}

function close(){
  if (current) current.contents.window.getSelection().removeAllRanges();
  current = null; $('panel').hidden = true;
}

async function collect(type){
  if (!current) return;
  const {cfi, text, context} = current;
  if (type === 'underline' && /\s/.test(text)) {
    $('picked').textContent = 'Select only one word to underline, or use Highlight sentence.';
    return;
  }
  const rec = {id: crypto.randomUUID(), bookId: bookInfo.id, title: bookInfo.title, author: bookInfo.author,
    chapter: here ? here.index + 1 : '', cfi, color, createdAt: Date.now(), notes: ''};
  try {
    if (type === 'underline') await db.vocabulary.add({...rec, word: text, context, status: 'New',
      normalized: text.normalize('NFC').toLocaleLowerCase().replace(/^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, '')});
    else await db.sentences.add({...rec, text, textKey: text.normalize('NFC').replace(/\s+/g, ' ')});
  } catch (err) {
    $('picked').textContent = err.name === 'ConstraintError' ? 'Already saved from this book.' : 'Could not save: ' + err.message;
    return;
  }
  const m = {type, cfi, color}; marks.push(m); draw(m);
  close();
}

$('word').onclick = () => collect('underline');
$('sent').onclick = () => collect('highlight');
$('cancel').onclick = close;
$('copy').onclick = async () => {
  if (!current) return;
  try { await navigator.clipboard.writeText(current.text); close(); }
  catch (e) { $('picked').textContent = 'Copy is blocked here. Use your phone’s Copy menu.'; }
};
COLORS.forEach((c, i) => {
  const b = button('', () => { color = i; [...$('colors').children].forEach((x, n) => x.classList.toggle('on', n === i)); }, i ? 'dot' : 'dot on');
  b.style.background = c; b.setAttribute('aria-label', 'Colour ' + (i + 1)); $('colors').append(b);
});
$('font').onclick = () => { $('lightbox').hidden = true; $('fontbox').hidden = !$('fontbox').hidden; };
$('bright').onclick = () => { $('fontbox').hidden = true; $('lightbox').hidden = !$('lightbox').hidden; };
$('light').value = set.dim || 0; $('dim').style.opacity = (set.dim || 0) / 100;
$('light').oninput = () => {
  set.dim = +$('light').value; $('dim').style.opacity = set.dim / 100;
  try { localStorage.setItem('rc-set', JSON.stringify(set)); } catch(e) {}
};
$('slider').onchange = () => {
  if (!book) return;
  const f = $('slider').value / 100;
  const target = book.locations.length() ? book.locations.cfiFromPercentage(f)
    : book.spine.get(Math.min(book.spine.length - 1, Math.floor(f * book.spine.length))).href;
  rendition.display(target);
};
$('prev').onclick = () => { close(); rendition && rendition.prev(); };
$('next').onclick = () => { close(); rendition && rendition.next(); };
$('toc').onclick = () => {
  const d = $('drawer'); d.textContent = '';
  const add = (label, run) => { const b = document.createElement('button'); b.textContent = label; b.dir = 'auto';
    b.onclick = () => { d.hidden = true; run && run(); }; d.append(b); };
  add('Close');
  const walk = list => list.forEach(t => { add(t.label.trim(), () => { bars(false); rendition.display(t.href); }); walk(t.subitems || []); });
  walk(toc); d.hidden = false;
  db.bookmarks.where('bookId').equals(bookInfo.id).sortBy('createdAt').then(list => {
    const first = d.children[1] || null;
    if (list.length) d.insertBefore(el('strong', 'Bookmarks'), first);
    list.forEach(m => {
      const row = el('div', ''); row.className = 'bar';
      const go = button(m.title, () => { d.hidden = true; bars(false); rendition.display(m.cfi); }); go.style.flex = '1';
      const del = button('✕', async () => { await db.bookmarks.delete(m.id); row.remove(); markState(); }); del.style.width = 'auto'; del.setAttribute('aria-label', 'Delete bookmark');
      row.append(go, del); d.insertBefore(row, first);
    });
    if (list.length) d.insertBefore(el('strong', 'Contents'), first);
  });
};
$('smaller').onclick = () => change(() => set.size = Math.max(70, set.size - 10));
$('bigger').onclick = () => change(() => set.size = Math.min(200, set.size + 10));
$('spacing').onclick = () => change(() => set.line = set.line >= 2.3 ? 1.4 : +(set.line + .3).toFixed(1));
$('theme').onclick = () => change(() => set.theme = (set.theme + 1) % 3);
$('mode').onclick = () => change(() => set.scrolled = !set.scrolled);
window.addEventListener('resize', () => rendition && rendition.resize($('view').clientWidth, $('view').clientHeight));

let kind = 'vocabulary', shown = [];
const norm = t => t.normalize('NFC').toLocaleLowerCase().replace(/^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, '');
function el(tag, text){ const e = document.createElement(tag); e.textContent = text; e.dir = 'auto'; return e; }

async function showList(){
  const words = kind === 'vocabulary', all = await db[kind].toArray();
  $('listname').textContent = words ? 'Words' : 'Sentences';
  $('add').hidden = $('bystatus').hidden = !words;
  const chosen = $('bybook').value, titles = new Map(all.map(r => [r.bookId, r.title || 'Added by hand']));
  $('bybook').textContent = ''; $('bybook').add(new Option('All books', ''));
  titles.forEach((t, id) => $('bybook').add(new Option(t, id)));
  $('bybook').value = titles.has(chosen) ? chosen : '';
  const q = $('find').value.trim().toLocaleLowerCase(), main = r => r.word || r.text;
  const rows = all.filter(r => (!$('bybook').value || r.bookId === $('bybook').value) &&
    (!words || !$('bystatus').value || r.status === $('bystatus').value) &&
    [main(r), r.meaning, r.notes, r.context, r.author].join(' ').toLocaleLowerCase().includes(q));
  rows.sort((a, b) => $('order').value === 'az' ? main(a).localeCompare(main(b)) : b.createdAt - a.createdAt);
  shown = rows;
  const box = $('items'); box.textContent = '';
  if (!rows.length) box.append(el('p', 'Nothing here yet.'));
  rows.forEach(r => {
    const item = el('div', ''); item.className = 'item';
    item.append(el('strong', main(r)));
    if (r.meaning) item.append(el('p', r.meaning));
    if (words && r.context) item.append(el('p', r.context));
    item.append(el('small', [r.title, r.chapter && 'section ' + r.chapter, new Date(r.createdAt).toLocaleDateString(), words && r.status].filter(Boolean).join(' · ')));
    const bar = el('div', ''); bar.className = 'bar';
    bar.append(button('Edit', () => edit(r)));
    if (r.cfi) bar.append(button('Go to passage', async () => {
      if (!await db.files.get(r.bookId)) return alertBox('Add this book’s EPUB file again to open the passage.');
      $('list').hidden = true; openBook(r.bookId, r.cfi);
    }));
    item.append(bar); box.append(item);
  });
}

function alertBox(msg){
  const d = $('drawer'); d.textContent = '';
  d.append(el('p', msg), button('Close', () => d.hidden = true)); d.hidden = false;
}

function edit(r){
  const words = kind === 'vocabulary', d = $('drawer'), inputs = {};
  d.textContent = '';
  const keys = words ? [...(r.id ? [] : ['word']), 'meaning', 'pronunciation', 'synonyms', 'antonyms', 'context', 'notes'] : ['notes'];
  keys.forEach(k => {
    const label = el('label', k[0].toUpperCase() + k.slice(1));
    const f = document.createElement(k === 'word' ? 'input' : 'textarea'); f.value = r[k] || ''; f.dir = 'auto';
    inputs[k] = f; label.append(f); d.append(label);
  });
  if (words) {
    const sel = inputs.status = document.createElement('select'); sel.setAttribute('aria-label', 'Status');
    ['New', 'Learning', 'Known'].forEach(v => sel.add(new Option(v)));
    sel.value = r.status || 'New'; d.append(sel);
  }
  d.append(button('Save', async () => {
    const rec = {...r};
    for (const k in inputs) rec[k] = inputs[k].value.trim();
    if (!r.id) {
      if (!rec.word) return inputs.word.focus();
      Object.assign(rec, {id: crypto.randomUUID(), bookId: 'manual', normalized: norm(rec.word), createdAt: Date.now()});
    }
    try { await db[kind].put(rec); } catch (e) { return alertBox(e.name === 'ConstraintError' ? 'That word is already in your list.' : 'Could not save: ' + e.message); }
    d.hidden = true; showList();
  }), button('Cancel', () => d.hidden = true));
  if (r.id) {
    const del = button('Delete', async () => {
      if (del.textContent === 'Delete') return del.textContent = 'Tap again to delete';
      await db[kind].delete(r.id); d.hidden = true; showList();
    });
    d.append(del);
  }
  d.hidden = false;
}

const openList = k => { kind = k; $('find').value = ''; $('bybook').value = ''; $('list').hidden = false; showList(); };
$('words').onclick = () => openList('vocabulary');
$('sentences').onclick = () => openList('sentences');
$('listback').onclick = () => { $('list').hidden = true; shelf(); };
$('add').onclick = () => edit({});
$('find').oninput = $('bybook').onchange = $('bystatus').onchange = $('order').onchange = () => showList();

// Exports the entries currently shown, so the search and filters apply.
async function exportList(type){
  try {
    const downloads = fileSaver;
    if (!downloads) return alertBox('Saving files isn’t available in this view.');
    if (!shown.length) return alertBox('There is nothing to export.');
    const words = kind === 'vocabulary', tab = type === 'txt';
    const head = words ? ['ID','Word','Meaning','Pronunciation','Synonyms','Antonyms','Example','Book','Author','Chapter','Location','Date','Notes']
      : ['ID','Sentence','Book','Author','Chapter','Location','Date','Notes'];
    const rows = shown.map(r => {
      const end = [r.title, r.author, r.chapter, r.cfi, new Date(r.createdAt).toLocaleDateString('en-CA'), r.notes];
      return words ? [r.id, r.word, r.meaning, r.pronunciation, r.synonyms, r.antonyms, r.context, ...end] : [r.id, r.text, ...end];
    });
    const cell = v => {
      let t = String(v ?? '');
      if (tab) t = t.replace(/[\t\r\n]+/g, ' ');
      return !tab || t.includes('"') ? '"' + t.replace(/"/g, '""') + '"' : t;
    };
    const line = r => r.map(cell).join(tab ? '\t' : ',');
    // TXT carries Anki's import settings; CSV has a header row and a BOM for spreadsheets.
    const data = tab ? ['#separator:tab', '#html:false', '#columns:' + head.join('\t'), ...rows.map(line)].join('\n')
      : '\uFEFF' + [head, ...rows].map(line).join('\r\n');
    await downloads.save({filename: (words ? 'vocabulary' : 'sentences') + '.' + type, data});
  } catch (e) { alertBox('The file was not saved: ' + (e.message || e.code)); }
}
$('csv').onclick = () => exportList('csv');
$('txt').onclick = () => exportList('txt');

const findMark = () => db.bookmarks.where('bookId').equals(bookInfo.id).filter(m => m.cfi === here.cfi).first();
async function markState(){
  if (here && bookInfo) $('star').textContent = await findMark() ? '★' : '☆';
}
$('star').onclick = async () => {
  if (!here) return;
  try {
    const old = await findMark();
    if (old) await db.bookmarks.delete(old.id);
    else await db.bookmarks.add({id: crypto.randomUUID(), bookId: bookInfo.id, cfi: here.cfi, createdAt: Date.now(),
      title: chapterName() + ' · ' + percent().toFixed(1) + '%'});
    await markState();
  } catch (e) { alertBox('The bookmark was not saved: ' + e.message); }
};

$('stats').onclick = async () => {
  const [books, words, sentences, bookmarks] = await Promise.all(['books','vocabulary','sentences','bookmarks'].map(t => db[t].toArray()));
  const week = Date.now() - 7 * 864e5, recent = list => list.filter(r => r.createdAt > week).length;
  const d = $('drawer'); d.textContent = '';
  d.append(button('Close', () => d.hidden = true), el('h2', 'Dashboard'),
    el('p', 'Books: ' + books.length + ' · reading: ' + books.filter(b => b.progress > 0 && b.progress < 99).length + ' · finished: ' + books.filter(b => b.progress >= 99).length),
    el('p', 'Words: ' + words.length + ' (' + ['New','Learning','Known'].map(s => s + ' ' + words.filter(w => w.status === s).length).join(', ') + ')'),
    el('p', 'Sentences: ' + sentences.length + ' · bookmarks: ' + bookmarks.length),
    el('p', 'Added in the last 7 days: ' + recent(words) + ' words, ' + recent(sentences) + ' sentences'),
    el('h3', 'By book'));
  books.sort((a, b) => b.lastOpened - a.lastOpened).forEach(b => d.append(el('p', b.title + ': ' + Math.round(b.progress || 0) + '%, ' +
    words.filter(w => w.bookId === b.id).length + ' words, ' + sentences.filter(r => r.bookId === b.id).length + ' sentences')));
  d.hidden = false;
};

$('backup').onclick = async () => {
  try {
    const downloads = fileSaver;
    if (!downloads) return note('Saving files isn’t available in this view.');
    const out = {app: 'read-and-collect', version: 1, created: new Date().toISOString(), preferences: set,
      books: (await db.books.toArray()).map(({locations, ...b}) => b),
      vocabulary: await db.vocabulary.toArray(), sentences: await db.sentences.toArray(), bookmarks: await db.bookmarks.toArray()};
    await downloads.save({filename: 'read-and-collect-' + out.created.slice(0, 10) + '.json', data: JSON.stringify(out, null, 1)});
    note('Backup made: ' + out.vocabulary.length + ' words, ' + out.sentences.length + ' sentences.');
  } catch (e) { note('Backup was not saved: ' + (e.message || e.code)); }
};

$('restore').onchange = async e => {
  const file = e.target.files[0]; e.target.value = '';
  if (!file) return;
  try {
    const d = JSON.parse(await file.text());
    if (d.app !== 'read-and-collect') throw new Error('this is not a Read & Collect backup.');
    let added = 0;
    for (const name of ['books', 'vocabulary', 'sentences', 'bookmarks']) {
      for (const r of d[name] || []) {
        if (!r || typeof r.id !== 'string') continue;
        if (name === 'books') Object.assign(r, {title: String(r.title || ''), author: String(r.author || ''),
          cover: String(r.cover || '').startsWith('data:image/') ? r.cover : ''});
        // Existing entries are kept as they are.
        try { await db[name].add(r); if (name !== 'books') added++; } catch (err) { if (err.name !== 'ConstraintError') throw err; }
      }
    }
    await shelf();
    note('Restored ' + added + ' new entries.');
  } catch (err) { note('Could not restore: ' + err.message); }
};

(async () => {
  try {
    db = new Dexie('readcollect');
    db.version(1).stores({books:'id', files:'bookId', vocabulary:'id,&[bookId+normalized],bookId',
      sentences:'id,&[bookId+textKey],bookId', bookmarks:'id,bookId', settings:'key'});
    await db.open();
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    await shelf();
  } catch (err) { note('Storage or a library failed to load. Check your internet and reload.'); }
})();

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => note('Offline setup failed.'));
window.addEventListener('offline', () => note('You are offline. Your books and words still work.'));
window.addEventListener('online', () => note(''));
