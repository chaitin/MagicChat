"""Bounded host CPU deltas without retaining process commands or identities."""


def cpu_seconds(value):
    total = 0.
    for part in value.split(":"):
        total = total*60+float(part)
    return total


class HostCPUWindow:
    def __init__(self):
        self.previous = None

    def observe(self, monotonic, processes, browser_pids):
        current = {}
        for pid, row in processes.items():
            if pid in browser_pids:
                group = "test_browser"
            elif "com.apple.Virtualization.VirtualMachine" in row["command"]:
                group = "virtual_machines"
            elif "com.docker.backend" in row["command"]:
                group = "docker_backend"
            else:
                group = "other_processes"
            current[pid] = group,cpu_seconds(row["cpu_time"])
        result = {"elapsed_seconds":None,"cpu_cores":None,"joined_processes":None,"exited_processes":None,"excluded_counters":None}
        if self.previous:
            before, previous = self.previous
            elapsed = monotonic-before
            if elapsed > 0:
                seconds = dict.fromkeys(["test_browser","virtual_machines","docker_backend","other_processes"],0.)
                excluded = 0
                for pid,(group,total) in current.items():
                    if pid not in previous:
                        continue
                    old_group,old_total = previous[pid]
                    if old_group != group or total < old_total:
                        excluded += 1
                        continue
                    seconds[group] += total-old_total
                result.update(elapsed_seconds=elapsed,cpu_cores={key:value/elapsed for key,value in seconds.items()},joined_processes=len(current.keys()-previous.keys()),exited_processes=len(previous.keys()-current.keys()),excluded_counters=excluded)
        self.previous = monotonic,current
        return result
