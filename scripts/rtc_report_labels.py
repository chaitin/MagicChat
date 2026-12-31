"""Chinese presentation names; machine-readable measurement keys stay stable."""

import re

STATS = {"mean": "平均值", "p95": "第95百分位", "p50": "中位数", "p5": "第5百分位", "peak": "峰值", "min": "最低值", "max": "最大值", "delta": "窗口增量"}
UNITS = {"cores": "核", "mib": "MiB", "gib": "GiB", "bytes": "字节", "ms": "毫秒", "seconds": "秒", "percent": "%", "ratio": "ratio", "fps": "帧/秒", "mbps": "兆比特/秒", "pps": "包/秒", "count": "次", "pages": "页"}

# These names describe the original counter, including its measurement boundary.
NAMES = {
    "client_camera_main_decode_fps": "客户端主画面解码帧率",
    "client_camera_thumbnail_decode_fps": "客户端小窗口解码帧率",
    "client_camera_main_presented_fps": "客户端主画面观看帧率",
    "client_camera_thumbnail_presented_fps": "客户端小窗口观看帧率",
    "client_camera_main_receive_mbps": "客户端主画面接收带宽",
    "client_camera_thumbnail_receive_mbps": "客户端小窗口接收带宽",
    "post_leave_max_seconds": "离会清理等待上限", "cleanup_observation_completed": "离会清理确认完成",
    "configured_24fps": "采集与编码配置24帧", "configured_15fps": "采集与编码配置15帧", "layout_main_dimensions": "主画面分辨率", "layout_thumbnail_dimensions": "小窗口分辨率", "complete_driver": "测试完整结束",
    "run": "运行目录", "case_id": "运行编号", "participants": "参会人数", "repetition": "重复轮次", "quality": "目标分辨率", "user": "测试用户", "status": "脚本结果", "screening": "自动初筛结果", "exit_code": "脚本退出码", "checks": "门槛检查", "failed_checks": "未达门槛项", "report_url": "逐组报告", "raw_url": "原始环境清单", "report_error": "报告生成错误",
    "codec": "媒体编码格式", "capture_dimensions": "实际采集尺寸", "observed_dimensions": "实际接收尺寸", "send_dimensions": "实际发送尺寸", "send_target_dimensions_ratio": "发送目标尺寸时间占比", "send_quality_limitation_reasons": "发送画质受限原因",
    "worst_track_decode_fps": "最差轨道解码帧率", "worst_track_decode_fps_10s": "最差连续10秒解码帧率", "worst_track_presented_fps": "最差轨道呈现帧率", "remote_rtp_freeze_max_ratio": "远端轨道冻结最高占比", "remote_target_dimensions_min_ratio": "远端目标尺寸最低时间占比", "encode_fps": "编码帧率", "decode_fps": "远端逐轨解码帧率", "presented_fps_sample": "远端逐轨呈现采样帧率", "presented_fps_min": "最低轨道呈现平均帧率", "send_mbps": "视频发送带宽", "receive_mbps": "视频接收带宽", "presented_longest_gap_ms": "最长呈现间隔", "max_observed_freeze_ratio": "呈现冻结最高占比", "remote_video_tracks": "远端视频轨道数", "remote_audio_tracks": "远端音频轨道数",
    "sample_count": "媒体采样数", "observed_seconds": "媒体实际采样跨度", "observed_media_seconds": "实际媒体采样跨度", "sample_time_coverage_ratio": "媒体采样时间覆盖率", "max_sample_gap_seconds": "最大媒体采样间隔", "resource_sample_count": "资源采样数", "resource_time_coverage_ratio": "资源采样时间覆盖率", "resource_max_sample_gap_seconds": "资源最大采样间隔", "sfu_metric_interval_count": "媒体转发服务有效差分区间数",
    "all_browsers_cpu_cores": "浏览器进程树处理器用量", "all_browsers_rss_sum": "浏览器进程树驻留内存合计", "candidate_rtt_ms": "候选链路往返时延", "selected_candidate_rtt_ms": "选中链路往返时延", "selected_ice_paths": "选中连接路径",
    "audio_active_concealment_ratio": "活跃发言窗口音频掩蔽率", "audio_active_non_silent_concealment_ratio": "活跃发言窗口非静音掩蔽率", "audio_concealment_max_ratio": "全窗口音频最大掩蔽率", "audio_desired_microphones": "期望麦克风订阅路数", "audio_jitter_ms": "音频抖动", "audio_packet_loss_max_ratio": "音频最大丢包率", "video_packet_loss_max_ratio": "视频最大丢包率", "video_jitter_ms": "视频抖动",
    "audio_scheduled_concealment_ratio": "源时钟内部发言音频掩蔽率", "audio_scheduled_missing_ratio": "源时钟内部发言缺包率", "audio_scheduled_non_silent_concealment_ratio": "源时钟内部发言非静音掩蔽率", "audio_scheduled_speech_seconds": "源时钟内部发言累计时长", "audio_source_discovery_lag": "源发言至发现时延", "audio_source_subscription_lag": "源发言至订阅就绪时延", "audio_source_subscription_unready_episodes": "整段未订阅就绪的发言次数", "audio_speaker_missing_ratio": "发言人窗口缺包率", "audio_speaker_missing_seconds": "发言人窗口缺包时长", "audio_speaker_seconds": "发言人窗口累计时长", "audio_speaker_signal_ratio": "发言人有效音频覆盖率", "audio_speakers_observed": "观察到的发言人数", "audio_subscription_lag": "音频订阅切换时延", "audio_vad_tail_seconds": "发言状态与源静默重叠估算时长",
    "baseline_seconds": "入会前观察时长", "warmup_seconds": "预热时长", "post_leave_seconds": "离会后观察时长", "requested_steady_seconds": "计划稳态时长", "steady_duration": "稳态时长门槛", "join_timeout_seconds": "入会超时预算", "open_to_media_ready_seconds": "打开至媒体就绪时长", "robot_join_seconds": "机器人入会时长", "robot_join_timing": "机器人入会计时口径",
    "admission_batch_mean_ms": "准入检查批次平均耗时", "admission_batches_per_second": "准入检查批次速率", "admission_monitor_sha256": "准入监控源码摘要", "admission_source_sha256": "准入检查源码摘要", "cleanup_active_leases": "离会后活动租约数", "cleanup_unconfirmed_rooms": "离会后未确认房间数",
    "batch_size": "批量发送报文数", "batch_flush_ms": "批量发送刷新间隔", "batch_wakeup_patch": "批量发送唤醒补丁摘要", "browser_executable": "浏览器可执行文件", "browser_user_agent": "浏览器版本标识", "business_process_cpu_mean_cores": "业务进程处理器平均用量", "business_process_id": "业务进程编号", "robot_process_cpu_mean_cores": "机器人进程处理器平均用量", "robot_process_id": "机器人进程编号",
    "delay_ms": "注入单向延迟", "loss_percent": "注入随机丢包率", "docker_vm_cpu_count": "容器虚拟机处理器数", "docker_vm_memory_mib": "容器虚拟机内存", "dut_capture_sha256": "被测客户端采集素材摘要", "dut_headed": "被测客户端使用可见窗口", "dut_video_frames_encoded_delta": "被测客户端编码帧增量", "diagnose_generator_at_members": "发生器入会诊断触发人数", "diagnose_sfu_at_members": "转发服务入会诊断触发人数", "diagnostic_activity": "诊断活动", "profile_browser": "浏览器性能分析已开启", "profile_generator": "发生器性能分析已开启", "profile_sfu": "转发服务性能分析已开启",
    "robot_audio_scene": "机器人发言场景", "robot_audio_sha256": "机器人音频素材摘要", "robot_audio_subscriptions": "机器人音频订阅策略", "robot_codec_profile": "机器人编码能力配置", "robot_codec_sdk_patch": "机器人编码能力补丁摘要", "robot_join_concurrency": "机器人并发入会数", "robot_peer_connection": "机器人连接模式", "robot_process": "机器人进程部署方式", "robot_rtp_count": "机器人媒体包计数方式", "robot_udp_read_buffer_kib": "机器人数据报接收缓冲配置", "robot_video_sha256": "机器人视频素材摘要", "robot_webrtc_mode": "机器人实时通信依赖模式", "robot_webrtc_patch": "机器人实时通信补丁摘要", "audio_fixture": "音频素材",
    "cpu": "处理器用量", "cpu_headroom": "处理器余量门槛", "cpu_limit": "处理器配额", "memory_headroom": "内存余量门槛", "memory_limit": "容器内存配额", "memory": "容器内存用量", "quota": "处理器配额使用率", "cgroup_cpu": "控制组处理器用量", "container_samples": "容器资源采样数", "throttled_period_ratio": "处理器限流周期占比", "throttled_seconds": "处理器累计限流时长", "supply": "发生器供帧门槛", "min_submitted_fps": "机器人最低提交帧率", "write_errors": "机器人媒体写错误数",
    "image": "服务镜像", "image_id": "服务镜像摘要", "patch": "服务补丁摘要", "fmtp_patch": "编码格式参数缓存补丁摘要", "speaker_discovery_patch": "房间发言人发现补丁摘要", "speaker_update_ms": "发言状态更新周期", "udp_ports": "数据报复用端口数", "go_maxprocs": "运行时并行处理器配置", "go_memory_limit": "运行时软内存预算配置", "runtime_memory_limit": "运行时实际软内存预算", "sampled_online": "采样在线人数", "metric_interval_count": "有效指标差分区间数",
    "stage_allocated_gib": "入会阶段累计分配内存", "stage_cpu_mean_cores": "入会阶段处理器平均用量", "stage_end_online": "入会阶段结束在线人数", "stage_start_online": "入会阶段起始在线人数", "stage_gc_cycles": "入会阶段垃圾回收次数", "stage_seconds": "入会阶段时长", "admission_cpu": "入会阶段处理器用量", "admission_memory": "入会阶段容器内存", "steady_sfu_cpu_cores": "稳态转发服务进程处理器用量", "steady_sfu_incoming_mbps": "稳态转发服务媒体入口带宽", "steady_sfu_outgoing_mbps": "稳态转发服务媒体出口带宽", "video_screening": "视频初筛结果",
    "host_test_browser_cpu_cores": "宿主测试浏览器处理器用量", "host_virtual_machines_cpu_cores": "宿主虚拟机处理器用量", "host_docker_backend_cpu_cores": "宿主容器后端处理器用量", "host_other_processes_cpu_cores": "宿主其他进程处理器用量", "compressions_pages": "压缩页数", "decompressions_pages": "解压页数", "swapins_pages": "交换读入页数", "swapouts_pages": "交换写出页数",
    "client_long_tasks_count": "客户端长任务次数", "client_long_tasks_dropped_entries": "客户端长任务记录溢出数", "client_long_tasks_total_ms": "客户端长任务累计耗时", "client_long_tasks_ms": "客户端长任务耗时", "client_page_jsHeapSizeLimit": "客户端脚本堆容量上限", "client_page_totalJSHeapSize": "客户端脚本堆已分配内存", "client_page_usedJSHeapSize": "客户端脚本堆已使用内存",
    "go_gc_duration_seconds_count": "垃圾回收次数", "go_gc_duration_seconds_sum": "垃圾回收累计暂停时长", "go_goroutines": "协程数", "go_memstats_alloc_bytes_total": "运行时累计分配字节数", "go_memstats_heap_alloc_bytes": "运行时堆已分配内存", "go_memstats_heap_inuse_bytes": "运行时堆使用内存", "go_memstats_heap_objects": "运行时堆对象数", "go_memstats_stack_inuse_bytes": "运行时栈使用内存", "process_cpu_seconds_total": "进程累计处理器时间", "process_open_fds": "进程打开文件描述符数", "process_resident_memory_bytes": "进程驻留内存", "process_virtual_memory_bytes": "进程虚拟内存",
    "memory_current": "控制组当前内存", "memory_peak": "控制组历史内存峰值", "pids_current": "控制组当前任务数", "pid1_FDSize": "容器主进程文件描述符表容量", "pid1_Threads": "容器主进程线程数", "pid1_VmHWM": "容器主进程驻留内存历史峰值", "pid1_VmRSS": "容器主进程驻留内存", "pid1_VmSize": "容器主进程虚拟内存", "pid1_VmSwap": "容器主进程交换内存",
    "connections": "连接数", "active_connections": "活动连接数", "waiting_connections": "等待锁的连接数", "database_numbackends": "数据库后端连接数", "database_xact_commit": "事务提交数", "database_xact_rollback": "事务回滚数", "database_blks_read": "磁盘读取块数", "database_blks_hit": "共享缓冲命中块数", "database_tup_returned": "返回行数", "database_tup_fetched": "获取行数", "database_tup_inserted": "插入行数", "database_tup_updated": "更新行数", "database_tup_deleted": "删除行数", "database_conflicts": "恢复冲突数", "database_temp_files": "临时文件数", "database_temp_bytes": "临时文件字节数", "database_deadlocks": "死锁数", "database_blk_read_time": "块读取累计耗时", "database_blk_write_time": "块写入累计耗时",
    "udp_sockets_before": "稳态前数据报套接字数", "udp_rcvbuf_min_bytes": "套接字最小接收缓冲", "udp_rcvbuf_max_bytes": "套接字最大接收缓冲",
}

