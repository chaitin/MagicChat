#!/usr/bin/env python3
"""One self-contained, filterable report for one frozen simulation matrix."""

import argparse
import csv
import hashlib
import importlib.util
import json
import re
import statistics
from datetime import UTC, datetime
from pathlib import Path

from rtc_telemetry import extended_summary, finite, observed, camera_role_summary
from rtc_report_labels import chinese_name, metric_label, VALUES

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("simulation_report", Path(__file__).with_name("rtc-simulation-report.py"))
simulation = importlib.util.module_from_spec(spec)
spec.loader.exec_module(simulation)

VIEWS = {
    "overview": ["worst_track_decode_fps_p5", "worst_track_presented_fps_p5", "remote_rtp_freeze_max_ratio", "all_browsers_cpu_cores_p95", "sfu_cpu_p95_cores", "generator_cpu_p95_cores"],
    "client": ["encode_fps_p5", "worst_track_decode_fps_p5", "worst_track_presented_fps_p5", "all_browsers_cpu_cores_p95", "all_browsers_rss_sum_peak_mib", "client_video_send_mbps_p95", "client_video_receive_mbps_p95"],
    "server": ["sfu_cpu_p95_cores", "sfu_memory_peak_mib", "sfu_throttled_period_ratio", "steady_sfu_incoming_mbps_p95", "steady_sfu_outgoing_mbps_p95", "db_cpu_p95_cores", "db_memory_peak_mib"],
    "generator": ["generator_min_submitted_fps", "generator_write_errors", "generator_cpu_p95_cores", "generator_quota_p95_percent", "generator_memory_peak_mib", "robot_process_cpu_mean_cores", "business_process_cpu_mean_cores"],
    "network": ["candidate_rtt_ms_p95", "video_packet_loss_max_ratio", "audio_packet_loss_max_ratio", "audio_scheduled_missing_ratio", "audio_source_subscription_lag_p95_ms", "client_audio_receive_jitter_buffer_ms_p95"],
}

STAT_FAMILIES = []
for role in ["sfu", "generator", "db"]:
    STAT_FAMILIES.extend([
        {stat: f"{role}_cpu_{stat}_cores" for stat in ["mean", "p95", "peak", "min"]},
        {stat: f"{role}_memory_{stat}_mib" for stat in ["mean", "p95", "peak", "min"]},
    ])
STAT_FAMILIES.extend([
    {stat: f"all_browsers_cpu_cores_{stat}" for stat in ["mean", "p95", "peak", "min"]},
    {stat: f"all_browsers_rss_sum_{stat}_mib" for stat in ["mean", "p95", "peak", "min"]},
    {stat: f"selected_candidate_rtt_ms_{stat}" for stat in ["mean", "p95", "peak", "min"]},
])
for stem in ["encode_fps", "decode_fps", "presented_fps_sample", "send_mbps", "receive_mbps", "steady_sfu_incoming_mbps", "steady_sfu_outgoing_mbps", "client_video_send_mbps", "client_video_receive_mbps", "client_audio_receive_jitter_buffer_ms"]:
    STAT_FAMILIES.append({stat: f"{stem}_{stat}" for stat in ["mean", "p95", "peak", "min"]})
STAT_DEFAULTS = {
    "worst_track_decode_fps_p5": "decode_fps_mean",
    "worst_track_presented_fps_p5": "presented_fps_sample_mean",
    "encode_fps_p5": "encode_fps_mean",
    "candidate_rtt_ms_p95": "selected_candidate_rtt_ms_p95",
}



def configured_24fps(manifest, capture, publish):
    if manifest.get('thumbnail_video_fps') == 5:
        return manifest.get('target_video_fps') == 24 and all(
            re.search(r'"'+quality+r'": \{ width: \d+, height: \d+, frameRate: 24 \}', capture)
            for quality in ['360p', '720p']
        ) and len(re.findall(r'maxFramerate: 24\b', publish)) == 2 and len(re.findall(r'maxFramerate: 5\b', publish)) == 1 and bool(re.search(r'width: 320, height: 180, frameRate: 5', publish))
    return manifest.get('target_video_fps') == 24 and all(
        re.search(r'"'+quality+r'": \{ width: \d+, height: \d+, frameRate: 24 \}', capture)
        for quality in ['360p', '720p', '1080p']
    ) and len(re.findall(r'maxFramerate: 24\b', publish)) == 2

def configured_15fps(manifest, capture, publish):
    return manifest.get('target_video_fps') == 15 and manifest.get('thumbnail_video_fps') == 5 and all(
        re.search(r'"'+quality+r'": \{ width: \d+, height: \d+, frameRate: 15 \}', capture)
        for quality in ['360p', '720p']
    ) and len(re.findall(r'maxFramerate: 15\b', publish)) == 2 and len(re.findall(r'maxFramerate: 5\b', publish)) == 1 and bool(re.search(r'width: 320, height: 180, frameRate: 5', publish))

