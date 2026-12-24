'use strict';

/* =========================================================
   Importar comprovante (Pix, transferência, boleto pago, fatura…)
   Você escolhe a foto, o print ou o PDF; o app lê valor, data e nome
   e pergunta: é uma conta que já está aqui (marca como paga) ou é nova?
   - PDF: texto lido com pdf.js; foto/print: leitura de texto (OCR) com Tesseract.
   - Tudo roda no próprio aparelho (precisa de internet só para baixar o leitor).
   - O arquivo não é guardado no app (para não lotar a memória); o nome vai nas observações.
   Usa as funções e o estado globais de app.js, cards.js e quick.js.
   ========================================================= */

const RC_PDFJS = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/';
const RC_TESSERACT = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';

function rcLoadScript(src) {
  return new Promise((res, rej) => {
    if ([...document.scripts].some((s) => s.src === src && s.dataset.ok)) return res();
    const s = document.createElement('script'); s.src = src;
    s.onload = () => { s.dataset.ok = '1'; res(); };
    s.onerror = () => rej(new Error('Sem internet para ler o comprovante'));
    document.head.appendChild(s);
  });
}

async function rcOcr(img, progress) {
  await rcLoadScript(RC_TESSERACT);
  const r = await Tesseract.recognize(img, 'por', { logger: (m) => m.status === 'recognizing text' && progress?.(Math.round(m.progress * 100)) });
  return r.data.text || '';
}

async function rcPdfText(file, progress) {
  await rcLoadScript(RC_PDFJS + 'pdf.min.js');
  pdfjsLib.GlobalWorkerOptions.workerSrc = RC_PDFJS + 'pdf.worker.min.js';
  const doc = await pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise;
  let text = '';
  for (let i = 1; i <= Math.min(doc.numPages, 3); i++) {
    const c = await (await doc.getPage(i)).getTextContent();
    text += c.items.map((x) => x.str + (x.hasEOL ? '\n' : ' ')).join('') + '\n';
  }
  if (text.replace(/\s/g, '').length > 30) return text;
  // PDF escaneado (só imagem): desenha a 1ª página e lê como foto
  const page = await doc.getPage(1); const vp = page.getViewport({ scale: 2 });
  const cv = document.createElement('canvas'); cv.width = vp.width; cv.height = vp.height;
  await page.render({ canvasContext: cv.getContext('2d'), viewport: vp }).promise;
  return rcOcr(cv, progress);
}