MEMORY = {
    "active_anon": "活跃匿名内存", "active_file": "活跃文件缓存", "anon": "匿名内存", "anon_thp": "匿名透明大页内存", "file": "文件缓存", "file_dirty": "文件脏页内存", "file_mapped": "文件映射内存", "file_thp": "文件透明大页内存", "file_writeback": "文件回写内存", "inactive_anon": "非活跃匿名内存", "inactive_file": "非活跃文件缓存", "kernel": "内核内存", "kernel_stack": "内核栈内存", "pagetables": "页表内存", "percpu": "每处理器内存", "pgactivate": "页面激活次数", "pgdeactivate": "页面停用次数", "pgfault": "缺页次数", "pglazyfree": "延迟释放页面数", "pglazyfreed": "已延迟释放页面数", "pgmajfault": "主缺页次数", "pgrefill": "回填页面数", "pgscan": "扫描页面数", "pgsteal": "回收页面数", "pgdemote": "内存分层降级页面数", "pswpin": "交换读入页面数", "pswpout": "交换写出页面数", "sec_pagetables": "次级页表内存", "shmem": "共享内存", "shmem_thp": "共享透明大页内存", "slab": "内核对象缓存", "slab_reclaimable": "可回收内核对象缓存", "slab_unreclaimable": "不可回收内核对象缓存", "sock": "套接字缓冲内存", "swapcached": "交换缓存内存", "swpin_zero": "零页交换读入次数", "swpout_zero": "零页交换写出次数", "thp_collapse_alloc": "透明大页合并分配次数", "thp_fault_alloc": "透明大页缺页分配次数", "thp_swpout": "透明大页交换写出次数", "thp_swpout_fallback": "透明大页交换写出回退次数", "unevictable": "不可驱逐内存", "vmalloc": "内核虚拟分配内存", "workingset_activate_anon": "匿名工作集激活次数", "workingset_activate_file": "文件工作集激活次数", "workingset_nodereclaim": "工作集节点回收次数", "workingset_refault_anon": "匿名工作集再次缺页次数", "workingset_refault_file": "文件工作集再次缺页次数", "workingset_restore_anon": "匿名工作集恢复次数", "workingset_restore_file": "文件工作集恢复次数", "zswap": "交换压缩池内存", "zswapped": "压缩池对应原始内存", "zswpin": "压缩池交换读入次数", "zswpout": "压缩池交换写出次数", "zswpwb": "压缩池回写次数",
}
for key, title in list(MEMORY.items()):
    if key in {"pgscan", "pgsteal", "pgdemote"}:
        for suffix, qualifier in [("direct", "直接回收"), ("khugepaged", "大页整理线程"), ("kswapd", "后台回收线程"), ("proactive", "主动回收")]:
            MEMORY[key+"_"+suffix] = qualifier+" · "+title