def checks(row):
    rules = [("worst_track_decode_fps_p5", 27, True), ("worst_track_presented_fps_p5", 27, True), ("remote_rtp_freeze_max_ratio", .01, False), ("remote_target_dimensions_min_ratio", .95, True), ("sample_time_coverage_ratio", .99, True), ("open_to_media_ready_seconds", 120, False)]
    result = {}
    for key, threshold, minimum in rules:
        if finite(row.get(key)):
            result[key] = row[key] >= threshold if minimum else row[key] <= threshold
    for role in ["sfu", "generator", "db"]:
        if finite(row.get(f"{role}_quota_p95_percent")):
            result[f"{role}_cpu_headroom"] = row[f"{role}_quota_p95_percent"] <= 70
        if finite(row.get(f"{role}_memory_peak_mib")) and finite(row.get(f"{role}_memory_limit_mib")):
            result[f"{role}_memory_headroom"] = row[f"{role}_memory_peak_mib"] <= row[f"{role}_memory_limit_mib"]*.8
    for key in ["cleanup_active_leases", "cleanup_unconfirmed_rooms", "generator_write_errors"]:
        if finite(row.get(key)):
            result[key] = row[key] == 0
    if finite(row.get("generator_min_submitted_fps")):
        result["generator_supply"] = row["generator_min_submitted_fps"] >= 29
    if finite(row.get("observed_media_seconds")) and finite(row.get("requested_steady_seconds")):
        result["steady_duration"] = row["observed_media_seconds"] >= row["requested_steady_seconds"]-3
    return result


def layout_checks(folder, row, result, fps=24):
    """Apply the explicitly selected configured-24 policy to saved evidence."""
    for key in ["worst_track_decode_fps_p5", "worst_track_presented_fps_p5", "remote_target_dimensions_min_ratio"]:
        result.pop(key, None)
    manifest = json.loads((folder/"manifest.json").read_text())
    snapshot = folder/"source-snapshot/client/shared"
    result[f"configured_{fps}fps"] = {15: configured_15fps, 24: configured_24fps}[fps](manifest, (snapshot/"rtc-browser-media.ts").read_text(), (snapshot/"rtc-subscriptions.ts").read_text())
    result["generator_supply"] = finite(row.get("generator_min_submitted_fps")) and row["generator_min_submitted_fps"] >= fps-.5
    layout_path = folder/"browser/layout-validation.json"
    # A failed driver may stop before validating layout. Preserve its measured
    # resources and mark the missing evidence as failed instead of dropping
    # the whole row from the report.
    layout = json.loads(layout_path.read_text()) if layout_path.exists() else {}
    result["layout_main_dimensions"] = layout.get("main", 0) > 0 and layout.get("matchingMain", 0)/layout["main"] >= .95
    if row["participants"] > 2:
        result["layout_thumbnail_dimensions"] = layout.get("thumbnail", 0) > 0 and layout.get("matchingThumbnail", 0)/layout["thumbnail"] >= .95
    result["complete_driver"] = manifest.get("completed") is True and bool(manifest.get("results")) and all(item["exit_code"] == 0 for item in manifest["results"])
    return result


def collect(folder, case, fps_policy="legacy-30"):
    row, _ = simulation.load_run(folder)
    # Keep every observed browser summary field, including newly added ones.
    path = folder / "browser-summary.csv"
    if path.exists():
        with path.open() as stream:
            for key, value in next(iter(csv.DictReader(stream)), {}).items():
                if key in {"members", "quality"} or value in {"", "unsupported"}:
                    continue
                try:
                    row[key] = float(value)
                except ValueError:
                    row[key] = value
    paths = list((folder/"browser").glob("*-alice.json"))
    browser_data = json.loads(paths[0].read_text()) if paths else {}
    samples = browser_data.get("samples", [])
    row.update(extended_summary(folder, samples))
    row.update(camera_role_summary(samples, browser_data.get("presented", [])))
    row.update(repetition=case["repetition"], case_id=case["id"], exit_code=case.get("exit_code"))
    row = observed(row)
    row["checks"] = checks(row)
    if fps_policy in {"configured-24", "configured-15"}:
        row["checks"] = layout_checks(folder, row, row["checks"], int(fps_policy.split("-")[1]))
    row["failed_checks"] = [key for key, passed in row["checks"].items() if not passed]
    # A pass here describes only the listed automated checks, never release acceptance.
    required_checks = 17
    if row["status"] != "pass" or case.get("exit_code") != 0:
        row["screening"] = "invalid" if row["status"] == "invalid_environment" else "failed"
    elif row.get("generator_quota_p95_percent", 0) > 70 or row.get("generator_min_submitted_fps", 30) < (float(fps_policy.split("-")[1])-.5 if fps_policy.startswith("configured-") else 29) or row.get("generator_write_errors", 0) > 0:
        row["screening"] = "invalid"
    elif row["failed_checks"]:
        row["screening"] = "below_target"
    elif len(row["checks"]) < required_checks:
        row["screening"] = "incomplete"
    else:
        row["screening"] = "screened"
    row["report_url"] = f"../{folder.name}/report.html"
    row["raw_url"] = f"../{folder.name}/manifest.json"
    return row


