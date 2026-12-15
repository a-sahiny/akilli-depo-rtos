# Saf modüllerin host testleri: make -C tests/host
# Her test gerçek App/Src kaynağını derler; çıktı tests/host/build altında.
CC     = gcc
CFLAGS = -std=c11 -Wall -Wextra -Werror -O1 -g -I../../App/Inc -I../../App/Display
LDLIBS = -lm
SRC    = ../../App/Src
DSP    = ../../App/Display
NODE   ?= node
PY     ?= python -X utf8
# -X utf8: Python test çıktısı Windows'ta da UTF-8 (cp1254 değil); 17_01 sayfası bu çıktıyı gömer, her ortamda aynı üretilir
TESTS  = crc16_test frame_test rx_ring_test reset_record_test bringup_msg_test scene_test seis_msg_test telemetry_test task_stats_test

all: $(addprefix build/,$(TESTS)) build/crypto_test build/frames_dump build/seismic_test build/attcal_test build/qc_test build/planner_test build/reserve_test build/dispatch_test build/deadlock_test build/proto_test build/health_test build/trace_test build/belief_test build/ctrl_sil build/sysview_enc
	@for t in $(TESTS); do ./build/$$t || exit 1; done
	@./build/crypto_test build/cr_vec.txt || exit 1
	@$(NODE) test_cr_js.js build/cr_vec.txt || exit 1
	@$(PY) -I test_cr_py.py build/cr_vec.txt || exit 1
	@(./build/crypto_test && $(NODE) test_cr_js.js build/cr_vec.txt && $(PY) -I -X utf8 test_cr_py.py build/cr_vec.txt) > build/cr_ht.log || (cat build/cr_ht.log; exit 1)
	@$(NODE) test_cr_sc.js > build/cr_sc.log || (cat build/cr_sc.log; exit 1)
	@tail -n 1 build/cr_sc.log
	@$(PY) -I test_sysview_py.py build/sysview_enc build/sv || exit 1
	@./build/scene_test > build/scene_test.log || (cat build/scene_test.log; exit 1)
	@$(NODE) test_scene_js.js > build/scene_js.log || (cat build/scene_js.log; exit 1)
	@tail -n 1 build/scene_js.log
	@$(NODE) test_a18_sc.js > build/a18_sc.log || (cat build/a18_sc.log; exit 1)
	@tail -n 1 build/a18_sc.log
	@$(NODE) test_seis_js.js gen build/seis_in.bin > build/seis_gen.log || exit 1
	@./build/seismic_test build/seis_in.bin build/seis_out.txt > build/seismic_test.log || (cat build/seismic_test.log; exit 1)
	@./build/attcal_test build/seis_in.bin build/cal_out.txt > build/attcal_test.log || (cat build/attcal_test.log; exit 1)
	@$(NODE) test_seis_js.js check build/seis_in.bin build/seis_out.txt build/cal_out.txt > build/seis_js.log || (cat build/seis_js.log; exit 1)
	@cat build/seismic_test.log build/attcal_test.log build/seis_js.log | grep '^PASS [a-z]\|^PASS HT-SEIS-10\|^PASS HT-CAL-05'
	@$(NODE) test_qc_js.js gen build/qc_calls.txt build/qc_js_out.txt > build/qc_sc.log || (cat build/qc_sc.log; exit 1)
	@./build/qc_test build/qc_calls.txt build/qc_c_out.txt > build/qc_test.log || (cat build/qc_test.log; exit 1)
	@$(NODE) test_qc_js.js check build/qc_js_out.txt build/qc_c_out.txt > build/qc_js.log || (cat build/qc_js.log; exit 1)
	@cat build/qc_test.log build/qc_sc.log build/qc_js.log | grep '^PASS [a-z]\|^PASS HT-QC-11\|^PASS HT-QC-13\|^PASS HT-QC-14\|^PASS HT-QC-15\|^PASS SC-QC-05'
	@$(NODE) test_pl_js.js gen build/pl_in.txt build/pl_js_out.txt > build/pl_sc.log || (cat build/pl_sc.log; exit 1)
	@./build/planner_test build/pl_in.txt build/pl_c_out.txt > build/planner_test.log || (cat build/planner_test.log; exit 1)
	@$(NODE) test_pl_js.js check build/pl_js_out.txt build/pl_c_out.txt > build/pl_js.log || (cat build/pl_js.log; exit 1)
	@cat build/planner_test.log build/pl_sc.log build/pl_js.log | grep '^PASS [a-z]\|^PASS HT-PL-08\|^PASS SC-PL-10'
	@$(NODE) test_rs_js.js gen build/rs_calls.txt build/rs_js_out.txt > build/rs_sc.log || (cat build/rs_sc.log; exit 1)
	@./build/reserve_test build/rs_calls.txt build/rs_c_out.txt > build/reserve_test.log || (cat build/reserve_test.log; exit 1)
	@$(NODE) test_rs_js.js check build/rs_js_out.txt build/rs_c_out.txt > build/rs_js.log || (cat build/rs_js.log; exit 1)
	@cat build/reserve_test.log build/rs_sc.log build/rs_js.log | grep '^PASS [a-z]\|^PASS HT-RS-16\|^PASS SC-RS-10'
	@$(NODE) test_dp_js.js gen build/dp_calls.txt build/dp_js_out.txt > build/dp_sc.log || (cat build/dp_sc.log; exit 1)
	@./build/dispatch_test build/dp_calls.txt build/dp_c_out.txt > build/dispatch_test.log || (cat build/dispatch_test.log; exit 1)
	@$(NODE) test_dp_js.js check build/dp_js_out.txt build/dp_c_out.txt > build/dp_js.log || (cat build/dp_js.log; exit 1)
	@cat build/dispatch_test.log build/dp_sc.log build/dp_js.log | grep '^PASS dispatch_test\|^PASS HT-DP-12\|^PASS HT-DP-16\|^PASS HT-DP-18\|^PASS HT-DP-20\|^PASS SC-DP-07\|^PASS SC-DP-08'
	@$(NODE) test_dl_js.js gen build/dl_calls.txt build/dl_js_out.txt > build/dl_sc.log || (cat build/dl_sc.log; exit 1)
	@./build/deadlock_test build/dl_calls.txt build/dl_c_out.txt > build/deadlock_test.log || (cat build/deadlock_test.log; exit 1)
	@$(NODE) test_dl_js.js check build/dl_js_out.txt build/dl_c_out.txt > build/dl_js.log || (cat build/dl_js.log; exit 1)
	@cat build/deadlock_test.log build/dl_sc.log build/dl_js.log | grep '^PASS deadlock_test\|^PASS HT-DL-12\|^PASS SC-DL-05\|^PASS SC-DL-06'
	@$(NODE) test_pr_js.js gen build/pr_stream.txt build/pr_js_out.txt > build/pr_sc.log || (cat build/pr_sc.log; exit 1)
	@./build/proto_test build/pr_stream.txt build/pr_c_out.txt > build/proto_test.log || (cat build/proto_test.log; exit 1)
	@$(NODE) test_pr_js.js check build/pr_js_out.txt build/pr_c_out.txt > build/pr_js.log || (cat build/pr_js.log; exit 1)
	@cat build/proto_test.log build/pr_js.log | grep '^PASS proto_test\|^PASS HT-PR-12'
	@$(NODE) test_hp_js.js gen build/hp_calls.txt build/hp_js_out.txt > build/hp_sc.log || (cat build/hp_sc.log; exit 1)
	@./build/health_test build/hp_calls.txt build/hp_c_out.txt > build/health_test.log || (cat build/health_test.log; exit 1)
	@$(NODE) test_hp_js.js check build/hp_js_out.txt build/hp_c_out.txt > build/hp_js.log || (cat build/hp_js.log; exit 1)
	@cat build/health_test.log build/hp_js.log | grep '^PASS health_test\|^PASS HT-HP-21'
	@$(NODE) test_tr_js.js gen build/tr_ops.txt build/tr_js_out.txt > build/tr_sc.log || (cat build/tr_sc.log; exit 1)
	@./build/trace_test build/tr_ops.txt build/tr_c_out.txt > build/trace_test.log || (cat build/trace_test.log; exit 1)
	@$(NODE) test_tr_js.js check build/tr_js_out.txt build/tr_c_out.txt > build/tr_js.log || (cat build/tr_js.log; exit 1)
	@cat build/trace_test.log build/tr_js.log | grep '^PASS trace_test\|^PASS HT-TR-07'
	@$(NODE) test_bf_js.js gen build/bf_calls.txt build/bf_js_out.txt > build/bf_sc.log || (cat build/bf_sc.log; exit 1)
	@./build/belief_test build/bf_calls.txt build/bf_c_out.txt > build/belief_test.log || (cat build/belief_test.log; exit 1)
	@$(NODE) test_bf_js.js check build/bf_js_out.txt build/bf_c_out.txt > build/bf_js.log || (cat build/bf_js.log; exit 1)
	@cat build/belief_test.log build/bf_js.log | grep '^PASS belief_test\|^PASS HT-RC-09'
	@$(NODE) test_sil.js build/ctrl_sil > build/sil.log || (cat build/sil.log; exit 1)
	@cat build/sil.log
	@$(NODE) test_sil.js build/ctrl_sil --lat 20 > build/sil_lat.log || (cat build/sil_lat.log; exit 1)
	@sed 's/^PASS SIL/PASS SIL(20 ms gecikme)/' build/sil_lat.log | cut -c1-120
	@$(NODE) test_sil.js build/ctrl_sil --det --only SIL-01,SIL-08,SIL-13 > build/det.log || (cat build/det.log; exit 1)
	@cut -c1-150 build/det.log
	@$(NODE) test_quake_phys.js > build/qp.log || (cat build/qp.log; exit 1)
	@cut -c1-160 build/qp.log
	@$(PY) ../../tools/html/build.py --check 19 || (echo "19_Algoritmalar sayfalari guncel degil: python tools/html/build.py"; exit 1)
	@$(PY) -I test_pc_protocol.py build/frames_dump || exit 1
	@$(PY) -I test_bringup_script.py > build/bringup_script.log || (cat build/bringup_script.log; exit 1)
	@tail -n 1 build/bringup_script.log
	@echo "ALL HOST TESTS PASS"

