// 棚卸しビュー — pittoで数量管理している品目と、手で数える品目を分ける
const StocktakeView = {
  _matches: null,        // 取り込み直後の照合結果（保存前）
  _matchTab: 'review',   // linked | auto | review | none
  _listMode: 'manual',   // manual = 手で数える（pitto外） / pitto = pitto管理
  _filterCategory: '',
  _filterHistory: 'priced', // priced = 価格登録あり / year = 1年以内に仕入れあり / all = すべて
  _searchTerm: '',
  _colWarning: '',

  render() {
    return `
      <div class="view-content">
        <h2>🧮 棚卸し</h2>
        <div id="stocktake-content">
          <div class="loading-content"><div class="spinner"></div><p>準備中...</p></div>
        </div>
      </div>`;
  },

  init() {
    this._render();
  },

  _esc(v) {
    return String(v ?? '')
      .replace(/&/g, '&amp;').replace(/"/g, '&quot;')
      .replace(/</g, '&lt;').replace(/>/g, '&gt;');
  },

  _yen(v) {
    return v == null || isNaN(v) ? '-' : `¥${Math.round(v).toLocaleString()}`;
  },

  _render() {
    try {
      this._renderInner();
    } catch (err) {
      console.error('[Stocktake] 描画エラー:', err);
      const el = document.getElementById('stocktake-content');
      if (el) el.innerHTML = `<div class="card"><p style="color:#d33;">表示中にエラーが発生しました: ${this._esc(err.message)}</p></div>`;
    }
  },

  _renderInner() {
    const meds = AppState.medicines;
    const pittoCount = meds.filter(m => PittoService.isPitto(m)).length;
    const pricedManual = meds.filter(m => !PittoService.isPitto(m) && PittoService.latestPurchase(m.id)).length;
    const lastImport = PittoService.loadImport();
    const pittoTotal = lastImport?.items?.reduce((s, it) => s + (it.balance || 0), 0) || 0;

    const summaryHtml = `
      <div class="st-summary">
        <div class="st-stat"><div class="st-stat-num">${meds.length}</div><div class="st-stat-label">薬品マスター</div></div>
        <div class="st-stat st-stat-pitto"><div class="st-stat-num">${pittoCount}</div><div class="st-stat-label">pitto管理</div></div>
        <div class="st-stat st-stat-manual"><div class="st-stat-num">${pricedManual}</div><div class="st-stat-label">手で数える<br><small>（価格登録あり）</small></div></div>
      </div>
      ${lastImport ? `<p class="st-note">前回取り込んだpitto一覧: ${this._esc(lastImport.fileName || '貼り付け')}（${lastImport.items.length}品目、期末残高合計 ${this._yen(pittoTotal)}、${String(lastImport.ts).slice(0, 10)}）</p>` : ''}
      ${this._colWarning ? `<p class="st-warn">${this._esc(this._colWarning)}</p>` : ''}`;

    document.getElementById('stocktake-content').innerHTML = `
      ${summaryHtml}
      <div class="card no-print">
        <h3>① pittoの在庫一覧を取り込む</h3>
        <p class="st-help">pittoから書き出した在庫一覧（CSV。Excel・Numbersで開いて「CSVで書き出し」したもの）を選ぶか、表をコピーして貼り付けてください。物品名・在庫数・JANコードの列を使います。</p>
        <div class="st-import-row">
          <input type="file" id="st-file" accept=".csv,.tsv,.txt,text/csv,text/plain" class="form-input">
        </div>
        <details class="st-paste">
          <summary>表を貼り付ける</summary>
          <textarea id="st-paste-text" class="form-input" rows="5" placeholder="見出し行（物品名 / 在庫数 / JANコード …）ごと貼り付け"></textarea>
          <button class="btn btn-secondary btn-small" id="st-paste-btn">貼り付けた内容で照合</button>
        </details>
      </div>
      <div id="st-match-area">${this._matches ? this._matchHtml() : ''}</div>
      ${this._listHtml()}
      ${lastImport ? this._orphanHtml(lastImport) : ''}`;

    this._bind();
  },

  // ── 照合結果（保存前） ───────────────────────────────────────────────────

  _matchHtml() {
    const counts = { linked: 0, auto: 0, review: 0, none: 0 };
    this._matches.forEach(m => counts[m.status]++);
    const labels = { linked: '登録済み', auto: '自動一致', review: '要確認', none: '該当なし' };
    const tabs = Object.keys(labels).map(k =>
      `<button class="st-tab ${this._matchTab === k ? 'active' : ''}" data-tab="${k}">${labels[k]} ${counts[k]}</button>`
    ).join('');

    const toSave = this._pendingLinks();
    const rows = this._matches
      .map((m, i) => ({ m, i }))
      .filter(({ m }) => m.status === this._matchTab);

    const optHtml = (m) => {
      const opts = m.candidates.map(c =>
        `<option value="${c.med.id}" ${m.selectedId === c.med.id ? 'selected' : ''}>${this._esc(c.med.name)}${c.med.specification ? '（' + this._esc(c.med.specification) + '）' : ''} [${c.score}]</option>`
      ).join('');
      const manual = m.selectedId && !m.candidates.some(c => c.med.id === m.selectedId)
        ? `<option value="${m.selectedId}" selected>${this._esc(MedicineService.findById(m.selectedId)?.name || m.selectedId)}</option>` : '';
      return `<option value="">（紐づけない）</option>${opts}${manual}`;
    };

    const body = rows.length === 0
      ? '<p class="empty-message">この区分の品目はありません</p>'
      : `<div class="inv-table-wrap"><table class="inv-table st-match-table">
          <thead><tr><th class="inv-th">pittoの物品名</th><th class="inv-th">在庫数</th><th class="inv-th">薬品マスターの品目</th></tr></thead>
          <tbody>${rows.map(({ m, i }) => `
            <tr>
              <td><div class="inv-med-name">${this._esc(m.item.name)}</div>
                  <div class="inv-med-sub">${this._esc(m.item.vendor)}${m.item.code ? ' / ' + this._esc(m.item.code) : ''}</div></td>
              <td class="st-num">${m.item.qty ?? '-'}</td>
              <td>${m.status === 'linked'
                ? `<span class="badge badge-pitto">pitto</span> ${this._esc(m.candidates[0].med.name)}`
                : `<select class="form-select st-select" data-idx="${i}">${optHtml(m)}</select>
                   <input type="search" class="form-input st-find" data-idx="${i}" list="st-med-list" placeholder="別の品目を名前で探す">`}
              </td>
            </tr>`).join('')}
          </tbody></table></div>
          <datalist id="st-med-list">${AppState.medicines.map(m => `<option value="${this._esc(m.id + ' ' + m.name)}">`).join('')}</datalist>`;

    return `
      <div class="card no-print">
        <h3>② 薬品マスターとの照合</h3>
        <p class="st-help">「自動一致」は名前と規格の数字が合ったもの、「要確認」は候補はあるが確信が持てないものです。紐づけを確認して保存すると、薬品マスターのI列（pittoコード）に記録され、次回からはコードで一致します。</p>
        <div class="st-tabs">${tabs}</div>
        ${body}
        <div class="st-actions">
          <button class="btn btn-primary" id="st-save-links" ${toSave.size ? '' : 'disabled'}>紐づけを保存（${toSave.size}品目）</button>
          <button class="btn btn-secondary" id="st-cancel-match">やめる</button>
        </div>
      </div>`;
  },

  // 保存する紐づけ（薬品ID → pittoコード配列）。登録済みは除く
  _pendingLinks() {
    const links = new Map();
    (this._matches || []).forEach(m => {
      if (m.status === 'linked' || !m.selectedId) return;
      const code = m.item.code || 'pitto';
      if (!links.has(m.selectedId)) links.set(m.selectedId, []);
      links.get(m.selectedId).push(code);
    });
    return links;
  },

  async _importText(text, fileName) {
    try {
      UI.showLoading('pitto一覧を照合中...');
      await new Promise(r => setTimeout(r, 30)); // スピナーを先に描画
      const { items, hasCode } = PittoService.parseExport(text);
      PittoService.saveImport(items, fileName);
      this._matches = PittoService.matchAll(items);
      const c = { auto: 0, review: 0 };
      this._matches.forEach(m => { if (c[m.status] != null) c[m.status]++; });
      this._matchTab = c.review ? 'review' : (c.auto ? 'auto' : 'none');
      UI.showToast(`${items.length}品目を読み込みました${hasCode ? '' : '（JANコード列なし: 名前で照合）'}`, 'success');
    } catch (err) {
      UI.showToast(`取り込みエラー: ${err.message}`, 'error');
    } finally {
      UI.hideLoading();
      this._render();
    }
  },

  async _saveLinks() {
    const links = this._pendingLinks();
    if (links.size === 0) return;
    const ok = await UI.confirm(`${links.size}品目を「pitto管理」として薬品マスターのI列に記録します。よろしいですか？`);
    if (!ok) return;
    try {
      UI.showLoading('薬品マスターに書き込み中...');
      const n = await PittoService.saveLinks(links);
      this._matches = null;
      UI.showToast(`${n}品目をpitto管理として記録しました`, 'success');
      this._verifyAfterSave([...links.keys()]);
    } catch (err) {
      UI.showToast(`保存エラー: ${err.message}`, 'error');
    } finally {
      UI.hideLoading();
      this._render();
    }
  },

  // 保存後にシートを読み直し、I列が読み込めているか確かめる
  // （書き込み用GASが8列目までしか返さない作りだと、次回起動時に紐づけが消えて見えるため）
  async _verifyAfterSave(medIds) {
    try {
      await App.loadData();
      const missing = medIds.filter(id => !PittoService.isPitto(MedicineService.findById(id)));
      this._colWarning = missing.length
        ? `保存した${medIds.length}品目のうち${missing.length}品目で、読み直したときにpittoコードが見えません。GAS（readAll）が薬品マスターのI列を返しているか確認が必要です。`
        : '';
    } catch (e) {
      console.warn('[Stocktake] 保存後の読み直しに失敗:', e.message);
    }
    if (AppState.currentView === 'stocktake') this._render();
  },

  // ── 品目一覧（手で数える / pitto管理） ────────────────────────────────────

  _listRows() {
    const yearAgo = new Date();
    yearAgo.setFullYear(yearAgo.getFullYear() - 1);
    const yearAgoStr = yearAgo.toISOString().slice(0, 10);
    const q = FormatUtils.normalize(this._searchTerm);

    return AppState.medicines
      .filter(m => (this._listMode === 'pitto') === PittoService.isPitto(m))
      .map(m => {
        const p = PittoService.latestPurchase(m.id);
        const pkg = p ? PriceService.parsePkgInfo(p) : null;
        return {
          med: m,
          price: p,
          vendor: p ? UI.vendorName(p.vendorId) : '',
          date: p?.effectiveDate || '',
          pkgQty: pkg && pkg.pkg_qty > 1 ? pkg.pkg_qty : '',
          pkgPrice: pkg && pkg.pkg_qty > 1 ? pkg.pkg_price : null,
        };
      })
      .filter(r => {
        if (this._filterCategory && r.med.category !== this._filterCategory) return false;
        if (this._filterHistory === 'priced' && !r.price) return false;
        if (this._filterHistory === 'year' && !(r.date && r.date >= yearAgoStr)) return false;
        if (q && !FormatUtils.normalize(r.med.name + r.med.ingredient).includes(q)) return false;
        return true;
      })
      .sort((a, b) =>
        String(a.med.category || '~').localeCompare(String(b.med.category || '~'), 'ja') ||
        a.med.name.localeCompare(b.med.name, 'ja'));
  },

  _listHtml() {
    const rows = this._listRows();
    const categories = [...new Set(AppState.medicines.map(m => m.category).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ja'));
    const isManual = this._listMode === 'manual';
    const title = isManual ? '手で数える品目（pitto外）' : 'pittoで数量管理している品目';

    const table = rows.length === 0
      ? '<p class="empty-message">該当する品目はありません</p>'
      : `<div class="inv-table-wrap"><table class="inv-table data-table st-list-table">
          <thead><tr>
            <th class="inv-th">カテゴリ</th><th class="inv-th">薬品名</th><th class="inv-th">最終仕入</th>
            <th class="inv-th">1箱価格</th><th class="inv-th">単価</th>
            ${isManual ? '<th class="inv-th print-only">数量</th><th class="inv-th print-only">金額</th>' : ''}
            <th class="inv-th no-print"></th>
          </tr></thead>
          <tbody>${rows.map(r => `
            <tr>
              <td class="inv-col-cat">${this._esc(r.med.category) || '-'}</td>
              <td><div class="inv-med-name">${this._esc(r.med.name)}</div>
                  <div class="inv-med-sub">${this._esc(r.med.specification)}${r.med.unit ? ' / ' + this._esc(r.med.unit) : ''}</div></td>
              <td class="inv-col-date">${this._esc(r.vendor) || '-'}<br><small>${r.date || ''}</small></td>
              <td class="st-num">${r.pkgPrice != null ? this._yen(r.pkgPrice) + `<br><small>${r.pkgQty}${this._esc(r.med.unit)}入</small>` : '-'}</td>
              <td class="st-num">${r.price ? '¥' + r.price.price.toLocaleString() : '-'}</td>
              ${isManual ? '<td class="print-only"></td><td class="print-only"></td>' : ''}
              <td class="no-print"><button class="btn btn-secondary btn-small st-toggle" data-id="${r.med.id}" data-on="${isManual ? 1 : 0}">${isManual ? 'pitto管理にする' : 'pittoから外す'}</button></td>
            </tr>`).join('')}
          </tbody></table></div>`;

    return `
      <div class="card st-list-card">
        <div class="print-header print-only"><span class="print-title">棚卸し 手で数える品目</span><span class="print-date">${FormatUtils.today()}</span></div>
        <h3 class="no-print">③ 品目の一覧</h3>
        <div class="st-tabs no-print">
          <button class="st-mode ${isManual ? 'active' : ''}" data-mode="manual">手で数える（pitto外）</button>
          <button class="st-mode ${!isManual ? 'active' : ''}" data-mode="pitto">pitto管理</button>
        </div>
        <div class="inv-filters no-print">
          <select class="form-select" id="st-filter-cat">
            <option value="">全カテゴリ</option>
            ${categories.map(c => `<option value="${this._esc(c)}" ${this._filterCategory === c ? 'selected' : ''}>${this._esc(c)}</option>`).join('')}
          </select>
          <select class="form-select" id="st-filter-history">
            <option value="priced" ${this._filterHistory === 'priced' ? 'selected' : ''}>価格登録あり</option>
            <option value="year" ${this._filterHistory === 'year' ? 'selected' : ''}>1年以内に仕入れあり</option>
            <option value="all" ${this._filterHistory === 'all' ? 'selected' : ''}>すべて</option>
          </select>
          <input type="search" class="form-input" id="st-search" placeholder="薬品名で絞り込み → Enter" value="${this._esc(this._searchTerm)}" enterkeyhint="search">
        </div>
        <div class="inv-summary no-print">
          <span>${title}: ${rows.length}品目</span>
          ${isManual && rows.length ? `
            <button class="btn btn-secondary btn-small" id="st-export">⬇️ 数える用CSV</button>
            <button class="btn btn-secondary btn-small" id="st-print">🖨 印刷</button>` : ''}
        </div>
        ${table}
      </div>`;
  },

  _exportManualCsv() {
    const rows = this._listRows();
    const headers = ['カテゴリ', '薬品ID', '薬品名', '規格', '単位', '最終仕入業者', '最終仕入日',
                     '入数', '1箱価格', '単価', '税込', '数量(箱)', '数量(バラ)', '金額'];
    const lines = rows.map((r, i) => {
      const line = i + 2; // CSVの行番号（見出しが1行目）
      return [
        r.med.category, r.med.id, r.med.name, r.med.specification, r.med.unit,
        r.vendor, r.date, r.pkgQty, r.pkgPrice != null ? Math.round(r.pkgPrice) : '',
        r.price ? r.price.price : '', r.price ? (r.price.taxIncluded ? '税込' : '税抜') : '',
        '', '',
        // 金額 = 箱数×1箱価格（入数がなければ単価）＋ バラ数×単価
        `=IF(AND(L${line}="",M${line}=""),"",IF(I${line}="",J${line},I${line})*N(L${line})+J${line}*N(M${line}))`,
      ].map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',');
    });
    const csv = '﻿' + [headers.join(','), ...lines].join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `棚卸し_手で数える品目_${FormatUtils.today()}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    UI.showToast(`${rows.length}品目のCSVをダウンロードしました`, 'success');
  },

  // ── pittoにあって薬品マスターにない品目（前回の取り込みから） ──────────────

  _orphanHtml(lastImport) {
    const index = PittoService.buildCodeIndex();
    const orphans = lastImport.items.filter(it => !(it.code && index.has(it.code)));
    if (orphans.length === 0) return '';
    const total = orphans.reduce((s, it) => s + (it.balance || 0), 0);
    return `
      <div class="card no-print">
        <details>
          <summary><strong>④ pittoにあって薬品マスターと紐づいていない品目 ${orphans.length}件</strong>（期末残高 ${this._yen(total)}）</summary>
          <p class="st-help">pitto側で数量と金額が出ているので棚卸しには含まれます。薬品マスターに価格を登録する場合は、納品書を読み込むか②で紐づけてください。</p>
          <div class="inv-table-wrap"><table class="inv-table">
            <thead><tr><th class="inv-th">物品名</th><th class="inv-th">在庫数</th><th class="inv-th">単価</th><th class="inv-th">期末残高</th></tr></thead>
            <tbody>${orphans.slice(0, 500).map(it => `
              <tr><td>${this._esc(it.name)}<div class="inv-med-sub">${this._esc(it.vendor)}</div></td>
                  <td class="st-num">${it.qty ?? '-'}</td><td class="st-num">${this._yen(it.price)}</td><td class="st-num">${this._yen(it.balance)}</td></tr>`).join('')}
            </tbody></table></div>
          ${orphans.length > 500 ? '<p class="st-note">先頭500件を表示しています</p>' : ''}
        </details>
      </div>`;
  },

  // ── イベント ────────────────────────────────────────────────────────────

  _bind() {
    document.getElementById('st-file')?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const buf = await file.arrayBuffer();
      // pittoやExcelの書き出しはShift_JISのことがあるため、UTF-8で読めなければShift_JISで読み直す
      let text = new TextDecoder('utf-8').decode(buf);
      if (text.includes('�')) {
        try { text = new TextDecoder('shift_jis').decode(buf); } catch { /* 非対応ブラウザはUTF-8のまま */ }
      }
      this._importText(text, file.name);
    });

    document.getElementById('st-paste-btn')?.addEventListener('click', () => {
      const text = document.getElementById('st-paste-text')?.value || '';
      if (!text.trim()) { UI.showToast('表を貼り付けてください', 'error'); return; }
      this._importText(text, '貼り付け');
    });

    document.querySelectorAll('.st-tab').forEach(b => b.addEventListener('click', () => {
      this._matchTab = b.dataset.tab;
      this._render();
    }));

    document.querySelectorAll('.st-select').forEach(sel => sel.addEventListener('change', () => {
      this._matches[+sel.dataset.idx].selectedId = sel.value;
      this._refreshSaveButton();
    }));

    document.querySelectorAll('.st-find').forEach(inp => inp.addEventListener('change', () => {
      const id = (inp.value.match(/^(MED-\d+)/) || [])[1];
      if (!id || !MedicineService.findById(id)) return;
      this._matches[+inp.dataset.idx].selectedId = id;
      this._render();
    }));

    document.getElementById('st-save-links')?.addEventListener('click', () => this._saveLinks());
    document.getElementById('st-cancel-match')?.addEventListener('click', () => { this._matches = null; this._render(); });

    document.querySelectorAll('.st-mode').forEach(b => b.addEventListener('click', () => {
      this._listMode = b.dataset.mode;
      this._render();
    }));
    document.getElementById('st-filter-cat')?.addEventListener('change', e => { this._filterCategory = e.target.value; this._render(); });
    document.getElementById('st-filter-history')?.addEventListener('change', e => { this._filterHistory = e.target.value; this._render(); });
    const search = document.getElementById('st-search');
    search?.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); this._searchTerm = search.value; this._render(); }
    });
    search?.addEventListener('search', () => { if (search.value !== this._searchTerm) { this._searchTerm = search.value; this._render(); } });

    document.getElementById('st-export')?.addEventListener('click', () => this._exportManualCsv());
    document.getElementById('st-print')?.addEventListener('click', () => window.print());

    document.querySelectorAll('.st-toggle').forEach(b => b.addEventListener('click', async () => {
      const on = b.dataset.on === '1';
      try {
        UI.showLoading('保存中...');
        await PittoService.setManual(b.dataset.id, on);
        UI.showToast(on ? 'pitto管理にしました' : 'pitto管理から外しました', 'success');
      } catch (err) {
        UI.showToast(`保存エラー: ${err.message}`, 'error');
      } finally {
        UI.hideLoading();
        this._render();
      }
    }));
  },

  _refreshSaveButton() {
    const btn = document.getElementById('st-save-links');
    if (!btn) return;
    const n = this._pendingLinks().size;
    btn.disabled = n === 0;
    btn.textContent = `紐づけを保存（${n}品目）`;
  },
};
