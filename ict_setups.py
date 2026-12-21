"""ICT ke teen setup -- daily (1D) candle par, sirf BUY.

Ye wahi teen hain jo 217 F&O stock par 2013-2026 ke backtest mein teeno daur
(2013-18 banaye, 2019-22 chune, 2023-26 ek baar khola) mein paas hue:

  M22  "2022 model": 20 din ka low toota aur usi din wapas upar band (sweep),
       2-6 din baad bhaav sweep se pehle ke high ke upar band ho aur gap (FVG)
       chhode. Limit = gap ka upari kinara. Stop = sweep ke baad ka low.
       Target = 1R. Zyada se zyada 10 candle.
  FVG  Tez hari candle (body > 1.5 ATR) ke baad gap. Limit = gap ka beech.
       Stock 200 SMA ke upar. Exit = +1 ATR ya 5vi candle ka close. Stop nahi.
  OB   20 din ka high body > 0.5 ATR ke saath toota. Limit = usse pehle ki
       aakhri laal candle ka open. Stock 200 SMA ke upar. Exit FVG jaisa.

Teeno mein shart: close pichhle 60 din ki range ke upari aadhe mein.
Order agle din se lagta hai; M22/FVG 5 candle tak, OB 10 candle tak valid.
Target us candle par nahi gina jaata jis par limit bhari -- daily candle se
pata nahi chalta pehle kya hua.

Sirf BAND ho chuki candle par chalta hai. Koi alert nahi jaata; app ka ICT tab
feed.ict padhta hai.
"""
from typing import Any, Dict, List, Optional

import numpy as np
import pandas as pd

ICT_COLS = [
    "sym", "kind", "sig", "entry", "stop", "target", "state", "left",
    "fdt", "fpx", "held", "xdt", "xpx", "pnl", "why", "close", "risk",
]
# state: 0 = order lagana hai (abhi bhara nahi), 1 = trade chal raha, 2 = band
# left : state 0 -> order kitni candle aur valid; state 1 -> kitni candle baaki
# why  : 'T' target, 'S' stop, 'W' samay poora
# App mein sirf sabse achha setup jaata hai (user ka faisla, 21 Dec 2026).
# FVG aur OB ka code rakha hai; wapas chahiye to yahan naam jod do.
ICT_KINDS = ("M22",)
ICT_MIN_BARS = 230
ICT_LOOK = 22          # itni pichhli candle tak ke signal dekho
ICT_DONE_KEEP = 5      # band hue trade itni candle tak list mein
_SPEC = {
    "M22": {"valid": 5, "maxb": 10},
    "FVG": {"valid": 5, "maxb": 5},
    "OB": {"valid": 10, "maxb": 5},
}


def _d(ts: Any) -> int:
    return int(pd.Timestamp(ts).strftime("%Y%m%d"))


def _r(x: Optional[float]) -> Optional[float]:
    return None if x is None or not np.isfinite(x) else round(float(x), 2)


def _signals(O, H, L, C, atr, sma200, pmin20, pmax20, mid60, first: int) -> List[Dict[str, Any]]:
    n = len(C)
    out: List[Dict[str, Any]] = []
    last_sweep = -99
    for s in range(max(65, first - 8), n):
        a = atr[s]
        if not (a > 0):
            continue
        tk = C[s] * 0.0002
        if L[s] < pmin20[s] and C[s] > pmin20[s]:
            last_sweep = s
        if s < first or not (C[s] >= mid60[s]):
            continue
        up200 = bool(C[s] > sma200[s])
        gap = L[s] - H[s - 2]
        if gap > 0:
            s0 = last_sweep
            if 2 <= s - s0 <= 6 and C[s] > H[max(0, s0 - 3):s0 + 1].max():
                out.append({"kind": "M22", "s": s, "lvl": L[s],
                            "stop": L[s0:s + 1].min() - tk, "atr": a})
            disp = (C[s - 1] - O[s - 1]) / atr[s - 1] if atr[s - 1] > 0 else 0
            if up200 and disp > 1.5:
                out.append({"kind": "FVG", "s": s, "lvl": (L[s] + H[s - 2]) / 2,
                            "stop": min(L[s - 1], H[s - 2]) - tk, "atr": a})
        if up200 and C[s] > pmax20[s] and (C[s] - O[s]) > 0.5 * a:
            j = next((q for q in range(s - 1, s - 6, -1) if C[q] < O[q]), None)
            if j is not None and H[j] < C[s]:
                out.append({"kind": "OB", "s": s, "lvl": O[j], "stop": L[j] - tk, "atr": a})
    return out


