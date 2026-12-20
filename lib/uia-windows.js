import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { pixelToNormalized } from './contracts.js';
import { DEFAULT_CONFIG } from './config.js';

// Keep the UIA client out of the host: a stalled COM provider can hang indefinitely.
const worker = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,WindowsBase
Add-Type -ReferencedAssemblies UIAutomationClient,UIAutomationTypes,WindowsBase -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Windows.Automation;
public static class SkywingUIA {
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
  [StructLayout(LayoutKind.Sequential)] struct Rect { public int left, top, right, bottom; }
  delegate bool WindowProc(IntPtr hwnd, IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumWindows(WindowProc callback, IntPtr data);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out Rect rect);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr hwnd, int attr, out int value, int size);

  public static object[] Read(int x, int y, int w, int h, int limit, long targetHwnd) {
    SetProcessDpiAwarenessContext(new IntPtr(-4));
    SetThreadDpiAwarenessContext(new IntPtr(-4));
    Func<IntPtr,bool> overlaps = hwnd => {
      Rect r;
      return GetWindowRect(hwnd, out r) && r.left < x+w && r.right > x && r.top < y+h && r.bottom > y;
    };
    // A secondary-monitor observation is pinned to its own HWND. The foreground
    // consistency check is meaningful only for the original foreground path.
    var handle = targetHwnd == 0 ? GetForegroundWindow() : new IntPtr(targetHwnd);
    bool foreground = targetHwnd == 0 && overlaps(handle);
    if (targetHwnd == 0 && !foreground) {
      handle = IntPtr.Zero;
      EnumWindows(delegate(IntPtr hwnd, IntPtr data) {
        int cloaked;
        if (!IsWindowVisible(hwnd) || IsIconic(hwnd) || !overlaps(hwnd) ||
            (DwmGetWindowAttribute(hwnd, 14, out cloaked, 4) == 0 && cloaked != 0)) return true;
        handle = hwnd;
        return false;
      }, IntPtr.Zero);
      if (handle == IntPtr.Zero) return new object[0];
    }
    if (!foreground && !overlaps(handle)) return new object[0];
    var root = AutomationElement.FromHandle(handle);
    var types = new [] { ControlType.Button, ControlType.CheckBox, ControlType.ComboBox,
      ControlType.Edit, ControlType.Hyperlink, ControlType.ListItem, ControlType.MenuItem,
      ControlType.RadioButton, ControlType.Slider, ControlType.Spinner, ControlType.TabItem,
      ControlType.TreeItem, ControlType.DataItem, ControlType.SplitButton, ControlType.Document };
    var choices = Array.ConvertAll(types, t => (Condition)new PropertyCondition(AutomationElement.ControlTypeProperty, t));
    var condition = new AndCondition(new OrCondition(choices),
      new PropertyCondition(AutomationElement.IsEnabledProperty, true),
      new PropertyCondition(AutomationElement.IsOffscreenProperty, false),
      new PropertyCondition(AutomationElement.IsPasswordProperty, false));
    var output = new List<object>();
    var cache = new CacheRequest();
    cache.AutomationElementMode = AutomationElementMode.None;
    cache.Add(AutomationElement.NameProperty);
    cache.Add(AutomationElement.AutomationIdProperty);
    cache.Add(AutomationElement.ControlTypeProperty);
    cache.Add(AutomationElement.BoundingRectangleProperty);
    using (cache.Activate()) {
      foreach (AutomationElement el in root.FindAll(TreeScope.Descendants, condition)) {
        try {
          var a = el.Cached;
          var r = a.BoundingRectangle;
          if (r.IsEmpty || r.Width < 1 || r.Height < 1) continue;
          int cx = (int)Math.Floor(r.X + r.Width/2), cy = (int)Math.Floor(r.Y + r.Height/2);
          if (cx < x || cy < y || cx >= x+w || cy >= y+h) continue;
          string name = a.Name ?? "", aid = a.AutomationId ?? "";
          output.Add(new { somId = output.Count+1, controlType = a.ControlType.ProgrammaticName.Substring(12),
            name = name.Substring(0, Math.Min(name.Length, 140)), automationId = aid.Substring(0, Math.Min(aid.Length, 96)),
            bounds = new { x = r.X, y = r.Y, width = r.Width, height = r.Height }, centerPx = new { x = cx, y = cy } });
          if (output.Count >= limit) break;
        } catch (ElementNotAvailableException) { }
      }
    }
    return (!foreground || GetForegroundWindow() == handle) ? output.ToArray() : new object[0];
  }
}
'@
while ($null -ne ($line = [Console]::ReadLine())) {
  try {
    $req = ConvertFrom-Json -InputObject $line
    $b = $req.bounds
    $items = [SkywingUIA]::Read($b.x,$b.y,$b.width,$b.height,$req.maxControls,$req.hwnd)
    [Console]::WriteLine((ConvertTo-Json -InputObject $items -Depth 5 -Compress))
  } catch { [Console]::WriteLine('null') }
}`;

export function createWindowsUiaProvider(options = {}) {
  const { enabled, timeoutMs, maxControls, spawn: launch = spawn } = { ...DEFAULT_CONFIG.uia, ...options };
  // An injected launcher (tests, embedders) owns the platform decision.
  const supported = process.platform === 'win32' || launch !== spawn;
  let child, pending, disposed = false;
  function reset(proc) {
    if (proc !== child) return;
    child = undefined;
    proc?.kill();
    pending?.([]);
  }
  function start() {
    const proc = launch('powershell.exe', ['-NoProfile', '-NonInteractive', '-Mta', '-EncodedCommand',
      Buffer.from(worker, 'utf16le').toString('base64')], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    child = proc;
    const lines = createInterface({ input: proc.stdout });
    // readline re-emits its input's errors: without a listener a broken pipe would crash the host.
    for (const source of [proc, proc.stdin, proc.stdout, lines]) source.on('error', () => reset(proc));
    proc.once('exit', () => reset(proc));
    lines.on('line', (line) => {
      if (child !== proc) return;
      try {
        const items = JSON.parse(line);
        if (!Array.isArray(items)) return reset(proc);
        pending?.(items);
      } catch { reset(proc); }
    });
    return proc;
  }
  return {
    get running() { return Boolean(child); },
    async observe(bounds, opts = {}) {
      if (disposed || !enabled || !supported || pending || !bounds) return [];
      try {
        const proc = child ?? start();
        const items = await new Promise((resolve) => {
          const timer = setTimeout(() => reset(proc), timeoutMs);
          pending = (value) => { clearTimeout(timer); pending = undefined; resolve(value); };
          proc.stdin.write(JSON.stringify({ bounds, maxControls, hwnd: opts.hwnd ?? 0 }) + '\n');
        });
        return items.map((item) => ({ ...item,
          normalizedPoint: pixelToNormalized(item.centerPx.x, item.centerPx.y, bounds) }));
      } catch { reset(child); return []; }
    },
    dispose() { disposed = true; reset(child); },
  };
}

export function formatUiaSoMPrompt(controls = []) {
  return controls.map(({ somId, controlType, name, automationId, normalizedPoint }) =>
    JSON.stringify([somId, controlType, name, automationId, normalizedPoint?.x, normalizedPoint?.y])).join('\n');
}

export function resolveActionPoint(action, controls = []) {
  const point = action.som_id === undefined ? action : controls.find((c) => c.somId === action.som_id)?.normalizedPoint;
  if (!point || ![point.x, point.y].every((v) => Number.isFinite(v) && v >= 0 && v <= 1)) {
    throw new Error('Unknown som_id or invalid normalized coordinates');
  }
  return { x: point.x, y: point.y };
}