def atomic(path, content):
    temporary = path.with_suffix(path.suffix+".tmp")
    temporary.write_text(content)
    temporary.replace(path)


def export_curves(output, rows):
    if not rows:
        return
    keys = ["worst_track_decode_fps_p5", "worst_track_presented_fps_p5", "remote_rtp_freeze_max_ratio", "all_browsers_cpu_cores_mean", "all_browsers_cpu_cores_peak", "all_browsers_rss_sum_peak_mib", "sfu_cpu_mean_cores", "sfu_cpu_peak_cores", "sfu_memory_peak_mib", "generator_cpu_mean_cores", "generator_cpu_peak_cores", "generator_memory_peak_mib", "client_video_receive_mbps_peak", "client_video_send_mbps_peak", "steady_sfu_outgoing_mbps_peak", "steady_sfu_incoming_mbps_peak", "selected_candidate_rtt_ms_peak", "audio_source_subscription_lag_p95_ms"]
    signature = hashlib.sha256((Path(__file__).read_text()+Path(__file__).with_name("rtc_report_labels.py").read_text()+json.dumps([{key: row.get(key) for key in ["case_id", "screening", "participants", "quality", *keys]} for row in rows], sort_keys=True)).encode()).hexdigest()
    stamp = output/"curve-data.sha256"
    if stamp.exists() and stamp.read_text() == signature and (output/"curves.svg").exists():
        return
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib import font_manager
    fonts = {font.name for font in font_manager.fontManager.ttflist}
    chinese_fonts = [name for name in ["PingFang SC", "Heiti TC", "Arial Unicode MS", "Noto Sans CJK SC", "Microsoft YaHei", "SimHei", "Songti SC"] if name in fonts]
    if not chinese_fonts:
        raise RuntimeError("生成中文曲线需要中文字体，请安装思源黑体或配置系统中文字体")
    plt.rcParams["font.sans-serif"] = chinese_fonts+["DejaVu Sans"]
    plt.rcParams["axes.unicode_minus"] = False
    titles = [metric_label(key)[0]+("（"+metric_label(key)[1].replace("ratio", "比例")+"）" if metric_label(key)[1] else "") for key in keys]
    fig, axes = plt.subplots(6, 3, figsize=(16, 23), constrained_layout=True)
    for ax, key, title in zip(axes.flat, keys, titles):
        for quality, color in [("360p", "#5167d5"), ("720p", "#15938b"), ("1080p", "#c27d22")]:
            group = [row for row in rows if row["quality"] == quality and finite(row.get(key))]
            counts = sorted({row["participants"] for row in group})
            if not counts:
                continue
            data = [[row[key] for row in group if row["participants"] == count] for count in counts]
            centers = [max(values) if "_peak" in key else statistics.median(values) for values in data]
            ax.errorbar(counts, centers, yerr=[[center-min(values) for center, values in zip(centers, data)], [max(values)-center for center, values in zip(centers, data)]], color=color, marker="o", capsize=3, label=quality)
            bad = [row for row in group if row["screening"] != "screened"]
            ax.scatter([row["participants"] for row in bad], [row[key] for row in bad], color="#bd4434", marker="x", zorder=5)
        ax.set(title=title, xlabel="参会人数", ylim=(0, None))
        ax.grid(alpha=.2)
        handles, _ = ax.get_legend_handles_labels()
        if handles:
            ax.legend(fontsize=8)
    fig.suptitle("MagicChat 本地单机完整压测矩阵 · 实测稳态窗口\n峰值取独立重复最大值，其他指标取中位数；误差线为最小至最大值，红叉表示未通过或环境无效。")
    for extension in ["svg", "png"]:
        temporary = output/f"curves.tmp.{extension}"
        fig.savefig(temporary, dpi=120)
        temporary.replace(output/f"curves.{extension}")
    plt.close(fig)
    atomic(stamp, signature)


