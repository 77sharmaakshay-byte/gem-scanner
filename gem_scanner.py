# Install in notebook if needed:
# !pip install yfinance pandas numpy requests tqdm openpyxl -q

from __future__ import annotations

import io
from functools import partial
import multiprocessing
import json
import logging
import os
import random
import time
import warnings
from datetime import datetime
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

import numpy as np
import pandas as pd

try:
    import requests
except ImportError:
    requests = None

try:
    from tqdm import tqdm
except ImportError:
    def tqdm(iterable, *args, **kwargs):
        return iterable

try:
    import yfinance as yf
except ImportError:
    yf = None

try:
    from IPython.display import HTML, display
except Exception:
    HTML = None
    display = None

from sheets_export_webapp import export_to_google_sheet, export_status_only
from feed_export import write_feed
from ict_setups import ICT_COLS, ict_rows

warnings.filterwarnings("ignore")
logging.getLogger("yfinance").setLevel(logging.CRITICAL)


# =============================================================================
# USER SETTINGS
# =============================================================================

RUN_SCANNER = True
MAX_STOCKS = None
EXPORT_EXCEL = False

INTRADAY_GEM_THRESHOLD = 88.0
HIGHER_TF_GEM_THRESHOLD = 87.0
MIN_VISIBLE_SQUEEZE = 85.0

SQUEEZE_HISTORY_COUNT = 5
SQUEEZE_MOVE_LOOKAHEAD_BARS = 10
GEM_FIRE_TOLERANCE_BARS = 2

RSI_LENGTH = 12
RSI_BB_LENGTH = 20
RSI_BB_MULT = 2.0
RSI_MIN_CONTRACTION = 55.0
RSI_BB_PERSIST_BARS = 2

# Pine indicator ka ma_rsi = sma(rsi, 6) -- chart par yahi white line plot
# hoti hai. RSI-BB cross isi line par gina jayega, taaki alert aur chart
# ek hi cheez dekhein. "rsi" karne par raw RSI par cross ginega (purana
# vyavhaar), jo chart par dikhta hi nahi kyunki wo plot nahi hoti.
RSI_MA_LENGTH = 6
RSI_CROSS_LINE = "rsi"

# RSI-BB cross setup ko squeeze se baandhne ke liye.
# Cross tabhi valid jab us candle par RSI squeeze chal raha ho, ya squeeze
# khatam hue atmost RSI_CROSS_SQUEEZE_MAX_BARS candles hui hon.
RSI_CROSS_REQUIRE_SQUEEZE = True
RSI_CROSS_SQUEEZE_MAX_BARS = 4
RSI_CROSS_SQUEEZE_INTRADAY_ONLY = False

# "RSI squeeze" ka matlab kya ho:
#   "width"  = RSI band ki ASLI width (upper - lower) <= threshold.
#              Yahi chart par dikhne wali squeeze hai. Default.
#   "ready"  = RSI ki BB Keltner ke andar HO, YA RSI-BB contraction
#              >= RSI_MIN_CONTRACTION (55). PROBLEM: ye relative paimana
#              hai (width vs pichhli 30 candles ki sabse BADI width), to
#              ek volatility spike ke baad normal chaudi band bhi 30
#              candles tak "squeeze" ban jaati hai -- jhoote alerts.
#   "strict" = BB poori tarah Keltner ke andar. Real data par sirf ~0.03%
#              bars, yaani channel lagbhag band.
RSI_CROSS_SQUEEZE_MODE = "localmin"

# "width" mode ka threshold: RSI band ki width (upper - lower) isse
# kam ya barabar ho tabhi squeeze maana jayega.
# Reference: 10 stocks x 60 din par RSI band width ka median ~32 hai,
# aur <=13 sirf ~0.7% bars par hota hai -- yaani asli tight band.
RSI_CROSS_SQUEEZE_MAX_WIDTH = 13.0

# "percentile" mode: width apni pichhli RSI_CROSS_SQUEEZE_PCT_LOOKBACK candles
# ki sabse choti RSI_CROSS_SQUEEZE_PCT% widths mein ho tabhi squeeze.
# Ye har stock ke hisaab se khud adjust hota hai -- BPCL ki bands ~15 par
# tight hoti hain, CROMPTON ki ~23 par, aur ek fixed number dono par theek
# nahi baithta. Miss kam karne ke liye yahi default hai.
RSI_CROSS_SQUEEZE_PCT = 25.0
RSI_CROSS_SQUEEZE_PCT_LOOKBACK = 100

# "localmin" mode (default): squeeze tab jab RSI band ki width apni pichhli
# RSI_CROSS_SQUEEZE_LOCALMIN_BARS candles ki sabse choti width ke
# RSI_CROSS_SQUEEZE_LOCALMIN_TOL guna ke andar ho -- yaani band tight hokar
# apne local low par aa gayi ho. Chart par squeeze ek SHAPE hai (tight hokar
# phailna), level nahi; isiliye ye percentile se behtar kaam karta hai.
# Nifty 50 (49 stocks, 60 din, 1H/2H/3H/4H) par naapa gaya:
#   percentile<=25 -> 79/81/70/66% asli squeeze-cross pakde, 1239 alerts
#   localmin +20%  -> 92/92/89/93% pakde, 1441 alerts
# Zyada pakadna ho to TOL badha do (+30% -> 94/94/90/93%), kam chahiye to ghata do.
RSI_CROSS_SQUEEZE_LOCALMIN_BARS = 20
# 1.10 = tight. Akshay ka faisla: kam par behtar setups.
# 223 F&O stocks, 730 din, breakout entry par naapa gaya avg return:
#   TF   | filter nahi | 1.75x | 1.20x | 1.10x
#   1H   |   0.089%    | 0.095 | 0.098 | 0.100
#   2H   |   0.087%    | 0.095 | 0.098 | 0.107
#   4H   |   0.036%    | 0.031 | 0.026 | 0.053
#   1D   |   0.066%    | 0.078 | 0.114 | 0.117
#   2D   |   0.331%    | 0.316 | 0.319 | 0.316   <- yahan tight karna ULTA padta hai
# Keemat: Akshay ke bheje 9 marked setups (1.13x se 1.68x) is par NAHI aayenge.
# Unhe wapas chahiye to 1.75 kar do; beech ka raasta 1.45 (7/9).
RSI_CROSS_SQUEEZE_LOCALMIN_TOL = 1.10

# "width" mode ke liye -- kisi TF par alag threshold chahiye to yahan daalo.
RSI_CROSS_SQUEEZE_MAX_WIDTH_BY_TF: Dict[str, float] = {
    "1H": 13.0,
    "2H": 20.0,
    "3H": 18.0,
    "4H": 18.0,
}


def rsi_cross_max_width(tf: Optional[str] = None) -> float:
    """Is timeframe par squeeze ke liye maximum RSI band width."""
    if tf is None:
        return RSI_CROSS_SQUEEZE_MAX_WIDTH
    return RSI_CROSS_SQUEEZE_MAX_WIDTH_BY_TF.get(tf, RSI_CROSS_SQUEEZE_MAX_WIDTH)

# "Band apni hi history mein kitne percentile par hai" -- 0 = is window ka
# sabse patla. Yeh paimana naapa gaya hai (5 saal, 218 naam, 2.42 lakh bars):
# sabse tight 3% par band 5 candle mein 1.30x failti hai, jabki "apne low se"
# wale par sirf 1.09x. Sirf dikhane ke liye -- koi alert ismein se nahi banta.
WIDTH_PCTL_BARS = 100

PRICE_BB_LENGTH = 20
PRICE_BB_MULT = 2.0
PRICE_BB_LOOKBACK = 30
PRICE_CONTRACTION = 75.0
PRICE_SQUEEZE_MEMORY = 4
PRIMING_THRESHOLD = 80.0

VOL_SPIKE_THRESHOLD = 2.0
VOL_BB_LENGTH = 30
VOL_BB_MULT = 2.5
VOL_KC_LENGTH = 14
VOL_KC_MULT = 1.5

MOM_BB_LENGTH = 12
MOM_BB_MULT = 2.0
MOM_KC_LENGTH = 10
MOM_KC_MULT = 1.0

MACD_FAST = 3
MACD_SLOW = 15
MACD_SIGNAL = 5
VORTEX_LENGTH = 5

HA_BB_LENGTH = 20
HA_BB_MULT = 2.0
ENTRY_BUFFER = 0.05
SETUP_VALID_BARS = 3

HA_SETUP_REQUIRES_SQUEEZE = True
HA_SETUP_ACCEPTS_PRICE_ONLY = True
HA_SETUP_ACCEPTS_RSI_ONLY = True
HA_SETUP_ACCEPTS_BOTH = True

HA_SETUP_REQUIRES_BB_BREAKOUT = False
PREV_HA_NOT_STRONG_FILTER = False
PREV_HA_CLOSE_INSIDE_BB_FILTER = False

CHECK_DATA_FRESHNESS = True
REJECT_STALE_DATA = False
DOWNLOAD_DELAY = 0.20
PREFETCH_BATCH = 50   # ek yf.download mein kitne stock
MIN_BARS_SCAN = 80
# 6M/12M par itni candle hoti hi nahi (Yahoo monthly ~1996-2005 se: 6M ~40-60,
# 12M ~20-30). Inke liye sirf Price BB(20) jitni chahiye; RSI band / 100-candle
# pctl jaise lambe hisaab jahan data kam hai wahan khaali rehte hain.
LONG_TFS = ("6M", "12M")

# Bade TF par "squeeze" (1 Jan 2027). BB-Keltner ke andar wala naap yahan
# bekaar hai: saal/chhah mahine ki candle itni badi hoti hai ki Keltner bhi
# utna hi chauda ho jaata hai, aur BHEL 12M jaisi ~210% chaudi band bhi
# "squeeze" gin li jaati thi. Yahan squeeze = band ki chaudai (% of basis)
# is seema se kam HO aur apni pichhli 20 candle ki sabse patli chaudai ke
# 15% ke andar ho. Seemaayein chart dekh kar tay ki (KOTAKBANK 3M 25% =
# saaf squeeze, HDFCBANK 3M 38% = nahi). Backtest nahi hua.
BIG_SQZ_CAP = {"1M": 20.0, "3M": 30.0, "6M": 45.0, "9M": 55.0, "12M": 65.0}
BIG_SQZ_LOCALMIN_TOL = 1.15


def big_tf_squeeze(width_pct: pd.Series, tf: str) -> pd.Series:
    """Bade TF ka squeeze: chaudai seema ke andar aur apne haal ke low ke paas."""
    cap = BIG_SQZ_CAP[tf]
    local_min = width_pct.shift(1).rolling(20, min_periods=5).min()
    return (width_pct.le(cap) & width_pct.le(local_min * BIG_SQZ_LOCALMIN_TOL)).fillna(False)
LONG_TF_MIN_BARS = PRICE_BB_LENGTH + 2


def min_bars_for(tf: Optional[str]) -> int:
    return LONG_TF_MIN_BARS if tf in LONG_TFS else MIN_BARS_SCAN
# "Mother candle" se bachav: breakout tabhi gina jaata hai jab us candle ka
# asli high pichhli itni candles ke high se upar (ya barabar) ho -- sell mein
# low unke low se neeche. Warna bada pichhla candle upar latka rehta hai aur
# band ke bahar close sirf uske andar ki halchal hai. Har jagah lagta hai:
# HA close band ke bahar, RSI BB cross, squeeze-breakout, Breakout/Watch list.
BREAK_CLEAR_BARS = 1
# Aapka TradingView chart Heikin Ashi par hai, to wahan BB, Keltner, RSI sab
# HA close (aur HA high/low) par bante hain. Scanner bhi wahi karta hai --
# WIPRO 1W 24 Feb 2020: TV lower BB 117.34, HA par 117.35, asli close par
# 115.11 (ek hafta der se signal). Entry/ACTIVE asli bhav se hi tootta hai.
INDICATOR_SOURCE_HA = True
SCAN_MIN4_FIELDS = (
    "rsi_width", "price_width_pct", "rsi_width_ratio", "price_width_ratio",
    "rsi_width_ratio_prev", "price_width_ratio_prev", "rsi_width_pctl", "price_width_pctl",
)
LOCAL_TIMEZONE = "Asia/Kolkata"
MARKET_OPEN_OFFSET_MINUTES = 9 * 60 + 15


FRESHNESS_THRESHOLDS: Dict[str, Tuple[int, int]] = {
    "5m": (2, 48),
    "15m": (2, 48),
    "30m": (3, 48),
    "45m": (3, 48),
    "1H": (4, 72),
    "75m": (4, 72),
    "90m": (4, 72),
    "2H": (6, 96),
    "150m": (8, 120),
    "3H": (8, 120),
    "4H": (10, 144),
    "1D": (48, 240),
    "2D": (72, 360),
    "3D": (96, 480),
    "4D": (120, 600),
    "7D": (168, 840),
    "9D": (216, 1080),
    "1W": (240, 600),
    "2W": (480, 1200),
    "3W": (720, 1800),
    "4W": (960, 2400),
    "1M": (720, 2160),
    "6M": (4320, 8760),
}


INTRADAY_TIMEFRAMES = ["15m", "30m", "45m", "1H", "75m", "2H", "150m", "3H", "4H"]
HIGHER_TIMEFRAMES = ["1D", "2D", "3D"]
NEW_PATTERN_TIMEFRAMES = ["1D", "2D", "3D", "1W", "2W", "3W", "1M", "6M", "12M"]

TIMEFRAMES: Dict[str, Dict[str, Any]] = {
    "5m": {"interval": "5m", "scan_period": "60d", "resample": None, "tf_days": 5 / 1440},
    "15m": {"interval": "15m", "scan_period": "60d", "resample": None, "tf_days": 15 / 1440},
    "30m": {"interval": "15m", "scan_period": "60d", "resample": "30min", "tf_days": 30 / 1440},
    "45m": {"interval": "15m", "scan_period": "60d", "resample": "45min", "tf_days": 45 / 1440},
    "1H": {"interval": "15m", "scan_period": "60d", "resample": "60min", "tf_days": 1 / 24},
    "75m": {"interval": "15m", "scan_period": "60d", "resample": "75min", "tf_days": 75 / 1440},
    "90m": {"interval": "15m", "scan_period": "60d", "resample": "90min", "tf_days": 90 / 1440},
    "2H": {"interval": "15m", "scan_period": "60d", "resample": "120min", "tf_days": 2 / 24},
    "150m": {"interval": "15m", "scan_period": "60d", "resample": "150min", "tf_days": 150 / 1440},
    "3H": {"interval": "15m", "scan_period": "60d", "resample": "180min", "tf_days": 3 / 24},
    # 4H 1h data se banta hai, 15m se nahi. yfinance 15m sirf 60 din deta
    # hai, jisse 4H ki sirf ~59 candles banti hain -- MIN_BARS_SCAN (80) se
    # kam, to har scan 4H ko chupchap chhod deta tha aur 4H channel kabhi
    # chala hi nahi. 1h par 730 din milte hain = ~1450 candles.
    "4H": {"interval": "1h", "scan_period": "730d", "resample": "240min", "tf_days": 4 / 24},
    "1D": {"interval": "1d", "scan_period": "max", "resample": None, "tf_days": 1},
    "2D": {"interval": "1d", "scan_period": "max", "resample": "2D", "tf_days": 2},
    "3D": {"interval": "1d", "scan_period": "max", "resample": "3D", "tf_days": 3},
    "4D": {"interval": "1d", "scan_period": "max", "resample": "4D", "tf_days": 4},
    "7D": {"interval": "1d", "scan_period": "max", "resample": "7D", "tf_days": 7},
    "9D": {"interval": "1d", "scan_period": "max", "resample": "9D", "tf_days": 9},
    "1W": {"interval": "1wk", "scan_period": "max", "resample": None, "tf_days": 7},
    "2W": {"interval": "1wk", "scan_period": "max", "resample": "2W-MON", "tf_days": 14},
    "3W": {"interval": "1wk", "scan_period": "max", "resample": "3W-MON", "tf_days": 21},
    "4W": {"interval": "1wk", "scan_period": "max", "resample": "4W-MON", "tf_days": 28},
    "1M": {"interval": "1mo", "scan_period": "max", "resample": None, "tf_days": 30},
    "6M": {"interval": "1mo", "scan_period": "max", "resample": "6MO", "tf_days": 180},
    "12M": {"interval": "1mo", "scan_period": "max", "resample": "12MO", "tf_days": 365},
}

SCAN_TIMEFRAMES = INTRADAY_TIMEFRAMES + HIGHER_TIMEFRAMES


# Scanner sirf is window ke andar kaam karta hai (IST). Iske bahar turant
# exit -- kuch scan nahi, koi Discord alert nahi.
# Zaroori kyun: GitHub Actions ka cron ghanton late fire hota hai. Is repo ke
# runs 19:38, 20:42, 21:45, 22:30 aur 23:38 IST tak par chale hain. 21:45 par
# market open se 750 minute hote hain, jo 30/75/150 se poora kat-ta hai --
# yaani delayed run ko 30m/75m/150m "due" lagte the aur wo raat ko purani
# candles par alert bhej deta tha.
SCAN_WINDOW_START_MINUTES = 9 * 60 + 15    # 9:15 AM
SCAN_WINDOW_END_MINUTES = 16 * 60          # 4:00 PM -- INTRADAY iske baad band
EOD_START_MINUTES = 15 * 60 + 35           # 3:35 PM -- EOD yahan se shuru
EOD_END_MINUTES = 23 * 60 + 59             # raat tak EOD chal sakta hai

# Higher timeframes ke liye late run se koi farak nahi padta -- daily candle
# 3:30 par band ho jaati hai, use 3:35 par scan karo ya 8 baje, nateeja wahi.
# Isliye EOD ki window raat tak khuli rakhte hain.
# Zaroori kyun: GitHub ka cron ghanton late aata hai (is repo mein 19:02,
# 20:12, 20:24 IST tak dekha gaya) aur user ka apna dispatcher 3:15 par ruk
# jaata hai. Pehle EOD window sirf 3:35-4:00 thi, to EOD run kabhi chala hi
# nahi aur higher-TF + Mid-BB channels 2 Oct se chup pade the.
# Intraday ka guard waise hi rehta hai -- raat ko purani candles par
# intraday alert nahi jaana chahiye.


def _minutes_now() -> int:
    now = _local_now_naive()
    return now.hour * 60 + now.minute


def in_scan_window() -> bool:
    """9:15 AM se 4:00 PM IST ke beech hai ya nahi."""
    return SCAN_WINDOW_START_MINUTES <= _minutes_now() < SCAN_WINDOW_END_MINUTES


def is_eod_now() -> bool:
    """3:35 PM se raat tak -- higher timeframes aur Mid-BB yahan scan hote hain."""
    return EOD_START_MINUTES <= _minutes_now() <= EOD_END_MINUTES


def intraday_final_today() -> bool:
    """Aaj 3:30 PM ke BAAD intraday TFs feed mein likhe ja chuke hain?

    feed.json ka tf_updated["15m"] dekhta hai. Padh na paye to False --
    dobara scan karna sasta hai, adhoori candle chhod dena mehenga."""
    try:
        with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "docs", "feed.json"), encoding="utf-8") as fh:
            stamp = (json.load(fh).get("tf_updated") or {}).get("15m")
        if not stamp:
            return False
        done = _to_local_naive(pd.Timestamp(stamp))
        now = _local_now_naive()
        return done >= now.normalize() + pd.Timedelta(minutes=SESSION_CLOSE_MINUTES)
    except Exception:
        return False


def is_late_eod() -> bool:
    """EOD window mein hain par market hours ke bahar (4 PM ke baad).
    Aise run mein SIRF higher TFs chalte hain -- intraday force nahi hota,
    warna 8 baje purani intraday candles par alert chala jayega."""
    return is_eod_now() and not in_scan_window()


