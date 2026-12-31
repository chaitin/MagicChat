import unittest

from rtc_host_resources import HostCPUWindow


class HostCPUWindowTests(unittest.TestCase):
    def test_spawn_exit_and_counter_reset_cannot_create_cpu_spikes(self):
        meter = HostCPUWindow()
        rows = {1:{"command":"browser","cpu_time":"00:10.00"},2:{"command":"com.apple.Virtualization.VirtualMachine","cpu_time":"01:00.00"},3:{"command":"private application --secret","cpu_time":"05:00.00"}}
        self.assertIsNone(meter.observe(10,rows,{1})["cpu_cores"])
        next_rows = {1:{"command":"browser","cpu_time":"00:11.00"},2:{"command":"com.apple.Virtualization.VirtualMachine","cpu_time":"01:02.00"},4:{"command":"new application","cpu_time":"10:00.00"}}
        result = meter.observe(12,next_rows,{1})
        self.assertEqual(result["cpu_cores"]["test_browser"],.5)
        self.assertEqual(result["cpu_cores"]["virtual_machines"],1)
        self.assertEqual(result["cpu_cores"]["other_processes"],0)
        self.assertEqual((result["joined_processes"],result["exited_processes"]),(1,1))
        self.assertNotIn("secret",str(result))
        next_rows[1]["cpu_time"]="00:00.10"
        self.assertEqual(meter.observe(13,next_rows,{1})["excluded_counters"],1)

    def test_group_reassignment_does_not_attribute_historical_cpu(self):
        meter=HostCPUWindow()
        row={1:{"command":"browser","cpu_time":"00:10"}}
        meter.observe(1,row,set())
        row[1]["cpu_time"]="00:11"
        result=meter.observe(2,row,{1})
        self.assertEqual(result["cpu_cores"]["test_browser"],0)
        self.assertEqual(result["excluded_counters"],1)


if __name__ == "__main__":
    unittest.main()