NAMES.update({"memory_stat_"+key: "控制组"+title for key, title in MEMORY.items()})
NAMES.update({"memory_events_"+key: title for key, title in {"high": "内存高水位限流次数", "low": "内存低水位保护不足次数", "max": "内存硬上限触发次数", "oom": "内存耗尽事件数", "oom_kill": "内存耗尽杀进程次数", "oom_group_kill": "内存耗尽杀进程组次数", "sock_throttled": "套接字内存限流次数"}.items()})
NAMES.update({"udp_"+key: "数据报"+title for key, title in {"IgnoredMulti": "忽略多播包数", "InCsumErrors": "接收校验错误数", "InDatagrams": "接收包数", "InErrors": "接收错误数", "MemErrors": "内存分配错误数", "NoPorts": "目标端口不存在次数", "OutDatagrams": "发送包数", "RcvbufErrors": "接收缓冲错误数", "SndbufErrors": "发送缓冲错误数"}.items()})
NAMES.update({"runtime_"+key: title for key, title in {"/cpu/classes/gc/total:cpu-seconds": "垃圾回收累计处理器时间", "/gc/cycles/total:gc-cycles": "运行时垃圾回收次数", "/gc/gomemlimit:bytes": "运行时软内存预算", "/gc/heap/live:bytes": "运行时存活堆内存", "/memory/classes/heap/objects:bytes": "运行时堆对象内存", "/memory/classes/heap/released:bytes": "运行时已归还堆内存", "/memory/classes/heap/stacks:bytes": "运行时堆栈内存", "/memory/classes/total:bytes": "运行时内存总量"}.items()})

