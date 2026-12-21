using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;
using System.Windows.Forms;

// Runs only in the isolated Windows PowerShell worker. All rectangles are physical pixels.
public static class SkywingNative
{
  // PowerShell dispatch is synchronous. Keep reading the pipe while a key is
  // down so cancellation can reach its finally block without killing the worker.
  static readonly BlockingCollection<Tuple<string, int>> commands = new BlockingCollection<Tuple<string, int>>();
  static volatile int cancelEpoch;
  static int commandEpoch;
  static Thread reader;

  static void ReadPipe()
  {
    try
    {
      string line;
      while ((line = Console.ReadLine()) != null)
      {
        if (line == "{\"method\":\"cancelHold\"}")
          cancelEpoch++;
        else
          commands.Add(Tuple.Create(line, cancelEpoch));
      }
    }
    catch (IOException) { /* A disconnected host also releases any held keys. */ }
    finally
    {
      cancelEpoch++;
      commands.CompleteAdding();
    }
  }

  public static string ReadCommand()
  {
    if (reader == null)
    {
      reader = new Thread(ReadPipe) { IsBackground = true };
      reader.Start();
    }
    Tuple<string, int> command;
    if (!commands.TryTake(out command, Timeout.Infinite)) return null;
    commandEpoch = command.Item2;
    return command.Item1;
  }

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct Info
  {
    public int size;
    public Rect bounds, work;
    public int flags;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)]
    public string name;
  }

  [StructLayout(LayoutKind.Sequential)]
  struct Rect
  {
    public int left, top, right, bottom;
    public Rectangle Area
    {
      get
      {
        return Rectangle.FromLTRB(left, top, right, bottom);
      }
    }

    public object Json
    {
      get
      {
        return new
        {
          x = left,
          y = top,
          width = right - left,
          height = bottom - top
        };
      }
    }
  }

  delegate bool MonitorProc(IntPtr monitor, IntPtr dc, IntPtr rect, IntPtr data);
  delegate bool WindowProc(IntPtr window, IntPtr data);
  [DllImport("user32.dll")]
  static extern bool SetProcessDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")]
  static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")]
  static extern bool EnumDisplayMonitors(IntPtr dc, IntPtr clip, MonitorProc callback, IntPtr data);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  static extern bool GetMonitorInfoW(IntPtr monitor, ref Info info);
  [DllImport("user32.dll")]
  static extern bool GetCursorPos(out Point p);
  [DllImport("user32.dll")]
  static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")]
  static extern bool EnumWindows(WindowProc callback, IntPtr data);
  [DllImport("user32.dll")]
  static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")]
  static extern bool IsIconic(IntPtr hwnd);
  [DllImport("user32.dll")]
  static extern bool GetWindowRect(IntPtr hwnd, out Rect r);
  [DllImport("dwmapi.dll")]
  static extern int DwmGetWindowAttribute(IntPtr hwnd, int attr, out int value, int size);
  [DllImport("user32.dll")]
  static extern uint GetWindowThreadProcessId(IntPtr hwnd, out int pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  static extern int GetWindowTextW(IntPtr hwnd, StringBuilder text, int length);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  static extern int GetClassNameW(IntPtr hwnd, StringBuilder text, int length);
  [DllImport("user32.dll")]
  static extern bool SetWindowDisplayAffinity(IntPtr hwnd, uint affinity);
  [DllImport("user32.dll")]
  static extern IntPtr WindowFromPoint(Point p);
  [DllImport("user32.dll")]
  static extern IntPtr GetAncestor(IntPtr hwnd, int flags);
  [DllImport("user32.dll")]
  static extern IntPtr GetWindow(IntPtr hwnd, int command);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  static extern IntPtr FindWindowExW(IntPtr parent, IntPtr after, string cls, string title);
  [DllImport("user32.dll")]
  static extern bool ScreenToClient(IntPtr hwnd, ref Point p);
  [DllImport("user32.dll")]
  static extern bool PostMessageW(IntPtr hwnd, int message, IntPtr w, IntPtr l);
  [DllImport("user32.dll")]
  static extern short GetAsyncKeyState(int key);
  [DllImport("user32.dll")]
  static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")]
  static extern bool SetForegroundWindow(IntPtr hwnd);
  [DllImport("user32.dll")]
  static extern uint SendInput(uint count, Input[] inputs, int size);
  [DllImport("user32.dll")]
  static extern bool GetGUIThreadInfo(uint thread, ref GuiInfo info);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern IntPtr OpenProcess(int access, bool inherit, int pid);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
  static extern bool QueryFullProcessImageNameW(IntPtr process, int flags, StringBuilder path, ref int size);
  [DllImport("kernel32.dll")]
  static extern bool CloseHandle(IntPtr handle);
  [DllImport("user32.dll")]
  static extern int GetWindowLongW(IntPtr hwnd, int index);
  [DllImport("user32.dll")]
  static extern IntPtr GetDC(IntPtr hwnd);
  [DllImport("user32.dll")]
  static extern int ReleaseDC(IntPtr hwnd, IntPtr dc);
  [DllImport("gdi32.dll")]
  static extern int SetStretchBltMode(IntPtr dc, int mode);
  [DllImport("gdi32.dll")]
  static extern bool SetBrushOrgEx(IntPtr dc, int x, int y, IntPtr previous);
  [DllImport("user32.dll")]
  static extern IntPtr MonitorFromPoint(Point p, int flags);
  [DllImport("shcore.dll")]
  static extern int GetDpiForMonitor(IntPtr monitor, int type, out uint x, out uint y);
  [DllImport("gdi32.dll")]
  static extern bool StretchBlt(IntPtr dst, int dx, int dy, int dw, int dh, IntPtr src, int sx, int sy, int sw, int sh, int rop);
  [StructLayout(LayoutKind.Sequential)]
  struct GuiInfo
  {
    public int size, flags;
    public IntPtr active, focus, capture, menu, move, caret;
    public Rect rect;
  }

  static readonly IntPtr v2 = new IntPtr(-4);
  public static void Init()
  {
    // PowerShell may already have a process manifest. Pin this thread as well,
    // before any USER32 geometry or UIA calls, including the first snapshot.
    SetProcessDpiAwarenessContext(v2);
    if (SetThreadDpiAwarenessContext(v2) == IntPtr.Zero)
      throw new Exception("Per-monitor DPI awareness unavailable");
  }

  static List<Info> Displays()
  {
    var result = new List<Info>();
    if (!EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, delegate (IntPtr handle, IntPtr dc, IntPtr rect, IntPtr data)
    {
      var info = new Info
      {
        size = Marshal.SizeOf(typeof(Info))
      };
      if (!GetMonitorInfoW(handle, ref info))
        return false;
      result.Add(info);
      return true;
    }, IntPtr.Zero))
      throw new Exception("Display enumeration failed");
    return result;
  }

  static Point CursorPosition()
  {
    Point p;
    if (!GetCursorPos(out p))
      throw new Exception("Cursor inaccessible");
    return p;
  }

  // Only the command thread owns the parked cursor; overlay visibility is independent.
  static Point? lastSyntheticCursor;
  static Rectangle parkedArea;

  public static bool Parked(Point cursor, Point? synthetic, Rectangle area, bool held)
  {
    return !held && area.Contains(cursor) && synthetic.HasValue && NearPoint(cursor, synthetic.Value, 6);
  }

  // Takeover leaves the cursor parked after success or a benign block. Re-arm only where this
  // worker last put it: never after a user pause, a displaced cursor or a held mouse button.
  public static Point? Rearm(Point cursor, Point? synthetic, Rectangle area, bool held, bool userPaused)
  {
    return !userPaused && Parked(cursor, synthetic, area, held) ? cursor : (Point?)null;
  }

  static bool IsParked(Point cursor, bool held)
  {
    if (Parked(cursor, lastSyntheticCursor, parkedArea, held)) return true;
    lastSyntheticCursor = null;
    return false;
  }

  static bool Interrupted(Rectangle area, bool guard, string mode, Point cursor)
  {
    if (mode != "takeover" || area != parkedArea) lastSyntheticCursor = null;
    bool held = mode == "takeover" && Held();
    bool parked = IsParked(cursor, held);
    return guard && (held || (area.Contains(cursor) && !parked));
  }

  public static object Snapshot()
  {
    var monitors = Displays().ConvertAll(i => (object)new { id = i.name, primary = (i.flags & 1) != 0, bounds = i.bounds.Json, workArea = i.work.Json });
    Point p = CursorPosition();
    bool held = Held();
    return new
    {
      monitors, held, parked = IsParked(p, held),
      cursor = new
      {
        x = p.X,
        y = p.Y
      }
    };
  }

  static void Verify(string id, Rectangle area, bool input)
  {
    var displays = Displays();
    foreach (Info i in displays)
      if (i.name == id && i.bounds.Area == area && (!input || displays.Count == 1 || (i.flags & 1) == 0))
        return;
    throw new Exception("Monitor territory changed or not writable");
  }

  static string ClassOf(IntPtr hwnd)
  {
    var cls = new StringBuilder(256);
    return hwnd == IntPtr.Zero || GetClassNameW(hwnd, cls, cls.Capacity) == 0 ? "" : cls.ToString();
  }

  // Desktop, taskbar and tooltip windows overlap every monitor but never
  // ground a screenshot of the application the model is looking at.
  public static bool ShellClass(string cls)
  {
    switch (cls)
    {
      case "Shell_TrayWnd":
      case "Shell_SecondaryTrayWnd":
      case "Progman":
      case "WorkerW":
      case "tooltips_class32":
        return true;
    }
    return false;
  }

  // Hosts that accept PostMessageW but ignore synthetic mouse/keyboard
  // messages (Chromium/Electron, Gecko, DirectComposition, CoreWindow, WinUI).
  // PostMessageW returning true there is not evidence of delivery.
  public static bool IgnoresPostedInput(string cls)
  {
    if (String.IsNullOrEmpty(cls))
      return false;
    return cls.StartsWith("Chrome_WidgetWin_", StringComparison.Ordinal)
      || cls == "Chrome_RenderWidgetHostHWND"
      || cls == "Intermediate D3D Window"
      || cls == "MozillaWindowClass"
      || cls == "Windows.UI.Core.CoreWindow"
      || cls == "ApplicationFrameWindow"
      || cls == "ApplicationFrameInputSinkWindow"
      || cls == "CabinetWClass"
      || cls == "RichEditD2DPT"
      || cls == "NotepadTextBox"
      || cls == "DesktopWindowXamlSource"
      || cls == "Windows.UI.Composition.DesktopWindowContentBridge"
      || cls == "WeChatMainWndForPC"
      || cls == "ChatWnd"
      || cls == "SDL_app"
      || cls == "UnityWndClass"
      || cls == "UnrealWindow"
      || cls.StartsWith("Microsoft.UI.Content.", StringComparison.Ordinal)
      || cls.StartsWith("Windows.UI.Input.InputSite", StringComparison.Ordinal);
  }

  // Windows 11 Notepad shares its top-level class with the classic one, which owns a plain Edit
  // child that does honour posted input. The class name alone cannot tell them apart.
  static bool ModernNotepad(IntPtr hwnd)
  {
    IntPtr root = GetAncestor(hwnd, 2);
    return ClassOf(root) == "Notepad" && FindWindowExW(root, IntPtr.Zero, "Edit", null) == IntPtr.Zero;
  }

  // Model deltas are wheel notches (DeskDive convention, e.g. -3). Raw wheel
  // units (|delta| >= WHEEL_DELTA=120) pass through. Post and Borrow share it.
  public static int WheelDelta(int delta)
  {
    long wheel = Math.Abs((long)delta) < 120 ? (long)delta * 120 : delta;
    return (int)Math.Max(short.MinValue, Math.Min(short.MaxValue, wheel));
  }

  // GetProcessById(pid).ProcessName snapshots every process on the
  // machine on .NET Framework; one limited-rights handle is enough.
  static string ProcessName(int pid)
  {
    IntPtr handle = OpenProcess(0x1000, false, pid);
    if (handle == IntPtr.Zero)
      return null;
    try
    {
      var path = new StringBuilder(1024);
      int size = path.Capacity;
      return QueryFullProcessImageNameW(handle, 0, path, ref size) ? Path.GetFileNameWithoutExtension(path.ToString()) : null;
    }
    finally
    {
      CloseHandle(handle);
    }
  }

  static object Top(Rectangle area)
  {
    object result = null;
    // EnumWindows follows Z order. Foreground usually belongs to the user on
    // the other screen and cannot be used to ground this screenshot.
    EnumWindows(delegate (IntPtr hwnd, IntPtr data)
    {
      Rect r;
      int cloaked, pid;
      if (hwnd == overlayHandle || !IsWindowVisible(hwnd) || IsIconic(hwnd) || !GetWindowRect(hwnd, out r) || r.right - r.left < 20 || r.bottom - r.top < 20 || !area.IntersectsWith(r.Area) || (DwmGetWindowAttribute(hwnd, 14, out cloaked, 4) == 0 && cloaked != 0))
        return true;
      // WS_EX_NOACTIVATE windows (IME bars, overlays) never take input.
      string cls = ClassOf(hwnd);
      if (ShellClass(cls) || (GetWindowLongW(hwnd, -20) & 0x08000000) != 0)
        return true;
      var title = new StringBuilder(512);
      GetWindowTextW(hwnd, title, title.Capacity);
      GetWindowThreadProcessId(hwnd, out pid);
      string app = ProcessName(pid);
      if (app == null)
        return true;

      result = new
      {
        app,
        title = title.ToString(),
        hwnd = hwnd.ToInt64(),
        className = cls
      };
      return false;
    }, IntPtr.Zero);
    return result;
  }

  // Thin translucent teal guides at 0.2 / 0.4 / 0.6 / 0.8 with small dark-backed edge labels, so a
  // realtime model watching the stream can read normalized coordinates instead of guessing them.
  // Drawn only on live vision frames; screenshots for the sub-brain and desktop_observe stay clean.
  static readonly string[] RulerLabels = { "0.2", "0.4", "0.6", "0.8" };
  public static void DrawRuler(Bitmap image)
  {
    int width = image.Width, height = image.Height;
    if (width < 40 || height < 40)
      return;
    using (var g = Graphics.FromImage(image))
    using (var pen = new Pen(Color.FromArgb(95, 45, 212, 191), 1))
    using (var back = new SolidBrush(Color.FromArgb(170, 15, 23, 42)))
    using (var ink = new SolidBrush(Color.FromArgb(235, 45, 212, 191)))
    using (var font = new Font("Segoe UI", Math.Max(8f, Math.Min(width, height) / 48f), FontStyle.Bold, GraphicsUnit.Pixel))
    {
      g.TextRenderingHint = TextRenderingHint.AntiAlias;
      for (int i = 0; i < RulerLabels.Length; i++)
      {
        int x = (int)Math.Round(width * (i + 1) / 5.0), y = (int)Math.Round(height * (i + 1) / 5.0);
        g.DrawLine(pen, x, 0, x, height - 1);
        g.DrawLine(pen, 0, y, width - 1, y);
        SizeF size = g.MeasureString(RulerLabels[i], font);
        var top = new RectangleF(x + 2, 1, size.Width, size.Height);
        var left = new RectangleF(1, y + 2, size.Width, size.Height);
        g.FillRectangle(back, top);
        g.FillRectangle(back, left);
        g.DrawString(RulerLabels[i], font, ink, top.Location);
        g.DrawString(RulerLabels[i], font, ink, left.Location);
      }
    }
  }

  // Paints the ruler over a flat colour and returns a PNG. Pure and offscreen: used by tests.
  public static string RulerPreview(int width, int height, int red, int green, int blue)
  {
    using (var image = new Bitmap(width, height, PixelFormat.Format32bppArgb))
    using (var stream = new MemoryStream())
    {
      using (var g = Graphics.FromImage(image))
        g.Clear(Color.FromArgb(red, green, blue));
      DrawRuler(image);
      image.Save(stream, ImageFormat.Png);
      return Convert.ToBase64String(stream.GetBuffer(), 0, (int)stream.Length);
    }
  }

  public static object Capture(string id, int x, int y, int w, int h, int maxW, int maxH, bool guard, bool grid = false)
  {
    return Capture(id, x, y, w, h, maxW, maxH, "flash-borrow", guard, grid);
  }

  public static object Capture(string id, int x, int y, int w, int h, int maxW, int maxH, string mode, bool guard, bool grid)
  {
    var area = new Rectangle(x, y, w, h);
    Verify(id, area, false);
    bool pausedByCursor = Interrupted(area, guard, mode, CursorPosition());
    if (pausedByCursor)
      Hide();
    double scale = Math.Min(1, Math.Min((double)maxW / w, (double)maxH / h));
    int width = Math.Max(1, (int)Math.Round(w * scale)), height = Math.Max(1, (int)Math.Round(h * scale));
    using (var dst = new Bitmap(width, height, PixelFormat.Format32bppRgb))
    using (var stream = new MemoryStream())
    {
      // One GDI blit straight from the screen DC into the downscaled frame:
      // no full-resolution intermediate bitmap and no GDI+ resample pass.
      IntPtr screen = GetDC(IntPtr.Zero);
      if (screen == IntPtr.Zero)
        throw new Exception("Screen DC unavailable");
      try
      {
        using (var g = Graphics.FromImage(dst))
        {
          IntPtr hdc = g.GetHdc();
          try
          {
            SetStretchBltMode(hdc, 4);
            SetBrushOrgEx(hdc, 0, 0, IntPtr.Zero);
            if (!StretchBlt(hdc, 0, 0, width, height, screen, x, y, w, h, 0x00CC0020))
              throw new Exception("Screen capture failed");
          }
          finally
          {
            g.ReleaseHdc(hdc);
          }
        }
      }
      finally
      {
        ReleaseDC(IntPtr.Zero, screen);
      }

      if (grid)
        DrawRuler(dst);
      dst.Save(stream, JpegCodec, JpegOptions);
      return new
      {
        width,
        height,
        base64 = Convert.ToBase64String(stream.GetBuffer(), 0, (int)stream.Length),
        active_window = Top(area),
        pausedByCursor
      };
    }
  }

  static readonly ImageCodecInfo JpegCodec = Array.Find(ImageCodecInfo.GetImageEncoders(), c => c.MimeType == "image/jpeg");
  static readonly EncoderParameters JpegOptions = Quality(80L);
  static EncoderParameters Quality(long value)
  {
    var options = new EncoderParameters(1);
    options.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, value);
    return options;
  }

  static IntPtr overlayHandle;
  static CursorForm overlay;
  sealed class CursorForm : Form
  {
    string label;
    Rectangle territory;
    bool guard;
    float scale = 1f;
    int pulse;
    readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer
    {
      Interval = 80
    };
    protected override bool ShowWithoutActivation
    {
      get
      {
        return true;
      }
    }

    // Layered + transparent + topmost + tool window + no activate. Hide before
    // WindowFromPoint/UIA too: hit-test and capture rules differ between APIs.
    protected override CreateParams CreateParams
    {
      get
      {
        var p = base.CreateParams;
        p.ExStyle |= 0x80000 | 0x20 | 8 | 0x80 | 0x8000000;
        return p;
      }
    }

    public CursorForm()
    {
      FormBorderStyle = FormBorderStyle.None;
      ShowInTaskbar = false;
      StartPosition = FormStartPosition.Manual;
      AutoScaleMode = AutoScaleMode.None;
      Size = new Size(200, 42);
      TopMost = true;
      BackColor = TransparencyKey = OverlayKey;
      timer.Tick += delegate
      {
        Point p;
        if (!Visible || (guard && (!GetCursorPos(out p) || territory.Contains(p))))
        {
          Hide();
          timer.Stop();
        }
        else if (pulse > 0) { pulse--; Invalidate(); }
      };
    }

    public void Draw(Point p, string text, Rectangle area, bool check, string sourceLabel)
    {
      territory = area;
      guard = check;
      label = CursorLabel(text, sourceLabel);
      pulse = IsTarget(label) ? 5 : 0;
      // Size the artwork for the monitor it lands on: a 96-DPI badge is a speck on a 4K panel.
      scale = DpiScale(p);
      Size = CursorSize(label, font, scale);
      int offset = (int)Math.Round(Hotspot * scale);
      Location = new Point(p.X - offset, p.Y - offset);
      // Form.Region does not dispose the region it replaces; leaking one GDI
      // region per action eventually exhausts the per-process GDI quota.
      var previous = Region;
      Region = new Region(Rectangle.Intersect(new Rectangle(Point.Empty, Size), new Rectangle(area.Left - Left, area.Top - Top, area.Width, area.Height)));
      if (previous != null)
        previous.Dispose();
      if (!SetWindowDisplayAffinity(Handle, 0x11))
        return;
      Show();
      Invalidate();
      timer.Start();
    }

    protected override void OnPaint(PaintEventArgs e)
    {
      PaintCursor(e.Graphics, label, font, scale, pulse);
    }

    readonly Font font = CursorFont();
    protected override void Dispose(bool disposing)
    {
      if (disposing)
      {
        timer.Dispose();
        font.Dispose();
      }
      base.Dispose(disposing);
    }
  }

  // Virtual cursor artwork in 96-DPI units, shared by the overlay and the offscreen preview.
  // The overlay window is colour-keyed. The key is a near-black the artwork never uses, so
  // anti-aliased edges fade into a dark halo that reads as an outline on any wallpaper,
  // where a saturated key would leave a coloured fringe around every curve.
  static readonly Color OverlayKey = Color.FromArgb(1, 2, 3);
  static readonly Color Ink = Color.FromArgb(11, 18, 32), Teal = Color.FromArgb(13, 148, 136);
  static readonly Color Mint = Color.FromArgb(45, 212, 191), Slate = Color.FromArgb(15, 23, 42);
  static readonly PointF[] Arrow =
  {
    new PointF(3f, 3f),
    new PointF(3f, 24.6f),
    new PointF(8.3f, 19.8f),
    new PointF(12.1f, 28.4f),
    new PointF(16f, 26.7f),
    new PointF(12.2f, 18.2f),
    new PointF(19.4f, 18.2f)
  };
  const float Hotspot = 13f, PillX = 33f, PillY = 17f, PillHeight = 22f, TextX = 19f, TextPad = 11f;

  static bool IsTarget(string label)
  {
    return label.EndsWith("click", StringComparison.Ordinal) || label.EndsWith("drag", StringComparison.Ordinal);
  }

  // Virtual move/semantic cursors and actions without a known source carry no badge source.
  static string CursorLabel(string text, string sourceLabel)
  {
    return String.IsNullOrEmpty(sourceLabel) ? "Skywing \u00b7 " + text : "Skywing \u00b7 " + sourceLabel + " \u00b7 " + text;
  }

  static string BadgeSource(string sourceLabel)
  {
    return sourceLabel == "Terra" || sourceLabel == "UIA" || sourceLabel == "Fast" ? sourceLabel : "";
  }

  static Font CursorFont()
  {
    return new Font("Segoe UI", 11.5f, FontStyle.Bold, GraphicsUnit.Pixel);
  }

  static float DpiScale(Point p)
  {
    try
    {
      uint x, y;
      if (GetDpiForMonitor(MonitorFromPoint(p, 2), 0, out x, out y) == 0 && x > 96)
        return Math.Min(3f, x / 96f);
    }
    catch (DllNotFoundException)
    {
    }
    catch (EntryPointNotFoundException)
    {
    }

    return 1f;
  }

  static float LabelWidth(Graphics g, string label, Font font)
  {
    g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
    using (var format = StringFormat.GenericTypographic)
      return g.MeasureString(label, font, PointF.Empty, format).Width;
  }

  static Size CursorSize(string label, Font font, float scale)
  {
    using (var bitmap = new Bitmap(1, 1))
    using (var g = Graphics.FromImage(bitmap))
      return new Size((int)Math.Ceiling((PillX + TextX + LabelWidth(g, label, font) + TextPad + 2f) * scale), (int)Math.Ceiling((PillY + PillHeight + 3f) * scale));
  }

  // Pointer: dark outline, white rim, teal fill, so it reads on dark and light wallpapers alike.
  // Badge: slate pill, teal hairline, mint status dot, white label on an opaque ground.
  static void PaintCursor(Graphics g, string label, Font font, float scale, int pulse = 0)
  {
    g.SmoothingMode = SmoothingMode.AntiAlias;
    g.PixelOffsetMode = PixelOffsetMode.HighQuality;
    g.ScaleTransform(scale, scale);
    float width = TextX + LabelWidth(g, label, font) + TextPad;
    using (var pill = new GraphicsPath())
    using (var ink = new Pen(Ink, 4.4f))
    using (var rim = new Pen(Color.White, 2.2f))
    using (var edge = new Pen(Teal, 1.2f))
    using (var teal = new SolidBrush(Teal))
    using (var slate = new SolidBrush(Slate))
    using (var mint = new SolidBrush(Mint))
    {
      ink.LineJoin = rim.LineJoin = LineJoin.Round;
      pill.AddArc(PillX, PillY, PillHeight, PillHeight, 90, 180);
      pill.AddArc(PillX + width - PillHeight, PillY, PillHeight, PillHeight, 270, 180);
      pill.CloseFigure();
      g.FillPath(slate, pill);
      g.DrawPath(edge, pill);
      g.FillEllipse(mint, PillX + 8f, PillY + PillHeight / 2f - 3f, 6f, 6f);
      using (var format = StringFormat.GenericTypographic)
        g.DrawString(label, font, Brushes.White, PillX + TextX, PillY + (PillHeight - font.GetHeight(g)) / 2f, format);
      // Match Draw's rounded device-pixel offset even at fractional DPI.
      float center = (float)Math.Round(Hotspot * scale) / scale;
      g.TranslateTransform(center - 3f, center - 3f);
      g.DrawPolygon(ink, Arrow);
      g.DrawPolygon(rim, Arrow);
      g.FillPolygon(teal, Arrow);
      if (IsTarget(label))
      {
        g.TranslateTransform(3f, 3f);
        float radius = 11f - pulse * 0.6f;
        using (var outline = new Pen(Ink, 2.8f))
        using (var line = new Pen(Mint, 1.2f))
        {
          foreach (Pen pen in new Pen[] { outline, line })
          {
            g.DrawEllipse(pen, -radius, -radius, radius * 2, radius * 2);
            g.DrawEllipse(pen, -5f, -5f, 10f, 10f);
            g.DrawLine(pen, -12f, 0, 12f, 0);
            g.DrawLine(pen, 0, -12f, 0, 12f);
          }
          g.FillRectangle(Brushes.White, -1f, -1f, 2f, 2f);
        }
      }
    }
  }

  // Renders the overlay artwork over a flat wallpaper colour and returns a PNG.
  // Pure and offscreen: no window, no desktop access. Used by tests and docs.
  public static string CursorPreview(string text, float scale, int red, int green, int blue, string sourceLabel = "Fast")
  {
    string label = CursorLabel(text, sourceLabel);
    using (var font = CursorFont())
    using (var stream = new MemoryStream())
    {
      Size size = CursorSize(label, font, scale);
      using (var art = new Bitmap(size.Width, size.Height, PixelFormat.Format32bppArgb))
      using (var wall = new Bitmap(size.Width, size.Height, PixelFormat.Format32bppArgb))
      {
        using (var g = Graphics.FromImage(art))
        {
          g.Clear(OverlayKey);
          PaintCursor(g, label, font, scale);
        }

        // What the colour key does on screen: exactly-keyed pixels show the desktop.
        art.MakeTransparent(OverlayKey);
        using (var g = Graphics.FromImage(wall))
        {
          g.Clear(Color.FromArgb(red, green, blue));
          g.DrawImageUnscaled(art, 0, 0);
        }

        wall.Save(stream, ImageFormat.Png);
      }

      return Convert.ToBase64String(stream.GetBuffer(), 0, (int)stream.Length);
    }
  }

  static void Show(Point p, string text, Rectangle area, bool guard, string sourceLabel = "")
  {
    if (overlay == null)
    {
      var ready = new ManualResetEventSlim();
      var thread = new Thread(delegate ()
      {
        SetThreadDpiAwarenessContext(v2);
        overlay = new CursorForm();
        overlayHandle = overlay.Handle;
        ready.Set();
        Application.Run();
      });
      thread.IsBackground = true;
      thread.SetApartmentState(ApartmentState.STA);
      thread.Start();
      ready.Wait();
      ready.Dispose();
    }

    overlay.Invoke(new Action(() => overlay.Draw(p, text, area, guard, BadgeSource(sourceLabel))));
  }

  // Live only between the steps of one batch: the user's window to give focus back to,
  // the window the batch put focus in, and the territory it works in.
  static IntPtr batchSavedFg = IntPtr.Zero;
  static IntPtr batchRoot = IntPtr.Zero;
  static Rectangle batchArea;

  // A new foreground window inside the territory is the batch's own doing (a dialog, a launched
  // app). One elsewhere means the user switched windows, and that choice must win.
  public static bool MovedByUser(IntPtr now, IntPtr held, bool insideTerritory)
  {
    return now != IntPtr.Zero && now != held && !insideTerritory;
  }

  static bool UserHasFocus(IntPtr now)
  {
    Rect r;
    return MovedByUser(now, batchRoot, GetWindowRect(now, out r) && batchArea.Contains((r.left + r.right) / 2, (r.top + r.bottom) / 2));
  }

  public static void Hide()
  {
    lastSyntheticCursor = null;
    batchSavedFg = batchRoot = IntPtr.Zero;
    HideOverlay();
  }

  public static void HideOverlay()
  {
    if (overlay != null)
      overlay.Invoke(new Action(overlay.Hide));
  }

  public static void ReleaseBatchFocus(bool restore)
  {
    IntPtr saved = batchSavedFg, now = GetForegroundWindow();
    bool userMoved = UserHasFocus(now);
    batchSavedFg = batchRoot = IntPtr.Zero;
    if (restore && saved != IntPtr.Zero && now != saved && !userMoved)
      SetForegroundWindow(saved);
  }

  static bool Uia(Point p, string type, string text, Rectangle area, bool guard)
  {
    try
    {
      var e = AutomationElement.FromPoint(new System.Windows.Point(p.X, p.Y));
      object pattern;
      if (e == null || !e.Current.IsEnabled || e.Current.IsPassword || !e.Current.BoundingRectangle.Contains(p.X, p.Y))
        return false;
      Point cursor = CursorPosition();
      if (guard && area.Contains(cursor) && !IsParked(cursor, Held()))
        return false;
      if (type == "text")
      {
        if (!e.TryGetCurrentPattern(ValuePattern.Pattern, out pattern))
          return false;
        var value = (ValuePattern)pattern;
        if (value.Current.IsReadOnly)
          return false;
        value.SetValue(text);
      }
      else if (e.TryGetCurrentPattern(InvokePattern.Pattern, out pattern))
        ((InvokePattern)pattern).Invoke();
      else if (e.TryGetCurrentPattern(TogglePattern.Pattern, out pattern))
        ((TogglePattern)pattern).Toggle();
      else if (e.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pattern))
        ((SelectionItemPattern)pattern).Select();
      else if (e.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pattern))
      {
        var exp = (ExpandCollapsePattern)pattern;
        if (exp.Current.ExpandCollapseState == ExpandCollapseState.Expanded)
          exp.Collapse();
        else
          exp.Expand();
      }
      else
        return false;
      return true;
    }
    catch (ElementNotAvailableException)
    {
      return false;
    }
    catch (InvalidOperationException)
    {
      return false;
    }
    catch (COMException)
    {
      return false;
    }
  }

  static int Key(string name)
  {
    switch (name.ToLowerInvariant())
    {
      case "ctrl":
      case "control":
        return 17;
      case "alt":
        return 18;
      case "shift":
        return 16;
      case "win":
      case "meta":
        return 91;
      case "esc":
        return 27;
      case "backspace":
        return 8;
      case "arrowleft":
        return 37;
      case "arrowright":
        return 39;
      case "arrowup":
        return 38;
      case "arrowdown":
        return 40;
    }

    if (name.Length == 1 && char.IsDigit(name[0]))
      return name[0];
    Keys key;
    if (!Enum.TryParse<Keys>(name, true, out key) || (int)key < 8 || (int)key > 254 || !Enum.IsDefined(typeof(Keys), key))
      throw new Exception("Unsupported key");
    return (int)key;
  }

  static IntPtr Packed(Point p)
  {
    return new IntPtr((p.X & 65535) | (p.Y << 16));
  }

  static bool Post(IntPtr hwnd, Point p, string type, string button, int count, int delta, string text, int[] keys)
  {
    // An accepted message is evidence of dispatch, not application success.
    // Never replay a partially posted action with SendInput.
    int sent = 0;
    Func<int, int, IntPtr, bool> post = (msg, w, l) =>
    {
      if (PostMessageW(hwnd, msg, new IntPtr(w), l))
      {
        sent++;
        return true;
      }

      if (sent != 0)
        throw new Exception("Partial message delivery; inspect before retrying");
      return false;
    };
    if (type == "scroll")
      return post(0x20a, WheelDelta(delta) << 16, Packed(p));
    if (type == "key" && keys.Length == 1)
      return post(0x100, keys[0], new IntPtr(1)) && post(0x101, keys[0], new IntPtr(unchecked((int)0xc0000001)));
    if (type == "text")
    {
      foreach (char c in text)
        if (!post(0x102, c, IntPtr.Zero))
          return false;
      return true;
    }

    if (type != "click" || !ScreenToClient(hwnd, ref p))
      return false;
    int down = button == "right" ? 0x204 : button == "middle" ? 0x207 : 0x201, flag = down == 0x204 ? 2 : down == 0x207 ? 16 : 1;
    for (int i = 0; i < count; i++)
      if (!post(down, flag, Packed(p)) || !post(down + 1, 0, Packed(p)))
        return false;
    return true;
  }

  // Native INPUT embeds a union with pointer-sized padding on 64-bit Windows.
  // Unused fields are required for ABI layout even though they remain zero.
  [StructLayout(LayoutKind.Sequential)]
  struct Mouse
  {
    public int x, y, data, flags, time;
    public IntPtr extra;
  }

  [StructLayout(LayoutKind.Sequential)]
  struct Keyboard
  {
    public ushort vk, scan;
    public int flags, time;
    public IntPtr extra;
  }

  [StructLayout(LayoutKind.Explicit)]
  struct Payload
  {
    [FieldOffset(0)]
    public Mouse mouse;
    [FieldOffset(0)]
    public Keyboard key;
  }

  struct Input
  {
    public int type;
    public Payload payload;
  }

  static Input MouseEvent(int flags, int data)
  {
    return new Input
    {
      payload = new Payload
      {
        mouse = new Mouse
        {
          flags = flags,
          data = data
        }
      }
    };
  }

  static Input KeyEvent(int vk, ushort scan, int flags)
  {
    return new Input
    {
      type = 1,
      payload = new Payload
      {
        key = new Keyboard
        {
          vk = (ushort)vk,
          scan = scan,
          flags = flags
        }
      }
    };
  }

  static void Send(params Input[] inputs)
  {
    if (SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(Input))) != inputs.Length)
      throw new Exception("Incomplete native input");
  }

  static bool Held()
  {
    return GetAsyncKeyState(1) < 0 || GetAsyncKeyState(2) < 0 || GetAsyncKeyState(4) < 0 || GetAsyncKeyState(5) < 0 || GetAsyncKeyState(6) < 0;
  }

  static object Pause(bool cursor)
  {
    return new
    {
      ok = false,
      status = "paused",
      state = "paused",
      paused = true,
      user_interrupted = true,
      pausedByCursor = cursor,
      reason = cursor ? "Physical cursor entered secondary monitor territory" : "Primary mouse button active"
    };
  }

  static object Block(string reason)
  {
    return new
    {
      ok = false,
      status = "blocked",
      reason
    };
  }

  static object Ok(string delivery)
  {
    return new
    {
      ok = true,
      status = "ok",
      delivery
    };
  }

  static object Ok(string delivery, bool focusRestored)
  {
    return new
    {
      ok = true,
      status = "ok",
      delivery,
      focusRestored
    };
  }

  public static bool SameTopLevel(IntPtr focus, IntPtr hwnd, IntPtr root)
  {
    return focus != IntPtr.Zero && root != IntPtr.Zero && (focus == hwnd || focus == root || GetAncestor(focus, 2) == root);
  }

  // Suggestion lists and menus are separate top-level windows owned by the window being typed in.
  static bool OwnedBy(IntPtr window, IntPtr root)
  {
    IntPtr owner = GetAncestor(window, 2);
    for (int i = 0; i < 8 && owner != IntPtr.Zero; i++)
      if ((owner = GetWindow(owner, 4)) == root) return root != IntPtr.Zero;
    return false;
  }

  public static bool NearPoint(Point a, Point b, int tol)
  {
    return Math.Abs(a.X - b.X) <= tol && Math.Abs(a.Y - b.Y) <= tol;
  }

  // Mixed-DPI monitor layouts can land SetCursorPos a pixel or two off the requested point.
  // Retry once, then report where the cursor really is so callers can check against that.
  static bool MoveCursorTo(Point target, out Point landed)
  {
    bool moved = SetCursorPos(target.X, target.Y);
    if (!moved || !NearPoint(CursorPosition(), target, 2))
      moved = SetCursorPos(target.X, target.Y);
    landed = CursorPosition();
    return moved && NearPoint(landed, target, 2);
  }

  static object Borrow(bool show, string id, Rectangle area, bool guard, IntPtr hwnd, Point p, Point to, string type, string button, int count, int delta, string text, int[] keys, int holdMs = 0, string sourceLabel = "", string mode = "flash-borrow", bool submit = false, bool clickFirst = false, bool holdFocus = false)
  {
    bool restoreCursor = mode != "takeover";
    bool restoreFocus = mode == "flash-borrow";
    for (int i = 0; restoreCursor && i < 15 && Held(); i++)
      Thread.Sleep(20);
    Verify(id, area, true);
    Point prev = CursorPosition();
    if (Interrupted(area, guard, mode, prev))
      return Pause(true);
    IntPtr fg = GetForegroundWindow(), root = GetAncestor(hwnd, 2);
    // The user switched windows between two steps: give focus back there, not to the older window.
    if (restoreFocus && batchSavedFg != IntPtr.Zero && UserHasFocus(fg))
      batchSavedFg = fg;
    if (restoreFocus && holdFocus && batchSavedFg == IntPtr.Zero && fg != IntPtr.Zero && !SameTopLevel(fg, hwnd, root))
      batchSavedFg = fg;
    if (Held())
    {
      lastSyntheticCursor = null;
      return Pause(!restoreCursor && guard);
    }
    if (root == IntPtr.Zero || WindowFromPoint(p) != hwnd)
      return Block("Target changed");
    // Keyboard input follows focus, not pixels. With focus held, a suggestion list opened by the
    // previous step can cover the point; the keys still belong to the window that owns it.
    if ((type == "key" || (type == "text" && !clickFirst)) && fg != root && fg == batchRoot && OwnedBy(hwnd, fg))
      hwnd = root = fg;
    if (holdFocus)
    {
      batchRoot = root;
      batchArea = area;
    }
    Func<bool> covered = () =>
    {
      IntPtr top = WindowFromPoint(p);
      return !SameTopLevel(top, hwnd, root) && !OwnedBy(top, root);
    };
    bool focusRestored = true, returnedCursor = false, completed = false, moved = false, userPaused = false;
    // Seeded with the parked point we entered on (takeover only), then every point this worker sets.
    Point? entry = lastSyntheticCursor, synthetic = entry;
    Func<bool, object> pause = cursor => { userPaused = true; return Pause(cursor); };
    lastSyntheticCursor = null;
    try
    {
      // Adopt the landed point: every later check compares against where the cursor really is.
      if (!MoveCursorTo(p, out p) || !area.Contains(p))
        return Block("Cursor unavailable");
      moved = true;
      synthetic = p;
      if (type == "key" || type == "text")
      {
        if (!clickFirst && GetForegroundWindow() != root)
          SetForegroundWindow(root);
        if (type == "text")
        {
          bool needClick = clickFirst || GetForegroundWindow() != root || !FocusInside(root, hwnd);
          if (needClick)
          {
            if (!NearPoint(CursorPosition(), p, 2) || !SameTopLevel(WindowFromPoint(p), hwnd, root))
              return Block("Click target changed");
            if (!area.Contains(CursorPosition()) || Held()) return pause(true);
            Send(MouseEvent(2, 0));
            try { Thread.Sleep(28); }
            finally { Send(MouseEvent(4, 0)); }
            // Chromium, Electron and WeChat activate the window first and the input caret a beat later.
            Thread.Sleep(35);
            for (int i = 0; i < 7 && !FocusInside(root, hwnd); i++) Thread.Sleep(20);
          }
        }
        else
        {
          for (int i = 0; i < 4 && !FocusInside(root, hwnd); i++) Thread.Sleep(15);
        }
        if (GetForegroundWindow() != root || !FocusInside(root, hwnd))
          return Block(type == "key" ? "Target does not own keyboard focus (switch to keep-focus or takeover mode for standalone keys)" : "Target does not own keyboard focus");
        if (!restoreCursor && guard && !Parked(CursorPosition(), p, area, Held())) return pause(true);
        // Mixed-DPI layouts and post-click snapping jitter the cursor by 1-2 px.
        if (GetForegroundWindow() != root || !NearPoint(CursorPosition(), p, 2))
          return Block("Target changed");
        if (type == "text")
        {
          var events = new List<Input>();
          foreach (char c in text)
          {
            events.Add(KeyEvent(0, c, 4));
            events.Add(KeyEvent(0, c, 6));
          }
          Verify(id, area, true);
          if (!FocusInside(root, hwnd) || covered()) return Block("Target changed");
          if (Held() || !NearPoint(CursorPosition(), p, 2)) return pause(true);
          if (GetForegroundWindow() != root) return Block("Target does not own keyboard focus");
          Send(events.ToArray());
          if (submit)
          {
            Thread.Sleep(25);
            Verify(id, area, true);
            if (Held() || !NearPoint(CursorPosition(), p, 2)) return pause(true);
            if (covered() || !FocusInside(root, hwnd) || GetForegroundWindow() != root)
              return Block("Target does not own keyboard focus");
            Send(KeyEvent(13, 0, 0), KeyEvent(13, 0, 2));
          }
          // Let Chromium, Electron and WinUI dequeue SendInput keystrokes before flash-borrow restores focus.
          if (restoreFocus) Thread.Sleep(holdFocus ? 25 : submit ? 65 : 35);
        }
        else
        {
          // Give back the borrowed cursor before monitoring user entry. Otherwise
          // our own synthetic position inside the territory would cancel every hold.
          if (restoreCursor && holdMs > 0 && (!SetCursorPos(prev.X, prev.Y) || !NearPoint(CursorPosition(), prev, 2)))
            return Block("Cursor unavailable");
          returnedCursor = restoreCursor && holdMs > 0;
          if (holdMs > 0 && commandEpoch != cancelEpoch)
            return Block("Key hold cancelled");
          Input[] downEvents = Array.ConvertAll(keys, key => KeyEvent(key, 0, 0));
          Input[] upEvents = Array.ConvertAll(keys, key => KeyEvent(key, 0, 2));
          Array.Reverse(upEvents);
          // During a hold the standard guard watches for entry, the takeover guard for displacement.
          bool watchParked = !restoreCursor && guard;
          guard = restoreCursor && guard;
          if (returnedCursor && guard && area.Contains(CursorPosition())) return pause(true);
          if (watchParked && !Parked(CursorPosition(), p, area, Held())) return pause(true);
          if (!FocusInside(root, hwnd) || GetForegroundWindow() != root) return Block("Target changed");
          try
          {
            Send(downEvents);
            // Sleep overshoots by a timer tick, so measure the hold against a clock.
            var clock = Stopwatch.StartNew();
            for (int total = Math.Min(holdMs, 5000), remaining = total; remaining > 0; remaining = total - (int)clock.ElapsedMilliseconds)
            {
              Thread.Sleep(Math.Min(remaining, 25));
              if ((guard && area.Contains(CursorPosition())) || GetForegroundWindow() != root)
                return pause(guard && area.Contains(CursorPosition()));
              if (watchParked && !Parked(CursorPosition(), p, area, Held())) return pause(true);
              if (commandEpoch != cancelEpoch)
                return Block("Key hold cancelled");
            }
          }
          finally
          {
            Send(upEvents);
            guard = guard || watchParked;
          }
          // Let the target window process the key chord (e.g. Enter / Ctrl+A) before focus snaps back.
          if (restoreFocus && holdMs == 0) Thread.Sleep(holdFocus ? 25 : 55);
          // A key-up lost to the focus change would leave a game holding the key.
          else if (restoreFocus) Thread.Sleep(25);
        }
      }
      else if (type == "drag")
      {
        if (!area.Contains(CursorPosition()) || Held() || !NearPoint(CursorPosition(), p, 2)) return pause(true);
        Send(MouseEvent(2, 0));
        try
        {
          Point previous = p;
          for (int i = 1; i <= 12; i++)
          {
            int x = p.X + (to.X - p.X) * i / 12, y = p.Y + (to.Y - p.Y) * i / 12;
            if (!restoreCursor && guard && !Parked(CursorPosition(), previous, area, false)) return pause(true);
            previous = new Point(x, y);
            if (!area.Contains(previous) || !SetCursorPos(x, y))
              throw new Exception("Drag failed");
            synthetic = previous;
            Thread.Sleep(4);
          }
        }
        finally
        {
          Send(MouseEvent(4, 0));
        }
      }
      else if (type == "scroll")
        Send(MouseEvent(0x800, WheelDelta(delta)));
      else if (type == "click")
      {
        int down = button == "right" ? 8 : button == "middle" ? 32 : 2;
        // Let Chromium hit-test the new cursor position, then hold each press briefly:
        // HTML5 canvas and WebGL games often drop a zero-length down/up pair.
        Thread.Sleep(12);
        for (int i = 0; i < count; i++)
        {
          if (!restoreCursor && guard && !Parked(CursorPosition(), p, area, Held())) return pause(true);
          if (!NearPoint(CursorPosition(), p, 2) || !SameTopLevel(WindowFromPoint(p), hwnd, root))
            return Block("Click target changed");
          if (!area.Contains(CursorPosition()) || Held()) return pause(true);
          Send(MouseEvent(down, 0));
          try
          {
            Thread.Sleep(28);
          }
          finally
          {
            Send(MouseEvent(down * 2, 0));
          }
          Thread.Sleep(12);
        }
        // When another keyboard/text action follows in the same batch, let the caret settle.
        if (restoreFocus && holdFocus) Thread.Sleep(25);
      }
      else
        return Block("Unsupported action");
      completed = true;
    }
    finally
    {
      // Strict return unless takeover was requested. Never adopt a user's new position.
      // A benign block (target or focus changed) still leaves our cursor parked: re-arm it,
      // or the next capture would mistake it for the user and latch pausedByCursor.
      if (!restoreCursor)
      {
        parkedArea = area;
        // Where this worker last put the cursor: the drag end once completed, the landed target
        // (or last drag step) once moved, otherwise the parked point it entered on.
        Point? expected = completed && type == "drag" ? (Point?)to : moved ? synthetic : entry;
        lastSyntheticCursor = Rearm(CursorPosition(), expected, area, Held(), userPaused);
      }
      if (restoreCursor && !returnedCursor)
      {
        bool restored = SetCursorPos(prev.X, prev.Y);
        if (!restored)
          throw new Exception("Cursor restoration failed; inspect desktop");
      }
      // The last step settles the batch even when focus is not handed back below, so a stale
      // window can never be restored by a later, unrelated action.
      if (restoreFocus && !holdFocus)
      {
        if (batchSavedFg != IntPtr.Zero) fg = batchSavedFg;
        batchSavedFg = batchRoot = IntPtr.Zero;
      }
      // Do not undo a user's own focus change during a sustained key press.
      if (restoreFocus && (!returnedCursor || GetForegroundWindow() == root))
      {
        // Right-click opens a popup menu that Windows dismisses if focus snaps back to primary.
        if (!holdFocus && !(type == "click" && button == "right"))
          if (fg != IntPtr.Zero && GetForegroundWindow() != fg)
            SetForegroundWindow(fg);
      }
      focusRestored = fg == IntPtr.Zero || GetForegroundWindow() == fg;
    }

    if (show && (!guard || !area.Contains(CursorPosition())))
      Show(type == "click" ? p : to, type, area, guard, sourceLabel);
    if (!restoreCursor && guard && !lastSyntheticCursor.HasValue) return Pause(true);
    if (!restoreFocus) return Ok(mode, focusRestored);
    return Ok("flash-borrow", focusRestored);
  }

  // Chromium may focus a sibling of the render HWND; require the same foreground root.
  static bool FocusInside(IntPtr root, IntPtr hwnd)
  {
    var info = new GuiInfo { size = Marshal.SizeOf(typeof(GuiInfo)) };
    int owner;
    uint thread = GetWindowThreadProcessId(root, out owner);
    if (GetForegroundWindow() != root || thread == 0 || !GetGUIThreadInfo(thread, ref info) || !SameTopLevel(info.focus, hwnd, root))
      return false;
    return true;
  }

  public static object Act(string id, int x, int y, int w, int h, bool guard, bool show, bool borrow, string type, int px, int py, int tx, int ty, string button, int count, int delta, string text, string[] chord, string intent, int holdMs = 0, string sourceLabel = "", string mode = "flash-borrow", bool submit = false, bool clickFirst = false, bool holdFocus = false)
  {
    var area = new Rectangle(x, y, w, h);
    var p = new Point(px, py);
    var to = new Point(tx, ty);
    HideOverlay();
    borrow = borrow && (mode == "flash-borrow" || mode == "keep-focus" || mode == "takeover");
    Verify(id, area, true);
    if (!area.Contains(p) || !area.Contains(to))
      return Block("Outside monitor territory");
    if (Interrupted(area, guard, mode, CursorPosition()))
      return Pause(true);
    object result;
    if (type == "move" || type == "semantic")
      result = Ok("virtual");
    else
    {
      IntPtr hwnd = WindowFromPoint(p);
      if (hwnd == IntPtr.Zero || hwnd == overlayHandle)
        return Block("No target window");
      int[] keys = type == "key" ? Array.ConvertAll(chord, Key) : new int[0];
      if (count < 1)
        count = 1;
      if (type == "key" && keys.Length == 0)
        return Block("Empty chord");
      if (count > 3)
        return Block("Invalid click count");
      // Browser, WebView and Direct3D hosts expose a document, not the game's canvas, through UIA:
      // an Invoke there "succeeds" without clicking anything. Send real input to those hosts.
      bool ignoresPost = IgnoresPostedInput(ClassOf(hwnd)) || IgnoresPostedInput(ClassOf(GetAncestor(hwnd, 2)));
      if (ModernNotepad(hwnd)) ignoresPost = true;
      bool uiaClick = type == "click" && count == 1 && (String.IsNullOrEmpty(button) || button == "left") && !ignoresPost;
      // A UIA value write or WM_CHAR cannot perform an atomic click + type + Enter.
      // Preserve the legacy background-only attempt for plain focusless text.
      if (type == "text" && (ignoresPost || clickFirst || submit) && (borrow || clickFirst || submit))
      {
        if (!borrow) return Block("Control requires focus or physical cursor (focusless-only mode)");
        return Borrow(show, id, area, guard, hwnd, p, to, type, button, count, delta, text, keys, holdMs, sourceLabel, mode, submit, clickFirst, holdFocus);
      }
      if ((type == "text" || uiaClick) && Uia(p, type, text, area, guard))
      {
        result = Ok("uia");
        if (sourceLabel != "Terra") sourceLabel = "UIA";
      }
      else
      {
        if (Interrupted(area, guard, mode, CursorPosition()))
          return Pause(true);
        if (WindowFromPoint(p) != hwnd)
          return Block("Target changed");
        // Skip Post where it would only pretend to deliver, so flash-borrow
        // really fires and focusless-only reports blocked honestly.
        bool postable = type == "scroll" || !(IgnoresPostedInput(ClassOf(hwnd)) || IgnoresPostedInput(ClassOf(GetAncestor(hwnd, 2))));
        if (type == "key" && holdMs > 0)
          postable = false;
        if (type != "scroll" && ignoresPost)
          postable = false;
        if (postable && Post(hwnd, p, type, button, count, delta, text, keys))
          result = Ok("postmessage");
        else if (!borrow)
          return Block("Control requires focus or physical cursor (focusless-only mode)");
        else
          return Borrow(show, id, area, guard, hwnd, p, to, type, button, count, delta, text, keys, holdMs, sourceLabel, mode, submit, clickFirst, holdFocus);
      }
    }

    if (show && (!guard || !area.Contains(CursorPosition())))
      Show(type == "click" ? p : to, type == "semantic" ? intent : type, area, guard, type == "move" || type == "semantic" ? "" : sourceLabel);
    return result;
  }
}