def timeframes_due_now() -> List[str]:
    """Sirf woh timeframes return karta hai jinka bar (roughly) abhi close hua hoga.
    Cron/runner delay ko handle karne ke liye 2-min tolerance rakha hai."""
    TOLERANCE_MINUTES = 2

    now = _local_now_naive()
    open_dt = now.normalize() + pd.Timedelta(minutes=MARKET_OPEN_OFFSET_MINUTES)
    elapsed = int((now - open_dt).total_seconds() // 60)
    if elapsed < 0:
        return []

    due: List[str] = []
    for tf in INTRADAY_TIMEFRAMES:
        tf_minutes = round(TIMEFRAMES[tf]["tf_days"] * 1440)
        if tf_minutes <= 0:
            continue
        remainder = elapsed % tf_minutes
        close_to_boundary = remainder <= TOLERANCE_MINUTES or (tf_minutes - remainder) <= TOLERANCE_MINUTES
        if close_to_boundary:
            due.append(tf)

    if is_eod_now():
        due += HIGHER_TIMEFRAMES

    return due


# Session ke aakhir mein ban-ne wali adhoori candle.
# NSE session 375 min ka hai, jo 90m/2H/3H jaise TFs ka poora multiple nahi hai,
# to har din aakhir mein ek chhota tukda bachta hai -- 90m par sirf 15:15-15:30
# ke 15 minute. Usko poori 90m candle maan lene se RSI jhatka kha jaata hai
# aur bilkul jhoothe cross bante hain (BPCL 4 Sep: 90m RSI 47.94 ki jagah 41.81
# aa gaya aur band ke neeche fake SELL cross ban gaya).
# Isliye wo bar hata dete hain jisme TF ki poori duration ka MIN_BAR_FILL se
# kam data ho. 0.5 par 45m/1H/90m/2H/3H ke tukde hatte hain, aur 30m/150m/4H
# ke aakhri bar (jo aadhe se zyada bhare hote hain) bache rehte hain.
MIN_BAR_FILL = 0.5

SCAN_INTERVAL_MINUTES = 15
MARKET_CLOSE_OFFSET_MINUTES = 15 * 60 + 15  # 3:15 PM


def compute_next_scan_time(now: pd.Timestamp) -> Optional[pd.Timestamp]:
    """Agla scheduled run kab hoga -- 15-min grid par, market hours ke andar."""
    market_open = now.normalize() + pd.Timedelta(minutes=MARKET_OPEN_OFFSET_MINUTES)
    market_close = now.normalize() + pd.Timedelta(minutes=MARKET_CLOSE_OFFSET_MINUTES)

    if now < market_open:
        return market_open

    interval = pd.Timedelta(minutes=SCAN_INTERVAL_MINUTES)
    elapsed = now - market_open
    steps = int(elapsed / interval) + 1
    nxt = market_open + steps * interval

    if nxt > market_close:
        return None
    return nxt


# RSI par Keltner channel ka multiplier.
#
# Price wali squeeze TRUE RANGE (high-low) se banti hai, jo shaant market
# mein 20-bar stdev se kaafi badi rehti hai -- isliye wo 26% candles par
# lagti hai. RSI ke paas high/low hai hi nahi, uska "range" sirf ek bar ka
# |badlav| hai, jo apne hi 20-bar stdev se aadhe se bhi kam hota hai.
#
# 1.5 ke saath ye shart 98,837 bars (10 stock x 1D/3D/1W) mein sirf 0.04%
# candles par lagi -- yaani field marti padi thi, hamesha 0. Usi sample par
# BB half-width / mean|dRSI| ka bantwara dekh kar 3.0 chuna hai, jisse ye
# 25.3% candles par lagti hai -- price wali squeeze ke barabar.
#
# Ye sirf app ko sach dikhane ke liye hai. Purani 1.5 wali shart
# jahan thi wahin hai, taaki Gem/cross alerts jaise the waise rahein.
RSI_KC_MULT = 3.0

RSI_CROSS_INTRADAY_TFS = ["30m", "45m", "1H", "2H", "75m", "90m", "150m", "3H", "4H"]
RSI_CROSS_HIGHER_TFS = ["1D", "2D", "3D", "1W", "1M"]
RSI_CROSS_TIMEFRAMES = RSI_CROSS_INTRADAY_TFS + RSI_CROSS_HIGHER_TFS


def rsi_cross_requires_squeeze(tf: str) -> bool:
    """Is timeframe par RSI-BB cross ke liye squeeze zaroori hai ya nahi.
    Default: sirf intraday TFs par zaroori, higher TFs pehle jaise cross-only."""
    if not RSI_CROSS_REQUIRE_SQUEEZE:
        return False
    if RSI_CROSS_SQUEEZE_INTRADAY_ONLY:
        return tf in RSI_CROSS_INTRADAY_TFS
    return True


def rsi_cross_due_now() -> List[str]:
    """RSI-BB Cross setup ke liye apna dedicated due-check -- intraday wale
    TFs har apne boundary par, higher wale sirf 3 PM ke baad."""
    TOLERANCE_MINUTES = 2
    now = _local_now_naive()
    open_dt = now.normalize() + pd.Timedelta(minutes=MARKET_OPEN_OFFSET_MINUTES)
    elapsed = int((now - open_dt).total_seconds() // 60)
    if elapsed < 0:
        return []

    due: List[str] = []
    for tf in RSI_CROSS_INTRADAY_TFS:
        tf_minutes = round(TIMEFRAMES[tf]["tf_days"] * 1440)
        if tf_minutes <= 0:
            continue
        remainder = elapsed % tf_minutes
        close_to_boundary = remainder <= TOLERANCE_MINUTES or (tf_minutes - remainder) <= TOLERANCE_MINUTES
        if close_to_boundary:
            due.append(tf)

    if is_eod_now():
        due += RSI_CROSS_HIGHER_TFS

    return due


SYMBOL_RENAMES = {
    "FINNIFTY": None,
    "IDFC": None,
    "GMRINFRA": "GMRAIRPORT",
    # NSE ne LTFINANCE ko LTF kiya tha, ulta nahi. Rename ulta likha hua
    # tha aur LTFINANCE neeche REMOVE_BAD_YF mein bhi tha, to L&T Finance
    # har scan se gayab ho jaata tha. LTFINANCE.NS par yfinance ke paas
    # kuch nahi hai; LTF.NS par poora data hai.
    "LTFH": "LTF",
    "LTFINANCE": "LTF",
    "PEL": "POONAWALLA",
    "ZOMATO": "ETERNAL",
}
REMOVE_BAD_YF = {"ISEC", "LTIM", "TATAMOTORS"}

ALWAYS_INCLUDE_SYMBOLS = [
    "DMART",
]

# NSE ki live F&O list (fo_mktlots.csv) se liya gaya, 2 Nov 2026.
# Ye sirf fallback hai -- get_fo_symbols() har run par NSE se taaza
# list laane ki koshish karta hai. Purani frozen list mein 71 aise
# naam the jo ab F&O mein hain hi nahi, aur 66 naye naam chhoot rahe the.
FNO_STOCKS_RAW = [
    "360ONE","ABB","ABCAPITAL","ADANIENSOL","ADANIENT","ADANIGREEN","ADANIPORTS","ADANIPOWER","ALKEM","AMBER","AMBUJACEM","ANANDRATHI","ANGELONE","APLAPOLLO","APOLLOHOSP","ASHOKLEY","ASIANPAINT","ASTRAL","ATHERENERG","AUBANK","AUROPHARMA","AXISBANK","BAJAJ-AUTO","BAJAJFINSV","BAJFINANCE","BANDHANBNK","BANKBARODA","BANKINDIA","BDL","BEL","BHARATFORG","BHARTIARTL","BHEL","BIOCON","BLUESTARCO","BOSCHLTD","BPCL","BRITANNIA","BSE","CAMS","CANBK","CDSL","CGPOWER","CHOLAFIN","CIPLA","COALINDIA","COCHINSHIP","COFORGE","COLPAL","CONCOR","COROMANDEL","CROMPTON","CUB","CUMMINSIND","DABUR","DATAPATTNS","DELHIVERY","DIVISLAB","DIXON","DLF","DMART","DRREDDY","EICHERMOT","ENRIN","ETERNAL","FEDERALBNK","FORCEMOT","FORTIS","GAIL","GLENMARK","GMRAIRPORT","GODFRYPHLP","GODREJCP","GODREJPROP","GRASIM","GVT&D","HAL","HAVELLS","HCLTECH","HDFCAMC","HDFCBANK","HDFCLIFE","HEROMOTOCO","HINDALCO","HINDPETRO","HINDUNILVR","HINDZINC","HYUNDAI","ICICIBANK","ICICIGI","ICICILIFE","IDEA","IDFCFIRSTB","IEX","INDHOTEL","INDIANB","INDIGO","INDUSINDBK","INDUSTOWER","INFY","INOXWIND","IOC","IREDA","IRFC","ITC","JINDALSTEL","JIOFIN","JSWENERGY","JSWSTEEL","JUBLFOOD","KALYANKJIL","KARURVYSYA","KAYNES","KEI","KFINTECH","KOTAKBANK","KPITTECH","LAURUSLABS","LICHSGFIN","LICI","LODHA","LT","LTF","LTM","LUPIN","M&M","MAHABANK","MANAPPURAM","MANKIND","MARICO","MARUTI","MAXHEALTH","MAZDOCK","MCX","MFSL","MOTHERSON","MOTILALOFS","MPHASIS","MUTHOOTFIN","NAM-INDIA","NATIONALUM","NAUKRI","NAVINFLUOR","NBCC","NESTLEIND","NHPC","NMDC","NTPC","NYKAA","OBEROIRLTY","OFSS","OIL","ONGC","PAGEIND","PATANJALI","PAYTM","PERSISTENT","PETRONET","PFC","PGEL","PHOENIXLTD","PIDILITIND","PIIND","PNB","PNBHOUSING","POLICYBZR","POLYCAB","POWERGRID","POWERINDIA","PREMIERENE","PRESTIGE","RADICO","RBLBANK","RECLTD","RELIANCE","RVNL","SAGILITY","SAIL","SBICARD","SBILIFE","SBIN","SHREECEM","SHRIRAMFIN","SIEMENS","SOLARINDS","SONACOMS","SRF","SUNPHARMA","SUPREMEIND","SUZLON","SWIGGY","SYRMA","TATACONSUM","TATAELXSI","TATAPOWER","TATASTEEL","TCS","TECHM","TIINDIA","TITAN","TMPV","TORNTPHARM","TRENT","TVSMOTOR","UJJIVANSFB","ULTRACEMCO","UNIONBANK","UNITDSPR","UNOMINDA","UPL","VBL","VEDL","VMM","VOLTAS","WAAREEENER","WIPRO","YESBANK","ZYDUSLIFE",
]


def scanner_symbol_universe(base_symbols: Iterable[str]) -> List[str]:
    return list(base_symbols) + ALWAYS_INCLUDE_SYMBOLS


def fix_symbols(sym_list: Iterable[str]) -> Tuple[List[str], List[str]]:
    nse_out, yf_out = [], []
    renamed, removed = [], []
    seen: set = set()

    for raw in sym_list:
        s = str(raw).strip().upper()
        target = SYMBOL_RENAMES.get(s, s)
        if target is None:
            removed.append(s)
            continue
        if target in REMOVE_BAD_YF:
            removed.append(target)
            continue
        if target in seen:
            continue
        seen.add(target)
        if target != s:
            renamed.append(f"{s}->{target}")
        nse_out.append(target)
        yf_out.append(target + ".NS")

    if removed:
        print(
            f"Removed {len(removed)}: {', '.join(removed[:25])}"
            + (" ..." if len(removed) > 25 else "")
        )
    if renamed:
        print(
            f"Renamed {len(renamed)}: {', '.join(renamed[:25])}"
            + (" ..." if len(renamed) > 25 else "")
        )
    print(f"Final symbol list: {len(nse_out)}")
    return nse_out, yf_out


# Nifty 500 -- scanner inhi par chalta hai. NSE ki file na mile to ye list
# (23 Dec 2026 ki) chalti hai.
NIFTY500_URL = "https://nsearchives.nseindia.com/content/indices/ind_nifty500list.csv"
NIFTY500_RAW = [
    "360ONE", "ABB", "ACC", "ACMESOLAR", "AIAENG", "APLAPOLLO", "AUBANK", "AWL", "AADHARHFC",
    "AARTIIND", "AAVAS", "ABBOTINDIA", "ACE", "ACUTAAS", "ADANIENSOL", "ADANIENT", "ADANIGREEN",
    "ADANIPORTS", "ADANIPOWER", "ATGL", "ABCAPITAL", "ABREL", "ABSLAMC", "CPPLUS", "AEGISLOG",
    "AEGISVOPAK", "AETHER", "AFCONS", "AFFLE", "AJANTPHARM", "ALKEM", "ABDL", "ARE&M", "AMBER",
    "AMBUJACEM", "ANANDRATHI", "ANANTRAJ", "ANGELONE", "ANTHEM", "ANURAS", "APARINDS",
    "APOLLOHOSP", "APOLLOTYRE", "APTUS", "ASAHIINDIA", "ASHOKLEY", "ASIANPAINT", "ASTERDM",
    "ASTRAL", "ATHERENERG", "ATUL", "AUROPHARMA", "AIIL", "AVANTIFEED", "DMART", "AXISBANK",
    "AZAD", "BEML", "BLS", "BSE", "BAGMANE", "BAJAJ-AUTO", "BAJFINANCE", "BAJAJFINSV",
    "BAJAJHLDNG", "BAJAJHFL", "BALKRISIND", "BALRAMCHIN", "BANDHANBNK", "BANKBARODA",
    "BANKINDIA", "MAHABANK", "BATAINDIA", "BELRISE", "BERGEPAINT", "BHARATCOAL", "BDL", "BEL",
    "BHARATFORG", "BHEL", "BPCL", "BHARTIARTL", "BHARTIHEXA", "GROWW", "BIOCON", "BSOFT",
    "BBOX", "BLUESTARCO", "BOSCHLTD", "FIRSTCRY", "BRIGADE", "BRITANNIA", "BIRET", "CCL",
    "CESC", "CGPOWER", "CIEINDIA", "CRISIL", "CANFINHOME", "CANBK", "CANHLIFE", "CAPLIPOINT",
    "CGCL", "CARBORUNIV", "CARTRADE", "CASTROLIND", "CEATLTD", "CEMPRO", "CENTRALBK", "CDSL",
    "CMPDI", "CHAMBLFERT", "CHENNPETRO", "CHOICEIN", "CHOLAHLDNG", "CHOLAFIN", "CIPLA", "CUB",
    "CLEANMAX", "CLEAN", "COALINDIA", "COCHINSHIP", "COFORGE", "COHANCE", "COLPAL", "CAMS",
    "CONCORDBIO", "CONCOR", "COROMANDEL", "CRAFTSMAN", "CREDITACC", "CROMPTON", "CUMMINSIND",
    "CUPID", "CYIENT", "DLF", "DOMS", "DABUR", "DALBHARAT", "DATAPATTNS", "DEEPAKFERT",
    "DEEPAKNTR", "DELHIVERY", "DEVYANI", "DIVISLAB", "DIXON", "LALPATHLAB", "DRREDDY",
    "EIDPARRY", "EIHOTEL", "EMBASSY", "EICHERMOT", "ELECON", "ELGIEQUIP", "EMAMILTD", "EMCURE",
    "EMMVEE", "ENDURANCE", "ENGINERSIN", "ESCORTS", "ETERNAL", "EXIDEIND", "NYKAA",
    "FEDERALBNK", "FACT", "FINCABLES", "FSL", "FIVESTAR", "FORCEMOT", "FORTIS", "FRACTAL",
    "GAIL", "GVT&D", "GMRAIRPORT", "GABRIEL", "GALLANTT", "GRSE", "GICRE", "GILLETTE", "GLAND",
    "GLAXO", "GLENMARK", "MEDANTA", "GPIL", "GODFRYPHLP", "GODREJCP", "GODREJIND", "GODREJPROP",
    "GRANULES", "GRAPHITE", "GRASIM", "GRAVITA", "GESHIP", "FLUOROCHEM", "GMDCLTD", "HBLENGINE",
    "HCLTECH", "HDBFS", "HDFCAMC", "HDFCBANK", "HDFCLIFE", "HEGAM", "HFCL", "HAVELLS",
    "HEROMOTOCO", "HEXT", "HSCL", "HINDALCO", "HAL", "HINDCOPPER", "HINDPETRO", "HINDUNILVR",
    "HINDZINC", "POWERINDIA", "HOMEFIRST", "HONASA", "HONAUT", "HUDCO", "HYUNDAI", "ICICIBANK",
    "ICICILIFE", "ICICIGI", "ICICIAMC", "IDBI", "IDFCFIRSTB", "IFCI", "IIFL", "INOXINDIA",
    "IRB", "IRCON", "ITCHOTELS", "ITC", "ITI", "INDIACEM", "INDIAMART", "INDIANB", "IEX",
    "INDHOTEL", "IOC", "IOB", "IRCTC", "IRFC", "IREDA", "IGL", "INDUSTOWER", "INDUSINDBK",
    "NAUKRI", "INFY", "INOXWIND", "INTELLECT", "INDIGO", "IGIL", "IKS", "IPCALAB", "JKCEMENT",
    "JBMA", "JKTYRE", "JMFINANCIL", "JSWCEMENT", "JSWENERGY", "JSWINFRA", "JSWSTEEL", "JAINREC",
    "JPPOWER", "J&KBANK", "JINDALSAW", "JSL", "JINDALSTEL", "JIOFIN", "JUBLFOOD", "JUBLINGREA",
    "JWL", "JYOTICNC", "KPRMILL", "KEI", "KPITTECH", "KSB", "KAJARIACER", "KPIL", "KALYANKJIL",
    "KARURVYSYA", "KAYNES", "KEC", "KFINTECH", "KIRLOSBROS", "KIRLOSENG", "KOTAKBANK", "KIMS",
    "LTF", "LTTS", "LGEINDIA", "LICHSGFIN", "LTFOODS", "LTM", "LT", "LAURUSLABS", "LEMONTREE",
    "LENSKART", "LICI", "LINDEINDIA", "LLOYDSME", "LODHA", "LUPIN", "MMTC", "MRF", "MTARTECH",
    "MGL", "M&MFIN", "M&M", "MANAPPURAM", "MRPL", "MANKIND", "MARICO", "MARUTI", "MFSL",
    "MAXHEALTH", "MAZDOCK", "MEESHO", "MINDACORP", "MSUMI", "MOTILALOFS", "MPHASIS", "MCX",
    "MUTHOOTFIN", "NATCOPHARM", "NBCC", "NCC", "NHPC", "NLCINDIA", "NMDC", "NSLNISP",
    "NTPCGREEN", "NTPC", "NH", "NATIONALUM", "NAVA", "NAVINFLUOR", "NESTLEIND", "NETWEB",
    "NEULANDLAB", "NAM-INDIA", "NUVAMA", "NUVOCO", "OBEROIRLTY", "ONGC", "OIL", "OLAELEC",
    "OLECTRA", "PAYTM", "ONESOURCE", "OFSS", "POLICYBZR", "PCBL", "PGEL", "PIIND", "PNBHOUSING",
    "PTCIL", "PVRINOX", "PAGEIND", "PARADEEP", "PATANJALI", "PERSISTENT", "PETRONET",
    "PHOENIXLTD", "PWL", "PIDILITIND", "PINELABS", "PIRAMALFIN", "PPLPHARMA", "POLYMED",
    "POLYCAB", "POONAWALLA", "PFC", "POWERGRID", "PREMIERENE", "PRESTIGE", "PFOCUS", "PRIVISCL",
    "PNB", "RRKABEL", "RBLBANK", "RECLTD", "RHIM", "RITES", "RADICO", "RVNL", "RAILTEL",
    "RAINBOW", "RKFORGE", "REDINGTON", "RELIANCE", "RPOWER", "RUBICON", "SBICARD", "SBILIFE",
    "SJVN", "SHRIPISTON", "SRF", "SAGILITY", "SAILIFE", "SAMMAANCAP", "MOTHERSON", "SANSERA",
    "SARDAEN", "SCHAEFFLER", "SCHNEIDER", "SCI", "SHREECEM", "SHRIRAMFIN", "SHYAMMETL", "ENRIN",
    "SIEMENS", "SIGNATURE", "SOBHA", "SOLARINDS", "SONACOMS", "STARHEALTH", "SBIN", "SAIL",
    "STLTECH", "SUMICHEM", "SUNPHARMA", "SUNTV", "SUNDARMFIN", "SUPREMEIND", "SUZLON",
    "SWANCORP", "SWIGGY", "SYNGENE", "SYRMA", "TBOTEK", "TDPOWERSYS", "TVSMOTOR", "TATACAP",
    "TATACHEM", "TATACOMM", "TCS", "TATACONSUM", "TATAELXSI", "TATAINVEST", "TMCV", "TMPV",
    "TATAPOWER", "TATASTEEL", "TATATECH", "TTML", "TECHM", "TECHNOE", "TEGA", "TEJASNET",
    "TENNIND", "THANGAMAYL", "NIACL", "RAMCOCEM", "THERMAX", "TIMKEN", "TITAGARH", "TITAN",
    "TORNTPHARM", "TORNTPOWER", "TARIL", "TRENT", "TRIDENT", "TRITURBINE", "TIINDIA", "UCOBANK",
    "UNOMINDA", "UPL", "UTIAMC", "ULTRACEMCO", "UNIONBANK", "UBL", "UNITDSPR", "URBANCO",
    "USHAMART", "VTL", "VBL", "VAML", "VISL", "VEDL", "VOGL", "VEDPOWER", "VIJAYA", "VMM",
    "IDEA", "VOLTAS", "WAAREEENER", "WELCORP", "WELSPUNLIV", "WHIRLPOOL", "WIPRO", "WOCKPHARMA",
    "YESBANK", "ZFCVINDIA", "ZEEL", "ZENTEC", "ZENSARTECH", "ZYDUSLIFE", "ZYDUSWELL", "ECLERX"
]
def get_nifty500_symbols() -> List[str]:
    if requests is not None:
        try:
            resp = requests.get(NIFTY500_URL, headers={"User-Agent": "Mozilla/5.0"}, timeout=12)
            resp.raise_for_status()
            df = pd.read_csv(io.StringIO(resp.text))
            df.columns = [str(c).strip().upper() for c in df.columns]
            syms = df["SYMBOL"].dropna().astype(str).str.strip().str.upper().tolist()
            if len(syms) > 400:
                print(f"Loaded {len(syms)} Nifty 500 symbols from NSE")
                return syms
            print(f"Nifty 500: sirf {len(syms)} mile -- built-in list.")
        except Exception as e:
            print(f"Nifty 500 fetch fail ({e}) -- built-in list.")
    return list(NIFTY500_RAW)


# Nifty Total Market = Nifty 500 + Microcap 250 (~751). 1 Jan 2027 se scanner
# isi par chalta hai. NSE ki file na mile to Nifty 500 + ye list (1 Jan 2027).
INDEX_URL = "https://nsearchives.nseindia.com/content/indices/ind_{}.csv"
TOTALMKT_EXTRA_RAW = [
    "AXISCADES", "AARTIPHARM", "ABFRL", "ABLBL", "AVL", "ADVENZYMES", "AEQUS", "AEROFLEX", "AKUMS",
    "ALKYLAMINE", "AMAGI", "APOLLO", "ACI", "ARVINDFASN", "ARVIND", "ASHAPURMIN", "ASHOKA", "ASTRAMICRO",
    "ATLANTAELE", "AURIONPRO", "AVALON", "BAJAJCON", "BALAMINES", "BALUFORGE", "BANCOINDIA", "BIRLACORPN", "BLACKBUCK",
    "BLUEJET", "BLUESTONE", "BORORENEW", "MAPMYINDIA", "CMRGREEN", "CMSINFO", "CSBBANK", "CAMPUS", "CRAMC",
    "CAPILLARY", "CEIGALL", "CELLO", "CENTUM", "CERA", "CHALET", "DCBBANK", "DATAMATICS", "DIACABS",
    "DBL", "DUMMYINXGN", "DYNAMATECH", "E2E", "EPL", "EDELWEISS", "EMIL", "ELECTCAST", "ELLEN",
    "EMBDL", "ENTERO", "EIEL", "EQUITASBNK", "ERIS", "FEDFINA", "FIEMIND", "FINPIPE", "UTLSOLAR",
    "GMRP&UI", "EBGNG", "GRWRHITECH", "GENUSPOWER", "GODREJAGRO", "GOKEX", "GOKULAGRO", "GOLDIAM", "GREAVESCOT",
    "GRINDWELL", "GUJALKALI", "GAEL", "GNFC", "GPPL", "GSFC", "HGINFRA", "HAPPSTMNDS", "HAPPYFORGE",
    "HCG", "HERITGFOOD", "HCC", "IFBIND", "IIFLCAPS", "INDGN", "IMFA", "INDIGOPNTS", "ICIL",
    "IONEXCHANG", "JAIBALAJI", "JKPAPER", "JAMNAAUTO", "JSFB", "JAYNECOIND", "JSLL", "JUBLPHARMA", "JUSTDIAL",
    "JYOTHYLAB", "KNRCON", "KPIGREEN", "KRBL", "KRN", "KANSAINER", "KTKBANK", "KSCL", "KIRLPNU",
    "KITEX", "KMEW", "KWIL", "LATENTVIEW", "LXCHEM", "IXIGO", "THELEELA", "LLOYDSENGG", "LLOYDSENT",
    "LUMAXTECH", "LUMAXIND", "MOIL", "MSTCLTD", "MBAPL", "MANORAMA", "MARKSANS", "MASTEK", "MEDPLUS",
    "METROPOLIS", "MILKYMIST", "MIDHANI", "BECTORFOOD", "NEOGEN", "NFL", "NAZARA", "NEPHROPLUS", "NETWORK18",
    "NEWGEN", "NIVABUPA", "NORTHARC", "OMNI", "KISSHT", "OSWALPUMPS", "PNGJL", "PCJEWELLER", "PDSL",
    "PNCINFRA", "PTC", "PAISALO", "PARAS", "PARKHOSPS", "PGIL", "PFIZER", "PICCADIL", "POWERMECH",
    "POWERICA", "PRAJIND", "PRECWIRE", "PRICOLLTD", "PGHL", "PURVA", "QPOWER", "QUESS", "RAIN",
    "RALLIS", "RCF", "RATEGAIN", "RATNAMANI", "RTNPOWER", "RAYMONDLSL", "REFEX", "RELAXO", "RELIGARE",
    "RESPONIND", "RBA", "ROUTE", "SJS", "SBFC", "SEDEMAC", "SGMART", "SIGMAADV", "SKYGOLD",
    "SMLMAH", "LOTUSDEV", "SAFARI", "SAMHI", "SANDUMA", "SAPPHIRE", "SAREGAMA", "SENCO", "SENORES",
    "SHADOWFAX", "SHAILY", "SHAKTIPUMP", "SHARDACROP", "SHAREINDIA", "SFL", "SHILCTECH", "SHILPAMED", "RENUKA",
    "SHREEJISPG", "SKIPPER", "SONATSOFTW", "SOUTHBANK", "SWSOLAR", "STAR", "STYLAMIND", "SUBROS", "SUDARSCHEM",
    "SUDEEPPHRM", "SPARC", "SUNDRMFAST", "SUNFLAG", "SUNTECK", "SPLPETRO", "SUPRIYA", "SURYAROSNI", "SUVEN",
    "TARC", "TTKPRESTIG", "TVSSCS", "TMB", "TANLA", "TEXRAIL", "THOMASCOOK", "THYROCARE", "TI",
    "TIMETECHNO", "TIMEX", "TIPSMUSIC", "TRANSRAILL", "UJJIVANSFB", "UNIMECH", "VGUARD", "VMART", "VIPIND",
    "V2RETAIL", "DBREALTY", "WABAG", "VAIBHAVGBL", "MANYAVAR", "VESUVIUS", "VIKRAMSOLR", "VIYASH", "VOLTAMP",
    "WAAREERTL", "WAKEFIT", "WEWORK", "WEBELSOLAR", "WELENT", "WESTLIFE", "YATHARTH", "ZAGGLE",
]


def _nse_index(name: str, min_count: int) -> Optional[List[str]]:
    """NSE ki index CSV se symbols; na mile ya kam mile to None."""
    if requests is None:
        return None
    try:
        resp = requests.get(INDEX_URL.format(name), headers={"User-Agent": "Mozilla/5.0"}, timeout=12)
        resp.raise_for_status()
        df = pd.read_csv(io.StringIO(resp.text))
        df.columns = [str(c).strip().upper() for c in df.columns]
        syms = df["SYMBOL"].dropna().astype(str).str.strip().str.upper().tolist()
        if len(syms) >= min_count:
            return syms
        print(f"Index {name}: sirf {len(syms)} mile.")
    except Exception as e:
        print(f"Index {name} fetch fail ({e}).")
    return None


def get_universe() -> Tuple[List[str], List[str]]:
    """Scanner ke stock: Nifty Total Market (1 Jan 2027 se). UNIVERSE=500 se
    sirf Nifty 500, UNIVERSE=fno se purana F&O."""
    mode = os.environ.get("UNIVERSE", "").strip().lower()
    if mode == "fno":
        return get_fo_symbols()
    if mode == "500":
        nse, yfs = fix_symbols(scanner_symbol_universe(get_nifty500_symbols()))
        print(f"Universe: Nifty 500 -- {len(nse)} stock")
        return nse, yfs
    syms = _nse_index("niftytotalmarket_list", 700)
    if syms is None:
        syms = list(NIFTY500_RAW) + list(TOTALMKT_EXTRA_RAW)
        print("Total Market: built-in list.")
    nse, yfs = fix_symbols(scanner_symbol_universe(syms))
    print(f"Universe: Nifty Total Market -- {len(nse)} stock")
    return nse, yfs


# App ke upar wale index chips ke liye: har stock kis index mein hai.
# Bits: 1 Nifty 50, 2 Nifty 100, 4 Nifty 200, 8 Nifty 500, 16 F&O.
# 0 = sirf Total Market (microcap).
INDEX_BITS = (
    ("nifty50list", 1, 45),
    ("nifty100list", 2, 90),
    ("nifty200list", 4, 180),
    ("nifty500list", 8, 450),
)


def index_membership(universe: Sequence[str]) -> Optional[Dict[str, int]]:
    """{sym: bits}. Koi index na mile to None -- feed purani map rakhegi."""
    bits: Dict[str, int] = {s: 0 for s in universe}
    for name, bit, min_count in INDEX_BITS:
        syms = _nse_index(name, min_count)
        if syms is None:
            return None
        for raw in syms:
            s = SYMBOL_RENAMES.get(raw, raw)
            if s in bits:
                bits[s] |= bit
    try:
        fo_nse, _ = get_fo_symbols()
        for s in fo_nse:
            if s in bits:
                bits[s] |= 16
    except Exception as e:
        print(f"F&O list fail ({e}); index map mein F&O nahi.")
        return None
    counts = {name: sum(1 for v in bits.values() if v & bit) for name, bit, _ in INDEX_BITS}
    counts["fno"] = sum(1 for v in bits.values() if v & 16)
    print(f"Index map: {counts} | kul {len(bits)}")
    return bits


def get_fo_symbols() -> Tuple[List[str], List[str]]:
    if requests is None:
        return fix_symbols(scanner_symbol_universe(FNO_STOCKS_RAW))

    # NSE ne archives.nseindia.com band kar diya -- wo ab ek PDF circular par
    # redirect karta hai, jisse pd.read_csv phat jaata tha aur scanner
    # chupchap neeche wali frozen list par chala jaata tha. Nayi jagah:
    url = "https://nsearchives.nseindia.com/content/fo/fo_mktlots.csv"
    headers = {
        "User-Agent": (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36"
        )
    }
    # File mein index derivatives aur ek dohraya hua header bhi aata hai.
    not_a_stock = {
        "SYMBOL", "UNDERLYING", "NIFTY", "BANKNIFTY", "FINNIFTY",
        "MIDCPNIFTY", "NIFTYNXT50", "NIFTYFPI",
    }

    try:
        resp = requests.get(url, headers=headers, timeout=12)
        resp.raise_for_status()
        df = pd.read_csv(io.StringIO(resp.text))
        df.columns = [str(c).strip().upper() for c in df.columns]
        # Pehla column UNDERLYING (poora company naam) hai, SYMBOL doosra --
        # isliye column naam se lena zaroori hai, position se nahi.
        if "SYMBOL" not in df.columns:
            raise ValueError(f"SYMBOL column nahi mila, mile: {list(df.columns)[:5]}")
        syms = df["SYMBOL"].dropna().astype(str).str.strip().str.upper().tolist()
        syms = [
            s for s in syms
            if len(s) > 1
            and s not in not_a_stock
            and all(ch.isalnum() or ch in "-&" for ch in s)
        ]
        if len(syms) > 50:
            print(f"Loaded {len(syms)} F&O symbols from NSE")
            return fix_symbols(scanner_symbol_universe(syms))
        print(f"NSE se sirf {len(syms)} symbols mile -- built-in list use kar raha hoon.")
    except Exception as e:
        print(f"NSE fetch failed: {e}. Using built-in list.")

    return fix_symbols(scanner_symbol_universe(FNO_STOCKS_RAW))


def _flatten(df: pd.DataFrame) -> pd.DataFrame:
    if isinstance(df.columns, pd.MultiIndex):
        df = df.copy()
        df.columns = df.columns.get_level_values(0)
    return df


def calc_rsi(series: pd.Series, length: int = 14) -> pd.Series:
    delta = series.diff()
    gain = delta.clip(lower=0)
    loss = (-delta).clip(lower=0)
    ag = gain.ewm(alpha=1 / length, min_periods=length, adjust=False).mean()
    al = loss.ewm(alpha=1 / length, min_periods=length, adjust=False).mean()
    rs = ag / al.replace(0, np.nan)
    rsi = 100 - (100 / (1 + rs))
    rsi = rsi.where(al != 0, 100)
    rsi = rsi.where(ag != 0, 0)
    rsi = rsi.where(~((ag == 0) & (al == 0)), 50)
    return rsi


def calc_bb(
    series: pd.Series,
    length: int = 20,
    mult: float = 2.0,
) -> Tuple[pd.Series, pd.Series, pd.Series]:
    basis = series.rolling(length).mean()
    std = series.rolling(length).std(ddof=0)
    return basis, basis + mult * std, basis - mult * std


def calc_heikin_ashi(df: pd.DataFrame) -> pd.DataFrame:
    if df.empty:
        return pd.DataFrame(
            columns=["HA_Open", "HA_High", "HA_Low", "HA_Close"],
            index=df.index,
        )

    ha_close = (df["Open"] + df["High"] + df["Low"] + df["Close"]) / 4
    ha_close_arr = ha_close.to_numpy(dtype=float)
    ha_open_arr = np.empty(len(df), dtype=float)
    ha_open_arr[0] = float(df["Open"].iloc[0])

    for i in range(1, len(df)):
        ha_open_arr[i] = (ha_open_arr[i - 1] + ha_close_arr[i - 1]) / 2

    ha_high = np.maximum(
        df["High"].to_numpy(dtype=float),
        np.maximum(ha_open_arr, ha_close_arr),
    )
    ha_low = np.minimum(
        df["Low"].to_numpy(dtype=float),
        np.minimum(ha_open_arr, ha_close_arr),
    )

    return pd.DataFrame(
        {
            "HA_Open": ha_open_arr,
            "HA_High": ha_high,
            "HA_Low": ha_low,
            "HA_Close": ha_close_arr,
        },
        index=df.index,
    )


def calc_ema(series: pd.Series, length: int) -> pd.Series:
    return series.ewm(span=length, adjust=False, min_periods=length).mean()


def calc_true_range(df: pd.DataFrame) -> pd.Series:
    high = df["High"].astype(float)
    low = df["Low"].astype(float)
    close = df["Close"].astype(float)
    prev_close = close.shift(1)
    return pd.concat(
        [
            high - low,
            (high - prev_close).abs(),
            (low - prev_close).abs(),
        ],
        axis=1,
    ).max(axis=1)


def _cross_over(series: pd.Series, upper: pd.Series) -> pd.Series:
    return (series.gt(upper) & series.shift(1).le(upper.shift(1))).fillna(False)


def _cross_under(series: pd.Series, lower: pd.Series) -> pd.Series:
    return (series.lt(lower) & series.shift(1).ge(lower.shift(1))).fillna(False)


def _recent_true(mask: pd.Series, bars: int) -> pd.Series:
    return (
        mask.fillna(False)
        .astype(float)
        .rolling(bars + 1, min_periods=1)
        .max()
        .astype(bool)
    )


def _consecutive_true_count(mask: pd.Series) -> pd.Series:
    counts: List[int] = []
    current = 0
    for value in mask.fillna(False).astype(bool):
        current = current + 1 if value else 0
        counts.append(current)
    return pd.Series(counts, index=mask.index, dtype="int64")


def _bars_since_true(mask: pd.Series, missing: int = 999) -> pd.Series:
    counts: List[int] = []
    last_seen: Optional[int] = None
    for i, value in enumerate(mask.fillna(False).astype(bool)):
        if value:
            last_seen = i
            counts.append(0)
        elif last_seen is None:
            counts.append(missing)
        else:
            counts.append(min(missing, i - last_seen))
    return pd.Series(counts, index=mask.index, dtype="int64")


def _last_when_true(values: pd.Series, mask: pd.Series) -> pd.Series:
    return values.where(mask.fillna(False)).ffill()


def _entry_state(
    buy_setup: pd.Series,
    sell_setup: pd.Series,
    high: pd.Series,
    low: pd.Series,
    ha_high: pd.Series,
    ha_low: pd.Series,
) -> Tuple[pd.Series, pd.Series, pd.Series]:
    signals: List[int] = []
    entries: List[float] = []
    bars_out: List[int] = []

    signal_bar: Optional[int] = None
    signal_type = 0
    entry_price = np.nan

    for i, idx in enumerate(buy_setup.index):
        if bool(buy_setup.loc[idx]):
            signal_bar = i
            entry_price = float(ha_high.loc[idx]) + ENTRY_BUFFER
            signal_type = 3
        elif bool(sell_setup.loc[idx]):
            signal_bar = i
            entry_price = max(0.05, float(ha_low.loc[idx]) - ENTRY_BUFFER)
            signal_type = 4

        bars_since = 999 if signal_bar is None else i - signal_bar

        if 0 < bars_since <= SETUP_VALID_BARS and pd.notna(entry_price):
            if signal_type == 3 and float(high.loc[idx]) >= entry_price:
                signal_type = 5
            elif signal_type == 4 and float(low.loc[idx]) <= entry_price:
                signal_type = 6

        if bars_since > SETUP_VALID_BARS:
            signal_bar = None
            signal_type = 0
            entry_price = np.nan
            bars_since = 999

        signals.append(signal_type)
        entries.append(entry_price)
        bars_out.append(bars_since)

    return (
        pd.Series(signals, index=buy_setup.index, dtype="int64"),
        pd.Series(entries, index=buy_setup.index, dtype="float64"),
        pd.Series(bars_out, index=buy_setup.index, dtype="int64"),
    )


def _clip_0_100(series: pd.Series) -> pd.Series:
    return series.replace([np.inf, -np.inf], np.nan).clip(lower=0, upper=100)


def timeframe_group(tf: str) -> str:
    return "INTRADAY" if tf in INTRADAY_TIMEFRAMES else "HIGHER_TF"


def gem_threshold_for_tf(tf: str) -> float:
    return INTRADAY_GEM_THRESHOLD if timeframe_group(tf) == "INTRADAY" else HIGHER_TF_GEM_THRESHOLD


def assert_yfinance() -> None:
    if yf is None:
        raise RuntimeError("yfinance not installed. Run: !pip install yfinance -q")


# Ek run mein har (stock, interval, period) ek hi baar, aur batch mein
# download hota hai -- pehle har stock alag download hota tha aur RSI cross
# wala hissa wahi data dobara laata tha. fetch_base pehle yahan dekhta hai.
_PREFETCH: Dict[Tuple[str, str, str, bool], pd.DataFrame] = {}


def _pause() -> None:
    # Har stock ke baad ki saans sirf tab, jab data ek-ek karke aa raha ho.
    if not _PREFETCH:
        time.sleep(DOWNLOAD_DELAY)


def prefetch(syms_yf: List[str], timeframes: Iterable[str]) -> None:
    keys = list(timeframe_groups(timeframes).keys())
    for interval, period in keys:
        todo = [s for s in syms_yf if (s, interval, period, False) not in _PREFETCH]
        t0 = time.time()
        got = 0
        for start in range(0, len(todo), PREFETCH_BATCH):
            part = todo[start:start + PREFETCH_BATCH]
            data = None
            for attempt in range(3):
                try:
                    data = yf.download(part, interval=interval, period=period, progress=False,
                                       auto_adjust=False, actions=False, threads=True, group_by="ticker")
                    break
                except Exception as exc:
                    print(f"Prefetch {interval}/{period} batch {start} fail ({exc})")
                    time.sleep(2 + attempt * 3)
            if data is None or data.empty:
                continue
            for s in part:
                try:
                    df = data[s] if isinstance(data.columns, pd.MultiIndex) else data
                    df = df.dropna(subset=["Close"])
                    if not df.empty:
                        _PREFETCH[(s, interval, period, False)] = df
                        got += 1
                except Exception:
                    continue
        print(f"Prefetch {interval}/{period}: {got}/{len(todo)} stock, {time.time() - t0:.0f}s")


def fetch_base(
    sym: str,
    interval: str,
    period: str,
    retries: int = 3,
    auto_adjust: bool = False,
) -> Optional[pd.DataFrame]:
    assert_yfinance()
    hit = _PREFETCH.get((sym, interval, period, bool(auto_adjust)))
    if hit is not None:
        return hit.copy()

    for attempt in range(retries + 1):
        try:
            df = yf.download(
                sym,
                interval=interval,
                period=period,
                progress=False,
                auto_adjust=auto_adjust,
                actions=False,
                threads=False,
            )
            if df is not None and not df.empty:
                df = _flatten(df).dropna(subset=["Close"])
                if not df.empty:
                    return df
        except Exception as e:
            msg = str(e).lower()
            if any(x in msg for x in ["429", "too many requests", "rate limit"]):
                time.sleep(min(12.0, (2 ** attempt) + random.uniform(0.2, 1.2)))

        if attempt < retries:
            time.sleep(0.5 + random.uniform(0.0, 0.4))

    return None


def _rule_minutes(rule: Optional[str]) -> Optional[int]:
    r = str(rule or "").strip().lower()
    try:
        if r.endswith("min"):
            return int(r[:-3]) or None
        if r.endswith("h"):
            return int(r[:-1]) * 60 or None
    except ValueError:
        return None
    return None


def _intraday_offset(rule: str) -> Optional[str]:
    r = str(rule).strip().lower()
    minutes: Optional[int] = None
    if r.endswith("min"):
        try:
            minutes = int(r[:-3])
        except ValueError:
            return None
    elif r.endswith("h"):
        try:
            minutes = int(r[:-1]) * 60
        except ValueError:
            return None
    if not minutes or minutes <= 0:
        return None
    offset_minutes = MARKET_OPEN_OFFSET_MINUTES % minutes
    return f"{offset_minutes}min"


_MASTER_CALENDAR_CACHE: Dict[str, pd.DatetimeIndex] = {}


def get_master_trading_calendar() -> pd.DatetimeIndex:
    """NIFTY 50 index (^NSEI) ka poora trading-date history use karke ek
    shared/master NSE trading-session calendar banata hai -- taaki HAR
    stock ka 2D/3D/4D/7D grouping isi ek common calendar se anchor ho,
    TradingView jaisa, na ki jis stock ka jab data start hota hai wahan se."""
    if "dates" in _MASTER_CALENDAR_CACHE:
        return _MASTER_CALENDAR_CACHE["dates"]

    dates = pd.DatetimeIndex([])
    try:
        idx_df = yf.download(
            "^NSEI",
            period="max",
            interval="1d",
            progress=False,
            auto_adjust=False,
            actions=False,
            threads=False,
        )
        idx_df = _flatten(idx_df).dropna(subset=["Close"])
        if not idx_df.empty:
            dates = pd.DatetimeIndex(idx_df.index).normalize().sort_values().unique()
    except Exception as e:
        print(f"Master calendar fetch failed (falling back to per-symbol anchor): {e}")

    _MASTER_CALENDAR_CACHE["dates"] = dates
    return dates


def _trading_day_group_size(rule: str) -> Optional[int]:
    r = str(rule).strip().upper()
    # Sirf "nD" trading-din ke group hain. "6MO"/"12MO" mahine hain (calendar
    # wale group, _calendar_groups) -- pehle "6MO" ko 6 trading din samjha
    # jaata tha.
    if r.endswith("D"):
        suffix_len = 1
    else:
        return None
    try:
        count = int(r[:-suffix_len])
    except ValueError:
        return None
    return count if count > 1 else None


def _calendar_groups(index: pd.Index, rule: str):
    idx = pd.DatetimeIndex(index)
    naive = idx.tz_localize(None) if idx.tz is not None else idx
    day = naive.normalize()
    if rule in ("2W-MON", "3W-MON", "4W-MON"):
        n = int(rule[0])
        anchor = pd.Timestamp("1970-01-05")
        monday = day - pd.to_timedelta(day.dayofweek, unit="D")
        k = ((monday - anchor).days // (7 * n)).to_numpy()
        starts = anchor + pd.to_timedelta(k * 7 * n, unit="D")
        return k, pd.Series(starts, index=index)
    if rule in ("6MO", "12MO"):
        half = (day.month.to_numpy() - 1) // 6
        if rule == "6MO":
            k = day.year.to_numpy() * 2 + half
            starts = pd.to_datetime({"year": day.year, "month": half * 6 + 1, "day": 1})
        else:
            k = day.year.to_numpy()
            starts = pd.to_datetime({"year": day.year, "month": 1, "day": 1})
        return k, pd.Series(pd.DatetimeIndex(starts), index=index)
    return None


def _resample_ohlcv(df: pd.DataFrame, rule: Optional[str]) -> pd.DataFrame:
    if not rule:
        return df.copy()

    work = df.copy()
    if not isinstance(work.index, pd.DatetimeIndex):
        work.index = pd.to_datetime(work.index)

    agg = {
        "Open": "first",
        "High": "max",
        "Low": "min",
        "Close": "last",
        "Volume": "sum",
    }

    cal = _calendar_groups(work.index, rule)
    if cal is not None:
        # 2W/3W: Monday se n hafte (anchor 5 Jan 1970); 6M: Jan-Jun / Jul-Dec;
        # 12M: Jan-Dec. Label = period ka pehla din, jaise TradingView/1M.
        keys, starts = cal
        resampled = work.groupby(keys).agg(agg)
        resampled.index = pd.DatetimeIndex(starts.groupby(keys).first().to_numpy())
        resampled["_group_size"] = work.groupby(keys).size().to_numpy()
        return resampled.dropna(subset=["Close"])

    trading_days = _trading_day_group_size(rule)
    if trading_days:
        # Shared master calendar (NIFTY 50 se) use karke har date ka
        # "trading session number" nikalo -- taaki grouping hamesha ek
        # common, TradingView-jaisi anchor se ho, is stock ke apne data
        # ki starting row se nahi.
        calendar = get_master_trading_calendar()
        work_dates = pd.DatetimeIndex(work.index).normalize()

        session_numbers: Optional[np.ndarray] = None
        if len(calendar) > 0:
            positions = calendar.searchsorted(work_dates)
            valid = (positions < len(calendar)) & (calendar[np.clip(positions, 0, len(calendar) - 1)] == work_dates)
            if valid.all():
                session_numbers = positions

        if session_numbers is not None:
            groups = session_numbers // trading_days
        else:
            # Fallback (calendar fetch fail hua ya kuch dates match nahi
            # hui) -- purana row-position wala tarika, kam se kam stable
            # to rahega is stock ke liye.
            groups = np.arange(len(work)) // trading_days

        resampled = work.groupby(groups).agg(agg)
        last_index = work.index.to_series().groupby(groups).last()
        resampled.index = pd.DatetimeIndex(last_index.to_numpy())

        # Har group ka size track karo -- taaki aage pata chal sake yeh
        # candle poori (closed) hai ya abhi ban hi rahi hai (live).
        group_sizes = pd.Series(groups).value_counts()
        resampled["_group_size"] = [group_sizes.get(g, 0) for g in sorted(set(groups))]

        return resampled.dropna(subset=["Close"])

    offset = _intraday_offset(rule)
    tf_min = _rule_minutes(rule)
    if offset and tf_min:
        # Har din ki candle usi din ke 9:15 se ginte hain. Pehle pandas ka
        # origin="start_day" tha, jo data ke PEHLE din ki aadhi raat se
        # ginta hai -- 75m aur 150m din (1440 min) mein poore nahi baithte,
        # to unki candle har din 15/90 minute khisak jaati thi (75m kabhi
        # 9:00-10:15, kabhi 9:30-10:45) aur TradingView se milti hi nahi thi.
        # Label = candle ka khatam hone ka waqt, pehle jaisa.
        day0 = work.index.normalize()
        mins = ((work.index - day0) / pd.Timedelta(minutes=1)).to_numpy() - MARKET_OPEN_OFFSET_MINUTES
        bucket = np.floor(mins / tf_min).astype(int)
        ends = day0 + pd.to_timedelta(MARKET_OPEN_OFFSET_MINUTES + (bucket + 1) * tf_min, unit="min")
        grouped = work.groupby(ends)
        resampled = grouped.agg(agg)
        counts = grouped.size()
    else:
        sampler = work.resample(rule)
        resampled = sampler.agg(agg)
        counts = sampler.size()

    resampled = resampled.dropna(subset=["Close"])
    counts = counts.reindex(resampled.index).fillna(0)

    # Poori candle mein kitne base bars hone chahiye -- sabse aam count hi
    # "poora" maana jayega (beech ke saare din poore hote hain).
    non_empty = counts[counts > 0]
    if len(non_empty):
        # 95th percentile, mode nahi. 4H par har din do bucket bante hain
        # (9:15-13:15 = 16 base bars, 13:15-17:15 = 9), to mode tie ho jaata
        # hai aur chhota wala chun liya jaata tha -- usse threshold aadha ho
        # jaata aur abhi ban rahi candle bhi pass kar jaati. Percentile
        # poori candle ka size pakadta hai aur kisi ajeeb din se bhi nahi bigadta.
        full = float(non_empty.quantile(0.95))
        if full > 0:
            resampled = resampled[counts >= full * MIN_BAR_FILL]

    return resampled


SESSION_CLOSE_MINUTES = 15 * 60 + 30  # 3:30 PM -- bazaar band


def split_running_intraday(
    df: pd.DataFrame, tf: str, now: Optional[pd.Timestamp] = None
) -> Tuple[pd.DataFrame, Optional[Dict[str, float]]]:
    """Intraday frame se CHALTI candle alag karo: (band candle, chalti ka haal).

    Scan TF ke boundary par chalta hai (10:15, 10:30...). Us waqt Yahoo naya
    bar de chuka hota hai jo abhi kuch second/minute ka hi hai. 15m par wahi
    "aakhri candle" ban jaata tha, aur 30m par bhi (2 mein se 1 base bar =
    MIN_BAR_FILL ke barabar, to hatta nahi tha). Nateeja: HA close "band ke
    bahar" us candle par gina jaata tha jo abhi bani hi nahi -- TECHM 21 Dec
    3:15 PM: scan ke waqt 947 (band ke neeche), candle 949 par band hui,
    band ke andar. Signal jhootha tha.

    Niyam "closing" ka hai, to signal sirf BAND candle se. Chalti candle ka
    high/low/close alag lautta hai -- sirf ACTIVE (level toota ya nahi) aur
    "abhi ka bhaav" ke liye; koi signal usse nahi banta.

    Candle ka khatam hone ka waqt: 15m (resample nahi) par index = shuru ka
    waqt, baaki par index = khatam ka waqt. Dono 3:30 PM par kaat diye jaate
    hain -- 4H ka aakhri bucket 17:15 likha hota hai par 3:30 par band hai."""
    if tf not in TIMEFRAMES or TIMEFRAMES[tf]["tf_days"] >= 1 or df is None or len(df) < 2:
        return df, None
    if not isinstance(df.index, pd.DatetimeIndex):
        return df, None
    now = _local_now_naive() if now is None else now
    ts = _to_local_naive(df.index[-1])
    if TIMEFRAMES[tf].get("resample"):
        end = ts
    else:
        end = ts + pd.Timedelta(minutes=round(TIMEFRAMES[tf]["tf_days"] * 1440))
    close_dt = ts.normalize() + pd.Timedelta(minutes=SESSION_CLOSE_MINUTES)
    end = min(end, close_dt)
    if now >= end:
        return df, None
    last = df.iloc[-1]
    # dt/t = chalti candle ka feed wala label (baaki candles jaisa), taaki app
    # ACTIVE ka waqt bhi usi niyam se dikhaye; ghadi ka waqt nahi.
    live = {"high": float(last["High"]), "low": float(last["Low"]), "close": float(last["Close"]),
            "dt": int(ts.strftime("%Y%m%d")), "t": ts.hour * 100 + ts.minute}
    return df.iloc[:-1], live


def apply_live_bar(row: Dict[str, Any], live: Optional[Dict[str, float]]) -> Dict[str, Any]:
    """Chalti candle se feed row mein sirf do cheez: abhi ka bhaav, aur
    squeeze-break ka level toota ya nahi (ACTIVE). Signal nahi chhuta."""
    if not live:
        return row
    if np.isfinite(live["close"]):
        row["close"] = round(live["close"], 2)
    for key in ("sb", "gm"):   # dono ka shuru wala hissa ek jaisa hai
        sb = row.get(key)
        if isinstance(sb, list) and len(sb) >= 8 and sb[7] == -1:
            lvl, side = sb[4], sb[3]
            hit = (side == 1 and live["high"] >= lvl) or (side == 2 and live["low"] <= lvl)
            if hit:
                sb = list(sb)
                sb[5], sb[6], sb[7] = live["dt"], live["t"], 0
                row[key] = sb
    return row


def timeframe_groups(timeframes: Iterable[str]) -> Dict[Tuple[str, str], List[str]]:
    groups: Dict[Tuple[str, str], List[str]] = {}
    for tf in timeframes:
        cfg = TIMEFRAMES[tf]
        key = (cfg["interval"], cfg["scan_period"])
        groups.setdefault(key, []).append(tf)
    return groups


def _local_now_naive() -> pd.Timestamp:
    try:
        return pd.Timestamp.now(tz=LOCAL_TIMEZONE).tz_localize(None)
    except Exception:
        return pd.Timestamp.now()


def _to_local_naive(ts: Any) -> pd.Timestamp:
    out = pd.Timestamp(ts)
    if out.tzinfo is not None:
        try:
            out = out.tz_convert(LOCAL_TIMEZONE)
        except Exception:
            pass
        out = out.tz_localize(None)
    return out


def data_hours_old(df: pd.DataFrame) -> Optional[float]:
    if df.empty or not isinstance(df.index, pd.DatetimeIndex):
        return None
    last_ts = _to_local_naive(df.index[-1])
    return (_local_now_naive() - last_ts).total_seconds() / 3600


def passes_freshness(df: pd.DataFrame, tf: str) -> Tuple[bool, bool]:
    if not CHECK_DATA_FRESHNESS:
        return True, False
    h_old = data_hours_old(df)
    if h_old is None:
        return False, False
    warn_h, reject_h = FRESHNESS_THRESHOLDS.get(tf, (48, 240))
    stale_warn = h_old > warn_h
    if REJECT_STALE_DATA and h_old > reject_h:
        return False, stale_warn
    return True, stale_warn


def compute_scan_frame(df: pd.DataFrame, tf: Optional[str] = None) -> pd.DataFrame:
    df = _flatten(df).copy()
    required = ["Open", "High", "Low", "Close"]
    missing = [c for c in required if c not in df.columns]
    if missing:
        raise ValueError(f"Missing columns: {missing}")

    df = df.dropna(subset=required)
    min_bars = max(
        RSI_LENGTH,
        RSI_BB_LENGTH,
        PRICE_BB_LOOKBACK,
        PRICE_BB_LENGTH,
        HA_BB_LENGTH,
        VOL_BB_LENGTH,
        VOL_KC_LENGTH,
        MOM_BB_LENGTH,
        MOM_KC_LENGTH,
        MACD_SLOW + MACD_SIGNAL,
        VORTEX_LENGTH,
    ) + 5
    if tf in LONG_TFS:
        min_bars = LONG_TF_MIN_BARS
    if len(df) < min_bars:
        return pd.DataFrame(index=df.index)
    pctl_minp = 20 if tf in LONG_TFS else 60

    open_ = df["Open"].astype(float)
    high = df["High"].astype(float)
    low = df["Low"].astype(float)
    close = df["Close"].astype(float)
    volume = (
        df["Volume"].astype(float)
        if "Volume" in df.columns
        else pd.Series(0.0, index=df.index)
    )
    # Asli bhav: dikhane, entry level paar hone (ACTIVE) aur moves ke liye.
    real_open, real_high, real_low, real_close = open_, high, low, close
    ha = calc_heikin_ashi(df)
    if INDICATOR_SOURCE_HA:
        open_ = ha["HA_Open"].astype(float)
        high = ha["HA_High"].astype(float)
        low = ha["HA_Low"].astype(float)
        close = ha["HA_Close"].astype(float)
    ind = pd.DataFrame({"Open": open_, "High": high, "Low": low, "Close": close}, index=df.index)

    price_basis, price_upper, price_lower = calc_bb(close, PRICE_BB_LENGTH, PRICE_BB_MULT)
    price_width_pct = ((price_upper - price_lower) / price_basis.replace(0, np.nan)) * 100
    # Price BB ke liye wahi funnel paimana jo RSI ke liye neeche banta hai:
    # width apne pichhle 20 candles ke low se kitne guna.
    price_width_localmin = price_width_pct.rolling(
        RSI_CROSS_SQUEEZE_LOCALMIN_BARS, min_periods=10
    ).min()
    price_width_ratio = price_width_pct / price_width_localmin.replace(0, np.nan)
    price_width_ratio_prev = price_width_pct / (
        price_width_pct.shift(1).rolling(RSI_CROSS_SQUEEZE_LOCALMIN_BARS, min_periods=10)
        .min().replace(0, np.nan)
    )
    price_width_pctl = (
        price_width_pct.rolling(WIDTH_PCTL_BARS, min_periods=pctl_minp).rank(pct=True) * 100
    )
    # Is stock ki apni sabse patli band pichhle 100 candle mein -- "abhi 7.99%,
    # par yeh 4.53% tak jaa chuki hai" wala sandarbh, warna 7.99% apne aap
    # mein tight lagta hai jabki hai nahi.
    price_width_low = price_width_pct.rolling(WIDTH_PCTL_BARS, min_periods=pctl_minp).min()
    # Price band ka apna "kitni candle pehle squeeze tha" -- RSI wale se alag,
    # warna app ke Price BB tab par RSI ka number dikhta hai.
    price_squeeze_base = price_width_ratio.le(RSI_CROSS_SQUEEZE_LOCALMIN_TOL).fillna(False)
    price_squeeze_bars_ago = _bars_since_true(price_squeeze_base)
    tr = calc_true_range(ind)
    kc_basis = calc_ema(close, PRICE_BB_LENGTH)
    kc_atr = tr.rolling(PRICE_BB_LENGTH, min_periods=PRICE_BB_LENGTH).mean()
    squeeze_15 = price_lower.gt(kc_basis - 1.5 * kc_atr) & price_upper.lt(kc_basis + 1.5 * kc_atr)
    squeeze_20 = price_lower.gt(kc_basis - 2.0 * kc_atr) & price_upper.lt(kc_basis + 2.0 * kc_atr)
    price_squeeze_now = (squeeze_15 | squeeze_20).fillna(False)

    width_high = price_width_pct.rolling(PRICE_BB_LOOKBACK, min_periods=5).max()
    price_contraction = _clip_0_100(
        ((width_high - price_width_pct) / width_high.replace(0, np.nan)) * 100
    ).fillna(0.0)
    price_score_ready = price_contraction.ge(PRICE_CONTRACTION).fillna(False)
    price_squeeze_ready = _recent_true(
        price_squeeze_now | price_score_ready,
        max(0, PRICE_SQUEEZE_MEMORY - 1),
    )

    # Bade TF: Keltner wala squeeze hata kar chaudai wala (BIG_SQZ_CAP).
    big_tf = tf in BIG_SQZ_CAP
    if big_tf:
        price_squeeze_now = big_tf_squeeze(price_width_pct, tf)
        price_squeeze_ready = _recent_true(price_squeeze_now, max(0, PRICE_SQUEEZE_MEMORY - 1))
        price_squeeze_bars_ago = _bars_since_true(price_squeeze_now)

    sq_count = _consecutive_true_count(price_squeeze_now)
    price_squeeze_fire = (price_squeeze_now.shift(1).fillna(False) & ~price_squeeze_now).fillna(False)
    price_recent_fire = _recent_true(price_squeeze_fire, 2)
    last_contraction = _last_when_true(price_contraction, price_squeeze_now).fillna(price_contraction)
    last_count = _last_when_true(sq_count.astype(float), price_squeeze_now).fillna(0).astype(int)
    display_contraction = pd.Series(
        np.where(price_recent_fire, last_contraction, price_contraction),
        index=df.index,
        dtype="float64",
    ).fillna(0.0)
    display_sq_count = pd.Series(
        np.where(price_recent_fire, last_count, sq_count),
        index=df.index,
        dtype="int64",
    )

    bb_width_expanding = (
        price_width_pct.gt(price_width_pct.shift(3))
        & price_width_pct.shift(1).gt(price_width_pct.shift(2))
    ).fillna(False)
    bb_low_30 = price_width_pct.rolling(30, min_periods=5).min()
    bb_at_minimum = price_width_pct.le(bb_low_30 * 1.05).fillna(False)

    not_yet_fired = ~(price_squeeze_fire | price_recent_fire)
    is_priming = (
        price_contraction.ge(PRIMING_THRESHOLD)
        & price_squeeze_now
        & not_yet_fired
    ).fillna(False)
    priming_intensity = (
        ((price_contraction - PRIMING_THRESHOLD) / (100 - PRIMING_THRESHOLD) * 50)
        .clip(lower=0)
        .fillna(0)
    )
    priming_intensity = pd.Series(
        np.where(is_priming, priming_intensity + np.where(bb_width_expanding, 20.0, 0.0), 0.0),
        index=df.index,
    ).clip(upper=100)
    super_priming = price_contraction.ge(90.0) & price_squeeze_now & not_yet_fired
    priming_intensity = pd.Series(
        np.where(super_priming, np.maximum(priming_intensity, 80.0), priming_intensity),
        index=df.index,
    )

    rsi = calc_rsi(close, RSI_LENGTH)
    rsi_basis, rsi_upper, rsi_lower = calc_bb(rsi, RSI_BB_LENGTH, RSI_BB_MULT)
    rsi_width = rsi_upper - rsi_lower
    # App ke squeeze funnel ke liye: RSI band ki width apne pichhle
    # RSI_CROSS_SQUEEZE_LOCALMIN_BARS candles ke sabse chhote se kitne guna
    # hai. 1.00 = band apne local low par, yaani sabse tight. Yahi wahi
    # paimana hai jispar RSI_CROSS_SQUEEZE_LOCALMIN_TOL kaam karta hai, to
    # app ka slider aur scanner ka filter ek hi number hilate hain.
    rsi_width_localmin = rsi_width.rolling(
        RSI_CROSS_SQUEEZE_LOCALMIN_BARS, min_periods=10
    ).min()
    rsi_width_ratio = rsi_width / rsi_width_localmin.replace(0, np.nan)
    # Sirf dikhane ke liye: min mein aaj ka candle nahi, isliye naya low banane
    # par ratio 1.00 se neeche jaata hai aur app ka slider 1 stock tak pahunch
    # sakta hai. Upar wala rsi_width_ratio gate ke liye waisa hi rehta hai.
    rsi_width_ratio_prev = rsi_width / (
        rsi_width.shift(1).rolling(RSI_CROSS_SQUEEZE_LOCALMIN_BARS, min_periods=10)
        .min().replace(0, np.nan)
    )
    rsi_width_pctl = rsi_width.rolling(WIDTH_PCTL_BARS, min_periods=pctl_minp).rank(pct=True) * 100
    rsi_width_low = rsi_width.rolling(WIDTH_PCTL_BARS, min_periods=pctl_minp).min()
    rsi_change = rsi.diff().abs()
    rsi_atr = rsi_change.rolling(RSI_BB_LENGTH, min_periods=RSI_BB_LENGTH).mean() * 1.5
    rsi_kc_upper = rsi_basis + rsi_atr
    rsi_kc_lower = rsi_basis - rsi_atr
    rsi_squeeze_now = (rsi_lower.gt(rsi_kc_lower) & rsi_upper.lt(rsi_kc_upper)).fillna(False)

    # App ko dikhane wali asli squeeze. Upar wali 1.5 wali shart RSI par
    # kabhi lagti hi nahi (dekho RSI_KC_MULT ka note), isliye alag se
    # calibrated multiplier par nikalte hain. Ise jaan-boojh kar kisi alert
    # ki shart mein nahi joda -- warna Gem setups apne aap dhile pad jaate
    # hain aur aapke tuned thresholds ka matlab badal jaata hai.
    rsi_kc_wide = rsi_change.rolling(RSI_BB_LENGTH, min_periods=RSI_BB_LENGTH).mean() * RSI_KC_MULT
    rsi_kc_squeeze = (
        rsi_lower.gt(rsi_basis - rsi_kc_wide) & rsi_upper.lt(rsi_basis + rsi_kc_wide)
    ).fillna(False)
    rsi_squeeze_fire = (rsi_squeeze_now.shift(1).fillna(False) & ~rsi_squeeze_now).fillna(False)
    rsi_recent_fire = _recent_true(rsi_squeeze_fire, 2)
    rsi_width_high = rsi_width.rolling(30, min_periods=5).max()
    rsi_contraction = _clip_0_100(
        ((rsi_width_high - rsi_width) / rsi_width_high.replace(0, np.nan)) * 100
    ).fillna(0.0)
    rsi_tight = rsi_contraction.ge(RSI_MIN_CONTRACTION).fillna(False)
    rsi_squeeze_ready = _recent_true(rsi_squeeze_now | rsi_tight, RSI_BB_PERSIST_BARS)
    rsi_cross_upper = _cross_over(rsi, rsi_upper)
    rsi_cross_lower = _cross_under(rsi, rsi_lower)

    # Cross kis line ka -- chart wali ma_rsi, ya raw rsi.
    # Bands dono soorat mein raw rsi par hi bani rehti hain (Pine: src = rsi).
    rsi_ma = rsi.rolling(RSI_MA_LENGTH).mean()
    cross_line = rsi_ma if RSI_CROSS_LINE == "ma_rsi" else rsi
    rsi_prev_inside_bb = (
        cross_line.shift(1).le(rsi_upper.shift(1))
        & cross_line.shift(1).ge(rsi_lower.shift(1))
    ).fillna(False)
    # BREAK_CLEAR_BARS: candle ne pichhli candles ka high/low saaf kiya ya nahi.
    clear_up = high.ge(high.shift(1).rolling(BREAK_CLEAR_BARS, min_periods=1).max()).fillna(False)
    clear_dn = low.le(low.shift(1).rolling(BREAK_CLEAR_BARS, min_periods=1).min()).fillna(False)
    rsi_bb_cross_buy = (cross_line.gt(rsi_upper) & rsi_prev_inside_bb & clear_up).fillna(False)
    rsi_bb_cross_sell = (cross_line.lt(rsi_lower) & rsi_prev_inside_bb & clear_dn).fillna(False)

    # Squeeze window: is candle par squeeze chal raha ho, ya pichhli
    # RSI_CROSS_SQUEEZE_MAX_BARS candles mein kabhi chala ho.
    if RSI_CROSS_SQUEEZE_MODE == "localmin":
        local_low = rsi_width.rolling(
            RSI_CROSS_SQUEEZE_LOCALMIN_BARS, min_periods=10
        ).min()
        rsi_squeeze_base = rsi_width.le(local_low * RSI_CROSS_SQUEEZE_LOCALMIN_TOL)
    elif RSI_CROSS_SQUEEZE_MODE == "percentile":
        # rolling quantile -- vectorised, .apply() se bahut tez
        pct_level = rsi_width.rolling(
            RSI_CROSS_SQUEEZE_PCT_LOOKBACK, min_periods=30
        ).quantile(RSI_CROSS_SQUEEZE_PCT / 100.0)
        rsi_squeeze_base = rsi_width.le(pct_level)
    elif RSI_CROSS_SQUEEZE_MODE == "width":
        rsi_squeeze_base = rsi_width.le(rsi_cross_max_width(tf))
    elif RSI_CROSS_SQUEEZE_MODE == "strict":
        rsi_squeeze_base = rsi_squeeze_now
    else:
        rsi_squeeze_base = rsi_squeeze_now | rsi_tight
    rsi_squeeze_base = rsi_squeeze_base.fillna(False)
    rsi_squeeze_bars_ago = _bars_since_true(rsi_squeeze_base)
    rsi_cross_squeeze_ok = _recent_true(rsi_squeeze_base, RSI_CROSS_SQUEEZE_MAX_BARS)
    rsi_bb_cross_buy_sqz = (rsi_bb_cross_buy & rsi_cross_squeeze_ok).fillna(False)
    rsi_bb_cross_sell_sqz = (rsi_bb_cross_sell & rsi_cross_squeeze_ok).fillna(False)
    recent_cross_upper = _bars_since_true(rsi_cross_upper).le(RSI_BB_PERSIST_BARS)
    recent_cross_lower = _bars_since_true(rsi_cross_lower).le(RSI_BB_PERSIST_BARS)
    rsi_above_upper = rsi.gt(rsi_upper).fillna(False)
    rsi_below_lower = rsi.lt(rsi_lower).fillna(False)

    rsi_explosive = pd.Series(0, index=df.index, dtype="int64")
    rsi_explosive.loc[recent_cross_upper & rsi_recent_fire] = 5
    rsi_explosive.loc[recent_cross_lower & rsi_recent_fire] = 6
    rsi_explosive.loc[rsi_explosive.eq(0) & recent_cross_upper] = 3
    rsi_explosive.loc[rsi_explosive.eq(0) & recent_cross_lower] = 4
    rsi_explosive.loc[rsi_explosive.eq(0) & rsi_above_upper] = 1
    rsi_explosive.loc[rsi_explosive.eq(0) & rsi_below_lower] = 2

    both_squeeze_ready = rsi_squeeze_ready & price_squeeze_ready
    either_squeeze_ready = rsi_squeeze_ready | price_squeeze_ready
    if big_tf:
        # Bade TF par sirf price band ka asli squeeze gina jaata hai -- RSI
        # ka squeeze akele band ko "squeeze" nahi banata.
        both_squeeze_ready = price_squeeze_ready & rsi_squeeze_ready
        either_squeeze_ready = price_squeeze_ready

    mom_val = close - close.shift(10)
    mom_bb_basis = mom_val.rolling(MOM_BB_LENGTH, min_periods=MOM_BB_LENGTH).mean()
    mom_bb_dev = mom_val.rolling(MOM_BB_LENGTH, min_periods=MOM_BB_LENGTH).std(ddof=0)
    mom_bb_upper = mom_bb_basis + mom_bb_dev * MOM_BB_MULT
    mom_bb_lower = mom_bb_basis - mom_bb_dev * MOM_BB_MULT
    mom_kc_basis = calc_ema(mom_val, MOM_KC_LENGTH)
    mom_range = (mom_val - mom_val.shift(1)).abs()
    mom_kc_atr = mom_range.rolling(MOM_KC_LENGTH, min_periods=MOM_KC_LENGTH).mean()
    mom_kc_upper = mom_kc_basis + mom_kc_atr * MOM_KC_MULT
    mom_kc_lower = mom_kc_basis - mom_kc_atr * MOM_KC_MULT
    mom_squeeze = (mom_bb_lower.gt(mom_kc_lower) & mom_bb_upper.lt(mom_kc_upper)).fillna(False)
    mom_squeeze_fire = (mom_squeeze.shift(1).fillna(False) & ~mom_squeeze).fillna(False)

    mom_pos = pd.Series(3, index=df.index, dtype="int64")
    mom_pos.loc[mom_val.gt(mom_bb_upper) & mom_val.gt(mom_kc_upper)] = 5
    mom_pos.loc[mom_pos.eq(3) & mom_val.gt(mom_bb_basis)] = 4
    mom_pos.loc[mom_val.lt(mom_bb_lower) & mom_val.lt(mom_kc_lower)] = 1
    mom_pos.loc[mom_pos.eq(3) & mom_val.lt(mom_bb_basis)] = 2

    vol_sma = volume.rolling(20, min_periods=5).mean()
    rel_vol = (volume / vol_sma.replace(0, np.nan)).replace([np.inf, -np.inf], np.nan).fillna(0.0)
    vol_spike = rel_vol.ge(VOL_SPIKE_THRESHOLD)
    buying_pressure = ((close - low) / (high - low).replace(0, np.nan)).fillna(0.5).clip(0, 1)
    buy_vol_ma = (volume * buying_pressure).rolling(20, min_periods=5).mean()
    sell_vol_ma = (volume * (1 - buying_pressure)).rolling(20, min_periods=5).mean()
    vol_bias = (
        (buy_vol_ma - sell_vol_ma)
        / (buy_vol_ma + sell_vol_ma).replace(0, np.nan)
        * 100
    ).replace([np.inf, -np.inf], np.nan).fillna(0.0)
    vol_building = volume.rolling(5, min_periods=5).mean().gt(volume.rolling(15, min_periods=5).mean())

    vbb_basis = volume.rolling(VOL_BB_LENGTH, min_periods=VOL_BB_LENGTH).mean()
    vbb_dev = volume.rolling(VOL_BB_LENGTH, min_periods=VOL_BB_LENGTH).std(ddof=0)
    vbb_upper = vbb_basis + vbb_dev * VOL_BB_MULT
    vbb_lower = vbb_basis - vbb_dev * VOL_BB_MULT
    vbb_zscore = ((volume - vbb_basis) / vbb_dev.replace(0, np.nan)).replace([np.inf, -np.inf], np.nan).fillna(0.0)
    vbb_pos = pd.Series(3, index=df.index, dtype="int64")
    vbb_pos.loc[vbb_zscore.ge(2.0)] = 5
    vbb_pos.loc[vbb_pos.eq(3) & vbb_zscore.ge(1.0)] = 4
    vbb_pos.loc[vbb_zscore.le(-2.0)] = 1
    vbb_pos.loc[vbb_pos.eq(3) & vbb_zscore.le(-1.0)] = 2

    vkc_basis = calc_ema(volume, VOL_KC_LENGTH)
    vol_change = volume.diff().abs()
    vkc_atr = vol_change.rolling(VOL_KC_LENGTH, min_periods=VOL_KC_LENGTH).mean()
    vkc_upper = vkc_basis + vkc_atr * VOL_KC_MULT
    vkc_lower = vkc_basis - vkc_atr * VOL_KC_MULT
    vkc_pos = pd.Series(3, index=df.index, dtype="int64")
    vkc_pos.loc[volume.gt(vkc_upper)] = 5
    vkc_pos.loc[vkc_pos.eq(3) & volume.gt(vkc_basis)] = 4
    vkc_pos.loc[volume.lt(vkc_lower)] = 1
    vkc_pos.loc[vkc_pos.eq(3) & volume.lt(vkc_basis)] = 2
    vol_squeeze = (vbb_lower.gt(vkc_lower) & vbb_upper.lt(vkc_upper)).fillna(False)
    vol_squeeze_fire = (vol_squeeze.shift(1).fillna(False) & ~vol_squeeze).fillna(False)

    volume_z = vbb_zscore

    ha_bb_basis, ha_bb_upper, ha_bb_lower = calc_bb(ha["HA_Close"], HA_BB_LENGTH, HA_BB_MULT)
    ha_above_bb = (ha["HA_Close"].gt(price_upper) & clear_up).fillna(False)
    ha_below_bb = (ha["HA_Close"].lt(price_lower) & clear_dn).fillna(False)

    body = (ha["HA_Close"] - ha["HA_Open"]).abs()
    candle_range = (ha["HA_High"] - ha["HA_Low"]).replace(0, np.nan)
    ha_body_ratio = body / candle_range
    ha_min_body = pd.concat([ha["HA_Open"], ha["HA_Close"]], axis=1).min(axis=1)
    ha_max_body = pd.concat([ha["HA_Open"], ha["HA_Close"]], axis=1).max(axis=1)
    lower_wick = ha_min_body - ha["HA_Low"]
    upper_wick = ha["HA_High"] - ha_max_body
    tolerance = pd.Series(0.0, index=df.index)  # bilkul zero-wick, koi tolerance nahi

    strong_bull = (
        ha["HA_Close"].gt(ha["HA_Open"])
        & body.gt(0)
        & lower_wick.abs().le(tolerance)
    )
    strong_bear = (
        ha["HA_Close"].lt(ha["HA_Open"])
        & body.gt(0)
        & upper_wick.abs().le(tolerance)
    )
    prev_ha_strong = (strong_bull | strong_bear).shift(1).fillna(False)
    prev_ha_close_inside_bb = (
        ha["HA_Close"].shift(1).le(ha_bb_upper.shift(1))
        & ha["HA_Close"].shift(1).ge(ha_bb_lower.shift(1))
        & ha_bb_upper.shift(1).notna()
        & ha_bb_lower.shift(1).notna()
    ).fillna(False)

    prev2_high_max = high.shift(1).rolling(2, min_periods=2).max()
    prev2_low_min = low.shift(1).rolling(2, min_periods=2).min()
    mid_bb_buy_setup = (
        strong_bull
        & ha["HA_Close"].gt(price_basis)
        & ha["HA_Close"].shift(1).lt(price_basis.shift(1))
        & ha["HA_Close"].shift(2).lt(price_basis.shift(2))
        & prev2_high_max.lt(high)
    ).fillna(False)
    mid_bb_sell_setup = (
        strong_bear
        & ha["HA_Close"].lt(price_basis)
        & ha["HA_Close"].shift(1).gt(price_basis.shift(1))
        & ha["HA_Close"].shift(2).gt(price_basis.shift(2))
        & prev2_low_min.gt(low)
    ).fillna(False)

    buy_breakout = ha_above_bb
    sell_breakout = ha_below_bb

    squeeze_recent_3 = _recent_true(either_squeeze_ready, 2)
    new_buy_setup = (ha_above_bb & squeeze_recent_3).fillna(False)
    new_sell_setup = (ha_below_bb & squeeze_recent_3).fillna(False)

    # Gem_Setup_Intraday ka naya visibility filter -- 4 conditions,
    # koi bhi ek match ho to visible:
    #  1) SQ% >= 90
    #  2) RSI-BB width (upper-lower gap) < 18 points
    #  3) New_HA_Squeeze_Setup wala trigger (HA band ke bahar + recent squeeze)
    #  4) Price aur RSI dono simultaneously squeeze (Both Squeeze)
    gem_intraday_composite = (
        display_contraction.ge(90)
        | rsi_width.lt(18)
        | (new_buy_setup | new_sell_setup)
        | both_squeeze_ready
    ).fillna(False)

    buy_entry_seed = ha_above_bb & strong_bull & rsi_cross_upper
    sell_entry_seed = ha_below_bb & strong_bear & rsi_cross_lower
    entry_signal, entry_price, bars_since_entry = _entry_state(
        buy_entry_seed,
        sell_entry_seed,
        high,
        low,
        ha["HA_High"],
        ha["HA_Low"],
    )

    accepted_squeeze = pd.Series(False, index=df.index)
    if HA_SETUP_ACCEPTS_PRICE_ONLY:
        accepted_squeeze = accepted_squeeze | (price_squeeze_ready & ~rsi_squeeze_ready)
    if HA_SETUP_ACCEPTS_RSI_ONLY:
        accepted_squeeze = accepted_squeeze | (rsi_squeeze_ready & ~price_squeeze_ready)
    if HA_SETUP_ACCEPTS_BOTH:
        accepted_squeeze = accepted_squeeze | both_squeeze_ready
    if not HA_SETUP_REQUIRES_SQUEEZE:
        accepted_squeeze = pd.Series(True, index=df.index)

    # Sirf uss exact bar pe flag hota hai jismein candle khud strong ho --
    # entry_signal ka multi-bar "still valid" window yahan intentionally
    # nahi use kiya, taaki koi purani strong candle ka carryover na dikhe.
    ha_buy_setup = (strong_bull & accepted_squeeze) | buy_entry_seed
    ha_sell_setup = (strong_bear & accepted_squeeze) | sell_entry_seed

    if HA_SETUP_REQUIRES_BB_BREAKOUT:
        ha_buy_setup = ha_buy_setup & buy_breakout
        ha_sell_setup = ha_sell_setup & sell_breakout
    if PREV_HA_NOT_STRONG_FILTER:
        ha_buy_setup = ha_buy_setup & ~prev_ha_strong
        ha_sell_setup = ha_sell_setup & ~prev_ha_strong
    if PREV_HA_CLOSE_INSIDE_BB_FILTER:
        ha_buy_setup = ha_buy_setup & prev_ha_close_inside_bb
        ha_sell_setup = ha_sell_setup & prev_ha_close_inside_bb

    macd_line = calc_ema(close, MACD_FAST) - calc_ema(close, MACD_SLOW)
    signal_line = calc_ema(macd_line, MACD_SIGNAL)
    macd_bullish = macd_line.gt(signal_line)
    macd_bearish = macd_line.lt(signal_line)
    macd_cross_up = _cross_over(macd_line, signal_line)
    macd_cross_down = _cross_under(macd_line, signal_line)

    vm_plus = (high - low.shift(1)).abs()
    vm_minus = (low - high.shift(1)).abs()
    tr_sum = tr.rolling(VORTEX_LENGTH, min_periods=VORTEX_LENGTH).sum()
    vi_plus = vm_plus.rolling(VORTEX_LENGTH, min_periods=VORTEX_LENGTH).sum() / tr_sum.replace(0, np.nan)
    vi_minus = vm_minus.rolling(VORTEX_LENGTH, min_periods=VORTEX_LENGTH).sum() / tr_sum.replace(0, np.nan)
    vortex_bullish = vi_plus.gt(vi_minus)
    vortex_bearish = vi_plus.lt(vi_minus)
    vortex_cross_up = _cross_over(vi_plus, vi_minus)
    vortex_cross_down = _cross_under(vi_plus, vi_minus)

    mv_signal = pd.Series(0, index=df.index, dtype="int64")
    mv_signal.loc[macd_cross_up & vortex_cross_up] = 5
    mv_signal.loc[macd_cross_down & vortex_cross_down] = 6
    mv_signal.loc[mv_signal.eq(0) & macd_cross_up & vortex_bullish] = 3
    mv_signal.loc[mv_signal.eq(0) & macd_cross_down & vortex_bearish] = 4
    mv_signal.loc[mv_signal.eq(0) & vortex_cross_up & macd_bullish] = 3
    mv_signal.loc[mv_signal.eq(0) & vortex_cross_down & macd_bearish] = 4
    mv_signal.loc[mv_signal.eq(0) & macd_bullish & vortex_bullish] = 1
    mv_signal.loc[mv_signal.eq(0) & macd_bearish & vortex_bearish] = 2
    mv_signal.loc[
        mv_signal.eq(0)
        & ((macd_bullish & vortex_bearish) | (macd_bearish & vortex_bullish))
    ] = 7

    ha_strong_bull_signal = ha_above_bb & strong_bull
    ha_strong_bear_signal = ha_below_bb & strong_bear
    has_ha_strong = ha_strong_bull_signal | ha_strong_bear_signal
    bullish_killer = ha_strong_bull_signal & rsi_explosive.isin([3, 5])
    bearish_killer = ha_strong_bear_signal & rsi_explosive.isin([4, 6])
    has_killer_combo = bullish_killer | bearish_killer

    ha_pts = pd.Series(np.where(has_ha_strong, 25.0, 0.0), index=df.index)
    rsi_pts = pd.Series(0.0, index=df.index)
    rsi_pts.loc[rsi_explosive.isin([5, 6])] = 25.0
    rsi_pts.loc[rsi_explosive.isin([3, 4])] = 15.0
    rsi_pts.loc[rsi_explosive.isin([1, 2])] = 10.0

    sqz_pts = pd.Series(0.0, index=df.index)
    sqz_pts += np.where(vol_squeeze_fire, 15.0, np.where(vol_squeeze, 5.0, 0.0))
    sqz_pts += np.where(mom_squeeze_fire, 15.0, np.where(mom_squeeze, 5.0, 0.0))

    duration_pts = (display_sq_count.astype(float) * 0.8).clip(upper=8.0)
    contract_pts = pd.Series(0.0, index=df.index)
    contract_pts.loc[display_contraction.ge(90)] = 10.0
    contract_pts.loc[contract_pts.eq(0) & display_contraction.ge(85)] = 8.0
    contract_pts.loc[contract_pts.eq(0) & display_contraction.ge(80)] = 6.0
    contract_pts.loc[contract_pts.eq(0) & display_contraction.ge(70)] = 4.0
    bb_pts = pd.Series(0.0, index=df.index)
    bb_pts.loc[bb_width_expanding] = 6.0
    bb_pts.loc[bb_pts.eq(0) & bb_at_minimum] = 4.0
    vol_pts = pd.Series(np.where(rel_vol.ge(2.0), 5.0, 0.0), index=df.index)
    other_pts = (duration_pts + contract_pts + bb_pts + vol_pts).clip(upper=20.0)

    confidence = (ha_pts + rsi_pts + sqz_pts + other_pts).clip(upper=100.0)
    confidence = confidence.mask(price_squeeze_fire, 100.0)
    confidence = pd.Series(
        np.where(price_recent_fire, np.maximum(confidence, 95.0), confidence),
        index=df.index,
    ).fillna(0.0)

    triple_squeeze = (vol_squeeze & mom_squeeze & rsi_contraction.ge(RSI_MIN_CONTRACTION)).fillna(False)

    prediction = pd.Series(0, index=df.index, dtype="int64")
    prediction.loc[entry_signal.eq(5)] = 3
    prediction.loc[entry_signal.eq(6)] = 4
    prediction.loc[prediction.eq(0) & entry_signal.eq(3)] = 1
    prediction.loc[prediction.eq(0) & entry_signal.eq(4)] = 2
    prediction.loc[prediction.eq(0) & mom_pos.isin([4, 5])] = 1
    prediction.loc[prediction.eq(0) & mom_pos.isin([1, 2])] = 2

    master_score = pd.Series(0.0, index=df.index)
    master_score += np.select(
        [
            display_contraction.ge(90),
            display_contraction.ge(85),
            display_contraction.ge(80),
            display_contraction.ge(70),
            display_contraction.ge(60),
        ],
        [5.0, 4.0, 3.5, 2.5, 2.0],
        default=0.0,
    )
    master_score += np.select(
        [
            display_sq_count.ge(15),
            display_sq_count.ge(10),
            display_sq_count.ge(7),
            display_sq_count.ge(4),
            display_sq_count.ge(2),
        ],
        [3.0, 2.5, 2.0, 1.5, 1.0],
        default=0.5,
    )
    master_score += np.where(vol_spike, 1.5, np.where(rel_vol.ge(1.5), 0.75, 0.0))
    master_score += np.where(price_squeeze_fire, 1.5, np.where(price_recent_fire, 1.0, 0.0))
    master_score += np.where(entry_signal.ge(5), 2.0, np.where(entry_signal.ge(3), 1.5, np.where(entry_signal.ge(1), 0.5, 0.0)))
    master_score += np.where(rsi_contraction.ge(80), 1.0, np.where(rsi_contraction.ge(RSI_MIN_CONTRACTION), 0.5, 0.0))
    master_score += np.where(rsi_explosive.ge(3), 1.5, np.where(rsi_explosive.ge(1), 0.75, 0.0))
    master_score += np.where(vol_squeeze_fire, 2.0, np.where(vol_squeeze, 1.0, 0.0))
    master_score += np.where(mom_squeeze_fire, 2.0, np.where(mom_squeeze, 1.0, 0.0))

    out = pd.DataFrame(index=df.index)
    out["Open"] = real_open
    out["High"] = real_high
    out["Low"] = real_low
    out["Close"] = real_close
    out["Volume"] = volume

    out["rsi"] = rsi
    out["rsi_bb_basis"] = rsi_basis
    out["rsi_bb_upper"] = rsi_upper
    out["rsi_bb_lower"] = rsi_lower
    # Pichhli candle par RSI band ke bahar tha? (1 upar / 2 neeche / 0 andar)
    _rs = pd.Series(np.where(rsi > rsi_upper, 1, np.where(rsi < rsi_lower, 2, 0)), index=df.index)
    out["rsi_band_prev"] = _rs.shift(1).where(rsi_upper.shift(1).notna())
    out["rsi_width"] = rsi_width
    out["rsi_width_localmin"] = rsi_width_localmin
    out["rsi_width_ratio"] = rsi_width_ratio
    out["rsi_width_ratio_prev"] = rsi_width_ratio_prev
    out["rsi_width_pctl"] = rsi_width_pctl
    out["rsi_width_low"] = rsi_width_low
    out["rsi_contraction"] = rsi_contraction
    out["rsi_squeeze_now"] = rsi_squeeze_now.astype(int)
    out["rsi_kc_squeeze"] = rsi_kc_squeeze.astype(int)
    out["rsi_squeeze_fire"] = rsi_squeeze_fire.astype(int)
    out["rsi_recent_fire"] = rsi_recent_fire.astype(int)
    out["rsi_squeeze_ready"] = rsi_squeeze_ready.astype(int)
    out["rsi_tight"] = rsi_tight.astype(int)
    out["rsi_cross_upper"] = rsi_cross_upper.astype(int)
    out["rsi_cross_lower"] = rsi_cross_lower.astype(int)
    out["rsi_ma"] = rsi_ma
    out["rsi_bb_cross_buy"] = rsi_bb_cross_buy.astype(int)
    out["rsi_bb_cross_sell"] = rsi_bb_cross_sell.astype(int)
    out["rsi_squeeze_bars_ago"] = rsi_squeeze_bars_ago
    out["rsi_cross_squeeze_ok"] = rsi_cross_squeeze_ok.astype(int)
    out["rsi_bb_cross_buy_sqz"] = rsi_bb_cross_buy_sqz.astype(int)
    out["rsi_bb_cross_sell_sqz"] = rsi_bb_cross_sell_sqz.astype(int)
    out["rsi_explosive"] = rsi_explosive

    out["price_bb_basis"] = price_basis
    out["price_bb_upper"] = price_upper
    out["price_bb_lower"] = price_lower
    out["price_width_pct"] = price_width_pct
    out["price_width_localmin"] = price_width_localmin
    out["price_width_ratio"] = price_width_ratio
    out["price_width_ratio_prev"] = price_width_ratio_prev
    out["price_width_pctl"] = price_width_pctl
    out["price_width_low"] = price_width_low
    out["price_squeeze_bars_ago"] = price_squeeze_bars_ago
    out["price_contraction"] = price_contraction
    out["sq_pct"] = display_contraction
    out["sq_count"] = display_sq_count
    out["price_squeeze_now"] = price_squeeze_now.astype(int)
    out["price_squeeze_fire"] = price_squeeze_fire.astype(int)
    out["price_recent_fire"] = price_recent_fire.astype(int)
    out["price_squeeze_ready"] = price_squeeze_ready.astype(int)
    out["bb_width_expanding"] = bb_width_expanding.astype(int)
    out["bb_at_minimum"] = bb_at_minimum.astype(int)
    out["is_priming"] = is_priming.astype(int)
    out["priming_intensity"] = priming_intensity

    out["both_squeeze_ready"] = both_squeeze_ready.astype(int)
    out["either_squeeze_ready"] = either_squeeze_ready.astype(int)

    out["HA_Open"] = ha["HA_Open"]
    out["HA_High"] = ha["HA_High"]
    out["HA_Low"] = ha["HA_Low"]
    out["HA_Close"] = ha["HA_Close"]
    out["ha_bb_basis"] = ha_bb_basis
    out["ha_bb_upper"] = ha_bb_upper
    out["ha_bb_lower"] = ha_bb_lower
    out["ha_above_bb"] = ha_above_bb.astype(int)
    out["ha_below_bb"] = ha_below_bb.astype(int)
    # App ke Scan tab ke liye: HA close middle BB (price BB ki beech wali
    # line) ke upar 1, neeche 2. Isme 5 candle wali shart nahi.
    ha_mid = pd.Series(0, index=df.index, dtype=int)
    ha_mid.loc[ha["HA_Close"].gt(price_basis)] = 1
    ha_mid.loc[ha["HA_Close"].lt(price_basis)] = 2
    out["ha_mid"] = ha_mid
    out["prev_high"] = high.shift(1)
    out["prev_low"] = low.shift(1)
    # Scan tab ka slider: breakout wali candle par band khul chuki hoti hai,
    # isliye "abhi kitna tight" ki jagah isi aur pichhli 3 candle mein sabse
    # tight. Kram app ke saath bandha hai -- badlo to docs/scantab.js bhi.
    for name in SCAN_MIN4_FIELDS:
        out[name + "_min4"] = out[name].rolling(4, min_periods=1).min()
    # App ki Breakout screen: haal ke breakout ki list. Ye squeeze se chhani
    # hui NAHI hai -- chhanni app mein user khud lagata hai. Sirf aakhri row
    # mein bharti hai; feed wahi row padhti hai.
    bo_events = pd.Series("", index=df.index, dtype=object)
    bo_events.iloc[-1] = _break_events(
        df.index,
        {
            EV_RSI_UP: rsi_bb_cross_buy,
            EV_RSI_DN: rsi_bb_cross_sell,
            EV_HA_UP: ha_above_bb & ~ha_above_bb.shift(1, fill_value=False),
            EV_HA_DN: ha_below_bb & ~ha_below_bb.shift(1, fill_value=False),
        },
        rsi_width_pctl,
        price_width_pctl,
    )
    out["bo_events"] = bo_events
    sb_event = pd.Series("", index=df.index, dtype=object)
    sb_event.iloc[-1] = _squeeze_break(
        df.index, new_buy_setup, new_sell_setup, ha["HA_High"], ha["HA_Low"], real_high, real_low
    )
    out["sb_event"] = sb_event
    gm_event = pd.Series("", index=df.index, dtype=object)
    gm_event.iloc[-1] = _gem_event(
        df.index,
        ha_above_bb & ~ha_above_bb.shift(1, fill_value=False),
        ha_below_bb & ~ha_below_bb.shift(1, fill_value=False),
        rsi_bb_cross_buy, rsi_bb_cross_sell, rsi_width_pctl,
        # Bade TF par gem tabhi jab price band ka asli squeeze ho.
        price_width_pctl.where(price_squeeze_now, 100.0) if big_tf else price_width_pctl,
        price_width_ratio, ha["HA_High"], ha["HA_Low"], real_high, real_low,
    )
    out["gm_event"] = gm_event
    wt_event = pd.Series("", index=df.index, dtype=object)
    wt_event.iloc[-1] = _watch_event(
        df.index, ha_above_bb, ha_below_bb, price_squeeze_now, rsi_kc_squeeze,
        ha["HA_Close"], ha["HA_High"], ha["HA_Low"], price_upper, price_lower, real_high, real_low,
    )
    out["wt_event"] = wt_event
    out["ha_body_ratio"] = ha_body_ratio
    out["strong_bull"] = strong_bull.astype(int)
    out["strong_bear"] = strong_bear.astype(int)
    out["prev_ha_strong"] = prev_ha_strong.astype(int)
    out["prev_ha_close_inside_bb"] = prev_ha_close_inside_bb.astype(int)
    out["mid_bb_buy_setup"] = mid_bb_buy_setup.astype(int)
    out["mid_bb_sell_setup"] = mid_bb_sell_setup.astype(int)
    out["buy_breakout"] = buy_breakout.astype(int)
    out["sell_breakout"] = sell_breakout.astype(int)
    out["new_buy_setup"] = new_buy_setup.astype(int)
    out["new_sell_setup"] = new_sell_setup.astype(int)
    out["gem_intraday_composite"] = gem_intraday_composite.astype(int)
    out["ha_buy_setup"] = ha_buy_setup.astype(int)
    out["ha_sell_setup"] = ha_sell_setup.astype(int)
    out["entry_signal"] = entry_signal
    out["entry_price"] = entry_price
    out["bars_since_entry"] = bars_since_entry
    out["buy_above"] = np.where(
        entry_signal.isin([3, 5]),
        entry_price,
        np.where(ha_buy_setup, ha["HA_High"] + ENTRY_BUFFER, np.nan),
    )
    out["sell_below"] = np.where(
        entry_signal.isin([4, 6]),
        entry_price,
        np.where(ha_sell_setup, np.maximum(0.05, ha["HA_Low"] - ENTRY_BUFFER), np.nan),
    )

    out["mom_value"] = mom_val
    out["mom_pos"] = mom_pos
    out["mom_squeeze"] = mom_squeeze.astype(int)
    out["mom_squeeze_fire"] = mom_squeeze_fire.astype(int)

    out["vol_bias"] = vol_bias
    out["rel_vol"] = rel_vol
    out["vol_spike"] = vol_spike.astype(int)
    out["vol_building"] = vol_building.astype(int)
    out["vbb_zscore"] = vbb_zscore
    out["vbb_pos"] = vbb_pos
    out["vkc_pos"] = vkc_pos
    out["vol_squeeze"] = vol_squeeze.astype(int)
    out["vol_squeeze_fire"] = vol_squeeze_fire.astype(int)
    out["volume_z"] = volume_z

    out["mv_signal"] = mv_signal
    out["confidence_pct"] = confidence
    out["prediction"] = prediction
    out["master_score"] = master_score
    out["has_killer_combo"] = has_killer_combo.astype(int)
    out["bullish_killer"] = bullish_killer.astype(int)
    out["bearish_killer"] = bearish_killer.astype(int)
    out["triple_squeeze"] = triple_squeeze.astype(int)
    if "_group_size" in df.columns:
        out["_group_size"] = df["_group_size"]
    return out


def bar_status(sig: pd.DataFrame, tf: str) -> str:
    """Sig ka AAKHRI bar 'LIVE' (abhi ban raha hai) hai ya 'CLOSED'
    (poora ho chuka hai), yeh batata hai. Hum hamesha aakhri bar hi use
    karte hain signal check karne ke liye (taaki trade miss na ho), bas
    is status se pata chalta hai signal confirm hai ya abhi bhi badal
    sakta hai."""
    if sig.empty:
        return "CLOSED"

    if tf in INTRADAY_TIMEFRAMES:
        tf_minutes = round(TIMEFRAMES[tf]["tf_days"] * 1440)
        if tf_minutes <= 0:
            return "CLOSED"
        last_ts = _to_local_naive(sig.index[-1])
        now = _local_now_naive()
        # Candles "label=right" hain (index = bar ka end-time).
        return "CLOSED" if now >= last_ts else "LIVE"

    if "_group_size" in sig.columns:
        trading_days = _trading_day_group_size(TIMEFRAMES[tf].get("resample") or "")
        if trading_days:
            last_size = sig["_group_size"].iloc[-1]
            if pd.notna(last_size):
                return "CLOSED" if last_size >= trading_days else "LIVE"

    # 1D / 1W jaise native (bina resample wale) TFs -- market close time
    # se compare karo.
    last_date = _to_local_naive(sig.index[-1]).normalize()
    now = _local_now_naive()
    if last_date < now.normalize():
        return "CLOSED"
    market_close_today = now.normalize() + pd.Timedelta(minutes=MARKET_CLOSE_OFFSET_MINUTES)
    return "CLOSED" if now >= market_close_today else "LIVE"


def squeeze_type(last: pd.Series) -> str:
    rsi_ready = bool(last.get("rsi_squeeze_ready", 0))
    price_ready = bool(last.get("price_squeeze_ready", 0))
    if rsi_ready and price_ready:
        return "BOTH"
    if price_ready:
        return "PRICE"
    if rsi_ready:
        return "RSI"
    return "NONE"


def _round_or_none(value: Any, places: int = 2) -> Optional[float]:
    try:
        if pd.isna(value):
            return None
        return round(float(value), places)
    except Exception:
        return None


def row_common(sym: str, tf: str, sig: pd.DataFrame, last: pd.Series) -> Dict[str, Any]:
    last_dt = _to_local_naive(sig.index[-1])
    group = timeframe_group(tf)
    threshold = gem_threshold_for_tf(tf)
    sq_pct_raw = last.get("sq_pct", last.get("price_contraction", 0))
    rsi_bb_pct_raw = last.get("rsi_contraction", 0)
    sq_pct = 0.0 if pd.isna(sq_pct_raw) else float(sq_pct_raw)
    rsi_bb_pct = 0.0 if pd.isna(rsi_bb_pct_raw) else float(rsi_bb_pct_raw)
    gem_score = max(sq_pct, rsi_bb_pct)
    gem_hits = []
    if sq_pct >= threshold:
        gem_hits.append("SQ%")
    if rsi_bb_pct >= threshold:
        gem_hits.append("RSI-BB%")
    gem_trigger = "+".join(gem_hits) if gem_hits else "NONE"
    is_gem_setup = bool(gem_hits)

    return {
        "Symbol": sym,
        "TF": tf,
        "TF Group": group,
        "Date": last_dt,
        "Close": round(float(last["Close"]), 2),
        "Gem Threshold%": threshold,
        "Gem Score%": round(gem_score, 1),
        "Gem Trigger": gem_trigger,
        "Is Gem Setup": int(is_gem_setup),
        "Confidence%": _round_or_none(last.get("confidence_pct"), 1),
        "Master Score": _round_or_none(last.get("master_score"), 2),
        "Prediction": int(last.get("prediction", 0)),
        "Entry Signal": int(last.get("entry_signal", 0)),
        "Bars Since Entry": int(last.get("bars_since_entry", 999)),
        "RSI": _round_or_none(last.get("rsi"), 1),
        "RSI Width": _round_or_none(last.get("rsi_width"), 2),
        "RSI-BB%": round(rsi_bb_pct, 1),
        "RSI Explosive": int(last.get("rsi_explosive", 0)),
        "Price Width%": _round_or_none(last.get("price_width_pct"), 2),
        "Price Contraction%": _round_or_none(last.get("price_contraction"), 1),
        "SQ%": round(sq_pct, 1),
        "SQ Count": int(last.get("sq_count", 0)),
        "RSI Sq Now": int(last.get("rsi_squeeze_now", 0)),
        "RSI Sq Fire": int(last.get("rsi_squeeze_fire", 0)),
        "RSI Recent Fire": int(last.get("rsi_recent_fire", 0)),
        "RSI Sq Ready": int(last.get("rsi_squeeze_ready", 0)),
        "Price Sq Now": int(last.get("price_squeeze_now", 0)),
        "Price Sq Fire": int(last.get("price_squeeze_fire", 0)),
        "Price Recent Fire": int(last.get("price_recent_fire", 0)),
        "Price Sq Ready": int(last.get("price_squeeze_ready", 0)),
        "Both Sq Ready": int(last.get("both_squeeze_ready", 0)),
        "Squeeze Type": squeeze_type(last),
        "HA Open": round(float(last["HA_Open"]), 2),
        "HA High": round(float(last["HA_High"]), 2),
        "HA Low": round(float(last["HA_Low"]), 2),
        "HA Close": round(float(last["HA_Close"]), 2),
        "HA Body Ratio": round(float(last["ha_body_ratio"]), 3) if pd.notna(last["ha_body_ratio"]) else None,
        "Strong Bull": int(last.get("strong_bull", 0)),
        "Strong Bear": int(last.get("strong_bear", 0)),
        "Prev HA Strong": int(last.get("prev_ha_strong", 0)),
        "Prev HA Inside BB": int(last.get("prev_ha_close_inside_bb", 0)),
        "HA Above BB": int(last.get("ha_above_bb", 0)),
        "HA Below BB": int(last.get("ha_below_bb", 0)),
        "Buy Breakout": int(last.get("buy_breakout", 0)),
        "Sell Breakout": int(last.get("sell_breakout", 0)),
        "Momentum Pos": int(last.get("mom_pos", 0)),
        "Momentum Sq": int(last.get("mom_squeeze", 0)),
        "Momentum Fire": int(last.get("mom_squeeze_fire", 0)),
        "Rel Vol": _round_or_none(last.get("rel_vol"), 2),
        "Volume Z": _round_or_none(last.get("volume_z"), 2),
        "Volume Sq": int(last.get("vol_squeeze", 0)),
        "Volume Fire": int(last.get("vol_squeeze_fire", 0)),
        "M+V Signal": int(last.get("mv_signal", 0)),
        "Priming": int(last.get("is_priming", 0)),
        "Priming Intensity": _round_or_none(last.get("priming_intensity"), 1),
        "Killer Combo": int(last.get("has_killer_combo", 0)),
        "Triple Squeeze": int(last.get("triple_squeeze", 0)),
    }


def historical_gem_squeeze_moves(
    sig: pd.DataFrame,
    tf: str,
    n: int = SQUEEZE_HISTORY_COUNT,
    lookahead: int = SQUEEZE_MOVE_LOOKAHEAD_BARS,
) -> Dict[str, Any]:
    threshold = gem_threshold_for_tf(tf)
    close = sig["Close"]
    sq_pct = sig["sq_pct"]
    rsi_bb_pct = sig["rsi_contraction"]

    gem_now = (sq_pct.ge(threshold) | rsi_bb_pct.ge(threshold)).fillna(False)
    gem_recent = _recent_true(gem_now, GEM_FIRE_TOLERANCE_BARS)

    fire = sig["price_squeeze_fire"].astype(bool) | sig["rsi_squeeze_fire"].astype(bool)
    gem_fire = (gem_recent & fire).fillna(False)

    fire_positions = np.flatnonzero(gem_fire.to_numpy())
    last_pos = len(sig) - 1
    valid_positions = [p for p in fire_positions if p + lookahead <= last_pos]
    recent_positions = valid_positions[-n:]

    moves: List[float] = []
    for p in recent_positions:
        start_price = float(close.iloc[p])
        if start_price:
            end_price = float(close.iloc[p + lookahead])
            moves.append(round((end_price - start_price) / start_price * 100, 2))

    moves_recent_first = list(reversed(moves))
    return {
        "Last Sq Moves%": "; ".join(f"{m:+.2f}" for m in moves_recent_first) if moves_recent_first else "-",
        "Last Sq Avg Move%": round(float(np.mean(moves)), 2) if moves else None,
        "Last Sq Count": len(moves),
    }


def row_meets_visible_squeeze_floor(row: Dict[str, Any]) -> bool:
    def pct_value(value: Any) -> float:
        try:
            if pd.isna(value):
                return 0.0
            return float(value)
        except Exception:
            return 0.0

    sq_pct = pct_value(row.get("SQ%"))
    rsi_bb_pct = pct_value(row.get("RSI-BB%"))
    return max(sq_pct, rsi_bb_pct) >= MIN_VISIBLE_SQUEEZE


def visible_squeeze_rows(rows: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    return [row for row in rows if row_meets_visible_squeeze_floor(row)]


# Har scan run ke baad app ki feed yahan se banti hai: ek row per
# (stock, timeframe), chahe us par koi alert bana ho ya nahi.
ALL_SCAN_ROWS: List[Dict[str, Any]] = []

# App ki Breakout screen ke liye: pichhle trading din (YYYY-MM-DD). Har
# daily-ya-chhote frame se bharta hai; feed_export ise feed mein likhta hai.
RECENT_DAYS: set = set()
DAY_CHIPS = 4        # app mein kitne din ke chips
EVENT_DAY_REACH = 5  # ghatnayein kitne kaam-kaaji din peeche tak (4 din + ek chhutti ki gunjaish)
EVENT_BAR_REACH = 5  # 1D se bade frame par: kitni candle peeche tak
EVENT_CAP = 32
EV_RSI_UP, EV_RSI_DN, EV_HA_UP, EV_HA_DN = 1, 2, 4, 8


def _break_events(
    index: pd.Index,
    kinds: Dict[int, pd.Series],
    rsi_pctl: pd.Series,
    price_pctl: pd.Series,
) -> str:
    """Haal ke breakout, naya pehle, JSON list: [d, b, k, rp, pp, t].

    d  = aakhri candle ke din se kitne kaam-kaaji din (Mon-Fri) pehle;
         1D se bade frame par -1 (wahan "kal" ka matlab nahi banta)
    b  = kitni candle pehle (0 = aakhri candle)
    k  = kya toota, bits: 1 RSI upar, 2 RSI neeche, 4 HA close upar, 8 neeche.
         Ek hi candle par do cheezein tootein to ek hi ghatna, bits jud jaate hain.
    rp = todne se theek pehle ki 3 candle mein RSI band ka sabse kam 100-candle
         percentile (chhota = tight); pp wahi price band ka. Na ho to -1.
    t  = candle ka waqt HHMM (intraday), warna 0

    Din tareekh se gine jaate hain, frame ke apne dino ki position se nahi:
    Yahoo kabhi kisi stock ka ek din ka candle chhod deta hai, aur position
    se ginne par us stock ka "kal" baaki sab se ek din khisak jaata tha."""
    if not isinstance(index, pd.DatetimeIndex) or len(index) < 3:
        return "[]"
    idx = index
    if idx.tz is not None:
        idx = idx.tz_convert(LOCAL_TIMEZONE).tz_localize(None)
    step = pd.Series(idx).diff().median()
    by_day = step <= pd.Timedelta(days=1)
    intraday = step < pd.Timedelta(days=1)
    dates = idx.normalize().values.astype("datetime64[D]")
    back = np.busday_count(dates, dates[-1])
    if by_day:
        RECENT_DAYS.update(str(d) for d in np.unique(dates[back < EVENT_DAY_REACH]))

    n = len(idx)
    code = np.zeros(n, dtype=int)
    for bit, flags in kinds.items():
        code |= np.where(flags.to_numpy(dtype=bool), bit, 0)
    rp = rsi_pctl.shift(1).rolling(3, min_periods=1).min().to_numpy(dtype=float)
    pp = price_pctl.shift(1).rolling(3, min_periods=1).min().to_numpy(dtype=float)
    as_int = lambda v: -1 if np.isnan(v) else int(round(v))

    events: List[List[int]] = []
    for pos in np.flatnonzero(code)[::-1]:
        bars = n - 1 - int(pos)
        if by_day:
            if back[pos] >= EVENT_DAY_REACH:
                break
        elif bars > EVENT_BAR_REACH:
            break
        events.append([
            int(back[pos]) if by_day else -1,
            bars,
            int(code[pos]),
            as_int(rp[pos]),
            as_int(pp[pos]),
            idx[pos].hour * 100 + idx[pos].minute if intraday else 0,
        ])
        if len(events) >= EVENT_CAP:
            break
    return json.dumps(events, separators=(",", ":"))


SB_REACH = 20  # "squeeze ke baad band ke bahar close" kitni candle peeche tak dhoondhna


def _squeeze_break(
    index: pd.Index,
    buy: pd.Series,
    sell: pd.Series,
    ha_high: pd.Series,
    ha_low: pd.Series,
    high: pd.Series,
    low: pd.Series,
) -> str:
    """Sabse naya "squeeze ke baad HA close band ke bahar", JSON list ya "".

    [dt, t, b, s, lvl, adt, at, ab]
      dt  us candle ki tareekh YYYYMMDD, t waqt HHMM (intraday, warna 0)
      b   kitni candle pehle (0 = aakhri candle)
      s   1 = upper band ke upar (buy), 2 = lower band ke neeche (sell)
      lvl buy mein us candle ka HA high (+buffer), sell mein HA low (-buffer)
      adt/at/ab  ACTIVE kab hua: BAAD ki kisi candle ka asli high lvl ke paar
          (sell mein low neeche). Abhi nahi hua to 0, 0, -1.

    buy/sell wahi hain jo "Squeeze se breakout" channel chalata hai; yahan
    sirf silsile ki PEHLI candle ghatna hai, taaki 5 candle band ke bahar
    rehne par wo 5 alag breakout na ginein."""
    if not isinstance(index, pd.DatetimeIndex) or len(index) < 3:
        return ""
    idx = index
    if idx.tz is not None:
        idx = idx.tz_convert(LOCAL_TIMEZONE).tz_localize(None)
    intraday = pd.Series(idx).diff().median() < pd.Timedelta(days=1)
    b = buy.to_numpy(dtype=bool)
    s = sell.to_numpy(dtype=bool)
    fresh_b = b & ~np.r_[False, b[:-1]]
    fresh_s = s & ~np.r_[False, s[:-1]]
    n = len(idx)
    hits = np.flatnonzero((fresh_b | fresh_s)[max(0, n - 1 - SB_REACH):])
    if not len(hits):
        return ""
    pos = int(hits[-1]) + max(0, n - 1 - SB_REACH)
    is_buy = bool(fresh_b[pos])
    lvl = (float(ha_high.iloc[pos]) + ENTRY_BUFFER) if is_buy \
        else max(0.05, float(ha_low.iloc[pos]) - ENTRY_BUFFER)
    if np.isnan(lvl):
        return ""
    stamp = lambda i: (
        int(idx[i].strftime("%Y%m%d")),
        idx[i].hour * 100 + idx[i].minute if intraday else 0,
    )
    after = (high.to_numpy(dtype=float)[pos + 1:] >= lvl) if is_buy \
        else (low.to_numpy(dtype=float)[pos + 1:] <= lvl)
    got = np.flatnonzero(after)
    if len(got):
        q = pos + 1 + int(got[0])
        adt, at = stamp(q)
        ab = n - 1 - q
    else:
        adt, at, ab = 0, 0, -1
    dt, t = stamp(pos)
    return json.dumps(
        [dt, t, n - 1 - pos, 1 if is_buy else 2, round(lvl, 2), adt, at, ab],
        separators=(",", ":"),
    )


GEM_REACH = 20     # Gem setup kitni candle peeche tak dhoondhna
GEM_GAP = 1        # HA close aur RSI cross ke beech zyada se zyada itni candle
GEM_PCTL = 20      # dono band todne se pehle apne 100-candle ke sabse patle 20% mein
GEM_OPEN_MAX = 1.6 # todne wali candle par price band apne 20-candle low se zyada se zyada itne guna


def _gem_event(
    index: pd.Index,
    ha_up: pd.Series,
    ha_dn: pd.Series,
    rsi_up: pd.Series,
    rsi_dn: pd.Series,
    rsi_pctl: pd.Series,
    price_pctl: pd.Series,
    price_ratio: pd.Series,
    ha_high: pd.Series,
    ha_low: pd.Series,
    high: pd.Series,
    low: pd.Series,
) -> str:
    """Gem setup: dono band (price aur RSI) bahut tight, price band abhi
    thodi hi khuli, aur HA close band ke bahar + RSI apni BB ke paar EK SAATH
    (ek hi candle, ya GEM_GAP candle ke andar), ek hi taraf. JSON list ya "".

    [dt, t, b, s, lvl, adt, at, ab, rp, pp, kh, gap]
      dt/t/b/s/lvl/adt/at/ab  bilkul sb jaise (candle = dono mein baad wali)
      rp/pp  pehli ghatna se theek pehle ki 3 candle mein RSI / price band ka
             sabse kam 100-candle percentile (chhota = zyada tight)
      kh     candle par price band apne 20-candle low se kitne guna (1.00 =
             abhi bhi sabse patli; "thoda khula" = 1.0-1.6)
      gap    0 = dono ek hi candle par, 1 = ek candle ke fark se"""
    if not isinstance(index, pd.DatetimeIndex) or len(index) < 25:
        return ""
    idx = index
    if idx.tz is not None:
        idx = idx.tz_convert(LOCAL_TIMEZONE).tz_localize(None)
    intraday = pd.Series(idx).diff().median() < pd.Timedelta(days=1)
    n = len(idx)
    hu, hd = ha_up.to_numpy(dtype=bool), ha_dn.to_numpy(dtype=bool)
    ru, rd = rsi_up.to_numpy(dtype=bool), rsi_dn.to_numpy(dtype=bool)
    rp = rsi_pctl.shift(1).rolling(3, min_periods=1).min().to_numpy(dtype=float)
    pp = price_pctl.shift(1).rolling(3, min_periods=1).min().to_numpy(dtype=float)
    kh = price_ratio.to_numpy(dtype=float)
    hh, hl = ha_high.to_numpy(dtype=float), ha_low.to_numpy(dtype=float)
    H, L = high.to_numpy(dtype=float), low.to_numpy(dtype=float)
    stamp = lambda i: (int(idx[i].strftime("%Y%m%d")), idx[i].hour * 100 + idx[i].minute if intraday else 0)
    for pos in range(n - 1, max(GEM_GAP, n - 1 - GEM_REACH) - 1, -1):
        for buy, ha, rs in ((True, hu, ru), (False, hd, rd)):
            lo = pos - GEM_GAP
            if not ((ha[pos] and rs[lo:pos + 1].any()) or (rs[pos] and ha[lo:pos + 1].any())):
                continue
            first = lo + int(np.flatnonzero((ha | rs)[lo:pos + 1])[0])
            gap = 0 if (ha[pos] and rs[pos]) else 1
            r_, p_, k_ = rp[first], pp[first], kh[pos]
            if np.isnan(r_) or np.isnan(p_) or r_ > GEM_PCTL or p_ > GEM_PCTL:
                continue
            if np.isnan(k_) or k_ > GEM_OPEN_MAX:
                continue
            lvl = hh[pos] + ENTRY_BUFFER if buy else max(0.05, hl[pos] - ENTRY_BUFFER)
            if np.isnan(lvl):
                continue
            after = (H[pos + 1:] >= lvl) if buy else (L[pos + 1:] <= lvl)
            got = np.flatnonzero(after)
            if len(got):
                q = pos + 1 + int(got[0])
                adt, at = stamp(q)
                ab = n - 1 - q
            else:
                adt, at, ab = 0, 0, -1
            dt, t = stamp(pos)
            return json.dumps(
                [dt, t, n - 1 - pos, 1 if buy else 2, round(lvl, 2), adt, at, ab,
                 int(round(r_)), int(round(p_)), round(float(k_), 2), int(gap)],
                separators=(",", ":"),
            )
    return ""


WATCH_SQZ_REACH = 3  # event candle samet, kitni candle peeche tak squeeze dhoondhna


def _watch_event(
    index: pd.Index,
    above: pd.Series,
    below: pd.Series,
    price_sq: pd.Series,
    rsi_sq: pd.Series,
    ha_close: pd.Series,
    ha_high: pd.Series,
    ha_low: pd.Series,
    upper: pd.Series,
    lower: pd.Series,
    high: pd.Series,
    low: pd.Series,
) -> str:
    """"Stocks to watch": aakhri BAND HO CHUKI daily/weekly candle par HA close
    band ke bahar gaya, aur pichhli candle andar thi. JSON list ya "".

    [dt, s, pago, rago, lvl, hac, band, brk]
      dt    us candle ki tareekh YYYYMMDD (weekly mein hafte ka Monday)
      s     1 upper band ke upar, 2 lower band ke neeche
      pago  Price BB squeeze (BB, Keltner ke andar) kitni candle pehle tha,
            0 = isi candle; WATCH_SQZ_REACH tak nahi mila to -1
      rago  wahi RSI BB squeeze -- rsi_kc_squeeze, jo app ka SQUEEZE nishaan bhi
            hai (rsi_squeeze_now ki 1.5 wali shart RSI par lagti hi nahi)
      lvl   buy mein HA high (+buffer), sell mein HA low (-buffer)
      hac/band  us candle ka HA close aur jo band toda
      brk   1 agar baad ki (chalti) candle lvl paar kar chuki

    Candle band hui ya nahi, ye ghadi se: 1D 15:30 par, 1W Friday 15:30 par.
    Hafte ke beech EOD run mein aakhri weekly candle chal rahi hoti hai --
    tab pichhli (poori) candle dekhte hain, taaki list poore hafte wahi rahe.
    Dono squeeze alag bhejte hain; "koi bhi / dono" app chunta hai."""
    if not isinstance(index, pd.DatetimeIndex) or len(index) < 6:
        return ""
    idx = index
    if idx.tz is not None:
        idx = idx.tz_convert(LOCAL_TIMEZONE).tz_localize(None)
    step = pd.Series(idx).diff().median()
    if pd.Timedelta(hours=20) <= step <= pd.Timedelta(days=1, hours=12):
        end = idx[-1].normalize() + pd.Timedelta(hours=15, minutes=30)
    elif pd.Timedelta(days=5) <= step <= pd.Timedelta(days=8):
        end = idx[-1].normalize() + pd.Timedelta(days=4, hours=15, minutes=30)
    else:
        return ""
    n = len(idx)
    c = n - 1 if _local_now_naive() >= end else n - 2
    a = above.to_numpy(dtype=bool)
    b = below.to_numpy(dtype=bool)
    if a[c] and not a[c - 1]:
        side = 1
    elif b[c] and not b[c - 1]:
        side = 2
    else:
        return ""
    ps = price_sq.to_numpy(dtype=bool)
    rs = rsi_sq.to_numpy(dtype=bool)
    ago = lambda arr: next((k for k in range(WATCH_SQZ_REACH + 1) if c - k >= 0 and arr[c - k]), -1)
    pago, rago = ago(ps), ago(rs)
    if pago < 0 and rago < 0:
        return ""
    lvl = (float(ha_high.iloc[c]) + ENTRY_BUFFER) if side == 1 \
        else max(0.05, float(ha_low.iloc[c]) - ENTRY_BUFFER)
    band = float((upper if side == 1 else lower).iloc[c])
    hac = float(ha_close.iloc[c])
    if any(np.isnan(v) for v in (lvl, band, hac)):
        return ""
    brk = 0
    if c < n - 1:
        brk = int(float(high.iloc[-1]) >= lvl) if side == 1 else int(float(low.iloc[-1]) <= lvl)
    return json.dumps(
        [int(idx[c].strftime("%Y%m%d")), side, pago, rago, round(lvl, 2),
         round(hac, 2), round(band, 2), brk],
        separators=(",", ":"),
    )


def _events_or_none(value: Any) -> Optional[List[List[int]]]:
    if not isinstance(value, str) or not value:
        return None
    try:
        got = json.loads(value)
    except ValueError:
        return None
    return got if isinstance(got, list) else None


def _row_running(tf: str, last: pd.Series) -> int:
    """Aakhri candle abhi chal rahi hai (1) ya band ho chuki (0).

    bar_status 1W/1M par galat bolta hai -- December ki monthly candle ki
    taareekh 1 Dec hai, jo aaj se pehle hai, to wo use CLOSED keh deta hai.
    Yahan candle ke KHATAM hone ka waqt nikalte hain."""
    try:
        ts = _to_local_naive(last.name)
    except Exception:
        return 0
    now = _local_now_naive()
    if tf in INTRADAY_TIMEFRAMES:
        return int(now < ts)  # intraday index = candle ka end-time
    gs = last.get("_group_size")
    rule = TIMEFRAMES.get(tf, {}).get("resample") or ""
    want = _trading_day_group_size(rule) if rule else None
    if want and gs is not None and pd.notna(gs):
        return int(gs < want)
    close_t = pd.Timedelta(hours=15, minutes=30)
    day = ts.normalize()
    if tf == "1D":
        return int(now < day + close_t)
    if tf == "1M":
        end = day + pd.offsets.MonthBegin(1)
    elif tf == "6M":
        end = day + pd.DateOffset(months=6)
    elif tf == "12M":
        end = day + pd.DateOffset(months=12)
    else:
        # Hafte wale TF: aakhri hafte ka Friday 3:30 (Sat-Sun bazaar band).
        days = float(TIMEFRAMES.get(tf, {}).get("tf_days", 1))
        end = day + pd.Timedelta(days=max(0.0, days - 3)) + close_t
    return int(now < end)


def _rsi_band_state(last: pd.Series) -> Optional[List[Any]]:
    rsi, up, lo = last.get("rsi"), last.get("rsi_bb_upper"), last.get("rsi_bb_lower")
    if any(v is None or pd.isna(v) for v in (rsi, up, lo)):
        return None
    state = 1 if rsi > up else 2 if rsi < lo else 0
    prev = last.get("rsi_band_prev")
    prev = None if prev is None or pd.isna(prev) else int(prev)
    return [state, round(float(rsi), 2), round(float(up), 2), round(float(lo), 2), prev]


def feed_universe_row(sym: str, tf: str, last: pd.Series) -> Dict[str, Any]:
    """App ke squeeze funnel ke liye ek chhota row.

    row_common ko jaan-boojh kar chhoda hai -- usmein 60+ columns hain jo
    Excel aur Google Sheet mein jaate hain, aur feed har run par poora
    universe likhti hai, to usko halka rakhna zaroori hai.
    """
    return {
        "sym": sym,
        "tf": tf,
        "ts": _to_local_naive(last.name).isoformat(timespec="minutes"),
        "close": _round_or_none(last.get("Close"), 2),
        "rsi": _round_or_none(last.get("rsi"), 1),
        "rsiw": _round_or_none(last.get("rsi_width"), 2),
        "rratio": _round_or_none(last.get("rsi_width_ratio"), 3),
        "prw": _round_or_none(last.get("price_width_pct"), 2),
        "pratio": _round_or_none(last.get("price_width_ratio"), 3),
        "rratio2": _round_or_none(last.get("rsi_width_ratio_prev"), 3),
        "pratio2": _round_or_none(last.get("price_width_ratio_prev"), 3),
        "rpctl": _round_or_none(last.get("rsi_width_pctl"), 1),
        "ppctl": _round_or_none(last.get("price_width_pctl"), 1),
        "rwlo": _round_or_none(last.get("rsi_width_low"), 2),
        "pwlo": _round_or_none(last.get("price_width_low"), 2),
        "sq": _round_or_none(last.get("sq_pct"), 1),
        "rsibb": _round_or_none(last.get("rsi_contraction"), 1),
        "sqz_ago": int(last.get("rsi_squeeze_bars_ago", 999)),
        "psqz_ago": int(last.get("price_squeeze_bars_ago", 999)),
        "rsq": int(last.get("rsi_kc_squeeze", 0)),
        "psq": int(last.get("price_squeeze_now", 0)),
        "hab": int(last.get("ha_above_bb", 0)),
        "hbl": int(last.get("ha_below_bb", 0)),
        "ham": int(last.get("ha_mid", 0)),
        "m4": [_round_or_none(last.get(n + "_min4"), 3) for n in SCAN_MIN4_FIELDS],
        # Candle chal rahi hai? Pichhli candle ka high/low, aur is candle ne
        # unhe toda ya nahi: [run, ph, pl, hi_toda, lo_toda]. Kis din toda,
        # wo add_break_dates "pd" mein daalta hai (din wale TF par).
        "pc": [
            _row_running(tf, last),
            _round_or_none(last.get("prev_high"), 2),
            _round_or_none(last.get("prev_low"), 2),
            int(pd.notna(last.get("prev_high")) and float(last.get("High", np.nan)) >= float(last.get("prev_high"))),
            int(pd.notna(last.get("prev_low")) and float(last.get("Low", np.nan)) <= float(last.get("prev_low"))),
        ],
        "pd": None,
        # RSI apni BB ke bahar? [1 upper ke upar / 2 lower ke neeche / 0, rsi,
        # upper, lower] -- Scan tab ka "RSI bhi upper BB ke upar" nishaan.
        "rb": _rsi_band_state(last),
        "ev": _events_or_none(last.get("bo_events")),
        "sb": _events_or_none(last.get("sb_event")),
        "wt": _events_or_none(last.get("wt_event")),
        "gm": _events_or_none(last.get("gm_event")),
    }


LIVE_TF = "1D"
LIVE_COLS = ["sym", "close", "k", "rp", "pp", "sb"]
LIVE_BATCH = 60


Y12_MIN_YEARS = PRICE_BB_LENGTH + 1   # 20 saal ki BB + ek pichhla saal
Y12_SQZ_REACH = 3                     # squeeze: isi saal ya pichhle 3 saal mein
Y12_NEAR_PCT = 3.0                    # upper BB se itna % neeche = "paas"


def _y12_entry(yr: pd.DataFrame, c: int, tf: str = "12M") -> Optional[List[Any]]:
    """12M candle c ka hisaab, ya None agar kuch kaam ka nahi.

    [year, s, hac, band, phac, pband, clr, wmin, kmin, lvl, sq]
      sq    1 agar asli squeeze (big_tf_squeeze, 12M seema) isi ya pichhle
            3 saal mein -- app sirf inhi ko list karta hai
      s     1 pehli baar HA close upper BB ke upar (pichhla saal neeche),
            2 pehli baar lower BB ke neeche, 3 upper ke 3% andar (abhi aur
            pichhle saal dono neeche -- pehli baar todne ke qareeb)
      clr   1 agar is saal ka high pichhle BREAK_CLEAR_BARS saal ke high se upar
            (sell mein low unke low se neeche)
      wmin  BB ki chaudai % (upper-lower / beech), isi aur pichhle 3 saal ka
            sabse kam -- app ka squeeze slider isi par chalta hai
      kmin  wahi BB / Keltner(2 ATR) anupaat, 1 se kam = scanner wala squeeze
      lvl   HA high (sell mein HA low)
      rw    RSI(12) ki BB(20) ki chaudai (RSI point), isi aur pichhle 3 candle
            ka sabse kam; None agar itna data nahi (~32 candle chahiye)
      rs    RSI apni BB ke: 1 upper ke upar, 2 lower ke neeche, 0 andar"""
    ha = calc_heikin_ashi(yr)
    hac = ha["HA_Close"]
    # Chart Heikin Ashi par hai, to band bhi HA close par (INDICATOR_SOURCE_HA).
    close = hac if INDICATOR_SOURCE_HA else yr["Close"]
    basis, up, lo = calc_bb(close, PRICE_BB_LENGTH, PRICE_BB_MULT)
    src = pd.DataFrame({"High": ha["HA_High"], "Low": ha["HA_Low"], "Close": hac}) if INDICATOR_SOURCE_HA else yr
    atr = calc_true_range(src).rolling(PRICE_BB_LENGTH, min_periods=PRICE_BB_LENGTH).mean()
    width = (up - lo) / basis.replace(0, np.nan) * 100
    kc = (up - lo) / (4 * atr).replace(0, np.nan)
    if c < 1 or np.isnan(up.iloc[c]):
        return None
    # Pehli BB wali candle (pichhli ki BB data kam hone se nahi bani): pichhli
    # ko andar maan lo -- BEL 2021 (Yahoo data 2002 se) TradingView par yahi hai.
    above = lambda i: not np.isnan(up.iloc[i]) and hac.iloc[i] > up.iloc[i]
    below = lambda i: not np.isnan(lo.iloc[i]) and hac.iloc[i] < lo.iloc[i]
    if above(c) and not above(c - 1):
        side = 1
    elif below(c) and not below(c - 1):
        side = 2
    elif not above(c) and not above(c - 1) and hac.iloc[c] >= up.iloc[c] * (1 - Y12_NEAR_PCT / 100):
        side = 3
    else:
        return None
    hi, low = (ha["HA_High"], ha["HA_Low"]) if INDICATOR_SOURCE_HA else (yr["High"], yr["Low"])
    k0 = max(0, c - BREAK_CLEAR_BARS)
    if side == 2:
        clr = int(low.iloc[c] <= low.iloc[k0:c].min())
        band, pband, lvl = lo.iloc[c], lo.iloc[c - 1], ha["HA_Low"].iloc[c]
    else:
        clr = int(hi.iloc[c] >= hi.iloc[k0:c].max())
        band, pband, lvl = up.iloc[c], up.iloc[c - 1], ha["HA_High"].iloc[c]
    w0 = max(0, c - Y12_SQZ_REACH)
    wmin = width.iloc[w0:c + 1].min()
    kmin = kc.iloc[w0:c + 1].min()
    r2 = lambda v: None if v is None or np.isnan(v) else round(float(v), 2)
    # sq: asli squeeze (BIG_SQZ_CAP wala) isi ya pichhle Y12_SQZ_REACH saal mein.
    sq = int(bool(big_tf_squeeze(width, tf).iloc[w0:c + 1].any()))
    # 12M: saal (2026); 6M: candle ka shuru mahina YYYYMM (202607).
    label = int(yr.index[c].year) if tf == "12M" else int(yr.index[c].strftime("%Y%m"))
    # RSI squeeze: baaki TF jaisa hi -- RSI(12) par BB(20), HA close se.
    rsi = calc_rsi(close, RSI_LENGTH)
    _rb, r_up, r_lo = calc_bb(rsi, RSI_BB_LENGTH, RSI_BB_MULT)
    rw = r2((r_up - r_lo).iloc[w0:c + 1].min())
    if rw is None or np.isnan(r_up.iloc[c]):
        rs = None
    else:
        rs = 1 if rsi.iloc[c] > r_up.iloc[c] else 2 if rsi.iloc[c] < r_lo.iloc[c] else 0
    return [label, side, r2(hac.iloc[c]), r2(band), r2(hac.iloc[c - 1]), r2(pband),
            clr, r2(wmin), r2(kmin), r2(lvl), sq, rw, rs]


LAST_Y6: Optional[Dict[str, Any]] = None
BAD_TICK_X = 2.0   # wick body/padosi close se itne guna door = Yahoo ka galat tick


def clean_bad_ticks(df: pd.DataFrame) -> pd.DataFrame:
    """Yahoo ke purane monthly data mein galat tick: BEL July 2005 ka High 250.97
    jab bhaav 7-8 tha (84 stocks mein, zyaadatar 2005-07). Saal ki HA close mein
    ye BB ko bigaad deta tha (BEL 2021 upper 61.98, TradingView 53.99). Aisa
    wick candle ki body aur aas-paas ke close tak kaat do."""
    if df.empty:
        return df
    df = df.copy()
    pc, nc = df["Close"].shift(1), df["Close"].shift(-1)
    top = pd.concat([df["Open"], df["Close"], pc, nc], axis=1).max(axis=1)
    bot = pd.concat([df["Open"], df["Close"], pc, nc], axis=1).min(axis=1)
    body_hi = df[["Open", "Close"]].max(axis=1)
    body_lo = df[["Open", "Close"]].min(axis=1)
    hi_bad = df["High"] > top * BAD_TICK_X
    lo_bad = df["Low"] < bot / BAD_TICK_X
    df.loc[hi_bad, "High"] = body_hi[hi_bad]
    df.loc[lo_bad, "Low"] = body_lo[lo_bad]
    return df


def _month_candles(df: pd.DataFrame, n: int) -> pd.DataFrame:
    """Monthly rows se n mahine ki calendar candles (6 -> Jan-Jun / Jul-Dec)."""
    agg = {"Open": "first", "High": "max", "Low": "min", "Close": "last", "Volume": "sum"}
    key = (df.index.year * 12 + df.index.month - 1) // n
    out = df[list(agg)].groupby(key).agg(agg)
    out.index = pd.DatetimeIndex([pd.Timestamp(int(k * n) // 12, int(k * n) % 12 + 1, 1) for k in out.index])
    return out.dropna(subset=["Close"])


def scan_yearly(syms_nse: List[str], syms_yf: List[str]) -> Optional[Dict[str, Any]]:
    """12M (Jan-Dec) Heikin Ashi candle -- app ki "Stocks to watch" ke liye.

    compute_scan_frame ko ~40 candle chahiye; Yahoo par NSE ka data 1996 se hai,
    to saal ki candle par wo chalta hi nahi. Isliye yahan sirf price BB, HA
    close aur chaudai alag se nikalte hain. Koi alert nahi jaata.

    Row: [sym, close, cur, prev] -- cur chalti saal ki candle, prev pichhla
    (band ho chuka) saal; dono _y12_entry ya null."""
    assert_yfinance()
    if MAX_STOCKS:
        syms_nse = syms_nse[:MAX_STOCKS]
        syms_yf = syms_yf[:MAX_STOCKS]
    agg = {"Open": "first", "High": "max", "Low": "min", "Close": "last", "Volume": "sum"}
    rows: List[List[Any]] = []
    seen = 0
    year = 0
    # 6M (Jan-Jun / Jul-Dec) usi monthly data se -- app ke "Stocks to watch" ka 6M.
    rows6: List[List[Any]] = []
    seen6 = 0
    last6 = None
    for start in range(0, len(syms_yf), LIVE_BATCH):
        part_yf = syms_yf[start:start + LIVE_BATCH]
        part_nse = syms_nse[start:start + LIVE_BATCH]
        try:
            data = yf.download(
                part_yf, interval="1mo", period="max", progress=False,
                auto_adjust=False, actions=False, threads=True, group_by="ticker",
            )
        except Exception as exc:
            print(f"12M: batch {start} download fail ({exc})")
            continue
        if data is None or data.empty:
            continue
        for nse, yf_sym in zip(part_nse, part_yf):
            try:
                if isinstance(data.columns, pd.MultiIndex):
                    if yf_sym not in data.columns.get_level_values(0):
                        continue
                    df = data[yf_sym]
                else:
                    df = data
                df = clean_bad_ticks(df.dropna(subset=["Close"]))
                try:
                    h6 = _month_candles(df, 6)
                    if len(h6) >= Y12_MIN_YEARS:
                        seen6 += 1
                        last6 = max(last6, h6.index[-1]) if last6 is not None else h6.index[-1]
                        n6 = len(h6)
                        cur6 = _y12_entry(h6, n6 - 1, "6M")
                        prev6 = _y12_entry(h6, n6 - 2, "6M") if n6 - 2 >= Y12_MIN_YEARS - 1 else None
                        if cur6 or prev6:
                            rows6.append([nse, round(float(h6["Close"].iloc[-1]), 2), cur6, prev6])
                except Exception as exc:
                    print(f"6M: {nse} fail ({exc})")
                yr = df[list(agg)].resample("YS").agg(agg).dropna(subset=["Close"])
                if len(yr) < Y12_MIN_YEARS:
                    continue
                seen += 1
                year = max(year, int(yr.index[-1].year))
                n = len(yr)
                cur = _y12_entry(yr, n - 1)
                prev = _y12_entry(yr, n - 2) if n - 2 >= Y12_MIN_YEARS - 1 else None
                if cur or prev:
                    rows.append([nse, round(float(yr["Close"].iloc[-1]), 2), cur, prev])
            except Exception as exc:
                print(f"12M: {nse} fail ({exc})")
    if not seen:
        return None
    print(f"12M: {seen} stock jaanche, {len(rows)} list mein")
    global LAST_Y6
    if seen6 and last6 is not None:
        prev_start = last6 - pd.DateOffset(months=6)
        LAST_Y6 = {
            "tf": "6M",
            "cur": int(last6.strftime("%Y%m")),
            "prev": int(prev_start.strftime("%Y%m")),
            "at": _local_now_naive().strftime("%Y-%m-%dT%H:%M"),
            "seen": seen6,
            "rows": rows6,
        }
        print(f"6M: {seen6} stock jaanche, {len(rows6)} list mein")
    return {
        "tf": "12M",
        "year": year,
        "at": _local_now_naive().strftime("%Y-%m-%dT%H:%M"),
        "seen": seen,
        "rows": rows,
    }


def add_break_dates(rows: List[Dict[str, Any]], syms_nse: List[str], syms_yf: List[str]) -> None:
    """Din wale TF (1D se upar) ke rows mein "pd" = [up, dn]: chalti candle
    mein PEHLI baar pichhli candle ka high (dn mein low) kis din toota,
    YYYYMMDD, warna 0. Monthly candle ka high 4 Dec ko toota -- yeh monthly
    data se nahi dikhta, isliye daily data alag se. Koi alert nahi."""
    want = [r for r in rows if r.get("tf") not in INTRADAY_TIMEFRAMES and r.get("pc")
            and (r["pc"][3] or r["pc"][4])]
    if not want:
        return
    yf_of = dict(zip(syms_nse, syms_yf))
    need = sorted({r["sym"] for r in want if r["sym"] in yf_of})
    daily: Dict[str, pd.DataFrame] = {}
    for start in range(0, len(need), LIVE_BATCH):
        part = need[start:start + LIVE_BATCH]
        try:
            data = yf.download([yf_of[s] for s in part], interval="1d", period="1y", progress=False,
                               auto_adjust=False, actions=False, threads=True, group_by="ticker")
        except Exception as exc:
            print(f"Break dates: batch {start} fail ({exc})")
            continue
        if data is None or data.empty:
            continue
        for s in part:
            try:
                df = data[yf_of[s]] if isinstance(data.columns, pd.MultiIndex) else data
                df = df.dropna(subset=["Close"])
                if df.index.tz is not None:
                    df.index = df.index.tz_convert(LOCAL_TIMEZONE).tz_localize(None)
                daily[s] = df
            except Exception:
                continue
    for r in want:
        df = daily.get(r["sym"])
        if df is None or df.empty:
            continue
        try:
            start = pd.Timestamp(r["ts"]).normalize()
            span = df[df.index.normalize() >= start]
            ph, pl = r["pc"][1], r["pc"][2]
            up = span.index[span["High"].ge(ph)] if ph is not None and r["pc"][3] else []
            dn = span.index[span["Low"].le(pl)] if pl is not None and r["pc"][4] else []
            r["pd"] = [int(up[0].strftime("%Y%m%d")) if len(up) else 0,
                       int(dn[0].strftime("%Y%m%d")) if len(dn) else 0]
        except Exception:
            continue


def scan_live_daily(syms_nse: List[str], syms_yf: List[str]) -> Optional[Dict[str, Any]]:
    """Bazaar chalte waqt: aaj ki 1D candle ABHI kis stock par band ke bahar hai.

    1D ke asli rows 3:35 PM ke baad hi bante hain -- pakki closing par. Ye
    unhe chhuta nahi aur koi alert nahi bhejta; sirf app ko ek alag list
    deta hai: "abhi band ke bahar, closing baaki". Candle chal rahi hai, to
    3:30 tak ye list badal sakti hai.

    Row: [sym, close, k, rp, pp, sb] -- k/rp/pp wahi jo `ev` mein (aaj ki
    candle ki ghatna), sb = 1/2 agar squeeze ke baad band ke bahar (buy/sell).
    Sirf wahi stock jinki aaj ki candle par kuch toota hai."""
    assert_yfinance()
    if MAX_STOCKS:
        syms_nse = syms_nse[:MAX_STOCKS]
        syms_yf = syms_yf[:MAX_STOCKS]
    now = _local_now_naive()
    today = now.normalize()
    rows: List[List[Any]] = []
    seen = 0
    for start in range(0, len(syms_yf), LIVE_BATCH):
        part_yf = syms_yf[start:start + LIVE_BATCH]
        part_nse = syms_nse[start:start + LIVE_BATCH]
        try:
            data = yf.download(
                part_yf, interval="1d", period="2y", progress=False,
                auto_adjust=False, actions=False, threads=True, group_by="ticker",
            )
        except Exception as exc:
            print(f"Live 1D: batch {start} download fail ({exc})")
            continue
        if data is None or data.empty:
            continue
        for nse, yf_sym in zip(part_nse, part_yf):
            try:
                if isinstance(data.columns, pd.MultiIndex):
                    if yf_sym not in data.columns.get_level_values(0):
                        continue
                    df = data[yf_sym]
                else:
                    df = data
                df = df.dropna(subset=["Close"])
                if len(df) < MIN_BARS_SCAN:
                    continue
                # Aaj ki candle hi nahi aayi to ye stock chhodo -- kal ki
                # band ho chuki candle ko "chal rahi" kehna jhooth hoga.
                if _to_local_naive(df.index[-1]).normalize() != today:
                    continue
                seen += 1
                sig = compute_scan_frame(df)
                if sig.empty:
                    continue
                row = feed_universe_row(nse, LIVE_TF, sig.iloc[-1])
                ev = row.get("ev") or []
                sb = row.get("sb") or []
                k, rp, pp = 0, -1, -1
                if ev and ev[0][1] == 0:
                    k, rp, pp = ev[0][2], ev[0][3], ev[0][4]
                side = sb[3] if (len(sb) >= 4 and sb[2] == 0) else 0
                if k or side:
                    rows.append([nse, row.get("close"), k, rp, pp, side])
            except Exception as exc:
                print(f"Live 1D: {nse} chhoda ({exc})")
    if not seen:
        print("Live 1D: kisi stock ki aaj ki candle nahi mili, list nahi bani.")
        return None
    print(f"Live 1D: {seen} stock dekhe, {len(rows)} abhi band ke bahar.")
    return {
        "tf": LIVE_TF,
        "day": today.strftime("%Y-%m-%d"),
        "at": now.strftime("%I:%M %p"),
        "seen": seen,
        "cols": LIVE_COLS,
        "rows": rows,
    }


def scan_ict(syms_nse: List[str], syms_yf: List[str]) -> Optional[Dict[str, Any]]:
    """ICT ke teen daily setup (ict_setups.py) -- app ke ICT tab ke liye.

    Sirf BAND ho chuki daily candle: 3:30 PM se pehle aaj ki chalti candle
    hata di jaati hai. Koi alert nahi jaata, universe rows nahi chhuta."""
    assert_yfinance()
    if MAX_STOCKS:
        syms_nse = syms_nse[:MAX_STOCKS]
        syms_yf = syms_yf[:MAX_STOCKS]
    now = _local_now_naive()
    today = now.normalize()
    closed_today = (now.hour, now.minute) >= (15, 30)
    rows: List[List[Any]] = []
    seen = 0
    last_day = None
    for start in range(0, len(syms_yf), LIVE_BATCH):
        part_yf = syms_yf[start:start + LIVE_BATCH]
        part_nse = syms_nse[start:start + LIVE_BATCH]
        try:
            data = yf.download(
                part_yf, interval="1d", period="2y", progress=False,
                auto_adjust=False, actions=False, threads=True, group_by="ticker",
            )
        except Exception as exc:
            print(f"ICT: batch {start} download fail ({exc})")
            continue
        if data is None or data.empty:
            continue
        for nse, yf_sym in zip(part_nse, part_yf):
            try:
                if isinstance(data.columns, pd.MultiIndex):
                    if yf_sym not in data.columns.get_level_values(0):
                        continue
                    df = data[yf_sym]
                else:
                    df = data
                df = df.dropna(subset=["Close"])
                if df.empty:
                    continue
                df = df.copy()
                df.index = pd.DatetimeIndex([_to_local_naive(x).normalize() for x in df.index])
                if not closed_today and df.index[-1] == today:
                    df = df.iloc[:-1]
                if df.empty:
                    continue
                seen += 1
                if last_day is None or df.index[-1] > last_day:
                    last_day = df.index[-1]
                rows.extend(ict_rows(nse, df))
            except Exception as exc:
                print(f"ICT: {nse} chhoda ({exc})")
    if not seen or last_day is None:
        print("ICT: koi data nahi mila, purani list rahegi.")
        return None
    print(f"ICT: {seen} stock dekhe, {len(rows)} setup (order/chalte/haal mein band).")
    return {
        "tf": "1D",
        "day": last_day.strftime("%Y-%m-%d"),
        "at": now.strftime("%I:%M %p"),
        "seen": seen,
        "cols": ICT_COLS,
        "rows": rows,
    }


def _scan_one(item: Tuple[str, str], groups: Dict[Tuple[str, str], List[str]]) -> Dict[str, Any]:
    """run_scanner ka ek stock -- alag process mein chal sakta hai, isliye
    global list mein kuch nahi likhta, sab lauta deta hai."""
    nse, yf_sym = item
    out: Dict[str, Any] = {k: [] for k in ("gem_intraday", "gem_higher", "price", "rsi", "both", "ha", "new", "universe")}
    stale_n = 0
    if True:
        all_fail = True
        for (interval, period), tf_list in groups.items():
            raw = fetch_base(yf_sym, interval, period, auto_adjust=False)
            if raw is None:
                _pause()
                continue
            all_fail = False

            for tf in tf_list:
                try:
                    df = _resample_ohlcv(raw, TIMEFRAMES[tf]["resample"])
                    df, live_bar = split_running_intraday(df, tf)
                    if len(df) < min_bars_for(tf):
                        continue

                    ok, stale = passes_freshness(df, tf)
                    if stale:
                        stale_n += 1
                    if not ok:
                        continue

                    sig = compute_scan_frame(df)
                    if sig.empty:
                        continue

                    last = sig.iloc[-1]
                    common = row_common(nse, tf, sig, last)
                    common["Status"] = bar_status(sig, tf)
                    common.update(historical_gem_squeeze_moves(sig, tf))
                    out["universe"].append(apply_live_bar(feed_universe_row(nse, tf, last), live_bar))

                    price_ready = bool(last.get("price_squeeze_ready", 0))
                    rsi_ready = bool(last.get("rsi_squeeze_ready", 0))
                    both_ready = price_ready and rsi_ready

                    if common.get("TF Group") == "INTRADAY":
                        if bool(last.get("gem_intraday_composite", 0)):
                            out["gem_intraday"].append(common)
                    else:
                        if common.get("Is Gem Setup", 0):
                            out["gem_higher"].append(common)

                    if price_ready and not rsi_ready:
                        out["price"].append(common)

                    if rsi_ready and not price_ready:
                        out["rsi"].append(common)

                    if both_ready:
                        out["both"].append(common)

                    if bool(last.get("ha_buy_setup", 0)) or bool(last.get("ha_sell_setup", 0)):
                        side = "BUY" if bool(last.get("ha_buy_setup", 0)) else "SELL"
                        entry = last["buy_above"] if side == "BUY" else last["sell_below"]
                        out["ha"].append(
                            {
                                **common,
                                "Side": side,
                                "Entry": round(float(entry), 2) if pd.notna(entry) else None,
                                "Entry Rule": "Buy Above HA High" if side == "BUY" else "Sell Below HA Low",
                            }
                        )

                    if bool(last.get("new_buy_setup", 0)) or bool(last.get("new_sell_setup", 0)):
                        new_side = "BUY" if bool(last.get("new_buy_setup", 0)) else "SELL"
                        out["new"].append({**common, "Side": new_side})
                except Exception as e:
                    print(f"Scan skip {nse} {tf}: {e}")

            if not _PREFETCH:
                _pause()

    out.update(nse=nse, stale=stale_n, all_fail=all_fail, days=set(RECENT_DAYS))
    return out



SCAN_WORKERS = int(os.environ.get("SCAN_WORKERS", "0") or 0) or min(4, os.cpu_count() or 1)


def _parallel_map(func, items: List[Any], desc: str):
    """Stock ek saath kai CPU par (fork: _PREFETCH ka data saath jaata hai).
    Fork na mile ya 1 CPU ho to seedha ek-ek karke."""
    if SCAN_WORKERS > 1 and len(items) > 8:
        try:
            ctx = multiprocessing.get_context("fork")
        except ValueError:
            ctx = None
        if ctx is not None:
            with ctx.Pool(SCAN_WORKERS) as pool:
                for res in tqdm(pool.imap(func, items, chunksize=4), total=len(items), desc=desc, unit="stock"):
                    yield res
            return
    for it in tqdm(items, desc=desc, unit="stock"):
        yield func(it)


def run_scanner(
    syms_nse: List[str],
    syms_yf: List[str],
    scan_timeframes: Optional[List[str]] = None,
) -> Dict[str, pd.DataFrame]:
    if MAX_STOCKS:
        syms_nse = syms_nse[:MAX_STOCKS]
        syms_yf = syms_yf[:MAX_STOCKS]

    groups = timeframe_groups(scan_timeframes or SCAN_TIMEFRAMES)
    print(f"\nGEM SETUP SCANNER | Stocks:{len(syms_yf)} | TFs:{', '.join(SCAN_TIMEFRAMES)}")
    print(
        "Gem thresholds: "
        f"Intraday SQ%/RSI-BB% >= {INTRADAY_GEM_THRESHOLD:.0f} | "
        f"Higher TF SQ%/RSI-BB% >= {HIGHER_TF_GEM_THRESHOLD:.0f}"
    )
    print(f"Visible rows require SQ% or RSI-BB% >= {MIN_VISIBLE_SQUEEZE:.0f}")
    print("Sections: Gem Intraday | Gem Higher TF | Price-BB | RSI-BB | Both | HA strong setup | New HA Squeeze Setup")
    print(f"Freshness: CHECK={CHECK_DATA_FRESHNESS} | REJECT_STALE_DATA={REJECT_STALE_DATA}")

    # App ka squeeze funnel har stock ki width chahta hai, sirf un stocks ki
    # nahi jinka alert bana. Isliye yahan har (stock, TF) ka ek chhota row
    # jama hota hai. Ye list sirf feed_export padhta hai -- outputs mein
    # daalne se Discord ise ek naya section samajh kar post karne lagta.
    ALL_SCAN_ROWS.clear()

    gem_intraday_rows: List[Dict[str, Any]] = []
    gem_higher_rows: List[Dict[str, Any]] = []
    price_rows: List[Dict[str, Any]] = []
    rsi_rows: List[Dict[str, Any]] = []
    both_rows: List[Dict[str, Any]] = []
    ha_rows: List[Dict[str, Any]] = []
    new_setup_rows: List[Dict[str, Any]] = []
    failed: List[str] = []
    stale_warned: Dict[str, int] = {}

    work = partial(_scan_one, groups=groups)
    for res in _parallel_map(work, list(zip(syms_nse, syms_yf)), "Scanning"):
        gem_intraday_rows += res["gem_intraday"]
        gem_higher_rows += res["gem_higher"]
        price_rows += res["price"]
        rsi_rows += res["rsi"]
        both_rows += res["both"]
        ha_rows += res["ha"]
        new_setup_rows += res["new"]
        ALL_SCAN_ROWS.extend(res["universe"])
        RECENT_DAYS.update(res["days"])
        if res["stale"]:
            stale_warned[res["nse"]] = res["stale"]
        if res["all_fail"]:
            failed.append(res["nse"])

    if stale_warned:
        print(f"\nFreshness note: {len(stale_warned)} stock(s) had stale candles.")
    if failed:
        print(
            f"Download failed: {', '.join(failed[:30])}"
            + (" ..." if len(failed) > 30 else "")
        )
    else:
        print("All scanner downloads OK.")

    outputs = {
        "Gem_Setup_Intraday": pd.DataFrame(gem_intraday_rows),
        "Gem_Setup_HigherTF": pd.DataFrame(visible_squeeze_rows(gem_higher_rows)),
        "Price_BB_Squeeze": pd.DataFrame(visible_squeeze_rows(price_rows)),
        "RSI_BB_Squeeze": pd.DataFrame(visible_squeeze_rows(rsi_rows)),
        "Both_Squeeze": pd.DataFrame(visible_squeeze_rows(both_rows)),
        "New_HA_Squeeze_Setup": pd.DataFrame(visible_squeeze_rows(new_setup_rows)),
    }

    print(
        "\nSignals found: "
        f"Gem Intraday={len(outputs['Gem_Setup_Intraday'])} | "
        f"Gem HigherTF={len(outputs['Gem_Setup_HigherTF'])} | "
        f"Price={len(outputs['Price_BB_Squeeze'])} | "
        f"RSI={len(outputs['RSI_BB_Squeeze'])} | "
        f"Both={len(outputs['Both_Squeeze'])} | "
        f"New Setup={len(outputs['New_HA_Squeeze_Setup'])}"
    )
    return outputs


def _cross_one(item: Tuple[str, str], groups: Dict[Tuple[str, str], List[str]]) -> Dict[str, Any]:
    """scan_rsi_cross_setup ka ek stock (alag process mein chal sakta hai)."""
    nse, yf_sym = item
    rows: List[Dict[str, Any]] = []
    universe: List[Dict[str, Any]] = []
    if True:
        for (interval, period), tf_list in groups.items():
            raw = fetch_base(yf_sym, interval, period, auto_adjust=False)
            if raw is None:
                _pause()
                continue

            for tf in tf_list:
                try:
                    df = _resample_ohlcv(raw, TIMEFRAMES[tf]["resample"])
                    df, live_bar = split_running_intraday(df, tf)
                    if len(df) < min_bars_for(tf):
                        continue

                    sig = compute_scan_frame(df, tf)
                    if sig.empty:
                        continue

                    last = sig.iloc[-1]
                    # App ke squeeze funnel ko har scan hue TF ka pura
                    # universe chahiye, sirf un stocks ka nahi jinpar cross
                    # laga. 90m/2H/4H sirf yahin scan hote hain, to inke rows
                    # kahin aur se aate hi nahi.
                    universe.append(apply_live_bar(feed_universe_row(nse, tf, last), live_bar))

                    is_buy = bool(last.get("rsi_bb_cross_buy", 0))
                    is_sell = bool(last.get("rsi_bb_cross_sell", 0))
                    if not (is_buy or is_sell):
                        continue

                    bars_ago = int(last.get("rsi_squeeze_bars_ago", 999))
                    in_window = bool(last.get("rsi_cross_squeeze_ok", 0))
                    if rsi_cross_requires_squeeze(tf) and not in_window:
                        continue

                    side = "BUY" if is_buy else "SELL"
                    common = row_common(nse, tf, sig, last)
                    rows.append({
                        **common,
                        "Side": side,
                        "Sqz Bars Ago": bars_ago if bars_ago < 999 else "",
                        "Sqz Filter": "YES" if rsi_cross_requires_squeeze(tf) else "NO",
                        "Status": bar_status(sig, tf),
                    })
                except Exception as e:
                    print(f"RSI-BB cross scan skip {nse} {tf}: {e}")

            _pause()

    return {"rows": rows, "universe": universe, "days": set(RECENT_DAYS)}


def scan_rsi_cross_setup(
    syms_nse: List[str],
    syms_yf: List[str],
    scan_timeframes: Optional[List[str]] = None,
) -> pd.DataFrame:
    """RSI-BB Cross setup -- current RSI band se bahar nikla (upar ya neeche),
    aur pichli candle ka RSI band ke andar (upper aur lower ke beech) tha.

    Intraday TFs par cross tabhi ginta hai jab RSI squeeze usi candle par
    chal raha ho, ya squeeze ko atmost RSI_CROSS_SQUEEZE_MAX_BARS candles
    hui hon. Higher TFs par filter nahi lagta (cross-only, pehle jaisa)."""
    # Sirf wahi TF jinki is run mein baari hai. Pehle har cross run saare
    # RSI_CROSS_TIMEFRAMES scan karta tha -- yaani bazaar ke dauraan har 15
    # min 1D/2D/3D/1W/1M ki ADHOORI candle par: Discord par unke cross alert
    # jaate the (16 Dec 3:15 ke run mein 1D/2D/3D/1M), aur feed ke 1D rows
    # din bhar chalti candle se badalte rehte the.
    tfs = [tf for tf in (scan_timeframes or RSI_CROSS_TIMEFRAMES) if tf in RSI_CROSS_TIMEFRAMES]
    groups = timeframe_groups(tfs)
    rows: List[Dict[str, Any]] = []

    work = partial(_cross_one, groups=groups)
    for res in _parallel_map(work, list(zip(syms_nse, syms_yf)), "RSI-BB cross scan"):
        rows += res["rows"]
        ALL_SCAN_ROWS.extend(res["universe"])
        RECENT_DAYS.update(res["days"])

    return pd.DataFrame(rows)


def scan_mid_bb_setup(syms_nse: List[str], syms_yf: List[str]) -> pd.DataFrame:
    """1D/2D/3D/1W/1M/6M par mid-BB reversal setup dhoondta hai --
    strong HA candle jo middle BB cross karke, pichli 2 candles ke
    high/low se aage nikal jaaye."""
    groups = timeframe_groups(NEW_PATTERN_TIMEFRAMES)
    rows: List[Dict[str, Any]] = []
    work = partial(_midbb_one, groups=groups)
    for res in _parallel_map(work, list(zip(syms_nse, syms_yf)), "Mid-BB scan"):
        rows += res["rows"]
        ALL_SCAN_ROWS.extend(res["universe"])
        RECENT_DAYS.update(res["days"])
    return pd.DataFrame(rows)


def _midbb_one(item: Tuple[str, str], groups: Dict[Tuple[str, str], List[str]]) -> Dict[str, Any]:
    """scan_mid_bb_setup ka ek stock (alag process mein chal sakta hai)."""
    nse, yf_sym = item
    rows: List[Dict[str, Any]] = []
    universe: List[Dict[str, Any]] = []
    if True:
        for (interval, period), tf_list in groups.items():
            raw = fetch_base(yf_sym, interval, period, auto_adjust=False)
            if raw is None:
                _pause()
                continue

            for tf in tf_list:
                try:
                    df = _resample_ohlcv(raw, TIMEFRAMES[tf]["resample"])
                    if len(df) < min_bars_for(tf):
                        continue

                    sig = compute_scan_frame(df, tf)
                    if sig.empty:
                        continue

                    last = sig.iloc[-1]
                    # 1W/1M/6M sirf isi scan se guzarte hain, to app ke
                    # funnel ka weekly/monthly data yahin se aata hai.
                    universe.append(feed_universe_row(nse, tf, last))
                    if bool(last.get("mid_bb_buy_setup", 0)) or bool(last.get("mid_bb_sell_setup", 0)):
                        side = "BUY" if bool(last.get("mid_bb_buy_setup", 0)) else "SELL"
                        common = row_common(nse, tf, sig, last)
                        rows.append({**common, "Side": side, "Status": bar_status(sig, tf)})
                except Exception as e:
                    print(f"Mid-BB scan skip {nse} {tf}: {e}")

            _pause()

    return {"rows": rows, "universe": universe, "days": set(RECENT_DAYS)}


def export_excel(outputs: Dict[str, pd.DataFrame]) -> Optional[str]:
    if not EXPORT_EXCEL:
        return None

    ts = datetime.now().strftime("%Y%m%d_%H%M")
    fn = f"gem_setup_scanner_{ts}.xlsx"
    with pd.ExcelWriter(fn, engine="openpyxl") as writer:
        summary = []
        for sheet, df in outputs.items():
            df.to_excel(writer, sheet[:31], index=False)
            summary.append({"Section": sheet, "Rows": len(df)})
        pd.DataFrame(summary).to_excel(writer, "Summary", index=False)

    print(f"Saved Excel: {fn}")
    try:
        from google.colab import files
        files.download(fn)
    except Exception:
        pass
    return fn


def main() -> None:
    print("GEM SETUP SCANNER v2")
    print(f"pandas {pd.__version__} | numpy {np.__version__}")
    print("Rules-only scanner using Pine-style SQ%, RSI-BB%, confidence, and setup logic.")

    now = _local_now_naive()
    scanned_str = now.strftime("%d %b %Y, %I:%M %p")

    # App ka "Scan abhi chalao" button workflow_dispatch ko force=true bhejta
    # hai. Baahar ka scheduler bhi workflow_dispatch maarta hai par koi input
    # nahi bhejta, to sirf is flag se pata chalta hai ki insaan ne jaan-boojh
    # kar chalaya hai. Aise run mein time guard nahi lagta aur saare TF scan
    # hote hain -- data purana hoga to freshness check khud chhod dega.
    force_scan = os.environ.get("FORCE_SCAN", "").strip().lower() in ("1", "true", "yes")
    if force_scan:
        print(f"FORCE SCAN: {now.strftime('%I:%M %p')} IST -- time guard off, saare TF.")

    if not force_scan and not in_scan_window() and not is_eod_now():
        print(
            f"Abhi {now.strftime('%I:%M %p')} IST hai -- na scan window "
            f"(9:15 AM - 4:00 PM) mein, na EOD window (3:35 PM ke baad). Kuch nahi karna."
        )
        return
    if not force_scan and is_late_eod():
        print(
            f"Abhi {now.strftime('%I:%M %p')} IST -- LATE EOD run. "
            f"Higher timeframes + Mid-BB; intraday sirf tab jab aaj ki pakki closing feed mein nahi hai."
        )

    syms_nse, syms_yf = get_universe()
    if RUN_SCANNER:
        due_tfs = timeframes_due_now()

        # Higher-TF/EOD scans (Mid-BB reversal, RSI-BB cross ka higher-TF hissa)
        # sirf do situations mein chalenge:
        #   1) Same din 3 PM ke baad (normal scheduled EOD run), YA
        #   2) Jab bhi AAP khud "Run workflow" se manually/forcefully
        #      trigger karo -- automatic (scheduled) runs mein market
        #      hours ke andar yeh baar-baar nahi chalega.
        # Agar abhi ka waqt hamare NORMAL automated-schedule slots
        # (9:15, har 15-min grid, 4 PM) mein se kisi ke paas hai, to
        # normal rules follow karo (higher-TF sirf 4 PM+). Lekin agar
        # koi "unusual" waqt pe manually chala raha hai (jo schedule
        # mein hai hi nahi), to woh clearly ek deliberate force-check
        # hai -- us case mein higher-TF bhi chala do, chahe hour kuch
        # bhi ho.
        # EOD ab SIRF waqt se tay hota hai (3:35-4:00 PM). Pehle koi bhi
        # off-schedule manual run bhi EOD force kar deta tha -- aur bahar ka
        # scheduler roz 8:30 AM par workflow_dispatch maar raha tha, jo kisi
        # known slot mein nahi aata, to subah 8:30 par hi poora higher-TF
        # scan chal jaata tha.
        is_eod_window = is_eod_now()

        mid_bb_due_tfs = NEW_PATTERN_TIMEFRAMES if is_eod_window else []
        rsi_cross_due_tfs = rsi_cross_due_now()
        if is_eod_window:
            # Din ka aakhri run (3:40 PM) -- SAB kuch scan hota hai, intraday
            # aur higher dono, chahe us waqt kisi TF ka boundary na pada ho.
            # Warna 3:40 par elapsed 385 min hota hai aur 30m/45m/1H jaise TFs
            # due hi nahi nikalte, yaani din ka aakhri look unpe milta hi nahi.
            if is_late_eod() and intraday_final_today():
                # 4 PM ke baad aaya hua EOD, aur intraday ki pakki closing
                # aaj feed mein ja chuki hai -- to sirf higher TFs.
                due_tfs = list(HIGHER_TIMEFRAMES)
                rsi_cross_due_tfs = list(RSI_CROSS_HIGHER_TFS)
            else:
                # Normal EOD, ya late EOD jisme aaj ki aakhri intraday candle
                # (3:15-3:30) abhi tak BAND hokar scan nahi hui. Din ka
                # aakhri scan aksar 3:15-3:25 par chalta hai, jab wo candle
                # chal rahi hoti hai; uske bina feed raat bhar adhoori
                # candle dikhati thi.
                due_tfs = list(dict.fromkeys(INTRADAY_TIMEFRAMES + HIGHER_TIMEFRAMES))
                rsi_cross_due_tfs = list(RSI_CROSS_TIMEFRAMES)

        if force_scan:
            # Jaan-boojh kar chalaya gaya run: sab dekho, boundary ka
            # intezaar mat karo.
            due_tfs = list(dict.fromkeys(INTRADAY_TIMEFRAMES + HIGHER_TIMEFRAMES))
            rsi_cross_due_tfs = list(RSI_CROSS_TIMEFRAMES)
            mid_bb_due_tfs = list(NEW_PATTERN_TIMEFRAMES)

        print(f"Timeframes due this run: {', '.join(due_tfs) if due_tfs else 'NONE'}")
        print(f"Mid-BB reversal due this run: {', '.join(mid_bb_due_tfs) if mid_bb_due_tfs else 'NONE'}")
        print(f"RSI-BB cross due this run: {', '.join(rsi_cross_due_tfs) if rsi_cross_due_tfs else 'NONE'}")
        if RSI_CROSS_REQUIRE_SQUEEZE:
            scope = "intraday TFs" if RSI_CROSS_SQUEEZE_INTRADAY_ONLY else "sabhi TFs"
            print(
                f"RSI-BB cross squeeze filter: ON ({scope}) -- "
                f"cross squeeze par ya uske {RSI_CROSS_SQUEEZE_MAX_BARS} candles ke andar hona chahiye "
                f"[mode: {RSI_CROSS_SQUEEZE_MODE}, localmin: {RSI_CROSS_SQUEEZE_LOCALMIN_BARS} bars "f"+{(RSI_CROSS_SQUEEZE_LOCALMIN_TOL-1)*100:.0f}%, "
                f"cross line: {RSI_CROSS_LINE}]"
            )

        if not due_tfs and not mid_bb_due_tfs and not rsi_cross_due_tfs:
            print("Koi timeframe abhi due nahi, is run mein kuch nahi karna.")
            export_status_only(scanned_str)
        else:
            try:
                prefetch(syms_yf, list(dict.fromkeys(list(due_tfs) + list(rsi_cross_due_tfs) + list(mid_bb_due_tfs))))
            except Exception as exc:
                print(f"Prefetch fail ({exc}); ek-ek karke download hoga.")
            if due_tfs:
                outputs = run_scanner(syms_nse, syms_yf, scan_timeframes=due_tfs)
            else:
                outputs = {
                    "Gem_Setup_Intraday": pd.DataFrame(),
                    "Gem_Setup_HigherTF": pd.DataFrame(),
                    "Price_BB_Squeeze": pd.DataFrame(),
                    "RSI_BB_Squeeze": pd.DataFrame(),
                    "Both_Squeeze": pd.DataFrame(),
                    "New_HA_Squeeze_Setup": pd.DataFrame(),
                }

            outputs["Mid_BB_Reversal_Setup"] = (
                scan_mid_bb_setup(syms_nse, syms_yf) if mid_bb_due_tfs else pd.DataFrame()
            )
            outputs["RSI_BB_Cross_Setup"] = (
                scan_rsi_cross_setup(syms_nse, syms_yf, rsi_cross_due_tfs) if rsi_cross_due_tfs else pd.DataFrame()
            )

            export_excel(outputs)
            export_to_google_sheet(outputs, scanned_str, due_tfs, mid_bb_due_tfs, rsi_cross_due_tfs)
            # Bazaar chalte waqt 1D ki chalti candle. 3:35 ke baad asli 1D
            # scan chalta hai, tab ye list khaali karke bheji jaati hai.
            live = None
            if LIVE_TF in due_tfs:
                live = {}
            elif in_scan_window() and not is_eod_now():
                try:
                    live = scan_live_daily(syms_nse, syms_yf)
                except Exception as exc:
                    print(f"Live 1D: poora pass fail ({exc}); purani list rahegi.")

            try:
                add_break_dates(ALL_SCAN_ROWS, syms_nse, syms_yf)
            except Exception as exc:
                print(f"Break dates fail ({exc})")

            # 12M candle din mein ek baar, EOD par (1D ke saath).
            y12 = None
            if LIVE_TF in due_tfs:
                try:
                    y12 = scan_yearly(syms_nse, syms_yf)
                except Exception as exc:
                    print(f"12M: poora pass fail ({exc}); purani list rahegi.")

            # ICT ke daily setup: 1D ke saath (EOD), aur haath se chalaye scan par.
            ict = None
            if LIVE_TF in due_tfs:
                try:
                    ict = scan_ict(syms_nse, syms_yf)
                except Exception as exc:
                    print(f"ICT: poora pass fail ({exc}); purani list rahegi.")

            # App ke index chips (Nifty 50/100/200/500/F&O). Fail = purani map.
            try:
                ix = index_membership(syms_nse)
            except Exception as exc:
                print(f"Index map fail ({exc}); purani rahegi.")
                ix = None

            write_feed(
                outputs,
                ALL_SCAN_ROWS,
                scanned_str,
                due_tfs,
                mid_bb_due_tfs,
                rsi_cross_due_tfs,
                late_eod=is_late_eod(),
                days=sorted(RECENT_DAYS, reverse=True)[:DAY_CHIPS],
                live=live,
                y12=y12,
                y6=LAST_Y6 if y12 is not None else None,
                ict=ict,
                ix=ix,
            )

    print("\nDone.")


if __name__ == "__main__":
    main()