async function rcRead(file, progress) {
  if (/pdf/i.test(file.type) || /\.pdf$/i.test(file.name)) return rcPdfText(file, progress);
  if (/^image\//.test(file.type) || /\.(jpe?g|png|heic|webp)$/i.test(file.name)) return rcOcr(file, progress);
  return '';
}

/* ---------- O que dá para tirar do texto ---------- */
const RC_MONTHS = { jan: 1, fev: 2, mar: 3, abr: 4, mai: 5, jun: 6, jul: 7, ago: 8, set: 9, out: 10, nov: 11, dez: 12 };
const rcNorm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const RC_STOP = new Set(['ltda', 'eireli', 'epp', 'me', 'mei', 'sa', 'da', 'de', 'do', 'das', 'dos', 'e', 'comercio', 'servicos', 'industria', 'conta', 'pagamento', 'pagamentos', 'fatura', 'compra']);

function rcParse(text) {
  const t = rcNorm(text).replace(/\s+/g, ' ');
  const amounts = []; const seen = new Set();
  const add = (s, strong) => {
    const c = parseMoney(s.replace(/\s/g, ''));
    if (!(c > 0 && c < 1e10)) return;
    if (!seen.has(c)) { seen.add(c); amounts.push({ cents: c, strong }); } else if (strong) amounts.find((a) => a.cents === c).strong = true;
  };
  const AMT = '(\\d{1,3}(?:[.\\s]?\\d{3})*,\\d{2})';
  const grab = (words) => [...t.matchAll(new RegExp(`(?:${words})[^0-9]{0,30}?(?:r\\s?[$s5]\\s*)?${AMT}`, 'g'))].map((m) => parseMoney(m[1].replace(/\s/g, ''))).filter((c) => c > 0);
  const paid = grab('valor\\s+(?:total\\s+)?pago|total\\s+pago|valor\\s+cobrado|valor\\s+do\\s+pagamento|valor\\s+debitado|valor\\s+total|total\\s+a\\s+pagar|valor\\s+a\\s+pagar|valor\\s+do\\s+documento|valor\\s+da\\s+fatura|valor\\s+do\\s+boleto');
  paid.forEach((c) => add(centsToInput(c), true));
  for (const m of t.matchAll(new RegExp(`valor[^0-9]{0,25}${AMT}`, 'g'))) add(m[1], true);
  for (const m of t.matchAll(new RegExp(`r\\s?[$s5]\\s*${AMT}`, 'g'))) add(m[1], false);

  const dates = new Set();
  for (const m of t.matchAll(/(\d{2})\/(\d{2})\/(\d{4})/g)) dates.add(`${m[3]}-${m[2]}-${m[1]}`);
  for (const m of t.matchAll(/(\d{1,2})\s*(?:de\s+)?(jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez)[a-z]*\.?\s*(?:de\s+)?(\d{4})/g)) dates.add(`${m[3]}-${pad(RC_MONTHS[m[2]])}-${pad(m[1])}`);
  const ok = (d) => !Number.isNaN(Date.parse(d)) && d >= '2020-01-01';
  const pastDates = [...dates].filter((d) => ok(d) && d <= addDaysISO(todayISO(), 1)).sort().reverse();
  const dueM = t.match(/(?:vencimento|vence em|pague ate|pagar ate|data limite)[^0-9]{0,20}(\d{2})\/(\d{2})\/(\d{4})/);
  const due = dueM && ok(`${dueM[3]}-${dueM[2]}-${dueM[1]}`) ? `${dueM[3]}-${dueM[2]}-${dueM[1]}` : '';

  return {
    text: t, raw: String(text || ''), amounts, dates: pastDates, due,
    payee: rcPayee(text),
    pix: /\bpix\b/.test(t),
    income: /(pix recebido|voce recebeu|recebeu um pix|transferencia recebida|credito em conta|deposito recebido)/.test(t),
    kind: rcKind(t),
  };
}

/** Nome de quem recebeu (destino / favorecido / para…). */
function rcPayee(text) {
  const raw = String(text || '').replace(/\r/g, '');
  const stop = /^(cpf|cnpj|chave|institui|banco|ag[eê]ncia|conta|valor|data|tipo|id|autentica|c[oó]digo|documento|\*|r\$)/i;
  const clean = (s) => s.replace(/\s{2,}\d[\d./\s-]*.*$/, '').replace(/\s+\d{2}\.\d{3}\.\d{3}\/.*$/, '').replace(/^(nome|raz[aã]o social)\s*:?\s*/i, '')
    .replace(/\s+(cpf|cnpj|chave|institui[cç][aã]o|banco)\b.*$/i, '').replace(/[•*]+/g, '').trim();
  const lines = raw.split('\n').map((l) => l.trim()).filter(Boolean);
  const head = /^(destino|para|favorecido|recebedor|benefici[aá]rio|quem recebeu|dados do recebedor|pago a|transferido para|enviado para|estabelecimento)\b/i;
  for (let i = 0; i < lines.length; i++) {
    if (!head.test(lines[i])) continue;
    const same = clean(lines[i].replace(head, '').replace(/^\s*:?\s*/, ''));
    if (same.length >= 3 && /[a-zà-ú]{2}/i.test(same) && !stop.test(same)) return rcTitle(same);
    for (let j = i + 1; j < Math.min(lines.length, i + 4); j++) {
      const c = clean(lines[j]);
      if (c.length >= 3 && /[a-zà-ú]{3}/i.test(c) && !stop.test(c) && !head.test(c)) return rcTitle(c);
    }
  }
  const m = raw.replace(/\s+/g, ' ').match(/(?:destino|favorecido|recebedor|benefici[aá]rio|para)\s*:?\s*(?:nome\s*:?\s*)?([A-ZÀ-Úa-zà-ú][A-ZÀ-Úa-zà-ú0-9.&' -]{2,60}?)(?=\s+(?:cpf|cnpj|chave|institui|banco|ag[eê]ncia|conta|valor|data)\b|$)/i);
  return m ? rcTitle(clean(m[1])) : '';
}
const rcTitle = (s) => (s === s.toUpperCase() ? s.toLowerCase().replace(/(^|\s)(\S)/g, (x, a, b) => a + b.toUpperCase()).replace(/\s(D[aeo]s?|E)\b/g, (x) => x.toLowerCase()) : s).slice(0, 80);

/** 'receipt' (comprovante: já pago), 'bill' (conta a pagar: boleto, fatura) ou 'unknown'. */
const RC_RECEIPT_RE = /comprovante|pagamento (?:efetuado|realizado|agendado|confirmado)|transferencia (?:efetuada|realizada|enviada|recebida)|pix (?:enviado|realizado|efetuado|recebido)|autenticacao|valor pago|total pago|data do pagamento|pago em \d|id da transacao|\be2e\b|endtoend|codigo da transacao|recibo/g;
const RC_BILL_RE = /vencimento|pague ate|pagar ate|data limite|fatura|nota fiscal|danfe|linha digitavel|nosso numero|ficha de compensacao|sacado|consumo|kwh|leitura atual|conta de (?:energia|agua|luz)|boleto|valor a pagar|total a pagar/g;
function rcKind(t) {
  const r = (t.match(RC_RECEIPT_RE) || []).length; const b = (t.match(RC_BILL_RE) || []).length;
  if (r >= 2 && r >= b / 2) return 'receipt';
  if (b >= 2 && r === 0) return 'bill';
  if (b >= 4 && r <= 1) return 'bill';
  if (r >= 1 && b <= 1) return 'receipt';
  return 'unknown';
}

/** Categoria pelo nome de quem recebeu (mesmas palavras do lançamento rápido). */
function rcGuessCategory(name, type) {
  const txt = ` ${rcNorm(name).replace(/[^a-z0-9]+/g, ' ')} `;
  const valid = (id) => state.categories.some((c) => c.id === id && c.type === type);
  for (const [id, words] of QUICK_KEYWORDS) {
    if (valid(id) && words.split(' ').some((w) => txt.includes(` ${w} `))) return id;
  }
  // mesma pessoa/loja já lançada antes? usa a categoria da última vez
  const words = rcWords(name);
  if (words.length) {
    const prev = [...state.transactions].reverse().find((t) => t.type === type && words.some((w) => rcNorm(t.description).includes(w)));
    if (prev) return prev.categoryId;
  }
  return (state.categories.find((c) => c.type === type && /outros|extra/i.test(c.name)) || state.categories.find((c) => c.type === type))?.id || '';
}
const rcWords = (s) => rcNorm(s).split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !RC_STOP.has(w));

/* ---------- Contas que podem ser deste comprovante ---------- */
const rcDays = (a, b) => Math.abs((Date.parse(a) - Date.parse(b)) / 864e5);

function rcCandidates() {
  const today = todayISO();
  const bills = state.transactions.filter((t) => !t.paid && !t.cardId && rcDays(t.date, today) <= 75)
    .map((t) => ({ id: 'tx:' + t.id, tx: t, type: t.type, name: t.description || catById(t.categoryId).name, sub: catById(t.categoryId).name, cents: t.amount, date: t.date }));
  const invs = allInvoices().filter((i) => !i.paid && rcDays(i.dueISO, today) <= 75)
    .map((i) => ({ id: 'inv:' + invoiceKey(i.card.id, i.dueISO), inv: i, type: 'expense', name: `Fatura ${cardLabel(i.card)}`, sub: `${i.items.length} compra${i.items.length === 1 ? '' : 's'}`, cents: i.total, date: i.dueISO, words: [...rcWords(i.card.name), 'fatura', 'cartao'] }));
  return [...bills, ...invs];
}

function rcScore(c, info) {
  let score = 0; const why = [];
  const exact = info.amounts.find((a) => a.cents === c.cents);
  if (exact) { score += exact.strong ? 55 : 45; why.push('valor igual'); }
  else if (c.type === 'expense' && info.amounts.some((a) => a.cents > c.cents && a.cents <= c.cents * 1.2) && c.date < (info.dates[0] || todayISO())) { score += 35; why.push('valor + juros (atrasada)'); }
  else if (info.amounts.some((a) => Math.abs(a.cents - c.cents) <= Math.max(100, c.cents * 0.02))) { score += 15; why.push('valor parecido'); }
  const words = c.words || rcWords(c.name);
  const hits = words.filter((w) => info.text.includes(w));
  if (hits.length) { score += Math.round(35 * Math.min(1, hits.length / Math.min(words.length, 2))); why.push('nome confere'); }
  if (info.dates.length) {
    const d = Math.min(...info.dates.map((x) => rcDays(x, c.date)));
    if (d <= 3) { score += 15; why.push('data próxima'); } else if (d <= 10) score += 7;
  }
  if (info.income !== (c.type === 'income')) score -= 25;
  return { c, score, why };
}

/** Lançamento já pago, parecido (mesmo valor, até 3 dias): evita lançar duas vezes. */
function rcDuplicate(info, cents) {
  if (!cents) return null;
  const date = info.dates[0] || todayISO();
  return state.transactions.find((t) => t.paid && t.amount === cents && rcDays(t.paidDate || t.date, date) <= 3) || null;
}

/* ---------- Telas ---------- */
function openReceiptFlow() {
  openModal(`<h2>📎 Importar comprovante</h2>
    <p class="muted" style="margin-top:-6px">Escolha a foto, o print ou o PDF do comprovante (Pix, transferência, boleto pago, fatura…).
      O app lê o valor, a data e o nome, e pergunta se é uma conta que já está aqui ou uma conta nova.</p>
    <label class="btn primary rc-pick">📄 Escolher comprovante<input type="file" id="rcFile" accept="image/*,application/pdf" hidden></label>
    <div class="modal-actions"><span class="spacer"></span><button class="btn" value="cancel" formnovalidate>Cancelar</button></div>`,
  () => false, () => $('#rcFile').addEventListener('change', (e) => e.target.files.length && rcAnalyze(e.target.files[0])));
}

async function rcAnalyze(file) {
  openModal(`<h2>📄 Lendo o comprovante…</h2>
    <p class="muted">${esc(file.name)}</p><div class="rc-loading"><div class="rc-bar" style="width:8%"></div></div>
    <p class="muted" style="font-size:13px">Procurando valor, data e nome. Na primeira vez pode demorar um pouco (baixa o leitor).</p>
    <div class="modal-actions"><span class="spacer"></span><button class="btn" value="cancel" formnovalidate>Cancelar</button></div>`, () => {});
  let info = { text: '', raw: '', amounts: [], dates: [], due: '', payee: '', pix: false, income: false, kind: 'unknown' }; let failed = '';
  try {
    const text = await rcRead(file, (p) => { const bar = $('.rc-bar', modalForm); if (bar) bar.style.width = Math.max(8, p) + '%'; });
    info = rcParse(text);
  } catch (e) { failed = e.message || 'Não consegui ler o arquivo'; }
  if (!modal.open || !$('.rc-loading', modalForm)) return; // cancelou
  info.file = file.name; info.failed = failed;
  rcPick(info);
}

function rcPick(info, q = '') {
  const cands = rcCandidates();
  const ranked = cands.map((c) => rcScore(c, info)).filter((r) => r.score >= 20).sort((a, b) => b.score - a.score).slice(0, 6);
  const nq = rcNorm(q).trim();
  const list = nq ? cands.filter((c) => rcNorm(`${c.name} ${c.sub} ${money(c.cents)} ${centsToInput(c.cents)}`).includes(nq)).slice(0, 12).map((c) => ({ c, why: [] }))
    : ranked.length ? ranked : [];
  const cmap = new Map(cands.map((c) => [c.id, c]));
  const main = info.amounts.find((a) => a.strong)?.cents ?? info.amounts[0]?.cents ?? 0;
  const read = [info.payee && `<b>${esc(info.payee)}</b>`, main && `<b>${money(main)}</b>`, info.dates[0] && fmtDate(info.dates[0]), info.kind === 'bill' && info.due && `vence ${fmtDate(info.due)}`, info.pix && 'Pix'].filter(Boolean);
  const row = ({ c, why }, i) => `<li><button type="button" class="rc-cand ${i === 0 && !nq ? 'best' : ''}" data-rc="${esc(c.id)}">
      <div class="rc-main"><b>${c.inv ? '💳 ' : ''}${esc(c.name)}</b><span class="muted">${esc(c.sub)} · ${c.inv ? 'vence' : c.type === 'income' ? 'previsto' : 'vence'} ${fmtDate(c.date)}</span>
        ${why.length ? `<span class="rc-why">${why.map((w) => '✓ ' + w).join(' · ')}</span>` : ''}</div>
      <div class="rc-amt ${c.type === 'income' ? 'pos' : ''}">${money(c.cents)}</div></button></li>`;
  const isBill = info.kind === 'bill';
  openModal(`<h2>📎 ${isBill ? 'Conta a pagar' : 'É uma conta que já está aqui?'}</h2>
    <div class="rc-found">${info.failed ? `⚠️ ${esc(info.failed)}.` : read.length ? `Li no documento: ${read.join(' · ')}` : 'Não consegui ler o valor — você preenche no formulário.'}</div>
    ${isBill ? '<p style="font-size:14px;margin:6px 0">Parece uma <b>conta para pagar</b> (boleto, fatura), não um comprovante de pagamento.</p>' : ''}
    ${list.length ? `<p class="muted" style="font-size:13px;margin:6px 0">${nq ? 'Contas encontradas:' : 'Estas contas a pagar/receber combinam com o comprovante. <b>Toque na certa</b> para marcar como paga (sem lançar outra).'}</p>
      <ul class="rc-list">${list.map(row).join('')}</ul>`
      : nq ? '<p class="muted">Nenhuma conta pendente encontrada.</p>' : '<p class="muted" style="font-size:14px;margin:6px 0">Não achei nenhuma conta pendente que combine com este comprovante.</p>'}
    <div class="rc-new">
      <b>${list.length ? 'Não é nenhuma dessas?' : 'É uma conta nova?'}</b>
      <div class="rc-new-btns">
        <button type="button" class="btn ${list.length && !isBill ? '' : 'primary'}" id="rcNewPaid">➕ Nova ${info.income ? 'receita já recebida' : 'despesa já paga'}</button>
        ${info.income ? '' : `<button type="button" class="btn ${isBill && !list.length ? 'primary' : ''}" id="rcNewBill">📅 Nova conta a pagar</button>`}
      </div>
    </div>
    <label class="field"><span>Procurar outra conta pendente</span><input id="rcQ" value="${esc(q)}" placeholder="Nome ou valor" autocomplete="off"></label>
    <div class="modal-actions"><span class="spacer"></span><button class="btn" value="cancel" formnovalidate>Cancelar</button></div>`,
  () => false, () => {
    $$('[data-rc]', modalForm).forEach((el) => el.addEventListener('click', () => rcApply(cmap.get(el.dataset.rc), info)));
    $('#rcNewPaid').addEventListener('click', () => rcNew(info, true));
    $('#rcNewBill')?.addEventListener('click', () => rcNew(info, false));
    const inp = $('#rcQ'); let t;
    inp.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => { const v = inp.value; rcPick(info, v); const n = $('#rcQ'); n.focus(); n.setSelectionRange(v.length, v.length); }, 250); });
  });
}

