import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import test from 'node:test';

const path = fileURLToPath(new URL('../lib/dual-monitor.cs', import.meta.url));
const source = readFileSync(path, 'utf8');
const between = (from, to) => source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from)));

// Compiles the worker source and calls only pure helpers: no Init(), no
// capture, no SendInput/SetCursorPos/PostMessage. Never touches the desktop.
test('native worker compiles under Windows PowerShell and pure helpers keep their contracts', { skip: process.platform !== 'win32' && 'Windows only' }, () => {
  const script = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing,System.Windows.Forms,UIAutomationClient,UIAutomationTypes,WindowsBase
Add-Type -Path $env:SKYWING_CS -ReferencedAssemblies System.Drawing,System.Windows.Forms,UIAutomationClient,UIAutomationTypes,WindowsBase
$wheel = @(-3, 1, 0, 119, -119, 120, -240, 10000, -10000) | ForEach-Object { [SkywingNative]::WheelDelta($_) }
$classes = @('Chrome_WidgetWin_1', 'Chrome_RenderWidgetHostHWND', 'Intermediate D3D Window', 'MozillaWindowClass',
  'Windows.UI.Core.CoreWindow', 'ApplicationFrameInputSinkWindow', 'Microsoft.UI.Content.DesktopChildSiteBridge',
  'Notepad', 'Edit', 'Button', '', 'Chrome_Widget')
$ignores = $classes | ForEach-Object { [SkywingNative]::IgnoresPostedInput($_) }
$shell = @('Shell_TrayWnd', 'Shell_SecondaryTrayWnd', 'Progman', 'WorkerW', 'tooltips_class32', 'Notepad') | ForEach-Object { [SkywingNative]::ShellClass($_) }
$z = [IntPtr]::Zero; $a = [IntPtr]101; $b = [IntPtr]202
$same = @(
  [SkywingNative]::SameTopLevel($a, $a, $b),
  [SkywingNative]::SameTopLevel($b, $a, $b),
  [SkywingNative]::SameTopLevel($z, $a, $b),
  [SkywingNative]::SameTopLevel($a, $a, $z)
)
ConvertTo-Json -Compress @{ wheel = $wheel; ignores = $ignores; shell = $shell; same = $same }`;
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    env: { ...process.env, SKYWING_CS: path }, encoding: 'utf8', windowsHide: true, timeout: 60000,
  });
  const r = JSON.parse(out.trim().split(/\r?\n/).at(-1));
  // Notches scale to WHEEL_DELTA; raw wheel units pass through; clamp to the signed 16-bit high word.
  assert.deepEqual(r.wheel, [-360, 120, 0, 14280, -14280, 120, -240, 10000, -10000]);
  assert.deepEqual(r.ignores, [true, true, true, true, true, true, true, false, false, false, false, false]);
  assert.deepEqual(r.shell, [true, true, true, true, true, false]);
  assert.deepEqual(r.same, [true, true, false, false]);
});

test('flash-borrow restores the cursor strictly but focus only best-effort', () => {
  const borrow = between('static object Borrow(', 'public static object Act(');
  assert.doesNotMatch(borrow, /Cursor or focus restoration failed/);
  const restore = borrow.slice(borrow.lastIndexOf('finally'));
  assert.match(restore, /bool restored = SetCursorPos\(prev\.X, prev\.Y\);/);
  assert.match(restore, /if \(fg != IntPtr\.Zero && GetForegroundWindow\(\) != fg\)\s+SetForegroundWindow\(fg\);/);
  assert.match(restore, /if \(!restored\)\s+throw/);
  assert.match(borrow, /return Ok\("flash-borrow", focusRestored\);/);
});

test('flash-borrow keys require the target foreground and focus inside the same top-level window', () => {
  const borrow = between('static object Borrow(', 'public static object Act(');
  assert.match(borrow, /GetWindowThreadProcessId\(root, out owner\)/);
  assert.match(borrow, /GetForegroundWindow\(\) != root \|\| thread == 0 \|\| !GetGUIThreadInfo\(thread, ref info\) \|\| !SameTopLevel\(info\.focus, hwnd, root\)/);
  assert.doesNotMatch(borrow, /GetGUIThreadInfo\(0,/);
  // Re-checked right before SendInput, within the 2px mixed-DPI tolerance (Audit #1) and never strictly.
  assert.match(borrow, /if \(GetForegroundWindow\(\) != root \|\| !NearPoint\(CursorPosition\(\), p, 2\)\)\s+return Block/);
  assert.doesNotMatch(borrow, /CursorPosition\(\) != p\b/);
});

test('posted input skips hosts that ignore it, except wheel; both wheel paths share units', () => {
  const act = between('public static object Act(', '\n}');
  assert.match(act, /bool postable = type == "scroll" \|\| !\(IgnoresPostedInput\(ClassOf\(hwnd\)\) \|\| IgnoresPostedInput\(ClassOf\(GetAncestor\(hwnd, 2\)\)\)\);/);
  assert.match(act, /if \(postable && Post\(/);
  assert.match(source, /post\(0x20a, WheelDelta\(delta\) << 16, Packed\(p\)\)/);
  assert.match(source, /Send\(MouseEvent\(0x800, WheelDelta\(delta\)\)\)/);
});

test('capture blits once from the screen DC, releases DCs and caches the JPEG codec', () => {
  const capture = between('public static object Capture(', 'static IntPtr overlayHandle;');
  assert.doesNotMatch(capture, /CopyFromScreen|Format24bppRgb|InterpolationMode/);
  assert.match(capture, /StretchBlt\(hdc, 0, 0, width, height, screen, x, y, w, h, 0x00CC0020\)/);
  assert.match(capture, /SetStretchBltMode\(hdc, 4\)/);
  assert.match(capture, /finally\s+\{\s+g\.ReleaseHdc\(hdc\);/);
  assert.match(capture, /finally\s+\{\s+ReleaseDC\(IntPtr\.Zero, screen\);/);
  assert.equal(source.match(/GetImageEncoders\(\)/g).length, 1);
  assert.match(source, /static readonly ImageCodecInfo JpegCodec = /);
});

test('overlay disposes the replaced region and its font; active window skips shell helpers', () => {
  const draw = between('public void Draw(', 'protected override void OnPaint');
  assert.match(draw, /var previous = Region;[\s\S]*Region = new Region\([\s\S]*previous\.Dispose\(\);/);
  const paint = between('protected override void OnPaint', 'readonly Font font');
  assert.doesNotMatch(paint, /new Font\(/, 'no GDI font allocated per paint');
  assert.match(source, /font\.Dispose\(\);/);
  const top = between('static object Top(', 'public static object Capture(');
  assert.match(top, /r\.right - r\.left < 20 \|\| r\.bottom - r\.top < 20/);
  assert.match(top, /if \(ShellClass\(cls\) \|\| \(GetWindowLongW\(hwnd, -20\) & 0x08000000\) != 0\)\s+return true;/);
  assert.match(top, /string app = ProcessName\(pid\);/);
  assert.doesNotMatch(source, /Process\.GetProcessById/, 'no full process snapshot per frame');
  const name = between('static string ProcessName(', 'static object Top(');
  assert.match(name, /OpenProcess\(0x1000, false, pid\)/);
  assert.match(name, /finally\s+\{\s+CloseHandle\(handle\);/);
});

// 8-bit RGBA, non-interlaced: all System.Drawing writes for a 32bppArgb bitmap.
function decodePng(buffer) {
  let width, height, offset = 8;
  const data = [];
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset), type = buffer.toString('latin1', offset + 4, offset + 8);
    const chunk = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') { width = chunk.readUInt32BE(0); height = chunk.readUInt32BE(4); assert.deepEqual([...chunk.subarray(8, 13)], [8, 6, 0, 0, 0]); }
    if (type === 'IDAT') data.push(chunk);
    offset += length + 12;
  }
  const raw = inflateSync(Buffer.concat(data)), stride = width * 4, pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)], line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let i = 0; i < stride; i++) {
      const a = i >= 4 ? pixels[y * stride + i - 4] : 0, b = y ? pixels[(y - 1) * stride + i] : 0, c = y && i >= 4 ? pixels[(y - 1) * stride + i - 4] : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      const predicted = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][filter];
      pixels[y * stride + i] = (line[i] + predicted) & 255;
    }
  }
  return { width, height, at: (x, y) => [...pixels.subarray((y * width + x) * 4, (y * width + x) * 4 + 3)] };
}

// Renders the overlay artwork into a bitmap only: no window is created and nothing is shown.
test('virtual cursor artwork: teal pointer with white rim and dark outline, slate badge, no colour-key fringe, DPI scaled', { skip: process.platform !== 'win32' && 'Windows only' }, () => {
  const script = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing,System.Windows.Forms,UIAutomationClient,UIAutomationTypes,WindowsBase
Add-Type -Path $env:SKYWING_CS -ReferencedAssemblies System.Drawing,System.Windows.Forms,UIAutomationClient,UIAutomationTypes,WindowsBase
ConvertTo-Json -Compress @(
  [SkywingNative]::CursorPreview('click', 1, 255, 255, 255),
  [SkywingNative]::CursorPreview('click', 2, 255, 255, 255),
  [SkywingNative]::CursorPreview('click', 2, 16, 16, 20),
  [SkywingNative]::CursorPreview('clipboard_paste', 1, 255, 255, 255))`;
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    env: { ...process.env, SKYWING_CS: path }, encoding: 'utf8', windowsHide: true, timeout: 60000,
  });
  const [small, large, dark, long] = JSON.parse(out.trim().split(/\r?\n/).at(-1)).map(b64 => decodePng(Buffer.from(b64, 'base64')));
  // 96-DPI artwork is 42 px tall; a 200% monitor doubles it so the badge stays legible on 4K.
  assert.equal(small.height, 42);
  assert.equal(large.height, 84);
  assert.ok(Math.abs(large.width - small.width * 2) <= 2, `${small.width} -> ${large.width}`);
  assert.ok(long.width > small.width + 40, 'the badge grows with its label');
  const same = (a, b) => a.every((v, i) => v === b[i]);
  for (const [image, wallpaper] of [[small, [255, 255, 255]], [large, [255, 255, 255]], [dark, [16, 16, 20]]]) {
    const art = [];
    for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) { const p = image.at(x, y); if (!same(p, wallpaper)) art.push(p); }
    // Keyed pixels show the desktop: the corners away from the pointer and the gap above the badge.
    for (const [x, y] of [[image.width - 1, 0], [image.width - 1, image.height - 1], [0, image.height - 1], [image.width >> 1, 2]]) assert.deepEqual(image.at(x, y), wallpaper);
    const count = colour => art.filter(p => same(p, colour)).length;
    assert.ok(count([13, 148, 136]) > 60, 'teal pointer fill');
    assert.ok(count([255, 255, 255]) > 15 || wallpaper[0] === 255, 'white rim and label');
    assert.ok(count([15, 23, 42]) > 400, 'opaque slate badge');
    assert.ok(count([45, 212, 191]) > 8, 'mint status dot');
    // Anti-aliased edges fade to near-black. A saturated key (the old magenta) left a red-heavy
    // fringe on every curve; nothing in this palette has red above green.
    assert.deepEqual(art.filter(([r, g]) => r > g + 12), []);
  }
  assert.match(source, /BackColor = TransparencyKey = OverlayKey;/);
  assert.doesNotMatch(source, /Color\.Magenta/);
  const paint = between('static void PaintCursor(', 'public static string CursorPreview(');
  assert.match(paint, /g\.ScaleTransform\(scale, scale\);/);
  assert.doesNotMatch(paint, /new Font\(/, 'the label font is created once per overlay');
  assert.match(between('public void Draw(', 'protected override void OnPaint'), /scale = DpiScale\(p\);\s+Size = CursorSize\(label, font, scale\);/);
});

