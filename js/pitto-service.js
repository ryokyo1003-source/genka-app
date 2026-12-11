// pitto連携サービス
// 薬品マスターのI列「pittoコード」に、pittoの物品コード（JANコード欄の値）を保存して
// 「pittoで数量管理している品目」と「手で数える品目」を見分ける。
//   I列の値: 空欄 = pitto外 / コード（複数はスペース区切り） = pitto管理 / "pitto" = 手動でpitto管理に指定
const PittoService = {
  COLUMN: 'I',
  HEADER: 'pittoコード',
  IMPORT_CACHE_KEY: 'yakuzai_pitto_import_v1',
  WRITE_CHUNK: 200,

  // ── 判定 ────────────────────────────────────────────────────────────────

  isPitto(med) {
    return !!(med && String(med.pittoCode || '').trim());
  },

  codesOf(med) {
    return String(med?.pittoCode || '').split(/[\s,、]+/).map(s => s.trim()).filter(Boolean);
  },

  // pittoコード → 薬品 の逆引き
  buildCodeIndex() {
    const map = new Map();
    AppState.medicines.forEach(m => {
      this.codesOf(m).forEach(c => { if (c !== 'pitto') map.set(c, m); });
    });
    return map;
  },

  // ── pitto一覧（CSV/TSV/貼り付け）の解析 ─────────────────────────────────

  // pittoの在庫一覧の列: 物品名, タグ, 単価, 発注先, 在庫数, 期末残高, JANコード, メーカー, ロット管理有無
  // 列の並びが違っても見出し名で探す
  parseExport(text) {
    const src = String(text || '').replace(/^﻿/, '');
    const firstLine = src.split(/\r?\n/)[0] || '';
    const delim = firstLine.includes('\t') ? '\t' : ',';
    const rows = this._parseDelimited(src, delim).filter(r => r.some(c => String(c).trim()));
    if (rows.length < 2) throw new Error('データが読み取れませんでした（見出し行＋1行以上が必要です）');

    // 見出し行を先頭10行から探す（「物品名」を含む行）
    let headerIdx = rows.slice(0, 10).findIndex(r => r.some(c => /物品名|品名|商品名/.test(c)));
    if (headerIdx < 0) throw new Error('見出し行（物品名・在庫数・JANコードなど）が見つかりません');
    const header = rows[headerIdx].map(h => String(h).trim());
    const col = (...patterns) => header.findIndex(h => patterns.some(p => p.test(h)));
    const iName  = col(/^物品名/, /品名/, /商品名/);
    const iCode  = col(/JAN/i, /コード/);
    const iQty   = col(/在庫数/, /^数量/, /在庫/);
    const iPrice = col(/^単価/, /単価/);
    const iVend  = col(/発注先/, /業者/, /仕入先/);
    const iBal   = col(/期末残高/, /残高/, /金額/);
    const iTag   = col(/^タグ/);
    if (iName < 0) throw new Error('「物品名」の列が見つかりません');

    const num = v => {
      const n = parseFloat(String(v ?? '').replace(/[,，¥円\s]/g, ''));
      return isNaN(n) ? null : n;
    };
    const items = [];
    rows.slice(headerIdx + 1).forEach(r => {
      const name = String(r[iName] ?? '').trim();
      if (!name) return;
      items.push({
        name,
        code:    iCode  >= 0 ? String(r[iCode] ?? '').trim().replace(/^'/, '') : '',
        qty:     iQty   >= 0 ? num(r[iQty])   : null,
        price:   iPrice >= 0 ? num(r[iPrice]) : null,
        vendor:  iVend  >= 0 ? String(r[iVend] ?? '').trim() : '',
        balance: iBal   >= 0 ? num(r[iBal])   : null,
        tag:     iTag   >= 0 ? String(r[iTag] ?? '').trim() : '',
      });
    });
    if (items.length === 0) throw new Error('品目の行がありません');
    if (iCode < 0) console.warn('[Pitto] JANコード列がありません。物品名で照合します');
    return { items, hasCode: iCode >= 0 };
  },

  // 引用符対応の区切り文字パーサ
  _parseDelimited(text, delim) {
    const rows = [];
    let row = [], cur = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (q) {
        if (ch === '"') {
          if (text[i + 1] === '"') { cur += '"'; i++; } else q = false;
        } else cur += ch;
      } else if (ch === '"') q = true;
      else if (ch === delim) { row.push(cur); cur = ''; }
      else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        row.push(cur); rows.push(row); row = []; cur = '';
      } else cur += ch;
    }
    if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
    return rows;
  },

  // ── 照合 ────────────────────────────────────────────────────────────────

  // pittoの物品名から照合に邪魔な接頭辞を除く（「規制*」「(テルモ)」「要冷蔵」など）
  cleanName(name) {
    return String(name || '')
      .replace(/\\/g, '')
      .replace(/^(規制不可|規制|割当)\s*\*?\s*(\((向|劇|毒)\))?/, '')
      .replace(/^\*/, '')
      .replace(/^\([^)]*\)/, '')
      .replace(/【[^】]*】/g, ' ')
      .replace(/要冷蔵|要冷凍|要劇冷蔵/g, '')
      .trim();
  },

  _bigrams(s) {
    const set = new Set();
    for (let i = 0; i < s.length - 1; i++) set.add(s.slice(i, i + 2));
    return set;
  },

  _nums(s) {
    return FormatUtils.normalize(s).match(/\d+(?:\.\d+)?/g) || [];
  },

  _sizes(s) {
    const m = FormatUtils.normalize(s).match(/(?<![a-z])(ss|s|m|l|ll|xs|xl)(?![a-z])/g);
    return new Set(m || []);
  },

  // 既存の matchScore に「規格の数字・サイズが食い違う候補は一致にしない」制約を足したもの
  // （14Frと16Fr、φ2mmとφ5mm、SとSSなどの取り違え防止）
  score(pittoName, medName) {
    const q = this.cleanName(pittoName);
    let s = FormatUtils.matchScore(q, medName);
    const cq = FormatUtils.extractCoreName(q);
    const ct = FormatUtils.extractCoreName(medName);
    if (s >= 85 && Math.min(cq.length, ct.length) < 3) s = 50;
    const nt = this._nums(medName), nq = new Set(this._nums(q));
    if (nt.length && !nt.every(n => nq.has(n))) s = Math.min(s, 59);
    const st = this._sizes(medName), sq = this._sizes(q);
    if (st.size && sq.size && [...st].join() !== [...sq].join()) s = Math.min(s, 59);
    return s;
  },

  // 全品目を照合し、品目ごとに候補（上位3件）を返す
  // 1. pittoコードが既に薬品マスターにあれば確定
  // 2. なければ物品名のあいまい照合（2文字単位の重なりで絞り込んでから採点）
  matchAll(items) {
    const codeIndex = this.buildCodeIndex();
    const meds = AppState.medicines.map(m => {
      const n = FormatUtils.normalize(m.name);
      return { med: m, grams: this._bigrams(n) };
    });

    return items.map(item => {
      const linked = item.code ? codeIndex.get(item.code) : null;
      if (linked) {
        return { item, status: 'linked', candidates: [{ med: linked, score: 100 }], selectedId: linked.id };
      }
      const qn = FormatUtils.normalize(this.cleanName(item.name));
      const qg = this._bigrams(qn);
      const pre = [];
      meds.forEach(x => {
        let common = 0;
        qg.forEach(g => { if (x.grams.has(g)) common++; });
        if (common >= 2) pre.push({ x, dice: (2 * common) / (qg.size + x.grams.size) });
      });
      pre.sort((a, b) => b.dice - a.dice);
      const cands = pre.slice(0, 40)
        .map(p => ({ med: p.x.med, score: this.score(item.name, p.x.med.name) }))
        .sort((a, b) => b.score - a.score)
        .slice(0, 3)
        .filter(c => c.score >= 40);
      const top = cands[0];
      const status = top && top.score >= 85 ? 'auto' : (top && top.score >= 60 ? 'review' : 'none');
      return { item, status, candidates: cands, selectedId: status === 'auto' ? top.med.id : '' };
    });
  },

  // ── 取り込み結果の保存（端末内） ─────────────────────────────────────────

  saveImport(items, fileName) {
    try {
      localStorage.setItem(this.IMPORT_CACHE_KEY, JSON.stringify({
        ts: new Date().toISOString(), fileName: fileName || '', items,
      }));
    } catch (e) {
      console.warn('[Pitto] 取り込み結果の保存に失敗:', e.message);
    }
  },

  loadImport() {
    try {
      const raw = localStorage.getItem(this.IMPORT_CACHE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch { return null; }
  },

  // ── 薬品マスターI列への書き込み ─────────────────────────────────────────

  // links: Map<薬品ID, pittoコードの配列>（この取り込みで紐づけたもの）
  // 既存のコードは残し、新しいコードを足す。変更のある行だけ、まとまりごとに書き込む
  async saveLinks(links) {
    const changes = new Map(); // rowIndex -> 新しい値
    links.forEach((codes, medId) => {
      const med = MedicineService.findById(medId);
      if (!med || !med._rowIndex) return;
      const merged = [...new Set([...this.codesOf(med).filter(c => c !== 'pitto'), ...codes])];
      const value = merged.join(' ');
      if (value !== String(med.pittoCode || '')) changes.set(med._rowIndex, { med, value });
    });
    await this._writeRows(changes);
    return changes.size;
  },

  // 1品目を手動で切り替える（on: pitto管理にする / off: 外す）
  async setManual(medId, on) {
    const med = MedicineService.findById(medId);
    if (!med || !med._rowIndex) throw new Error('薬品データが見つかりません。再読み込みしてください');
    const value = on ? (this.codesOf(med).join(' ') || 'pitto') : '';
    await this._writeRows(new Map([[med._rowIndex, { med, value }]]));
  },

  async _writeRows(changes) {
    if (changes.size === 0) return;
    // 見出し（I1）
    await SheetsAPI.updateRange(CONFIG.SHEET_NAMES.MEDICINES, `${this.COLUMN}1`, [[this.HEADER]]);

    // 連続した行をまとめて書く（GASへの往復を減らす）
    const rowsSorted = [...changes.keys()].sort((a, b) => a - b);
    let start = 0;
    while (start < rowsSorted.length) {
      let end = start;
      while (end + 1 < rowsSorted.length &&
             rowsSorted[end + 1] - rowsSorted[start] < this.WRITE_CHUNK) end++;
      const from = rowsSorted[start], to = rowsSorted[end];
      const values = [];
      for (let r = from; r <= to; r++) {
        if (changes.has(r)) values.push([changes.get(r).value]);
        else {
          const med = AppState.medicines.find(m => m._rowIndex === r);
          values.push([med ? String(med.pittoCode || '') : '']);
        }
      }
      await SheetsAPI.updateRange(CONFIG.SHEET_NAMES.MEDICINES, `${this.COLUMN}${from}:${this.COLUMN}${to}`, values);
      for (let r = from; r <= to; r++) {
        if (changes.has(r)) changes.get(r).med.pittoCode = changes.get(r).value;
      }
      start = end + 1;
    }
  },

  // ── 棚卸し用の価格 ──────────────────────────────────────────────────────

  // 最後に仕入れた価格（適用日が最も新しい行）。最終仕入原価法の単価として使う
  latestPurchase(medicineId) {
    const prices = PriceService.getAllLatestByVendor(medicineId);
    if (prices.length === 0) return null;
    return prices.reduce((a, b) => ((b.effectiveDate || '') > (a.effectiveDate || '') ? b : a));
  },
};