/** Quanto foi pago de verdade: valor igual ao da conta, senão até 20% a mais (juros), senão o valor principal lido. */
function rcPaidCents(c, info) {
  if (info.amounts.some((a) => a.cents === c.cents)) return c.cents;
  const up = info.amounts.map((a) => a.cents).filter((x) => x > c.cents && x <= c.cents * 1.2).sort((a, b) => b - a)[0];
  if (up) return up;
  return info.amounts.find((a) => a.strong)?.cents ?? c.cents;
}

function rcApply(c, info) {
  if (!c) return;
  const date = info.dates.find((d) => d <= todayISO()) || todayISO();
  if (c.inv) return openInvoicePay(invoiceKey(c.inv.card.id, c.inv.dueISO), { date });
  const tx = state.transactions.find((t) => t.id === c.tx.id);
  if (!tx) { toast('Não encontrei essa conta'); return; }
  const amount = rcPaidCents(c, info);
  const diff = amount - tx.amount;
  const note = diff > 0 ? `Pago com juros/multa de ${money(diff)} (conta de ${money(tx.amount)})` : diff < 0 ? `Pago com desconto de ${money(-diff)} (conta de ${money(tx.amount)})` : '';
  openBillPay(tx, { amount, date, note: [note, `Comprovante: ${info.file}`].filter(Boolean).join(' · ') });
}

