"""Chart: average path of monthly top-50 vs bottom-50 vs all stocks. Usage: python plot_leaders.py <leaders.json> <losers.json> <out.png>"""
import json, sys
import numpy as np
import matplotlib; matplotlib.use("Agg"); import matplotlib.pyplot as plt
from matplotlib import font_manager
font_manager.fontManager.addfont("/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc")
plt.rcParams["font.family"] = "WenQuanYi Zen Hei"; plt.rcParams["axes.unicode_minus"] = False
W, B = json.load(open(sys.argv[1]))["month"]["path"], json.load(open(sys.argv[2]))["month"]["path"]
pc = lambda v: (np.array(v) - 1) * 100
fig, ax = plt.subplots(1, 2, figsize=(12, 4.5), dpi=150)
x = np.arange(-60, 1)
ax[0].plot(x, pc(W["pre_top"]), color="#c0392b", lw=2, label="當月漲幅前50名")
ax[0].plot(x, pc(B["pre_top"]), color="#2471a3", lw=2, label="當月跌幅前50名")
ax[0].plot(x, pc(W["pre_pool"]), color="#7f8c8d", lw=2, label="全部股票")
ax[0].set_title("月初之前 60 個交易日（中位數路徑，月初 = 0%）"); ax[0].set_xlabel("交易日（0 = 上月最後一天）"); ax[0].set_ylabel("%"); ax[0].legend(fontsize=8); ax[0].grid(alpha=.3)
x2 = np.arange(0, 24)
ax[1].plot(x2, pc(W["top"]), color="#c0392b", lw=2, label="當月漲幅前50名")
ax[1].plot(x2, pc(B["top"]), color="#2471a3", lw=2, label="當月跌幅前50名")
ax[1].plot(x2, pc(W["pool"]), color="#7f8c8d", lw=2, label="全部股票")
ax[1].set_title("月內走勢（平均）"); ax[1].set_xlabel("月內第幾個交易日"); ax[1].legend(fontsize=8); ax[1].grid(alpha=.3)
plt.tight_layout(); plt.savefig(sys.argv[3])
