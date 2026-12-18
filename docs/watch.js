/* Scan by Akshay -- Stocks to watch.
   Scanner har 1D/1W row ke saath r.wt bhejta hai: aakhri BAND HO CHUKI candle
   par HA close band ke bahar gaya, pichhli candle andar thi, aur usse pehle
   squeeze tha:  [dt, s, pago, rago, lvl, hac, band, brk]
     dt    candle ki tareekh YYYYMMDD (weekly mein hafte ka Monday)
     s     1 upper band ke upar, 2 lower band ke neeche
     pago  Price BB squeeze kitni candle pehle (0 = isi candle, -1 = nahi)
     rago  RSI BB squeeze kitni candle pehle
     lvl   HA high (sell mein low) -- yahi toote to entry
     hac/band  HA close aur jo band toda
     brk   chalti candle lvl paar kar chuki
   Weekly list hafta band hone par banti hai aur poore agle hafte wahi rehti
   hai; daily har din 3:35 ke baad, agle din ke liye. */
(function (global) {
  'use strict';

  var V = global.V;
  var esc = V.esc, num = V.num, sideTag = V.sideTag;
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  var SQ = [
    { id: 'any', name: 'Koi bhi ek' },
    { id: 'price', name: 'Price BB' },
    { id: 'rsi', name: 'RSI BB' },
    { id: 'both', name: 'Dono' }
  ];

  function dateOf(n) {
    var s = String(n);
    return new Date(Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8)));
  }

  function dm(d) { return d.getUTCDate() + ' ' + MONTHS[d.getUTCMonth()]; }

  // Weekly mein dt hafte ka Monday hai -- dikhate waqt Mon se Fri.
  function candleTxt(tf, n) {
    var d = dateOf(n);
    if (tf !== '1W') return dm(d);
    var f = new Date(d.getTime() + 4 * 86400000);
    return dm(d) + ' – ' + dm(f);
  }

  function sqOk(w, sq) {
    var p = w[2] >= 0, r = w[3] >= 0;
    return sq === 'price' ? p : sq === 'rsi' ? r : sq === 'both' ? (p && r) : (p || r);
  }

  function agoTxt(tf, k) {
    var unit = tf === '1W' ? 'hafte' : 'din';
    return k === 0 ? 'isi ' + (tf === '1W' ? 'hafte' : 'din') : k + ' ' + unit + ' pehle';
  }

  // Ek TF ki list: sirf sabse nayi band hui candle ki ghatnaein. Kisi stock
  // ka row purana reh gaya ho to uski purani ghatna list mein na ghuse.
  function rowsOf(st, tf) {
    var all = st.universe.filter(function (r) { return r.tf === tf && Array.isArray(r.wt) && r.wt.length >= 8; });
    var last = 0;
    all.forEach(function (r) { if (r.wt[0] > last) last = r.wt[0]; });
    return { dt: last, rows: all.filter(function (r) { return r.wt[0] === last; }) };
  }

  // Abhi ka bhav: sabse taaza row (15m) se, warna isi TF ka close.
  function nowPx(st, r) {
    var u = (st.uidx || {})[r.sym + '|15m'];
    return u && u.close != null ? u.close : r.close;
  }

  function counts(rows, w) {
    var c = { any: 0, price: 0, rsi: 0, both: 0, up: 0, dn: 0 };
    rows.forEach(function (r) {
      SQ.forEach(function (x) { if (sqOk(r.wt, x.id)) c[x.id]++; });
      if (sqOk(r.wt, w.sq)) c[r.wt[1] === 1 ? 'up' : 'dn']++;
    });
    return c;
  }

  function pick(rows, w) {
    return rows.filter(function (r) {
      if (!sqOk(r.wt, w.sq)) return false;
      if (w.side === 'up' && r.wt[1] !== 1) return false;
      if (w.side === 'dn' && r.wt[1] !== 2) return false;
      return true;
    }).sort(function (a, b) {
      // Dono squeeze wale pehle, phir jo level ke sabse paas.
      var da = (a.wt[2] >= 0 && a.wt[3] >= 0) ? 0 : 1, db = (b.wt[2] >= 0 && b.wt[3] >= 0) ? 0 : 1;
      if (da !== db) return da - db;
      return gap(a) - gap(b);
    });
  }

  function gap(r) {
    var px = r._px != null ? r._px : r.close;
    return px ? Math.abs(r.wt[4] - px) / px * 100 : 999;
  }

  function list(st, tf, rows) {
    if (!rows.length) {
      return '<p class="empty">Is chhanni par koi stock nahi. Squeeze mein "Koi bhi ek" chuno.</p>';
    }
    return rows.map(function (r) {
      var w = r.wt, up = w[1] === 1;
      var px = r._px;
      var tags = (w[2] >= 0 ? ' <span class="tag sqz">PRICE SQZ</span>' : '') +
        (w[3] >= 0 ? ' <span class="tag sqz">RSI SQZ</span>' : '');
      var sq = [];
      if (w[2] >= 0) sq.push('price squeeze ' + agoTxt(tf, w[2]));
      if (w[3] >= 0) sq.push('RSI squeeze ' + agoTxt(tf, w[3]));
      var meta = 'HA close ' + num(w[5]) + (up ? ' > upper BB ' : ' < lower BB ') + num(w[6]) + ' · ' + sq.join(', ');
      var crossed = up ? px >= w[4] : px <= w[4];
      var lv = (up ? 'high ' : 'low ') + num(w[4]);
      var sub, cls;
      if (w[7] || crossed) {
        sub = lv + ' toot gaya' + (crossed ? ' · abhi ' + num(px) : '');
        cls = ' ok' + (up ? '' : ' dn');
      } else {
        sub = lv + ' toote to entry · abhi ' + num(gap(r), 2) + '% door';
        cls = ' hold';
      }
      return '<a class="row" href="#/stock/' + esc(r.sym) + '/' + esc(tf) + '">' +
        '<span class="grow">' +
          '<span class="name">' + esc(r.sym) + ' ' + sideTag(up ? 'BUY' : 'SELL') + tags + '</span>' +
          '<span class="meta">' + esc(meta) + '</span>' +
          '<span class="meta' + cls + '">' + esc(sub) + '</span>' +
        '</span>' +
        '<span class="right"><span class="big num">' + num(px) + '</span>' +
        '<span class="tfpill">' + esc(tf) + '</span></span>' +
      '</a>';
    }).join('');
  }

  function viewWatch(st) {
    var w = st.wt;
    var tf = w.tf === '1D' ? '1D' : '1W';
    var got = rowsOf(st, tf);
    got.rows.forEach(function (r) { r._px = nowPx(st, r); });
    var c = counts(got.rows, w);
    var rows = pick(got.rows, w);
    var other = rowsOf(st, tf === '1W' ? '1D' : '1W');

    var seg = function (act, items, chosen) {
      return '<div class="seg">' + items.map(function (x) {
        return '<button type="button" data-act="' + act + '" data-v="' + x.id + '"' +
          ' aria-pressed="' + (x.id === chosen) + '">' + esc(x.name) + '</button>';
      }).join('') + '</div>';
    };
    var chip = function (act, v, on, text, n, cls) {
      return '<button class="chip' + (cls || '') + '" type="button" data-act="' + act + '" data-v="' + v + '"' +
        ' aria-pressed="' + on + '">' + esc(text) +
        (n == null ? '' : ' <span class="c num">' + n + '</span>') + '</button>';
    };

    var html = '<p class="lede">Squeeze ke baad jinhone <b>band ke bahar HA close</b> diya, jabki pichhli ' +
      'candle andar thi. Weekly list hafta band hone par banti hai aur poore agle hafte yahi rehti hai; ' +
      'daily list har din 3:35 ke baad, agle din ke liye.</p>';

    html += '<div class="panel">' + V.stepHead(1, 'KAUN SI LIST', tf === '1W' ? 'agle hafte ke liye' : 'agle din ke liye') +
      seg('wt-tf', [
        { id: '1W', name: 'Weekly · ' + (tf === '1W' ? c.any : (other.rows.length ? countAny(other.rows) : 0)) },
        { id: '1D', name: 'Daily · ' + (tf === '1D' ? c.any : (other.rows.length ? countAny(other.rows) : 0)) }
      ], tf) + '</div>';

    html += '<div class="panel">' + V.stepHead(2, 'KAUN SA SQUEEZE THA', (SQ.filter(function (x) { return x.id === w.sq; })[0] || SQ[0]).name) +
      '<div class="chips scroll inpanel">' + SQ.map(function (x) {
        return chip('wt-sq', x.id, x.id === w.sq, x.name, c[x.id], x.id === 'any' ? ' go' : '');
      }).join('') + '</div></div>';

    html += '<div class="panel">' + V.stepHead(3, 'TARAF', w.side === 'up' ? 'upar' : w.side === 'dn' ? 'neeche' : 'dono') +
      '<div class="chips">' +
        chip('wt-side', '*', w.side === '*', 'Dono', null, ' go') +
        chip('wt-side', 'up', w.side === 'up', 'Upper BB ke upar', c.up, ' act') +
        chip('wt-side', 'dn', w.side === 'dn', 'Lower BB ke neeche', c.dn, ' dn') +
      '</div></div>';

    html += '<div class="label">' + (got.dt
        ? esc((tf === '1W' ? 'HAFTA ' : 'DIN ') + candleTxt(tf, got.dt).toUpperCase() + ' KI CLOSING · ' + rows.length + ' STOCK')
        : 'LIST') + '</div>';
    html += '<div class="group">' + (got.dt ? list(st, tf, rows)
      : '<p class="empty">' + (tf === '1W' ? 'Weekly' : 'Daily') + ' list agle EOD scan (3:35 ke baad) mein aayegi.</p>') +
      '</div><div class="spacer"></div>';
    return html;
  }

  function countAny(rows) {
    return rows.filter(function (r) { return sqOk(r.wt, 'any'); }).length;
  }

  // Home ka card: dono list ek nazar mein.
  function homeCard(st) {
    var wk = rowsOf(st, '1W'), dy = rowsOf(st, '1D');
    if (!wk.dt && !dy.dt) return '';
    var names = function (g) {
      return g.rows.slice(0, 4).map(function (r) { return r.sym; }).join(', ') + (g.rows.length > 4 ? '…' : '');
    };
    return '<a class="watchcard" href="#/watch">' +
      '<div class="wc-h"><span class="wc-k">STOCKS TO WATCH</span><span class="wc-go">dekho ›</span></div>' +
      (wk.dt ? '<div class="wc-r"><b class="num">' + wk.rows.length + '</b><span><em>Weekly · agle hafte</em>' +
        esc(names(wk)) + '</span></div>' : '') +
      (dy.dt ? '<div class="wc-r"><b class="num">' + dy.rows.length + '</b><span><em>Daily · ' +
        esc(candleTxt('1D', dy.dt)) + ' ke baad</em>' + esc(names(dy)) + '</span></div>' : '') +
    '</a>';
  }

  V.watch = viewWatch;
  V.watchCard = homeCard;
})(window);
