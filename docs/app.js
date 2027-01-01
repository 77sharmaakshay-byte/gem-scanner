/* Scan by Akshay -- data, routing, aur on-demand scan.
   Feed ek static JSON hai jo scanner har run par commit karta hai; filter
   sab kuch phone ke andar hota hai, to koi server nahi chahiye. */
(function (global) {
  'use strict';

  var FEED_URL = 'feed.json';

  var LS_TOKEN = 'sba.token';
  var LS_FEED = 'sba.feed';
  var LS_FILTER = 'sba.filter';
  var LS_SQ = 'sba.sq';
  var LS_BO = 'sba.bo';
  var LS_TV = 'sba.tv';
  var LS_SX = 'sba.sx';
  var LS_UI = 'sba.ui';
  var LS_WT = 'sba.wt';
  var LS_SC = 'sba.sc';
  var LS_IX = 'sba.ix';

  var st = {
    feed: null,
    allAlerts: [],
    alerts: [],
    universe: [],
    feedTfs: [],
    univTfs: [],
    filter: { setups: [], tfs: [], side: '', maxBars: 999, maxWidth: 0 },
    sq: { tf: '1D', band: 'rsi', scale: 'best', view: 'tight', top: 25, bars: 4 },
    bo: { tf: '1H', when: 'day', day: 0, span: false, bars: 2, trig: 'price', side: '*',
          band: 'rsi', scale: 'pre', top: 25 },
    // Khojo aur stock ka panna: kis timeframe par, kab hua, kis haal mein.
    sx: { tf: '1D', when: '*', state: '*', q: '', recent: [] },
    // Squeeze/Breakout ke control khule hain ya simte hue.
    ui: { sq: true, bo: true },
    // Stocks to watch: weekly ya daily, kaun sa squeeze, kis taraf.
    // Scan tab: TF, Buy/Sell, HA close, squeeze aur har band ka slider.
    sc: { tf: '1D', side: 'buy', ha: 'upper', sq: 'price', rx: 'all', rc: 'cross',
          price: { scale: 'rel', top: null }, rsi: { scale: 'rel', top: null } },
    // ICT tab: kaun sa setup.
    ic: { kind: '*' },
    // Gem tab: naye ya haal ke, kis taraf, kaun sa TF.
    gm: { tf: 'all', side: '*', when: 'new' },
    // aq: 'Sirf asli squeeze' -- default band (user: 'main khud dekh lunga', 1 Jan 2027).
    wt: { tf: '1W', sq: 'any', side: '*', yr: 'cur', m: 'w', cut: null, hi: 1, aq: 0, v: 2 },
    // Upar ki index patti: all / 50 / 200 / 500 / fno.
    ix: 'all',
    runNote: '',
    loadError: ''
  };

  var app = document.getElementById('app');
  var stampEl = document.getElementById('stamp');
  var refreshBtn = document.getElementById('refresh');
  var backBtn = document.getElementById('back');
  var ptrEl = document.getElementById('ptr');
  var ttlEl = document.getElementById('ttl');
  var lastKey = '';

  /* ---------------- storage ---------------- */

  function readJSON(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) {
      return fallback;
    }
  }

  function writeJSON(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* private mode */ }
  }

  function token() {
    try { return localStorage.getItem(LS_TOKEN) || ''; } catch (e) { return ''; }
  }

  /* ---------------- feed ---------------- */

  function toObjects(block) {
    if (!block || !block.cols || !block.rows) return [];
    var cols = block.cols;
    return block.rows.map(function (row) {
      var obj = {};
      for (var i = 0; i < cols.length; i++) obj[cols[i]] = row[i];
      return obj;
    });
  }

  // Har timeframe ke itne sabse patli band wale apne channel mein aate hain.
  var ABS_TOP = 10;

  // Absolute channels app khud banata hai -- scanner inka alert nahi
  // bhejta. Universe mein har stock x TF ka row hota hai, usi se har TF ke
  // sabse patli band wale nikal kar alert jaisa row ban jaata hai, taaki ye
  // Feed, Channels aur Filter -- teeno mein apne aap aa jayein.
  function absoluteRows(universe) {
    var out = [];
    [['rsiw', 'RSI_Band_Absolute'], ['prw', 'Price_Band_Absolute']].forEach(function (pair) {
      var field = pair[0], setup = pair[1];
      var byTf = {};
      universe.forEach(function (r) {
        if (r[field] == null) return;
        (byTf[r.tf] = byTf[r.tf] || []).push(r);
      });
      Object.keys(byTf).forEach(function (tf) {
        byTf[tf].slice().sort(function (a, b) { return a[field] - b[field]; })
          .slice(0, ABS_TOP).forEach(function (r) {
            out.push({
              setup: setup, tf: r.tf, sym: r.sym, side: '',
              close: r.close, sq: r.sq, rsibb: r.rsibb,
              sqz_ago: field === 'prw' ? r.psqz_ago : r.sqz_ago,
              entry: null, ts: r.ts
            });
          });
      });
    });
    return out;
  }

  // 1D ki chalti candle: "abhi band ke bahar, closing baaki". Tabhi maano jab
  // list aaj ki ho aur 1D ka asli (pakki closing wala) scan us din ka na aaya ho.
  function liveOf(feed, universe) {
    var lv = feed.live;
    if (!lv || lv.tf !== '1D' || !Array.isArray(lv.rows) || !Array.isArray(lv.cols) || !lv.day) return null;
    var now = new Date();
    var today = now.getFullYear() + '-' + ('0' + (now.getMonth() + 1)).slice(-2) + '-' + ('0' + now.getDate()).slice(-2);
    if (lv.day !== today) return null;
    var closed = universe.some(function (r) { return r.tf === '1D' && String(r.ts || '').slice(0, 10) >= lv.day; });
    if (closed) return null;
    var map = {};
    lv.rows.forEach(function (row) {
      var o = {};
      lv.cols.forEach(function (c, i) { o[c] = row[i]; });
      map[o.sym] = o;
    });
    return { day: lv.day, at: String(lv.at || '').replace(/^0/, ''), seen: lv.seen || 0, map: map };
  }

  // Index patti: feed.ix mein har stock ke bits -- 1 N50, 2 N100, 4 N200,
  // 8 N500, 16 F&O, 0 = sirf Total Market.
  var IX_BIT = { '50': 1, '200': 4, '500': 8, fno: 16 };
  var IX_OPTS = [['all', 'Sab'], ['50', 'Nifty 50'], ['200', 'Nifty 200'], ['500', 'Nifty 500'], ['fno', 'F&O']];

  function ixKeep(feed) {
    var bit = IX_BIT[st.ix];
    var map = feed && feed.ix;
    if (!bit || !map || !Object.keys(map).length) return null;
    var keep = {};
    Object.keys(map).forEach(function (s) { if (map[s] & bit) keep[s] = true; });
    return keep;
  }

  function cutBlock(block, keep, col) {
    if (!block || !Array.isArray(block.rows)) return block;
    var i = col == null ? (block.cols || []).indexOf('sym') : col;
    if (i < 0) return block;
    var out = {};
    Object.keys(block).forEach(function (k) { out[k] = block[k]; });
    out.rows = block.rows.filter(function (r) { return keep[r[i]]; });
    return out;
  }

  // Poori feed se sirf chune index ke stock.
  function ixView(feed) {
    var keep = ixKeep(feed);
    if (!keep) return feed;
    var out = {};
    Object.keys(feed).forEach(function (k) { out[k] = feed[k]; });
    out.universe = cutBlock(feed.universe, keep);
    out.alerts = cutBlock(feed.alerts, keep);
    if (feed.live) out.live = cutBlock(feed.live, keep);
    if (feed.ict) out.ict = cutBlock(feed.ict, keep);
    if (feed.y12) out.y12 = cutBlock(feed.y12, keep, 0);
    if (feed.y6) out.y6 = cutBlock(feed.y6, keep, 0);
    return out;
  }

  function ixBar() {
    var map = st.rawFeed && st.rawFeed.ix;
    if (!map || !Object.keys(map).length) return '';
    var syms = Object.keys(map);
    return '<div class="chips scroll ixbar" role="group" aria-label="Index">' +
      IX_OPTS.map(function (o) {
        var bit = IX_BIT[o[0]];
        var n = bit ? syms.filter(function (s) { return map[s] & bit; }).length : syms.length;
        return '<button class="chip" type="button" data-act="ix" data-v="' + o[0] + '" aria-pressed="' +
          (st.ix === o[0] ? 'true' : 'false') + '">' + V.esc(o[1]) + ' <b>' + n + '</b></button>';
      }).join('') + '</div>';
  }

  function adopt(rawFeed) {
    st.rawFeed = rawFeed;
    var feed = ixView(rawFeed);
    st.feed = feed;
    st.universe = toObjects(feed.universe);
    st.days = Array.isArray(feed.days) ? feed.days : [];
    st.live = liveOf(feed, st.universe);
    st.y12 = feed.y12 && Array.isArray(feed.y12.rows) ? feed.y12 : null;
    st.y6 = feed.y6 && Array.isArray(feed.y6.rows) ? feed.y6 : null;
    st.ict = feed.ict && Array.isArray(feed.ict.rows) ? feed.ict : null;
    st.allAlerts = toObjects(feed.alerts).concat(absoluteRows(st.universe));

    var seen = {};
    st.universe.forEach(function (r) { seen[r.tf] = true; });
    st.allAlerts.forEach(function (a) { seen[a.tf] = true; });
    st.feedTfs = Object.keys(seen).sort(function (a, b) {
      return V.tfRank(a) - V.tfRank(b);
    });
    // Squeeze funnel sirf universe rows par chalta hai. Alert mein 1D ho
    // sakta hai jabki uska universe abhi scan nahi hua (higher TF 3:35 par
    // chalta hai) -- isliye uske chips alag list se aate hain.
    var seenU = {};
    st.universe.forEach(function (r) { seenU[r.tf] = true; });
    st.univTfs = Object.keys(seenU).sort(function (a, b) {
      return V.tfRank(a) - V.tfRank(b);
    });
    // Alert rows mein band ki chaudai nahi hoti -- feed halki rakhne ke
    // liye. Universe se jod kar har jagah dikha dete hain.
    st.uidx = {};
    st.universe.forEach(function (r) { st.uidx[r.sym + '|' + r.tf] = r; });
    if (st.univTfs.length && st.univTfs.indexOf(st.sq.tf) < 0) {
      st.sq.tf = st.univTfs.indexOf('1D') >= 0 ? '1D' : st.univTfs[st.univTfs.length - 1];
    }
    if (st.univTfs.length && st.bo.tf !== 'all' && st.univTfs.indexOf(st.bo.tf) < 0) {
      st.bo.tf = st.univTfs.indexOf('1H') >= 0 ? '1H' : st.univTfs[st.univTfs.length - 1];
    }
    if (st.univTfs.length && st.sx.tf !== 'all' && st.univTfs.indexOf(st.sx.tf) < 0) {
      st.sx.tf = st.univTfs.indexOf('1D') >= 0 ? '1D' : st.univTfs[st.univTfs.length - 1];
    }
    applyFilter();
  }

  function saveSx() {
    writeJSON(LS_SX, { tf: st.sx.tf, when: st.sx.when, state: st.sx.state, recent: st.sx.recent });
  }

  function applyFilter() {
    var f = st.filter;
    st.alerts = st.allAlerts.filter(function (a) {
      if (f.setups.length && f.setups.indexOf(a.setup) < 0) return false;
      if (f.tfs.length && f.tfs.indexOf(a.tf) < 0) return false;
      if (f.side && a.side && a.side !== f.side) return false;
      if (f.side && !a.side) return false;
      if (f.maxBars !== 999) {
        var bars = a.sqz_ago;
        if (bars === null || bars === undefined || bars > f.maxBars) return false;
      }
      if (f.maxWidth) {
        var u = st.uidx[a.sym + '|' + a.tf];
        if (!u || u.rsiw == null || u.rsiw > f.maxWidth) return false;
      }
      return true;
    });
  }

  function setStamp() {
    if (st.loadError) {
      stampEl.textContent = st.loadError;
      return;
    }
    if (!st.feed || !st.feed.scanned) { stampEl.textContent = 'feed khali'; return; }
    // "15 Dec 2026, 03:15 PM IST" -> "15 Dec, 3:15 PM": saal aur IST jagah khaate hain.
    var short = String(st.feed.scanned).replace(/ \d{4},/, ',').replace(/ IST$/, '').replace(/, 0/, ', ');
    stampEl.innerHTML = V.esc(short) + ago(st.feed.updated_utc);
  }

  // "12:31 PM · 8m" -- data kitna purana hai ye ek nazar mein dikhe.
  function ago(utc) {
    if (!utc) return '';
    var mins = Math.round((Date.now() - new Date(utc).getTime()) / 60000);
    if (isNaN(mins) || mins < 0) return '';
    var txt = mins < 60 ? mins + 'm' : Math.round(mins / 60) + 'h';
    var old = mins > 40 && Shell.marketHours();
    return ' <span class="age' + (old ? ' old' : '') + '">· ' + txt + '</span>';
  }

  function load(force) {
    refreshBtn.setAttribute('data-busy', '1');
    var url = FEED_URL + '?t=' + Date.now();
    return fetch(url, { cache: force ? 'reload' : 'default' })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (feed) {
        st.loadError = '';
        adopt(feed);
        writeJSON(LS_FEED, feed);
      })
      .catch(function (err) {
        var cached = readJSON(LS_FEED, null);
        if (cached) {
          adopt(cached);
          st.loadError = 'offline -- purani feed';
        } else {
          st.loadError = 'feed nahi mili';
        }
        console.warn('Feed load fail:', err);
      })
      .then(function () {
        refreshBtn.removeAttribute('data-busy');
        setStamp();
        render();
      });
  }

  /* ---------------- TradingView ---------------- */

  function tvMode() {
    try { return localStorage.getItem(LS_TV) || 'app'; } catch (e) { return 'app'; }
  }

  function tvShortcutName() {
    try { return localStorage.getItem('sba.tvshortcut') || 'TradingView Chart'; }
    catch (e) { return 'TradingView Chart'; }
  }

  // iOS par app kholne ki koshish. Scheme registered na ho to Safari ek
  // error dialog dikhata hai aur page wahin rehta hai -- isliye 1.2 sec
  // baad website par chale jaate hain. Agar app khul gaya to tab tak page
  // chhup chuka hoga, aur hum kuch nahi karte (warna wapas aate hi
  // website khul jaati).
  function openTV(sym, webUrl) {
    var mode = tvMode();
    if (mode === 'web') { location.href = webUrl; return; }

    if (mode === 'shortcut') {
      location.href = 'shortcuts://run-shortcut?name=' +
        encodeURIComponent(tvShortcutName()) +
        '&input=text&text=' + encodeURIComponent('NSE:' + sym);
      return;
    }

    var hidden = false;
    var mark = function () { hidden = true; };
    document.addEventListener('visibilitychange', mark);
    window.addEventListener('pagehide', mark);
    setTimeout(function () {
      document.removeEventListener('visibilitychange', mark);
      window.removeEventListener('pagehide', mark);
      if (!hidden && !document.hidden) location.href = webUrl;
    }, 1200);
    location.href = 'tradingview://chart?symbol=NSE%3A' + encodeURIComponent(sym);
  }

  /* ---------------- routing ---------------- */

  function parseRoute() {
    var hash = location.hash.replace(/^#\/?/, '') || 'feed';
    var qi = hash.indexOf('?');
    var query = {};
    if (qi >= 0) {
      hash.slice(qi + 1).split('&').forEach(function (bit) {
        var kv = bit.split('=');
        query[decodeURIComponent(kv[0])] = decodeURIComponent(kv[1] || '');
      });
      hash = hash.slice(0, qi);
    }
    return { parts: hash.split('/').map(decodeURIComponent), query: query };
  }

  function render() {
    var r = parseRoute();
    var page = r.parts[0] || 'feed';

    // Channel par click = "sirf ye channel dikhao". Pehle ye sirf setups
    // badalta tha aur TF/side/bars wale filter laga rehte the -- to purana
    // atka hua TF ya side har channel ko khali kar deta tha. Ab poora
    // filter saaf hota hai. '*' ka matlab "saare signals".
    if (page === 'feed' && r.query.setup) {
      st.filter = {
        setups: r.query.setup === '*' ? [] : [r.query.setup],
        tfs: [], side: '', maxBars: 999, maxWidth: 0
      };
      writeJSON(LS_FILTER, st.filter);
      applyFilter();
      history.replaceState(null, '', '#/feed');
    }

    if (!st.feed) {
      app.innerHTML = st.loadError
        ? '<p class="empty">Abhi tak koi scan nahi hua.<br>' +
          'Market hours mein har 15 minute par run hota hai, aur 3:35 PM ke ' +
          'EOD run ke baad saare timeframes bhar jaate hain.</p>'
        : '<div class="skel"><div class="s1"></div><div class="s2"></div><div class="s3"></div></div>';
      return;
    }

    // Home ke "sab dekho" se: Khojo usi chhanni par khule.
    // Tile aur "sab ›" usi chhanni par khulte hain jiski ginti dikhayi thi.
    if (page === 'search' && (r.query.state || r.query.when || r.query.tf)) {
      var qs = r.query;
      st.sx.state = ['act', 'wait', 'actday'].indexOf(qs.state) >= 0 ? qs.state : '*';
      st.sx.when = ['aaj', 'kal', 'date', 'live'].indexOf(qs.when) >= 0 ? qs.when : '*';
      if (qs.tf === 'all' || st.univTfs.indexOf(qs.tf) >= 0) st.sx.tf = qs.tf;
      st.sx.q = '';
      saveSx();
      history.replaceState(null, '', '#/search');
    }
    if (page === 'breakout' && r.query.live) {
      st.bo.tf = '1D'; st.bo.when = 'day'; st.bo.day = -1;
      writeJSON(LS_BO, st.bo);
      history.replaceState(null, '', '#/breakout');
    }
    if (page === 'stock' && r.parts[1] && st.uidx) {
      var seen = st.sx.recent.filter(function (s) { return s !== r.parts[1]; });
      if (st.universe.some(function (u) { return u.sym === r.parts[1]; })) seen.unshift(r.parts[1]);
      st.sx.recent = seen.slice(0, 8);
      if (r.parts[2] && st.univTfs.indexOf(r.parts[2]) >= 0) st.sx.tf = r.parts[2];
      saveSx();
    }

    var html;
    if (page === 'search') html = V.search(st);
    else if (page === 'channels') html = V.channels(st);
    else if (page === 'squeeze') html = V.squeeze(st);
    else if (page === 'breakout') html = V.breakout(st);
    else if (page === 'filter') html = V.filter(st);
    else if (page === 'settings') html = Scan.view();
    else if (page === 'watch') html = V.watch(st);
    else if (page === 'scan') html = V.scan(st);
    else if (page === 'ict') html = V.ict(st);
    else if (page === 'gem') html = V.gem(st);
    else if (page === 'stock') {
      // Stock ka panna index patti se nahi chhanta: chuna index kuch bhi ho,
      // jo stock khola uska poora data dikhe.
      var sym = r.parts[1] || '';
      var hidden = st.ix !== 'all' && st.rawFeed && !st.universe.some(function (u) { return u.sym === sym; });
      if (hidden) { var keepIx = st.ix; st.ix = 'all'; adopt(st.rawFeed); st.ix = keepIx; }
      html = V.stock(st, sym, r.parts[2] || '');
      if (hidden) adopt(st.rawFeed);
    }
    else html = V.feed(st);

    if (['stock', 'settings', 'filter'].indexOf(page) < 0) html = ixBar() + html;
    if (page === 'feed') html = Shell.hintHTML() + html;

    // Wahi screen dobara bani (feed refresh hui, slider badla) -- to scroll
    // chhedo mat aur animation bhi mat chalao, warna padhte-padhte jhatka
    // lagta hai. Screen badli tabhi upar/yaad wali jagah par jao.
    var key = r.parts.join('/');
    var same = key === lastKey;
    var keepY = global.scrollY;

    app.innerHTML = html;
    // Back chevron detail par, aur filtered feed par bhi -- wahan se
    // Channels par wapas jaana padta hai.
    var f = st.filter;
    var filtered = page === 'feed' && (f.setups.length || f.tfs.length ||
      f.side || f.maxWidth || f.maxBars !== 999);
    var detail = page === 'stock' || page === 'filter' || page === 'settings' || page === 'watch' || filtered;
    document.body.setAttribute('data-detail', detail ? '1' : '0');
    ttlEl.textContent = page === 'stock' ? (r.parts[1] || '') : page === 'filter' ? 'Filter'
      : page === 'settings' ? 'Setup' : page === 'watch' ? 'Stocks to watch' : filtered ? 'Chhani hui feed' : '';

    if (same) {
      global.scrollTo(0, keepY);
    } else {
      Shell.restore(key, false);
      app.classList.remove('in');
      void app.offsetWidth;
      app.classList.add('in');
    }
    lastKey = key;

    // Chuna hua TF chip strip se bahar ho sakta hai -- use dikhao.
    // Sirf patti khiskao, panna nahi -- scrollIntoView panne ko bhi hila deta hai.
    Array.prototype.forEach.call(app.querySelectorAll('.chips.scroll'), function (strip) {
      var picked = strip.querySelector('.chip[aria-pressed="true"]');
      if (picked) {
        // Patti ke andar chip ki jagah -- offsetLeft panel se naapta hai, isliye rect se.
        var at = picked.getBoundingClientRect().left - strip.getBoundingClientRect().left + strip.scrollLeft;
        strip.scrollLeft = at - (strip.clientWidth - picked.offsetWidth) / 2;
      }
    });

    var tab = page === 'scan' ? 'scan' : page === 'ict' ? 'ict' : page === 'gem' ? 'gem' : page === 'feed' ? 'feed' : (page === 'filter' || page === 'settings') ? '' : page === 'stock' ? 'scan' : 'feed';
    Array.prototype.forEach.call(document.querySelectorAll('.tabbar a'), function (a) {
      if (a.getAttribute('data-tab') === tab) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
  }

  /* ---------------- actions ---------------- */

  function toggle(list, value) {
    var i = list.indexOf(value);
    if (i >= 0) list.splice(i, 1);
    else list.push(value);
  }

  function patchFunnel() {
    var res = V.funnelRows(st);
    var countEl = document.getElementById('sq-count');
    var listEl = document.getElementById('sq-list');
    var valEl = document.getElementById('sq-val');
    if (countEl) countEl.textContent = res.rows.length;
    var ctl = document.getElementById('ctl-n');
    if (ctl) ctl.textContent = res.rows.length;
    if (listEl) listEl.innerHTML = V.funnelList(st, res);
    var noteEl = document.getElementById('sq-note');
    if (noteEl && st.sq.view !== 'open') {
      noteEl.textContent = 'stock · ' + res.pool + ' mein se (' + st.sq.tf + ')' +
        (res.cut != null ? ' · cutoff ' + V.cutText(st.sq.band, res.cut, res.scale) : '');
    }
    if (valEl) {
      valEl.textContent = st.sq.view === 'open'
        ? '≤ ' + st.sq.bars
        : 'top ' + res.rows.length;
    }
  }

  function patchBreakout() {
    var res = V.boRows(st);
    var set = function (id, txt) {
      var el = document.getElementById(id);
      if (el) el.textContent = txt;
    };
    set('bo-count', res.rows.length);
    set('ctl-n', res.rows.length);
    set('bo-val', 'top ' + res.rows.length);
    set('bo-note', V.boNote(st, res));
    var listEl = document.getElementById('bo-list');
    if (listEl) listEl.innerHTML = V.boList(st, res);
  }

  document.addEventListener('click', function (ev) {
    var el = ev.target.closest ? ev.target.closest('[data-act]') : null;
    if (!el) return;
    var act = el.getAttribute('data-act');
    var val = el.getAttribute('data-v');
    Shell.haptic();

    if (act === 'tv') {
      ev.preventDefault();
      openTV(val, el.getAttribute('href'));
      return;
    }
    if (act === 'tv-mode') {
      try { localStorage.setItem(LS_TV, val); } catch (e) { /* ignore */ }
      st.runNote = 'TradingView ab ' + (val === 'app' ? 'app mein kholne ki koshish karega'
        : val === 'shortcut' ? 'Apple Shortcut se khulega' : 'website mein khulega') + '.';
      render();
      return;
    }

    if (act === 'hint-off') { Shell.hintOff(); render(); return; }
    if (act === 'sc-rx' || act === 'sc-rc') {
      st.sc[act.slice(3)] = val;
      writeJSON(LS_SC, st.sc);
      render();
      return;
    }
    if (act === 'sc-tf' || act === 'sc-side' || act === 'sc-ha' || act === 'sc-sq') {
      st.sc[act.slice(3)] = val;
      if (act === 'sc-tf') { st.sc.price.top = null; st.sc.rsi.top = null; }
      writeJSON(LS_SC, st.sc);
      render();
      return;
    }
    if (act === 'sc-scale') {
      var bd = el.getAttribute('data-b');
      if (st.sc[bd]) { st.sc[bd].scale = val; st.sc[bd].top = null; }
      writeJSON(LS_SC, st.sc);
      render();
      return;
    }
    if (act === 'ix') {
      if (!IX_BIT[val] && val !== 'all') return;
      st.ix = val;
      try { localStorage.setItem(LS_IX, val); } catch (e) { /* private mode */ }
      if (st.rawFeed) adopt(st.rawFeed);
      render();
      return;
    }
    if (act === 'gm-tf' || act === 'gm-side' || act === 'gm-when') {
      st.gm[act.slice(3)] = val;
      render();
      return;
    }
    if (act === 'ic-kind') {
      st.ic.kind = val;
      render();
      return;
    }
    if (act === 'wt-tf' || act === 'wt-sq' || act === 'wt-side' || act === 'wt-yr' || act === 'wt-m' || act === 'wt-hi' || act === 'wt-aq') {
      var key = act.slice(3);
      st.wt[key] = (key === 'hi' || key === 'aq') ? +val : val;
      if (key === 'm' || key === 'tf') st.wt.cut = null;
      writeJSON(LS_WT, st.wt);
      render();
      return;
    }
    if (act === 'ctrl') {
      st.ui[val] = !(st.ui[val] !== false);
      writeJSON(LS_UI, st.ui);
      render();
      if (st.ui[val]) global.scrollTo(0, 0);
      return;
    }

    if (act === 'sx-tf' || act === 'sx-when' || act === 'sx-state') {
      st.sx[act.slice(3)] = val;
      saveSx(); render();
      return;
    }
    if (act === 'q-clear') {
      st.sx.q = '';
      render();
      var box = document.getElementById('q');
      if (box) box.focus();
      return;
    }
    if (act === 'stock-tf') {
      // Timeframe badalna "naya panna" nahi hai -- back dabane par har
      // timeframe se guzarna na pade, isliye history mein jagah wahi rehti hai.
      var sym = parseRoute().parts[1] || '';
      if (st.univTfs.indexOf(val) >= 0) { st.sx.tf = val; saveSx(); }
      history.replaceState(null, '', '#/stock/' + encodeURIComponent(sym) + '/' + encodeURIComponent(val));
      lastKey = parseRoute().parts.join('/');
      render();
      if (el.classList.contains('row')) global.scrollTo(0, 0);
      return;
    }

    if (act === 'sq-tf') { st.sq.tf = val; writeJSON(LS_SQ, st.sq); render(); }
    else if (act === 'sq-band') { st.sq.band = val; writeJSON(LS_SQ, st.sq); render(); }
    else if (act === 'sq-view') { st.sq.view = val; writeJSON(LS_SQ, st.sq); render(); }
    else if (act === 'sq-scale') { st.sq.scale = val; writeJSON(LS_SQ, st.sq); render(); }
    else if (act.indexOf('bo-') === 0 && act !== 'bo-range') {
      var k = act.slice(3);
      st.bo[k] = (k === 'bars' || k === 'day') ? parseInt(val, 10)
        : k === 'span' ? val === '1' : val;
      // Bade TF se chhote par lautne par phir din se chhano.
      if (k === 'tf' && ['2D', '3D', '1W', '2W', '3W', '1M', '6M', '12M'].indexOf(val) < 0) st.bo.when = 'day';
      writeJSON(LS_BO, st.bo); render();
    }
    else if (act === 'f-setup') {
      if (val === '*') st.filter.setups = [];
      else toggle(st.filter.setups, val);
      writeJSON(LS_FILTER, st.filter); applyFilter(); render();
    } else if (act === 'f-tf') {
      if (val === '*') st.filter.tfs = [];
      else toggle(st.filter.tfs, val);
      writeJSON(LS_FILTER, st.filter); applyFilter(); render();
    } else if (act === 'f-side') {
      st.filter.side = val === '*' ? '' : val;
      writeJSON(LS_FILTER, st.filter); applyFilter(); render();
    } else if (act === 'f-width') {
      st.filter.maxWidth = parseFloat(val) || 0;
      writeJSON(LS_FILTER, st.filter); applyFilter(); render();
    } else if (act === 'f-bars') {
      st.filter.maxBars = parseInt(val, 10);
      writeJSON(LS_FILTER, st.filter); applyFilter(); render();
    } else if (act === 'f-reset') {
      st.filter = { setups: [], tfs: [], side: '', maxBars: 999, maxWidth: 0 };
      writeJSON(LS_FILTER, st.filter); applyFilter(); render();
    } else if (act === 'scan-now') {
      Scan.now(el);
    } else if (act === 'check-run') {
      Scan.check();
    } else if (act === 'save-token') {
      var input = document.getElementById('tok');
      var v = input && input.value.trim();
      if (v) {
        try { localStorage.setItem(LS_TOKEN, v); st.runNote = 'Token save ho gaya.'; }
        catch (e) { st.runNote = 'Token save nahi hua (private mode?).'; }
      } else {
        st.runNote = 'Token khali hai.';
      }
      render();
    } else if (act === 'clear-token') {
      try { localStorage.removeItem(LS_TOKEN); } catch (e) { /* ignore */ }
      st.runNote = 'Token hata diya.';
      render();
    } else if (act === 'reload') {
      load(true);
    }
  });

  document.addEventListener('input', function (ev) {
    if (ev.target && ev.target.getAttribute('data-act') === 'q') {
      // Poori screen dobara banane se keyboard band ho jaata -- sirf list badlo.
      st.sx.q = ev.target.value;
      var found = V.searchRows(st);
      var qList = document.getElementById('q-list');
      var qNote = document.getElementById('q-note');
      if (qList) qList.innerHTML = V.searchList(st, found);
      if (qNote) qNote.textContent = V.searchNote(st, found);
      return;
    }
    if (ev.target && ev.target.getAttribute('data-act') === 'sc-range') {
      var b = ev.target.getAttribute('data-b');
      if (st.sc[b]) st.sc[b].top = Math.round(parseFloat(ev.target.value));
      // Poora daayein = sab (TF badalne par bhi "sab" hi rahe).
      if (+ev.target.value >= +ev.target.max) st.sc[b].top = null;
      writeJSON(LS_SC, st.sc);
      V.scanPatch(st);
      return;
    }
    if (ev.target && ev.target.getAttribute('data-act') === 'wt-range') {
      st.wt.cut = parseFloat(ev.target.value);
      writeJSON(LS_WT, st.wt);
      V.watchPatch(st);
      return;
    }
    if (ev.target && ev.target.getAttribute('data-act') === 'bo-range') {
      st.bo.top = Math.round(parseFloat(ev.target.value));
      writeJSON(LS_BO, st.bo);
      patchBreakout();
      return;
    }
    if (!ev.target || ev.target.getAttribute('data-act') !== 'sq-range') return;
    var v = parseFloat(ev.target.value);
    if (st.sq.view === 'open') st.sq.bars = Math.round(v);
    else st.sq.top = Math.round(v);
    writeJSON(LS_SQ, st.sq);
    patchFunnel();
  });

  refreshBtn.addEventListener('click', function () { Shell.haptic(); load(true); });
  backBtn.addEventListener('click', function () {
    Shell.haptic();
    if (history.length > 1) history.back();
    else location.hash = '#/feed';
  });
  window.addEventListener('hashchange', function () {
    if (lastKey) Shell.remember(lastKey);
    render();
  });

  // Link par ungli rakhte hi scroll yaad -- taaki wapas aakar wahin milein.
  document.addEventListener('click', function (ev) {
    var a = ev.target.closest ? ev.target.closest('a[href^="#/"]') : null;
    if (a && lastKey) Shell.remember(lastKey);
  }, true);

  /* ---------------- boot ---------------- */

  try {
    var savedIx = localStorage.getItem(LS_IX);
    if (savedIx && (IX_BIT[savedIx] || savedIx === 'all')) st.ix = savedIx;
  } catch (e) { /* ignore */ }
  st.filter = readJSON(LS_FILTER, st.filter);
  if (!st.filter || typeof st.filter !== 'object') {
    st.filter = { setups: [], tfs: [], side: '', maxBars: 999 };
  }
  ['setups', 'tfs'].forEach(function (k) {
    if (!Array.isArray(st.filter[k])) st.filter[k] = [];
  });
  if (typeof st.filter.maxBars !== 'number') st.filter.maxBars = 999;
  if (typeof st.filter.maxWidth !== 'number') st.filter.maxWidth = 0;
  if (typeof st.filter.side !== 'string') st.filter.side = '';

  var savedSq = readJSON(LS_SQ, null);
  if (savedSq && typeof savedSq === 'object') {
    st.sq.tf = savedSq.tf || st.sq.tf;
    // 'rsinum' alag band hua karta tha; ab wo RSI band + absolute scale hai.
    st.sq.band = savedSq.band === 'rsinum' ? 'rsi' : (savedSq.band || st.sq.band);
    // Purane phone par 'rel' saved hai -- wahi paimana jo naapne mein sabse
    // kamzor nikla. Use 'best' par le aao; baaki chune hue scale waise hi.
    st.sq.scale = savedSq.band === 'rsinum' ? 'abs'
      : (savedSq.scale === 'abs' || savedSq.scale === 'pctl' ||
         savedSq.scale === 'best') ? savedSq.scale
      : 'best';
    st.sq.view = savedSq.view === 'open' ? 'open' : 'tight';
    if (typeof savedSq.top === 'number') st.sq.top = savedSq.top;
    if (typeof savedSq.bars === 'number') st.sq.bars = savedSq.bars;
  }

  var savedBo = readJSON(LS_BO, null);
  if (savedBo && typeof savedBo === 'object') {
    var pick = function (k, ok) { if (ok.indexOf(savedBo[k]) >= 0) st.bo[k] = savedBo[k]; };
    if (typeof savedBo.tf === 'string') st.bo.tf = savedBo.tf;
    pick('when', ['day', 'bars']);
    pick('trig', ['rsi', 'price', 'both']);
    pick('side', ['*', 'up', 'dn']);
    pick('bars', [0, 1, 2, 3, 5]);
    pick('day', [-1, 0, 1, 2, 3]);
    pick('band', ['rsi', 'price', 'both']);
    pick('scale', ['pre', 'best', 'abs', 'pctl', 'rel']);
    st.bo.span = savedBo.span === true;
    if (typeof savedBo.top === 'number') st.bo.top = savedBo.top;
  }

  var savedSx = readJSON(LS_SX, null);
  if (savedSx && typeof savedSx === 'object') {
    if (typeof savedSx.tf === 'string') st.sx.tf = savedSx.tf;
    if (['*', 'aaj', 'kal', 'date', 'live'].indexOf(savedSx.when) >= 0) st.sx.when = savedSx.when;
    if (['*', 'act', 'wait', 'actday'].indexOf(savedSx.state) >= 0) st.sx.state = savedSx.state;
    if (Array.isArray(savedSx.recent)) {
      st.sx.recent = savedSx.recent.filter(function (s) { return typeof s === 'string'; }).slice(0, 8);
    }
  }

  var savedSc = readJSON(LS_SC, null);
  if (savedSc && typeof savedSc === 'object') {
    if (typeof savedSc.tf === 'string') st.sc.tf = savedSc.tf;
    if (['buy', 'sell'].indexOf(savedSc.side) >= 0) st.sc.side = savedSc.side;
    if (['upper', 'mid', 'none'].indexOf(savedSc.ha) >= 0) st.sc.ha = savedSc.ha;
    if (['price', 'rsi'].indexOf(savedSc.sq) >= 0) st.sc.sq = savedSc.sq;
    if (savedSc.sq === 'both') { st.sc.sq = 'price'; st.sc.rx = 'out'; }
    if (['all', 'out'].indexOf(savedSc.rx) >= 0) st.sc.rx = savedSc.rx;
    if (['cross', 'out'].indexOf(savedSc.rc) >= 0) st.sc.rc = savedSc.rc;
    ['price', 'rsi'].forEach(function (b) {
      var o = savedSc[b];
      if (!o || typeof o !== 'object') return;
      if (['best', 'abs', 'pctl', 'rel'].indexOf(o.scale) >= 0) st.sc[b].scale = o.scale;
      if (typeof o.top === 'number' && o.top > 0) st.sc[b].top = o.top;
    });
  }

  var savedWt = readJSON(LS_WT, null);
  if (savedWt && typeof savedWt === 'object') {
    if (['1W', '1D', '6M', '12M'].indexOf(savedWt.tf) >= 0) st.wt.tf = savedWt.tf;
    if (['cur', 'prev'].indexOf(savedWt.yr) >= 0) st.wt.yr = savedWt.yr;
    // 'k' (BB ÷ Keltner) v47 mein hata; uski purani cut value Price par galat baithti.
    if (['w', 'r'].indexOf(savedWt.m) >= 0) st.wt.m = savedWt.m;
    if (typeof savedWt.cut === 'number' && savedWt.m !== 'k') st.wt.cut = savedWt.cut;
    if (savedWt.hi === 0 || savedWt.hi === 1) st.wt.hi = savedWt.hi;
    if (savedWt.v === 2 && (savedWt.aq === 0 || savedWt.aq === 1)) st.wt.aq = savedWt.aq;
    if (['any', 'price', 'rsi', 'both'].indexOf(savedWt.sq) >= 0) st.wt.sq = savedWt.sq;
    if (['*', 'up', 'dn'].indexOf(savedWt.side) >= 0) st.wt.side = savedWt.side;
  }

  var savedUi = readJSON(LS_UI, null);
  if (savedUi && typeof savedUi === 'object') {
    st.ui.sq = savedUi.sq !== false;
    st.ui.bo = savedUi.bo !== false;
  }

  // Pehli render se PEHLE -- cached feed hone par boot par hi render
  // chalta hai, aur agar us waqt route #/settings hua to Scan ke paas
  // token/render nahi hote aur screen crash kar jaati hai.
  Scan.init({ st: st, render: render, token: token, tvMode: tvMode });

  var cached = readJSON(LS_FEED, null);
  if (cached) { adopt(cached); setStamp(); render(); }
  load(false);

  Shell.init(ptrEl, function () { return load(true); });
  setInterval(setStamp, 60000);

  if ('serviceWorker' in navigator) {
    // Naya worker control le to ek baar page reload -- warna purani screen
    // chalti rehti hai aur user ko lagta hai update aaya hi nahi.
    var reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (reloaded) return;
      reloaded = true;
      location.reload();
    });
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('sw.js').then(function (reg) {
        reg.update();
        // App dobara saamne aate hi naya version check karo.
        document.addEventListener('visibilitychange', function () {
          if (document.visibilityState === 'visible') reg.update();
        });
      }).catch(function (err) {
        console.warn('SW register fail:', err);
      });
    });
  }
})(window);
