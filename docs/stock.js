/* Scan by Akshay -- Khojo (search), stock ka panna, aur Home ke upar ka hissa.
   Teeno ek hi cheez par chalte hain: scanner ka r.sb -- "squeeze ke baad HA
   close band ke bahar", sabse naya:  [dt, t, b, s, lvl, adt, at, ab]
     dt/t  us candle ki tareekh (YYYYMMDD) aur waqt (HHMM)
     b     kitni candle pehle
     s     1 upper band ke upar (buy), 2 lower band ke neeche (sell)
     lvl   us candle ka high (sell mein low) -- yahi tootne par ACTIVE
     adt/at/ab  ACTIVE kab hua; abhi nahi to 0, 0, -1 */
(function (global) {
  'use strict';

  var V = global.V;
  var esc = V.esc, num = V.num, tfRank = V.tfRank, sideTag = V.sideTag;
  var setupName = V.setupName, sqzText = V.sqzText;

  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  // In frame par ek candle kai din ki hai -- "aaj/kal" ki jagah candle ginte hain.
  var BIG = ['2D', '3D', '1W', '2W', '3W', '1M', '6M', '12M'];

  function iso(n) {
    var s = String(n);
    return s.slice(0, 4) + '-' + s.slice(4, 6) + '-' + s.slice(6, 8);
  }

  function shortDate(i) {
    return parseInt(i.slice(8, 10), 10) + ' ' + MONTHS[parseInt(i.slice(5, 7), 10) - 1];
  }

  // Candle ka waqt TradingView jaisa (shuru ka) -- views.js ka candleTime.
  function hhmm(t, tf) { return V.candleTime(tf, t); }

  // Row ka ts ("2026-12-21T13:00") -- intraday par candle ka shuru ka waqt.
  // Stock kis index mein hai (feed.ix bits: 1 N50, 2 N100, 4 N200, 8 N500, 16 F&O).
  function ixLabel(st, sym) {
    var map = st.rawFeed && st.rawFeed.ix;
    if (!map || map[sym] == null) return 'Nifty Total Market';
    var b = map[sym];
    var name = b & 1 ? 'Nifty 50' : b & 2 ? 'Nifty 100' : b & 4 ? 'Nifty 200' : b & 8 ? 'Nifty 500' : 'Microcap';
    return name + (b & 16 ? ' · F&O' : '');
  }

  function tsText(u) {
    var s = String(u.ts || '');
    var d = s.slice(0, 10), t = s.slice(11, 16);
    if (!t || t === '00:00') return d ? shortDate(d) : '';
    return shortDate(d) + ' ' + hhmm(+t.replace(':', ''), u.tf);
  }

  function todayIso() {
    var d = new Date();
    return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
  }

  // "Aaj/Kal" tabhi sach hai jab feed ka sabse naya din sach much aaj ho;
  // warna (subah scan se pehle, chhutti par) seedhi tareekh.
  function relDay(st, i) {
    var days = st.days || [];
    if (days[0] !== todayIso()) return 'date';
    var di = days.indexOf(i);
    return di === 0 ? 'aaj' : di === 1 ? 'kal' : 'date';
  }

  function sbOf(st, r) {
    var a = r && r.sb;
    if (!Array.isArray(a) || a.length < 8) return null;
    var big = BIG.indexOf(r.tf) >= 0;
    var rel = function (b, i) {
      return big ? (b === 0 ? 'aaj' : b === 1 ? 'kal' : 'date') : relDay(st, i);
    };
    var o = {
      tf: r.tf, big: big,
      iso: iso(a[0]), t: a[1], b: a[2],
      side: a[3] === 1 ? 'up' : 'dn', lvl: a[4],
      active: a[7] >= 0, aiso: a[5] ? iso(a[5]) : '', at: a[6], ab: a[7]
    };
    o.rel = rel(o.b, o.iso);
    o.arel = o.active ? rel(o.ab, o.aiso) : '';
    return o;
  }

  // Chhota "kab": Aaj 10:15 · Kal 14:15 · 10 Dec · 2 candle pehle
  function whenTxt(o, act) {
    var rel = act ? o.arel : o.rel, i = act ? o.aiso : o.iso;
    var t = act ? o.at : o.t, b = act ? o.ab : o.b;
    if (o.big) return b === 0 ? 'isi candle' : b === 1 ? 'pichhli candle' : b + ' candle pehle';
    return (rel === 'aaj' ? 'Aaj' : rel === 'kal' ? 'Kal' : shortDate(i)) + (t ? ' ' + hhmm(t, o.tf) : '');
  }

  function headline(o) {
    if (o.big) {
      return o.b === 0 ? 'Isi candle par ho gaya'
        : o.b === 1 ? 'Pichhli candle par ho gaya tha'
        : o.b + ' candle pehle hua tha';
    }
    return o.rel === 'aaj' ? 'Aaj ho gaya'
      : o.rel === 'kal' ? 'Kal ho gaya tha'
      : shortDate(o.iso) + ' ko hua tha';
  }

  function bandTxt(o) {
    return o.side === 'up' ? 'upper BB ke upar close' : 'lower BB ke neeche close';
  }

  function lvlName(o) { return o.side === 'up' ? 'high' : 'low'; }

  function sbSide(o) { return sideTag(o.side === 'up' ? 'BUY' : 'SELL'); }

  // Kisi bhi list mein stock ke naam ke saath lagne wala nishaan.
  function activeTag(r) {
    var a = r && r.sb;
    if (!Array.isArray(a) || a[7] == null || a[7] < 0) return '';
    return '<span class="tag act ' + (a[3] === 1 ? 'up' : 'dn') + '">ACTIVE</span>';
  }

  function tfReady(st, tf) {
    return st.universe.some(function (r) { return r.tf === tf && Array.isArray(r.sb); });
  }

  /* ---------------- Home ka upar ka hissa ---------------- */

  function sbCard(r, o) {
    return '<a class="card ' + o.side + '" href="#/stock/' + esc(r.sym) + '/' + esc(r.tf) + '">' +
      '<div class="card-top"><span class="tag">' + esc(r.tf) + '</span>' +
        (o.active ? activeTag(r) : sbSide(o)) + '</div>' +
      '<div class="card-sym">' + esc(r.sym) + '</div>' +
      '<div class="card-price num">' + num(r.close) + '</div>' +
      '<div class="card-note lead num">' + lvlName(o) + ' ' + num(o.lvl) +
        (o.active ? ' toota' : ' par nazar') + '</div>' +
      '<div class="card-note">' + esc(o.active ? whenTxt(o, true) : 'close ' + whenTxt(o)) + '</div>' +
    '</a>';
  }

  // Chalti 1D candle par kya toota: k bits ka matlab wahi jo r.ev mein.
  function liveKind(k) {
    var up = k & 5, dn = k & 10;
    var side = up ? 'up' : 'dn';
    var rsi = side === 'up' ? (k & 1) : (k & 2), ha = side === 'up' ? (k & 4) : (k & 8);
    var what = rsi && ha ? 'HA close + RSI' : ha ? 'HA close' : 'RSI';
    return { side: side, what: what + (side === 'up' ? ' upper band ke upar' : ' lower band ke neeche') };
  }

  function liveRows(st) {
    if (!st.live) return [];
    var out = [];
    Object.keys(st.live.map).forEach(function (sym) {
      var lv = st.live.map[sym];
      if (lv.k) out.push({ sym: sym, lv: lv, kind: liveKind(lv.k) });
    });
    return out;
  }

  function liveCard(x, at) {
    return '<a class="card ' + x.kind.side + ' live" href="#/stock/' + esc(x.sym) + '/1D">' +
      '<div class="card-top"><span class="tag">1D</span><span class="tag wait">CLOSING BAAKI</span></div>' +
      '<div class="card-sym">' + esc(x.sym) + '</div>' +
      '<div class="card-price num">' + num(x.lv.close) + '</div>' +
      '<div class="card-note lead">' + esc(x.kind.what) + '</div>' +
      '<div class="card-note">' + esc(at) + ' tak · pakka nahi</div>' +
    '</a>';
  }

  function tile(href, n, k, sub, cls) {
    return '<a class="tile ' + cls + '" href="' + href + '">' +
      '<span class="tile-n num">' + n + '</span>' +
      '<span class="tile-k">' + esc(k) + '</span>' +
      '<span class="tile-s">' + esc(sub) + '</span></a>';
  }

  function homeTop(st) {
    var day0 = (st.days || [])[0];
    var live = day0 === todayIso();
    var open = global.Shell && Shell.marketHours();
    var html = '<div class="dayline"><span class="dl-day">' +
        (day0 ? (live ? 'Aaj · ' : 'Aakhri din · ') + shortDate(day0) : 'Scan by Akshay') + '</span>' +
      '<span class="dl-mkt' + (open ? ' on' : '') + '"><i></i>' + (open ? 'Bazaar khula' : 'Bazaar band') + '</span></div>';

    var act = [], wait = [];
    if (day0) {
      st.universe.forEach(function (r) {
        var o = sbOf(st, r);
        if (!o || o.big) return;
        if (o.active && o.aiso === day0) act.push({ r: r, o: o });
        else if (!o.active && o.iso === day0) wait.push({ r: r, o: o });
      });
    }
    var lives = liveRows(st);
    var real = st.allAlerts.filter(function (a) { return V.APP_SETUPS.indexOf(a.setup) < 0; });
    var dayTxt = live ? 'aaj' : (day0 ? shortDate(day0) : '');

    html += '<div class="tiles">' +
      tile('#/search?state=actday&tf=all', act.length, 'ACTIVE hue', dayTxt + ' high/low toota', 'act') +
      tile('#/search?state=wait&when=aaj&tf=all', wait.length, 'Intezaar', dayTxt + ' band ke bahar close', 'wait') +
      (st.live
        ? tile('#/search?tf=1D&when=live', lives.length, 'Closing baaki', '1D · ' + st.live.at + ' tak', 'live')
        : tile('#/squeeze', st.universe.filter(function (r) { return r.tf === '1D' && (r.rsq || r.psq); }).length,
            'Squeeze mein', '1D · abhi tight', 'sqz')) +
      tile('#/channels', real.length, 'Scanner signals', 'saare channel', 'sig') +
    '</div>';

    html += (V.watchCard ? V.watchCard(st) : '') +
      '<a class="searchbox" href="#/search">' + SEARCH_SVG +
      '<span>Stock khojo -- LT, RELIANCE…</span></a>';

    var order = function (x, y) {
      return (tfRank(y.r.tf) - tfRank(x.r.tf)) ||
        ((x.o.active ? x.o.ab : x.o.b) - (y.o.active ? y.o.ab : y.o.b));
    };
    var rail = function (title, sub, items, href) {
      if (!items.length) return '';
      return '<div class="rowhead"><div><h2>' + esc(title) + '</h2><p>' + esc(sub) + '</p></div>' +
        '<a class="n" href="' + href + '">sab ' + items.length + ' ›</a></div>' +
        '<div class="rail">' + items.sort(order).slice(0, 18).map(function (x) {
          return sbCard(x.r, x.o);
        }).join('') + '</div>';
    };
    if (lives.length) {
      html += '<div class="rowhead"><div><h2>1D · closing baaki</h2>' +
        '<p>Aaj ki candle abhi band ke bahar -- 3:30 tak badal sakta hai</p></div>' +
        '<a class="n" href="#/search?tf=1D&when=live">sab ' + lives.length + ' ›</a></div>' +
        '<div class="rail">' + lives.slice(0, 18).map(function (x) { return liveCard(x, st.live.at); }).join('') + '</div>';
    }
    html += rail('ACTIVE · ' + dayTxt, 'Squeeze ke baad nikle, aur candle ka high/low bhi toot gaya',
      act, '#/search?state=actday&tf=all');
    html += rail('Intezaar · ' + dayTxt, 'Band ke bahar close hua, high/low tootna baaki',
      wait, '#/search?state=wait&when=aaj&tf=all');
    return html;
  }

  var SEARCH_SVG = '<svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true">' +
    '<circle cx="9" cy="9" r="5.6" fill="none" stroke="currentColor" stroke-width="1.7"/>' +
    '<path d="m13.2 13.2 3.6 3.6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>';

  /* ---------------- Khojo ---------------- */

  // 'all' = 15m se 1D tak saare. 2D/1W jaise frame par "aaj/kal" ka matlab
  // candle hai, din nahi -- unhe milane se ginti galat lagti, isliye alag.
  function searchRows(st) {
    var x = st.sx;
    var q = (x.q || '').trim().toUpperCase();
    var all = x.tf === 'all';
    var liveOn = x.tf === '1D' && !!st.live;
    var when = (x.when === 'live' && !liveOn) ? '*' : x.when;
    var pool = st.universe.filter(function (r) {
      return all ? BIG.indexOf(r.tf) < 0 : r.tf === x.tf;
    });
    var items = pool.map(function (r) {
      var lv = liveOn && st.live.map[r.sym];
      return { r: r, o: sbOf(st, r), lv: lv && lv.k ? lv : null };
    });
    var counts = { all: items.length, aaj: 0, kal: 0, date: 0, act: 0, wait: 0, actday: 0, live: 0 };
    items.forEach(function (it) {
      if (it.lv) counts.live++;
      if (!it.o) return;
      counts[it.o.rel]++;
      counts[it.o.active ? 'act' : 'wait']++;
      if (it.o.active && it.o.arel === 'aaj') counts.actday++;
    });
    items = items.filter(function (it) {
      if (q && it.r.sym.toUpperCase().indexOf(q) < 0) return false;
      if (when === 'live') { if (!it.lv) return false; }
      else if (when !== '*' && (!it.o || it.o.rel !== when)) return false;
      if (x.state === 'act' && !(it.o && it.o.active)) return false;
      if (x.state === 'actday' && !(it.o && it.o.active && it.o.arel === 'aaj')) return false;
      if (x.state === 'wait' && !(it.o && !it.o.active)) return false;
      return true;
    });
    items.sort(function (a, b) {
      if (q) {
        var pa = a.r.sym.toUpperCase().indexOf(q) === 0 ? 0 : 1;
        var pb = b.r.sym.toUpperCase().indexOf(q) === 0 ? 0 : 1;
        if (pa !== pb) return pa - pb;
        if (a.r.sym.length !== b.r.sym.length && pa === 0) return a.r.sym.length - b.r.sym.length;
        if (a.r.sym !== b.r.sym) return a.r.sym < b.r.sym ? -1 : 1;
        return tfRank(b.r.tf) - tfRank(a.r.tf);
      }
      if (!!a.o !== !!b.o) return a.o ? -1 : 1;
      if (all && a.r.tf !== b.r.tf) return tfRank(b.r.tf) - tfRank(a.r.tf);
      if (a.o && a.o.b !== b.o.b) return a.o.b - b.o.b;
      return a.r.sym < b.r.sym ? -1 : 1;
    });
    return { rows: items, counts: counts, pool: pool.length, liveOn: liveOn, when: when };
  }

  function searchList(st, res) {
    var x = st.sx;
    res = res || searchRows(st);
    if (!res.pool) return '<p class="empty">' + esc(x.tf) + ' ka data abhi feed mein nahi hai.</p>';
    if (!res.rows.length) {
      return '<p class="empty">' + (x.q ? '"' + esc(x.q.toUpperCase()) + '" naam ka koi stock ' : 'Koi stock ') +
        (res.when !== '*' || x.state !== '*' ? 'is chhanni par nahi. Upar "Sab" chuno.' : 'nahi mila.') + '</p>';
    }
    var ready = x.tf === 'all' || tfReady(st, x.tf);
    return res.rows.slice(0, 120).map(function (it) {
      var r = it.r, o = it.o, lv = it.lv;
      var meta, sub = '', cls = '';
      if (lv && res.when === 'live') {
        meta = 'Aaj ki candle abhi ' + liveKind(lv.k).what;
        sub = 'closing baaki · ' + st.live.at + ' tak · abhi ' + num(lv.close);
        cls = ' hold';
      } else if (o) {
        meta = headline(o) + ' · ' + bandTxt(o) + (o.t && !o.big ? ' · ' + hhmm(o.t, o.tf) : '');
        if (o.active) { sub = lvlName(o) + ' ' + num(o.lvl) + ' toota · ' + whenTxt(o, true); cls = ' ok ' + o.side; }
        else { sub = lvlName(o) + ' ' + num(o.lvl) + ' toote to active'; cls = ' hold'; }
      } else {
        meta = !ready ? 'Ye data agle scan ke baad aayega'
          : (r.rsq || r.psq) ? 'Squeeze chal raha hai -- close ka intezaar'
          : 'Squeeze ke baad band ke bahar close nahi';
      }
      return '<a class="row" href="#/stock/' + esc(r.sym) + '/' + esc(r.tf) + '">' +
        '<span class="grow">' +
          '<span class="name">' + esc(r.sym) + (o ? ' ' + sbSide(o) : '') + ' ' + activeTag(r) +
            (lv ? ' <span class="tag wait">CLOSING BAAKI</span>' : '') + '</span>' +
          '<span class="meta">' + esc(meta) + '</span>' +
          (sub ? '<span class="meta' + cls + '">' + esc(sub) + '</span>' : '') +
        '</span>' +
        '<span class="right"><span class="big num">' + num(lv && res.when === 'live' ? lv.close : r.close) + '</span>' +
        '<span class="tfpill">' + esc(r.tf) + '</span></span>' +
      '</a>';
    }).join('');
  }

  function searchNote(st, res) {
    var n = res.rows.length;
    return n + ' nateeje · ' + (st.sx.tf === 'all' ? '15m se 1D tak' : st.sx.tf) + (n > 120 ? ' · pehle 120 dikh rahe hain' : '');
  }

  function viewSearch(st) {
    var x = st.sx;
    var res = searchRows(st);
    var c = res.counts;
    var tfs = (st.univTfs && st.univTfs.length) ? st.univTfs : st.feedTfs;
    var big = BIG.indexOf(x.tf) >= 0;
    var when = res.when;
    var chip = function (act, v, on, text, n, cls) {
      return '<button class="chip' + (cls || '') + '" type="button" data-act="' + act + '" data-v="' + v + '"' +
        ' aria-pressed="' + on + '">' + esc(text) +
        (n == null ? '' : ' <span class="c num">' + n + '</span>') + '</button>';
    };

    var html = '<div class="searchbox">' + SEARCH_SVG +
      '<input id="q" type="search" data-act="q" value="' + esc(x.q || '') + '"' +
        ' placeholder="Stock ka naam -- jaise LT" autocomplete="off" autocorrect="off"' +
        ' autocapitalize="characters" spellcheck="false" enterkeyhint="search">' +
      '<button type="button" data-act="q-clear" aria-label="Saaf karo">&times;</button></div>';

    html += '<div class="panel">' + V.stepHead(1, 'TIMEFRAME', x.tf === 'all' ? '15m se 1D tak' : x.tf) +
      '<div class="chips scroll inpanel">' +
      chip('sx-tf', 'all', x.tf === 'all', 'Sab TF', null, ' go') +
      tfs.map(function (tf) { return chip('sx-tf', tf, tf === x.tf, tf); }).join('') + '</div></div>';

    html += '<div class="panel">' + V.stepHead(2, 'BAND KE BAHAR CLOSE KAB', '') +
      '<div class="chips scroll inpanel">' +
        chip('sx-when', '*', when === '*', 'Sab', c.all, ' go') +
        (res.liveOn ? chip('sx-when', 'live', when === 'live', 'Abhi · closing baaki', c.live, ' wait') : '') +
        chip('sx-when', 'aaj', when === 'aaj', big ? 'Isi candle' : 'Aaj hua', c.aaj) +
        chip('sx-when', 'kal', when === 'kal', big ? 'Pichhli candle' : 'Kal hua', c.kal) +
        chip('sx-when', 'date', when === 'date', 'Usse pehle', c.date) +
      '</div></div>';

    html += '<div class="panel">' + V.stepHead(3, 'HAAL', '') +
      '<div class="chips scroll inpanel">' +
        chip('sx-state', '*', x.state === '*', 'Koi bhi', null, ' go') +
        chip('sx-state', 'actday', x.state === 'actday', big ? 'Isi candle ACTIVE' : 'Aaj ACTIVE hue', c.actday, ' act') +
        chip('sx-state', 'act', x.state === 'act', 'ACTIVE', c.act, ' act') +
        chip('sx-state', 'wait', x.state === 'wait', 'Intezaar', c.wait, ' wait') +
      '</div></div>';

    var plain = !x.q && when === '*' && x.state === '*';
    if (plain && x.recent && x.recent.length) {
      html += '<div class="label">HAAL MEIN DEKHE</div><div class="chips">' + x.recent.map(function (s) {
        return '<a class="chip" href="#/stock/' + esc(s) + '">' + esc(s) + '</a>';
      }).join('') + '</div>';
    }

    html += '<div class="label" id="q-note">' + esc(searchNote(st, res)) + '</div>' +
      '<div id="q-list" class="group">' + searchList(st, res) + '</div><div class="spacer"></div>';
    return html;
  }

  /* ---------------- Stock ka panna ---------------- */

  // 1D ki chalti candle -- pakki closing se alag peela patta.
  function liveState(st, u) {
    var lv = u.tf === '1D' && st.live && st.live.map[u.sym];
    if (!lv || !lv.k) return '';
    var kd = liveKind(lv.k);
    return '<div class="state live"><b>CLOSING BAAKI</b><span>Aaj ki candle abhi <em>' + esc(kd.what) + '</em>' +
      ' · ' + esc(st.live.at) + ' tak, bhav <em class="num">' + num(lv.close) + '</em>. 3:30 ki closing tak badal sakta hai.</span></div>';
  }

  function statusCard(st, u) {
    var o = sbOf(st, u);
    var kick = '<div class="status-k">SQUEEZE KE BAAD BAND KE BAHAR CLOSE · ' + esc(u.tf) + '</div>';
    if (!o) {
      var why = !tfReady(st, u.tf) ? 'Ye data agle scan ke baad aayega.'
        : (u.rsq || u.psq) ? 'Squeeze abhi chal raha hai -- band ke bahar close ka intezaar hai.'
        : (u.hab || u.hbl) ? 'HA close band ke ' + (u.hab ? 'upar' : 'neeche') + ' hai, par usse pehle squeeze nahi tha.'
        : 'Pichhli 20 candle mein squeeze ke baad band ke bahar koi close nahi.';
      return '<div class="status none">' + kick +
        '<div class="status-h">Abhi nahi hua</div>' +
        '<div class="status-s">' + esc(why) + '</div>' + liveState(st, u) + '</div>';
    }
    var state;
    if (o.active) {
      state = '<div class="state active ' + o.side + '"><b>ACTIVE</b><span>' +
        (o.side === 'up' ? 'High ' : 'Low ') + '<em class="num">' + num(o.lvl) + '</em> toot gaya · ' +
        esc(whenTxt(o, true)) + '</span></div>';
    } else {
      var gap = u.close ? Math.abs(o.lvl - u.close) / u.close * 100 : null;
      state = '<div class="state"><b>INTEZAAR</b><span>' +
        (o.side === 'up' ? 'High ' : 'Low ') + '<em class="num">' + num(o.lvl) + '</em> toote to active' +
        (gap != null ? ' · abhi <em class="num">' + num(gap, 2) + '%</em> door' : '') + '</span></div>';
    }
    return '<div class="status ' + o.side + '">' + kick +
      '<div class="status-h">' + esc(headline(o)) + '</div>' +
      '<div class="status-s">HA ' + esc(bandTxt(o)) + ' · ' + esc(whenTxt(o)) + ' ' + sbSide(o) + '</div>' +
      state + liveState(st, u) + '</div>';
  }

  function tfTable(st, rows, tf) {
    return '<div class="label">SAB TIMEFRAME PAR · DABAO TO WAHI KHULE</div><div class="group">' + rows.map(function (r) {
      var o = sbOf(st, r);
      var name, meta, pill;
      if (o) {
        name = esc(whenTxt(o)) + ' ' + sbSide(o);
        meta = bandTxt(o) + ' · ' + lvlName(o) + ' ' + num(o.lvl);
        pill = o.active ? '<span class="pill act ' + o.side + '">ACTIVE</span>'
          : '<span class="pill wait">intezaar</span>';
      } else {
        name = (r.rsq || r.psq) ? 'Squeeze chal raha hai' : 'Abhi nahi hua';
        meta = 'RSI band ' + num(r.rsiw, 1) + ' pts · price ' + num(r.prw, 1) + '%';
        pill = '<span class="pill quiet">--</span>';
      }
      return '<button class="row" type="button" data-act="stock-tf" data-v="' + esc(r.tf) + '"' +
        ' aria-pressed="' + (r.tf === tf) + '">' +
        '<span class="badge-sq' + (r.tf === tf ? '' : ' plain') + '">' + esc(r.tf) + '</span>' +
        '<span class="grow"><span class="name">' + name + '</span>' +
        '<span class="meta">' + esc(meta) + '</span></span>' + pill + '</button>';
    }).join('') + '</div>';
  }

  function viewStock(st, sym, tf) {
    var rows = st.universe.filter(function (r) { return r.sym === sym; })
      .sort(function (a, b) { return tfRank(a.tf) - tfRank(b.tf); });
    var mine = st.allAlerts.filter(function (a) { return a.sym === sym; })
      .sort(function (a, b) { return tfRank(a.tf) - tfRank(b.tf); });
    if (!rows.length && !mine.length) {
      return '<p class="empty">' + esc(sym) + ' ka data feed mein nahi hai.</p>';
    }
    var has = function (t) { return rows.some(function (r) { return r.tf === t; }); };
    if (!tf) {
      tf = has(st.sx.tf) ? st.sx.tf : has('1D') ? '1D'
        : rows.length ? rows[rows.length - 1].tf : mine[0].tf;
    }
    var u = rows.filter(function (r) { return r.tf === tf; })[0];
    var here = mine.filter(function (a) { return a.tf === tf; });
    var px = u ? u.close : (here[0] ? here[0].close : (rows[0] && rows[0].close));

    var html = '<div class="shead"><div><div class="sym">' + esc(sym) + '</div>' +
      '<div class="ex">NSE · ' + esc(ixLabel(st, sym)) + '</div></div>' +
      '<div><div class="px num">' + num(px) + '</div>' +
      (u ? '<div class="pxs">' + esc(tf) + ' · ' + esc(tsText(u)) + '</div>' : '') +
      '</div></div>';

    html += '<div class="chips scroll">' + rows.map(function (r) {
      return '<button class="chip" type="button" data-act="stock-tf" data-v="' + esc(r.tf) + '"' +
        ' aria-pressed="' + (r.tf === tf) + '">' + esc(r.tf) +
        (activeTag(r) ? ' <span class="c">●</span>' : '') + '</button>';
    }).join('') + '</div>';

    if (!u) {
      html += '<p class="empty">' + esc(tf) + ' ka poora data abhi feed mein nahi hai.</p>';
    } else {
      html += statusCard(st, u);
    }

    if (here.length && here[0].entry) {
      html += '<div class="panel good"><div class="panel-head">' +
        '<span class="k" style="color:var(--buy)">ENTRY TRIGGER · ' + esc(setupName(here[0].setup)) + '</span></div>' +
        '<div style="margin-top:7px;font-size:14px;font-weight:600;line-height:1.45">' +
        (here[0].side === 'SELL' ? 'Candle ka low ' : 'Candle ka high ') +
        '<span class="num">' + num(here[0].entry) + '</span> break ho to lena</div></div>';
    }

    if (rows.length > 1) html += tfTable(st, rows, tf);

    if (u) {
      html += '<div class="label">RSI BAND · ' + esc(tf) + '</div><div class="kv">' +
        '<div><div class="k">RSI</div><div class="v num">' + num(u.rsi, 1) + '</div></div>' +
        '<div><div class="k">BAND PTS</div><div class="v num">' + num(u.rsiw, 1) +
          (u.rwlo != null ? '<span class="lo"> / ' + num(u.rwlo, 1) + '</span>' : '') + '</div></div>' +
        '<div><div class="k">LOW SE</div><div class="v num">' +
          num(u.rratio2 != null ? u.rratio2 : u.rratio, 2) + 'x</div></div>' +
        '<div><div class="k">100 CANDLE</div><div class="v num">' + num(u.rpctl, 0) + '</div></div>' +
      '</div>';
      html += '<div class="label">PRICE BAND · ' + esc(tf) + '</div><div class="kv">' +
        '<div><div class="k">SQ%</div><div class="v num">' + num(u.sq, 1) + '</div></div>' +
        '<div><div class="k">BAND %</div><div class="v num">' + num(u.prw, 1) +
          (u.pwlo != null ? '<span class="lo"> / ' + num(u.pwlo, 1) + '</span>' : '') + '</div></div>' +
        '<div><div class="k">LOW SE</div><div class="v num">' +
          num(u.pratio2 != null ? u.pratio2 : u.pratio, 2) + 'x</div></div>' +
        '<div><div class="k">100 CANDLE</div><div class="v num">' + num(u.ppctl, 0) + '</div></div>' +
      '</div>';

      var bits = [];
      // "Kitni aur tight ho sakti hai" -- 7.99% apne aap mein tight lagta hai,
      // par is stock ki apni 100-candle low 4.53% ho to baat badal jaati hai.
      if (u.prw != null && u.pwlo != null && u.pwlo > 0) {
        var room = u.prw / u.pwlo;
        bits.push(room <= 1.05
          ? 'Price band <b>100 candle ki sabse patli</b> ke aas-paas (' + num(u.prw, 2) + '%)'
          : 'Price band <b>' + num(u.prw, 2) + '%</b> -- is stock ki 100-candle sabse patli <b>' +
            num(u.pwlo, 2) + '%</b> hai, yaani abhi <b>' + num(room, 1) + 'x</b> chaudi');
      }
      if (u.sqz_ago === 0) bits.push('RSI band ki chaudai <b>apne 20-bar low par</b>');
      else if (u.sqz_ago < 999) bits.push('RSI band chaudai low se <b>' + u.sqz_ago + ' candle</b> door');
      if (u.rsq) bits.push('RSI par <b>asli squeeze</b> (BB, Keltner ke andar)');
      if (u.psq) bits.push('Price par <b>asli squeeze</b> (' + (['1M', '6M', '12M'].indexOf(u.tf) >= 0
        ? 'band ki chaudai kam aur apne haal ke low ke paas' : 'BB, Keltner ke andar') + ')');
      if (u.hab) bits.push('HA close abhi upper BB ke <b>upar</b>');
      if (u.hbl) bits.push('HA close abhi lower BB ke <b>neeche</b>');
      if (u.mbb_b) bits.push('Mid-BB ke <b>upar</b> close');
      if (u.mbb_s) bits.push('Mid-BB ke <b>neeche</b> close');
      if (bits.length) html += '<div class="label">BAND KA HAAL</div><div class="panel notes">' + bits.map(function (b) { return '<p>' + b + '</p>'; }).join('') + '</div>';
    }

    html += V.evLines(st, u);

    if (mine.length) {
      html += '<div class="label">ISKE SCANNER ALERTS</div><div class="group">' + mine.map(function (a) {
        return '<button class="row" type="button" data-act="stock-tf" data-v="' + esc(a.tf) + '">' +
          '<span class="badge-sq plain">' + esc(a.tf) + '</span>' +
          '<span class="grow"><span class="name">' + esc(setupName(a.setup)) + '</span>' +
          '<span class="meta">' + esc(sqzText(a.sqz_ago) || ('SQ% ' + num(a.sq, 1))) + '</span></span>' +
          (a.side ? sideTag(a.side) : '') + '</button>';
      }).join('') + '</div>';
    }

    html += '<div class="btnrow"><a class="btn wide" ' + V.tvLink(sym) + '>' +
      'TradingView mein kholo</a></div><div class="spacer"></div>';
    return html;
  }

  V.sbOf = sbOf;
  V.activeTag = activeTag;
  V.homeTop = homeTop;
  V.liveKind = liveKind;
  V.search = viewSearch;
  V.searchRows = searchRows;
  V.searchList = searchList;
  V.searchNote = searchNote;
  V.stock = viewStock;
})(window);