PREFIXES = {
    "client_audio_receive_": "客户端音频接收 · ", "client_audio_send_": "客户端音频发送 · ", "client_video_receive_": "客户端视频接收 · ", "client_video_send_": "客户端视频发送 · ",
    "admission_host_": "入会阶段宿主 · ", "steady_host_": "稳态宿主 · ", "steady_": "稳态 · ", "sfu_": "媒体转发服务 · ", "generator_": "发生器 · ", "db_": "数据库 · ",
}
NAMES.update({"mbps": "带宽", "pps": "包速率", "dropped_fps": "丢弃帧速率", "nack_per_second": "重传请求速率", "pli_per_second": "关键帧请求速率", "fir_per_second": "完整帧请求速率", "retransmit_mbps": "重传带宽", "decode_ms_per_frame": "逐帧解码耗时", "encode_ms_per_frame": "逐帧编码耗时", "processing_ms_per_frame": "逐帧处理耗时", "jitter_buffer_ms": "抖动缓冲平均等待时长", "jitter_ms": "抖动"})
NAMES.update({"incoming": "媒体入口带宽", "outgoing": "媒体出口带宽"})
NAMES.update({f"memory_{stat}_mib": "容器内存用量 · "+title for stat, title in STATS.items()})


def chinese_name(key):
    if key in NAMES:
        return NAMES[key]
    # Namespace first: suffixes such as memory_events_max are counter names,
    # not a maximum statistic.
    for prefix, title in PREFIXES.items():
        if key.startswith(prefix):
            return title+chinese_name(key[len(prefix):])
    pressure = re.fullmatch(r"(cpu|memory|io)_pressure_(some|full)_(avg10|avg60|avg300|total)(.*)", key)
    if pressure:
        resource, kind, period, suffix = pressure.groups()
        title = {"cpu": "处理器", "memory": "内存", "io": "输入输出"}[resource]+"压力 · "+{"some": "部分任务停顿", "full": "全部任务停顿"}[kind]+" · "+{"avg10": "最近10秒占比", "avg60": "最近60秒占比", "avg300": "最近300秒占比", "total": "累计停顿微秒数"}[period]
        return title+(" · "+STATS[suffix[1:]] if suffix else "")
    network = re.fullmatch(r"network_(rx|tx)_(bytes|packets|errors|dropped)(.*)", key)
    if network:
        direction, field, suffix = network.groups()
        return "容器网卡"+{"rx": "接收", "tx": "发送"}[direction]+{"bytes": "字节数", "packets": "包数", "errors": "错误数", "dropped": "丢包数"}[field]+suffix_name(suffix)
    io = re.fullmatch(r"io_stat_(rbytes|wbytes|rios|wios)(.*)", key)
    if io:
        field, suffix = io.groups()
        return "块设备"+{"rbytes": "读取字节数", "wbytes": "写入字节数", "rios": "读取操作数", "wios": "写入操作数"}[field]+suffix_name(suffix)
    # Strip trailing statistics and units recursively, including combinations
    # such as p95_max and cpu_peak_cores.
    tail = re.fullmatch(r"(.+)_(mean|p95|p50|p5|peak|min|max|delta|cores|mib|gib|bytes|ms|seconds|percent|ratio|fps|mbps|pps|pages)", key)
    if tail:
        base, suffix = tail.groups()
        return chinese_name(base)+(f" · {STATS[suffix]}" if suffix in STATS else "")
    if key.endswith("_per_second"):
        return chinese_name(key[:-11])+" · 每秒速率"
    raise ValueError(f"Missing Chinese report label: {key}")


