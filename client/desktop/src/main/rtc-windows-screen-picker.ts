import { execFile } from "node:child_process"
import { join } from "node:path"
import type { NativeScreenSelection } from "./rtc-native-screen-picker"

// The overlay owns clicks so choosing a window cannot accidentally click its
// underlying controls. Window handles map directly to desktopCapturer IDs.
export const windowsScreenPickerScript = String.raw`
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
Add-Type -ReferencedAssemblies System.Windows.Forms,System.Drawing -TypeDefinition @'
using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;
public class MeetingWindowPicker : Form {
  [StructLayout(LayoutKind.Sequential)] struct Rect { public int Left, Top, Right, Bottom; }
  delegate bool EnumWindow(IntPtr window, IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindow callback, IntPtr data);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out Rect rect);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
  [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr window);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out int value, int size);
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
  Rectangle highlight;
  Timer poll = new Timer();
  int ownerPid;
  public long Result;
  public MeetingWindowPicker(int owner) {
    ownerPid = owner;
    FormBorderStyle = FormBorderStyle.None;
    StartPosition = FormStartPosition.Manual;
    Bounds = SystemInformation.VirtualScreen;
    TopMost = true; ShowInTaskbar = false; KeyPreview = true;
    BackColor = Color.Black; Opacity = 0.35; DoubleBuffered = true;
    Cursor = Cursors.Cross;
    poll.Interval = 50;
    poll.Tick += (s,e) => {
      try { if (System.Diagnostics.Process.GetProcessById(ownerPid).HasExited) { Close(); return; } } catch { Close(); return; }
      Rectangle bounds;
      WindowAtPoint(Cursor.Position,out bounds);
      highlight = bounds.IsEmpty ? Rectangle.Empty : RectangleToClient(bounds);
      Invalidate();
    };
    MouseDown += (s,e) => {
      if (e.Button == MouseButtons.Right) { Close(); return; }
      if (e.Button != MouseButtons.Left) return;
      Rectangle bounds;
      IntPtr target = WindowAtPoint(PointToScreen(e.Location),out bounds);
      if (target != IntPtr.Zero) { Result = target.ToInt64(); Close(); }
    };
    KeyDown += (s,e) => { if (e.KeyCode == Keys.Escape) Close(); };
    Shown += (s,e) => poll.Start();
    FormClosed += (s,e) => poll.Dispose();
  }
  static IntPtr WindowAtPoint(Point point, out Rectangle windowBounds) {
    IntPtr target = IntPtr.Zero;
    Rectangle match = Rectangle.Empty;
    uint pickerPid = (uint)System.Diagnostics.Process.GetCurrentProcess().Id;
    EnumWindows((window,data) => {
      uint pid; GetWindowThreadProcessId(window,out pid);
      if (pid == pickerPid || !IsWindowVisible(window) || IsIconic(window) || GetWindowTextLength(window) == 0) return true;
      int cloaked; if (DwmGetWindowAttribute(window,14,out cloaked,4) == 0 && cloaked != 0) return true;
      Rect rect; if (!GetWindowRect(window,out rect)) return true;
      Rectangle bounds = Rectangle.FromLTRB(rect.Left,rect.Top,rect.Right,rect.Bottom);
      if (bounds.Width < 32 || bounds.Height < 32 || !bounds.Contains(point)) return true;
      target = window; match = bounds; return false;
    },IntPtr.Zero);
    windowBounds = match;
    return target;
  }
  protected override void OnPaint(PaintEventArgs e) {
    base.OnPaint(e);
    if (!highlight.IsEmpty) using (Pen pen = new Pen(Color.DeepSkyBlue,6)) e.Graphics.DrawRectangle(pen,highlight);
    using (Font font = new Font(SystemFonts.MessageBoxFont.FontFamily,16)) e.Graphics.DrawString("移动到窗口并点击共享；按 Esc 或右键取消",font,Brushes.White,24,24);
  }
  public static long Select(int owner) {
    try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch (EntryPointNotFoundException) {}
    Application.EnableVisualStyles();
    using (MeetingWindowPicker picker = new MeetingWindowPicker(owner)) { Application.Run(picker); return picker.Result; }
  }
}
'@
$selection = [MeetingWindowPicker]::Select(__OWNER_PID__)
if ($selection -gt 0) { @{kind='window'; id=$selection} | ConvertTo-Json -Compress } else { '{"cancelled":true}' }
`

export function selectWindowsScreenSource(
  signal: AbortSignal,
): Promise<NativeScreenSelection | undefined> {
  if (signal.aborted) return Promise.resolve(undefined)
  const script = windowsScreenPickerScript.replace("__OWNER_PID__", String(process.pid))
  return new Promise((resolve, reject) => {
    execFile(
      join(
        process.env.SystemRoot ?? "C:\Windows",
        "System32/WindowsPowerShell/v1.0/powershell.exe",
      ),
      [
        "-NoProfile",
        "-NonInteractive",
        "-STA",
        "-EncodedCommand",
        Buffer.from(script, "utf16le").toString("base64"),
      ],
      { signal, windowsHide: true, maxBuffer: 65536 },
      (error, stdout) => {
        if (signal.aborted) return resolve(undefined)
        if (error) return reject(new Error("无法打开窗口选择器，请使用预览卡片选择"))
        try {
          const value = JSON.parse(stdout.trim())
          if (value.cancelled === true) return resolve(undefined)
          if (value.kind !== "window" || !Number.isSafeInteger(value.id) || value.id <= 0)
            throw new Error("invalid selection")
          resolve(value)
        } catch {
          reject(new Error("窗口选择失败，请重试"))
        }
      },
    )
  })
}
