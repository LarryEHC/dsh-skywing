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
  public static object[] Read(int x, int y, int w, int h, int limit) {
    SetThreadDpiAwarenessContext(new IntPtr(-4));
    var handle = GetForegroundWindow();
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
    return GetForegroundWindow() == handle ? output.ToArray() : new object[0];
  }
}
'@
while ($null -ne ($line = [Console]::ReadLine())) {
  try {
    $req = ConvertFrom-Json -InputObject $line
    $b = $req.bounds
    $items = [SkywingUIA]::Read($b.x,$b.y,$b.width,$b.height,$req.maxControls)
    [Console]::WriteLine((ConvertTo-Json -InputObject $items -Depth 5 -Compress))
  } catch { [Console]::WriteLine('null') }
}`;

export function createWindowsUiaProvider(options = {}) {
  const { enabled, timeoutMs, maxControls } = { ...DEFAULT_CONFIG.uia, ...options };
  let child, pending, disposed = false;
  function reset(proc) {
    if (proc !== child) return;
    child = undefined;
    proc?.kill();
    pending?.([]);
  }
  function start() {
    const proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Mta', '-EncodedCommand',
      Buffer.from(worker, 'utf16le').toString('base64')], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    child = proc;
    for (const source of [proc, proc.stdin, proc.stdout]) source.on('error', () => reset(proc));
    proc.once('exit', () => reset(proc));
    createInterface({ input: proc.stdout }).on('line', (line) => {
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
    async observe(bounds) {
      if (disposed || !enabled || process.platform !== 'win32' || pending || !bounds) return [];
      try {
        const proc = child ?? start();
        const items = await new Promise((resolve) => {
          const timer = setTimeout(() => reset(proc), timeoutMs);
          pending = (value) => { clearTimeout(timer); pending = undefined; resolve(value); };
          proc.stdin.write(JSON.stringify({ bounds, maxControls }) + '\n');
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