build/crc16_test: crc16_test.c $(SRC)/crc16.c
build/task_stats_test: task_stats_test.c $(SRC)/task_stats.c
build/frame_test: frame_test.c $(SRC)/frame.c $(SRC)/crc16.c
build/rx_ring_test: rx_ring_test.c $(SRC)/rx_ring.c
build/reset_record_test: reset_record_test.c $(SRC)/reset_record.c $(SRC)/crc16.c
build/bringup_msg_test: bringup_msg_test.c $(SRC)/bringup_msg.c
build/seis_msg_test: seis_msg_test.c $(SRC)/seis_msg.c
build/reserve_test: reserve_test.c $(SRC)/reserve.c $(SRC)/world.c $(SRC)/depot_map.c
build/scene_test: scene_test.c $(DSP)/scene.c $(DSP)/gfx_ops.c $(DSP)/display_gen.c
build/frames_dump: frames_dump.c $(SRC)/bringup_msg.c $(SRC)/frame.c $(SRC)/crc16.c $(SRC)/seis_msg.c $(SRC)/seismic.c
build/seismic_test: seismic_test.c $(SRC)/seismic.c
build/attcal_test: attcal_test.c $(SRC)/attitude.c $(SRC)/seismic.c
build/qc_test: qc_test.c $(SRC)/quake_ctrl.c $(SRC)/planner.c $(SRC)/depot_map.c
build/planner_test: planner_test.c $(SRC)/planner.c $(SRC)/depot_map.c
build/dispatch_test: dispatch_test.c world_fix.h $(SRC)/dispatch.c $(SRC)/planner.c $(SRC)/reserve.c $(SRC)/world.c $(SRC)/depot_map.c
build/deadlock_test: deadlock_test.c world_fix.h $(SRC)/deadlock.c $(SRC)/planner.c $(SRC)/reserve.c $(SRC)/world.c $(SRC)/depot_map.c
build/proto_test: proto_test.c $(SRC)/protocol.c $(SRC)/dedup.c $(SRC)/frame.c $(SRC)/crc16.c
build/health_test: health_test.c $(SRC)/health_policy.c $(SRC)/link_policy.c
build/trace_test: trace_test.c $(SRC)/trace.c $(SRC)/lat.c
build/belief_test: belief_test.c world_fix.h $(SRC)/belief.c $(SRC)/reconcile.c $(SRC)/world.c $(SRC)/reserve.c $(SRC)/planner.c $(SRC)/depot_map.c
build/telemetry_test: telemetry_test.c $(SRC)/telemetry.c $(DSP)/scene.c $(DSP)/gfx_ops.c $(DSP)/display_gen.c $(SRC)/ctrl_core.c $(SRC)/protocol.c $(SRC)/dedup.c $(SRC)/frame.c $(SRC)/crc16.c $(SRC)/belief.c $(SRC)/reconcile.c $(SRC)/world.c $(SRC)/reserve.c $(SRC)/planner.c $(SRC)/dispatch.c $(SRC)/deadlock.c $(SRC)/quake_ctrl.c $(SRC)/link_policy.c $(SRC)/trace.c $(SRC)/depot_map.c
MBED   = ../../App/Vendor/mbedtls/aes.c ../../App/Vendor/mbedtls/gcm.c ../../App/Vendor/mbedtls/cipher.c ../../App/Vendor/mbedtls/cipher_wrap.c ../../App/Vendor/mbedtls/platform.c ../../App/Vendor/mbedtls/platform_util.c
# HT-SVW-01: SystemView çözücüsü (tests/hil/sysview_uart.py) gerçek SEGGER kodlayıcısına karşı; host ayarları sysview_host.
# -Wno-pointer-to-int-cast: SEGGER yığın olayları işaretçiyi U32'ye çevirir; 64 bit host'a özgü, 32 bit kartta yok.
build/sysview_enc: sysview_enc.c ../../App/Vendor/segger/SEGGER_SYSVIEW.c ../../App/Vendor/segger/SEGGER_RTT.c
	@mkdir -p build
	$(CC) -std=c11 -Wall -Wextra -Werror -Wno-pointer-to-int-cast -O1 -DAPP_SYSVIEW=1 -Isysview_host -I../../App/Inc -I../../App/Vendor/segger -o $@ $(filter %.c,$^) $(LDLIBS)

build/crypto_test: crypto_test.c $(SRC)/link_sec.c $(SRC)/frame.c $(SRC)/crc16.c $(MBED)
	@mkdir -p build
	$(CC) $(CFLAGS) -DLS_POOL_N=24U -o $@ $(filter %.c,$^) $(LDLIBS)
build/ctrl_sil: ctrl_sil.c $(SRC)/link_sec.c $(MBED) $(SRC)/ctrl_core.c $(SRC)/protocol.c $(SRC)/dedup.c $(SRC)/frame.c $(SRC)/crc16.c $(SRC)/belief.c $(SRC)/reconcile.c $(SRC)/world.c $(SRC)/reserve.c $(SRC)/planner.c $(SRC)/dispatch.c $(SRC)/deadlock.c $(SRC)/quake_ctrl.c $(SRC)/link_policy.c $(SRC)/trace.c $(SRC)/depot_map.c

build/%:
	@mkdir -p build
	$(CC) $(CFLAGS) -o $@ $(filter %.c,$^) $(LDLIBS)

clean:
	rm -rf build

.PHONY: all clean