function rcNew(info, paid) {
  const type = info.income ? 'income' : 'expense';
  const amount = info.amounts.find((a) => a.strong)?.cents ?? info.amounts[0]?.cents ?? 0;
  const date = paid ? (info.dates.find((d) => d <= todayISO()) || todayISO()) : (info.due || info.dates[0] || todayISO());
  const dup = paid ? rcDuplicate(info, amount) : null;
  const go = () => openTxForm(null, {
    type, amount, date, paid, cardId: '',
    description: info.payee || '',
    categoryId: rcGuessCategory(info.payee || '', type),
    notes: `Comprovante: ${info.file}${info.pix ? ' · Pix' : ''}`,
  });
  if (!dup) return go();
  openModal(`<h2>⚠️ Já lançado?</h2>
    <p>Já existe um lançamento pago com o mesmo valor e data parecida:</p>
    <div class="rc-found"><b>${esc(dup.description || catById(dup.categoryId).name)}</b> · ${money(dup.amount)} · ${fmtDate(dup.paidDate || dup.date)}</div>
    <p class="muted" style="font-size:14px">Se for o mesmo pagamento, não precisa lançar de novo.</p>
    <div class="modal-actions"><button type="button" class="btn" id="rcBack">⬅️ Voltar</button><span class="spacer"></span>
      <button class="btn" value="cancel" formnovalidate>É o mesmo — não lançar</button><button type="button" class="btn primary" id="rcGo">É outro — lançar</button></div>`,
  () => {}, () => {
    $('#rcGo').addEventListener('click', go);
    $('#rcBack').addEventListener('click', () => rcPick(info));
  });
}