def build(output):
    plan = json.loads((output/"matrix.json").read_text())
    rows = []
    for case in plan["cases"]:
        if case["status"] in {"completed", "failed"}:
            try:
                rows.append(collect(output.parent/case["run"], case, plan.get("fps_policy", "legacy-30")))
            except (OSError, ValueError, KeyError, TypeError) as error:
                rows.append({"case_id": case["id"], "run": case.get("run", ""), "participants": case["participants"], "quality": case["quality"], "repetition": case["repetition"], "screening": "incomplete", "failed_checks": [], "report_error": str(error), "report_url": f"{case['id']}.log", "raw_url": "matrix.json"})
    return render(output, plan, rows)


def render(output, plan, rows):
    """Regenerate presentation from measured rows without changing statistics."""
    numeric = sorted({key for row in rows for key, value in row.items() if finite(value) and key not in {"participants", "repetition", "exit_code"}})
    labels = {key: metric_label(key) for key in numeric}
    field_keys = {key for row in rows for key in row} | {key for row in rows for key in row.get("checks", {})}
    field_labels = {key: chinese_name(key) for key in field_keys}
    stats_rows = []
    for count in plan["participants"]:
        for quality in plan["qualities"]:
            group = [row for row in rows if row["participants"] == count and row["quality"] == quality]
            if not group:
                continue
            for key in numeric:
                values = [row[key] for row in group if finite(row.get(key))]
                if values:
                    stats_rows.append({"participants": count, "quality": quality, "metric": key, "n": len(values), "median": statistics.median(values), "min": min(values), "max": max(values)})
    payload = {"updated_utc": datetime.now(UTC).isoformat(), "plan": plan, "rows": rows, "metrics": labels, "views": VIEWS, "stat_families": STAT_FAMILIES, "stat_defaults": STAT_DEFAULTS, "field_labels": field_labels, "value_labels": VALUES}
    export_curves(output, rows)
    atomic(output/"results.json", json.dumps(payload, ensure_ascii=False, indent=2, allow_nan=False)+"\n")
    for name, records in [("comparison.csv", [{key: value for key, value in row.items() if not isinstance(value, (dict, list))} for row in rows]), ("repetitions.csv", stats_rows)]:
        temp = output/(name+".tmp")
        with temp.open("w") as stream:
            fields = list(dict.fromkeys(key for row in records for key in row))
            writer = csv.DictWriter(stream, fieldnames=fields)
            writer.writeheader()
            writer.writerows(records)
        temp.replace(output/name)
    for name, records in [("comparison-zh.csv", [{field_labels[key]+("（"+labels[key][1].replace("ratio", "比例")+"）" if key in labels and labels[key][1] else ""): VALUES.get(str(value), value) if isinstance(value, str) else value for key, value in row.items() if not isinstance(value, (dict, list))} for row in rows]), ("repetitions-zh.csv", [{"参会人数": row["participants"], "目标分辨率": row["quality"], "指标": labels[row["metric"]][0], "单位": labels[row["metric"]][1].replace("ratio", "比例"), "独立重复数": row["n"], "中位数": row["median"], "最低值": row["min"], "最大值": row["max"]} for row in stats_rows])]:
        temporary = output/(name+".tmp")
        with temporary.open("w", encoding="utf-8-sig", newline="") as stream:
            fields = list(dict.fromkeys(key for row in records for key in row))
            writer = csv.DictWriter(stream, fieldnames=fields)
            writer.writeheader()
            writer.writerows(records)
        temporary.replace(output/name)
    template = Path(__file__).with_name("rtc-matrix-report.html").read_text()
    # Escaping '<' also prevents closing the script element from captured text.
    serialized = json.dumps(payload, ensure_ascii=False, allow_nan=False).replace("<", "\\u003c").replace("&", "\\u0026")
    atomic(output/"report.html", template.replace("__REPORT_DATA__", serialized))
    atomic(output/"report.md", "# 本地完整矩阵重测\n\n"+f"更新于 {payload['updated_utc']}；已结束 {len(rows)}/{len(plan['cases'])} 组，批次状态 {VALUES.get(plan['status'], plan['status'])}。\n\n"+"交互报告：[report.html](report.html)；原始结果索引：[results.json](results.json)；明细：[comparison-zh.csv](comparison-zh.csv)；重复统计：[repetitions-zh.csv](repetitions-zh.csv)。\n\n"+"同一物理机，原生 Chrome DUT 与 Linux 容器；机器人固定媒体负载，使用活跃音频订阅。自动初筛与正式发布验收分别评价，真实音频听感和公网条件需要独立验证。\n")
    return payload


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    print(build(parser.parse_args().output.resolve())["updated_utc"])