def suffix_name(suffix):
    if not suffix:
        return ""
    return "".join(" · "+STATS.get(part, {"per_second": "每秒速率", "mbps": "带宽"}.get(part, part)) for part in suffix.strip("_").replace("per_second", "per-second").split("_")).replace("per-second", "每秒速率")


def metric_label(key):
    title = chinese_name(key)
    unit = ""
    if re.search(r"(^|_)ratio(_|$)", key):
        unit = "ratio"
    elif "mbps" in key:
        unit = "兆比特/秒"
    elif "fps" in key:
        unit = "帧/秒"
    elif "pps" in key:
        unit = "包/秒"
    elif "per_frame" in key or re.search(r"(^|_)ms(_|$)", key):
        unit = "毫秒"
    elif "cores" in key or key.endswith("cpu_limit"):
        unit = "核"
    elif "mib" in key:
        unit = "MiB"
    elif "gib" in key:
        unit = "GiB"
    elif "percent" in key or "_avg" in key:
        unit = "%"
    elif "per_second" in key:
        unit = "每秒"
    elif "go_gc_duration_seconds_count" in key:
        unit = "次"
    elif "seconds" in key:
        unit = "秒"
    elif "bytes" in key or "HeapSize" in key or "HeapSizeLimit" in key or "memory_current" in key:
        unit = "字节"
    elif "pid1_Vm" in key:
        unit = "KiB"
    elif "pages" in key:
        unit = "页"
    unit = {
        "兆比特/秒": "Mbps", "帧/秒": "fps", "包/秒": "pps",
        "毫秒": "ms", "核": "cores", "每秒": "1/s", "次": "count",
        "秒": "s", "字节": "B", "页": "pages",
    }.get(unit, unit)
    return [title, unit]


VALUES = {"pass": "通过", "failed": "失败", "fail": "失败", "below_target": "未达标", "invalid_environment": "环境无效", "incomplete": "证据未齐", "active": "活跃发言订阅", "all": "全部订阅", "rotating-four": "最多四人轮换发言", "quarter": "四分之一成员发言", "api_return": "入会接口返回", "through_video_ready": "视频就绪", "fixture": "固定素材编码配置", "default": "默认", "dual": "双连接", "single": "单连接", "separate": "独立子进程", "combined": "同进程", "fast": "快速计数", "parsed": "解析后计数", "ssrc-index": "同步源标识索引", "none": "无", "release": "发行构建", "cpu": "处理器受限", "bandwidth": "带宽受限", "other": "其他原因"}

VALUES.update({"screened": "表内初筛通过", "invalid": "发生器或环境无效", "completed": "已结束", "running": "运行中", "pending": "待执行", "interrupted": "已中断", "stopped": "已停止", "blocked": "已停止"})