test('browser and Direct3D hosts skip UIA for clicks so web-game clicks reach real input; Win32 and text keep UIA', () => {
  const act = between('public static object Act(', '\n}');
  assert.match(act, /bool ignoresPost = IgnoresPostedInput\(ClassOf\(hwnd\)\) \|\| IgnoresPostedInput\(ClassOf\(GetAncestor\(hwnd, 2\)\)\);/);
  assert.match(act, /bool uiaClick = type == "click" && count == 1 && \(String\.IsNullOrEmpty\(button\) \|\| button == "left"\) && !ignoresPost;/);
  assert.match(act, /if \(\(type == "text" \|\| uiaClick\) && Uia\(p, type, text, area, guard\)\)/);
  // The UIA attempt comes before the posted/borrowed path, which still decides with the pinned postable line.
  assert.ok(act.indexOf('uiaClick') < act.indexOf('bool postable = type == "scroll"'));
});

test('flash-borrow tolerates 2 px DPI landing and holds web-game clicks long enough for canvas hit-testing', () => {
  const borrow = between('static object Borrow(', 'public static object Act(');
  assert.match(borrow, /if \(!MoveCursorTo\(p, out p\) \|\| !area\.Contains\(p\)\)\s+return Block\("Cursor unavailable"\);/);
  assert.doesNotMatch(borrow, /if \(!SetCursorPos\(p\.X, p\.Y\) \|\| CursorPosition\(\) != p\)/);
  const click = borrow.slice(borrow.indexOf('else if (type == "click")'), borrow.indexOf('return Block("Unsupported action")'));
  assert.match(click, /Thread\.Sleep\(12\);\s+for \(int i = 0; i < count; i\+\+\)/);
  assert.match(click, /if \(!NearPoint\(CursorPosition\(\), p, 2\) \|\| !SameTopLevel\(WindowFromPoint\(p\), hwnd, root\)\)\s+return Block\("Click target changed"\);/);
  assert.match(click, /Send\(MouseEvent\(down, 0\)\);\s+try\s+\{\s+Thread\.Sleep\(28\);\s+\}\s+finally\s+\{\s+Send\(MouseEvent\(down \* 2, 0\)\);\s+\}\s+Thread\.Sleep\(12\);/);
  assert.doesNotMatch(click, /Send\(MouseEvent\(down, 0\), MouseEvent\(down \* 2, 0\)\)/, 'no zero-length press');
  const move = between('static bool MoveCursorTo(', 'static object Borrow(');
  assert.match(move, /bool moved = SetCursorPos\(target\.X, target\.Y\);\s+if \(!moved \|\| !NearPoint\(CursorPosition\(\), target, 2\)\)\s+moved = SetCursorPos\(target\.X, target\.Y\);\s+landed = CursorPosition\(\);\s+return moved && NearPoint\(landed, target, 2\);/);
  assert.match(source, /public static bool NearPoint\(Point a, Point b, int tol\)\s+\{\s+return Math\.Abs\(a\.X - b\.X\) <= tol && Math\.Abs\(a\.Y - b\.Y\) <= tol;/);
});

test('capture paints the coordinate ruler only on request and the helper disposes its GDI objects', () => {
  assert.match(source, /public static object Capture\(string id, int x, int y, int w, int h, int maxW, int maxH, bool guard, bool grid = false\)/);
  const capture = between('public static object Capture(', 'static IntPtr overlayHandle;');
  assert.match(capture, /if \(grid\)\s+DrawRuler\(dst\);\s+dst\.Save\(stream, JpegCodec, JpegOptions\);/);
  const ruler = between('public static void DrawRuler(', 'public static string RulerPreview(');
  assert.match(ruler, /using \(var pen = new Pen\(Color\.FromArgb\(95, 45, 212, 191\), 1\)\)/);
  for (const part of ['using (var g = Graphics.FromImage(image))', 'using (var back = new SolidBrush(', 'using (var ink = new SolidBrush(', 'using (var font = new Font(']) assert.ok(ruler.includes(part), part);
  assert.match(source, /RulerLabels = \{ "0\.2", "0\.4", "0\.6", "0\.8" \}/);
});

// Pure helpers only: NearPoint math and the ruler painted onto an offscreen bitmap. No capture, no input.
test('NearPoint tolerance and the offscreen ruler artwork', { skip: process.platform !== 'win32' && 'Windows only' }, () => {
  const script = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing,System.Windows.Forms,UIAutomationClient,UIAutomationTypes,WindowsBase
Add-Type -Path $env:SKYWING_CS -ReferencedAssemblies System.Drawing,System.Windows.Forms,UIAutomationClient,UIAutomationTypes,WindowsBase
$p = { param($x, $y) New-Object System.Drawing.Point -ArgumentList $x, $y }
$near = @(
  [SkywingNative]::NearPoint((& $p 10 10), (& $p 12 8), 2),
  [SkywingNative]::NearPoint((& $p 10 10), (& $p 13 10), 2),
  [SkywingNative]::NearPoint((& $p 10 10), (& $p 10 7), 2),
  [SkywingNative]::NearPoint((& $p -5 -5), (& $p -5 -5), 0)
)
ConvertTo-Json -Compress @{ near = $near; big = [SkywingNative]::RulerPreview(200, 100, 255, 255, 255); tiny = [SkywingNative]::RulerPreview(30, 30, 255, 255, 255) }`;
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    env: { ...process.env, SKYWING_CS: path }, encoding: 'utf8', windowsHide: true, timeout: 60000,
  });
  const r = JSON.parse(out.trim().split(/\r?\n/).at(-1));
  assert.deepEqual(r.near, [true, false, false, true]);
  const big = decodePng(Buffer.from(r.big, 'base64')), tiny = decodePng(Buffer.from(r.tiny, 'base64'));
  const white = [255, 255, 255];
  const teal = ([red, green, blue]) => red < 220 && green > red + 30 && blue > red + 30;
  // Vertical guides at 0.2 / 0.4 / 0.6 / 0.8 of 200 px, horizontal ones at 0.2..0.8 of 100 px: translucent teal.
  for (const x of [40, 80, 120, 160]) assert.ok(teal(big.at(x, 70)), `vertical guide at x=${x}: ${big.at(x, 70)}`);
  for (const y of [20, 40, 60, 80]) assert.ok(teal(big.at(190, y)), `horizontal guide at y=${y}: ${big.at(190, y)}`);
  // Between the guides the frame is untouched, so the picture stays readable.
  for (const [x, y] of [[30, 70], [100, 50], [190, 90], [60, 30]]) assert.deepEqual(big.at(x, y), white, `${x},${y}`);
  // Dark-backed labels sit on the top and left edges beside each guide.
  assert.ok(big.at(43, 2)[0] < 160, `top label backing: ${big.at(43, 2)}`);
  assert.ok(big.at(2, 23)[0] < 160, `left label backing: ${big.at(2, 23)}`);
  // Thumbnails too small for a legible ruler stay clean.
  for (let x = 0; x < 30; x++) assert.deepEqual(tiny.at(x, 15), white);
});