/* ---------- Compartilhado pelo Android (menu "Compartilhar" → Finanças) ---------- */
let rcSharedBusy = false;
async function takeSharedFiles() {
  if (rcSharedBusy || !('caches' in window)) return;
  if (new URLSearchParams(location.search).has('compartilhado')) history.replaceState(null, '', location.pathname);
  try {
    const c = await caches.open('plano-share'); const keys = await c.keys(); const files = [];
    for (const k of keys) {
      const ts = Number((k.url.match(/shared\/(\d+)-/) || [])[1]) || 0;
      if (ts && Date.now() - ts > 30 * 60000) { await c.delete(k); continue; } // esquecido há mais de 30 min
      const r = await c.match(k); const blob = await r.blob();
      files.push(new File([blob], decodeURIComponent(r.headers.get('x-name') || 'comprovante'), { type: blob.type }));
    }
    if (!files.length) return;
    rcSharedBusy = true;
    const clear = async () => { for (const k of keys) await c.delete(k).catch(() => {}); rcSharedBusy = false; };
    if (files.length > 1) toast(`Recebi ${files.length} arquivos — vou ler o primeiro`);
    rcAnalyze(files[0]);
    // apaga só quando terminar (marcou como paga, lançou ou cancelou)
    const onClose = () => setTimeout(() => { if (!modal.open) { modal.removeEventListener('close', onClose); clear(); } }, 400);
    modal.addEventListener('close', onClose);
  } catch { rcSharedBusy = false; toast('Não consegui abrir o arquivo compartilhado'); }
}