def _walk(ev: Dict[str, Any], O, H, L, C, dates) -> Optional[Dict[str, Any]]:
    """Signal ke baad ki candle chala kar batao: order baaki, trade chal raha, ya band."""
    n = len(C)
    kind, s, lvl, stop = ev["kind"], ev["s"], ev["lvl"], ev["stop"]
    sp = _SPEC[kind]
    k = px = None
    for j in range(s + 1, min(n, s + 1 + sp["valid"])):
        if L[j] <= lvl:
            k, px = j, min(lvl, O[j])
            break
    base = {"kind": kind, "sig": _d(dates[s]), "s": s, "k": k}
    if k is None:
        left = sp["valid"] - (n - 1 - s)
        if left <= 0:
            return None
        tgt = lvl + (lvl - stop) if kind == "M22" else lvl + ev["atr"]
        base.update(state=0, left=left, entry=lvl, stop=stop if kind == "M22" else None,
                    target=tgt, risk=(lvl - stop) / lvl * 100)
        return base
    if not (px > stop > 0) or (px - stop) / px < 0.002:
        return None
    use_stop = kind == "M22"
    tgt = px + (px - stop) if use_stop else px + ev["atr"]
    last = k + sp["maxb"] - 1
    xi = xp = why = None
    for j in range(k, min(n - 1, last) + 1):
        if use_stop and L[j] <= stop:
            xi, xp, why = j, (stop if j == k else min(stop, O[j])), "S"
            break
        if H[j] >= tgt and j != k:
            xi, xp, why = j, max(tgt, O[j]), "T"
            break
    if xi is None and last <= n - 1:
        xi, xp, why = last, C[last], "W"
    base.update(entry=lvl, stop=stop if use_stop else None, target=tgt,
                fdt=_d(dates[k]), fpx=px, risk=(px - stop) / px * 100)
    if xi is None:
        base.update(state=1, left=last - (n - 1), held=n - k)
    else:
        base.update(state=2, left=0, held=xi - k + 1, xdt=_d(dates[xi]), xpx=xp,
                    pnl=(xp - px) / px * 100, why=why, xi=xi)
    return base


def ict_rows(sym: str, df: pd.DataFrame) -> List[List[Any]]:
    """Ek stock ki BAND ho chuki daily candle -> feed ke rows (ICT_COLS)."""
    df = df.dropna(subset=["Open", "High", "Low", "Close"])
    df = df[(df["High"] > df["Low"]) & (df["Low"] > 0)]
    n = len(df)
    if n < ICT_MIN_BARS:
        return []
    O, H, L, C = (df[c].to_numpy(float) for c in ("Open", "High", "Low", "Close"))
    pc = np.r_[C[0], C[:-1]]
    tr = np.maximum(H - L, np.maximum(np.abs(H - pc), np.abs(L - pc)))
    atr = pd.Series(tr).ewm(alpha=1 / 14, adjust=False, min_periods=14).mean().to_numpy()
    sC, sH, sL = pd.Series(C), pd.Series(H), pd.Series(L)
    sma200 = sC.rolling(200).mean().to_numpy()
    pmin20 = sL.shift(1).rolling(20).min().to_numpy()
    pmax20 = sH.shift(1).rolling(20).max().to_numpy()
    mid60 = ((sH.rolling(60).max() + sL.rolling(60).min()) / 2).to_numpy()
    dates = df.index
    best: Dict[str, Dict[str, Any]] = {}
    busy_till: Dict[str, int] = {}
    for ev in _signals(O, H, L, C, atr, sma200, pmin20, pmax20, mid60, n - ICT_LOOK):
        kind = ev["kind"]
        if kind not in ICT_KINDS:
            continue
        # Ek setup par ek hi trade: pichhla bharne ke 5 candle ke andar naya nahi.
        if ev["s"] - busy_till.get(kind, -99) < 5:
            continue
        res = _walk(ev, O, H, L, C, dates)
        if res is None:
            continue
        if res["k"] is not None:
            busy_till[kind] = res["k"]
        best[kind] = res
    rows: List[List[Any]] = []
    for kind, r in best.items():
        if r["state"] == 2 and (n - 1 - r["xi"]) >= ICT_DONE_KEEP:
            continue
        rows.append([
            sym, kind, r["sig"], _r(r["entry"]), _r(r.get("stop")), _r(r["target"]),
            r["state"], int(r["left"]), r.get("fdt"), _r(r.get("fpx")), r.get("held"),
            r.get("xdt"), _r(r.get("xpx")), _r(r.get("pnl")), r.get("why"),
            _r(C[-1]), _r(r.get("risk")),
        ])
    return rows
