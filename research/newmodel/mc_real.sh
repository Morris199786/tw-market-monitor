#!/bin/bash
cd /home/user/tw-market-monitor
B='"cool":10,"cool_miss":0,"guard_merge":true,"jump_th":0,"vol_cap":0.05'
run() { RAW=1 CAPITAL=6000000 EXTRA="$2" ONLY=both_600 python3 research/newmodel/robust_mc.py /tmp/nm/dev_fix.npz data/master.json /tmp/nm/real_$1.json 150 > /tmp/nm/real_$1.log 2>&1; }
run v2n_s1 "{$B,\"slip\":0.001}" &
run v2n_s2 "{$B,\"slip\":0.002}" &
run v3_s1 "{\"rm\":{\"mom_w\":0.5,\"same_exit\":true},$B,\"slip\":0.001}" &
run v3_s2 "{\"rm\":{\"mom_w\":0.5,\"same_exit\":true},$B,\"slip\":0.002}" &
wait; echo done > /tmp/nm/real_done
