# 用 Win32 API 驱动原生「另存为」对话框：填入路径并点保存。
# 参数：-Path 目标文件全路径
param([Parameter(Mandatory = $true)][string]$Path)

Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class Dlg {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr parent, EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, uint msg, IntPtr w, string l);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern IntPtr GetParent(IntPtr h);
}
"@

$WM_SETTEXT = 0x000C
$WM_COMMAND = 0x0111
$IDOK = 1

$procs = Get-Process | Where-Object { $_.ProcessName -match '合同章' } | Select-Object -ExpandProperty Id
if (-not $procs) { Write-Error "合同章工具未运行"; exit 1 }

# 找「另存为」对话框
$script:dialog = [IntPtr]::Zero
$cbTop = [Dlg+EnumProc]{
  param($h, $l)
  if ([Dlg]::IsWindowVisible($h)) {
    $p = 0
    [void][Dlg]::GetWindowThreadProcessId($h, [ref]$p)
    if ($procs -contains $p) {
      $sb = New-Object System.Text.StringBuilder 512
      [void][Dlg]::GetWindowText($h, $sb, 512)
      if ($sb.ToString() -eq '另存为') { $script:dialog = $h }
    }
  }
  return $true
}
[void][Dlg]::EnumWindows($cbTop, [IntPtr]::Zero)
if ($script:dialog -eq [IntPtr]::Zero) { Write-Error "没找到「另存为」对话框"; exit 1 }
Write-Output "对话框 HWND = $($script:dialog)"

# 枚举子控件：找文件名编辑框（Edit）与保存按钮（Button）
$script:edits = @()
$script:buttons = @()
$cbChild = [Dlg+EnumProc]{
  param($h, $l)
  $cls = New-Object System.Text.StringBuilder 256
  [void][Dlg]::GetClassName($h, $cls, 256)
  $txt = New-Object System.Text.StringBuilder 512
  [void][Dlg]::GetWindowText($h, $txt, 512)
  if ($cls.ToString() -eq 'Edit') { $script:edits += [pscustomobject]@{ H = $h; Text = $txt.ToString() } }
  if ($cls.ToString() -eq 'Button') { $script:buttons += [pscustomobject]@{ H = $h; Text = $txt.ToString() } }
  return $true
}
[void][Dlg]::EnumChildWindows($script:dialog, $cbChild, [IntPtr]::Zero)

Write-Output "Edit 控件 $($script:edits.Count) 个:"
$script:edits | ForEach-Object { Write-Output "  [$($_.H)] '$($_.Text)'" }
Write-Output "Button 控件 $($script:buttons.Count) 个:"
$script:buttons | ForEach-Object { Write-Output "  [$($_.H)] '$($_.Text)'" }

if ($script:edits.Count -eq 0) { Write-Error "没找到文件名编辑框"; exit 1 }

# 文件名编辑框是第 1 个 Edit（ComboBox 内的 Edit 也被算进来，取文本为空或像文件名的那个）
$editTarget = $script:edits[0].H
foreach ($e in $script:edits) {
  if ($e.Text -match '\.pdf$' -or $e.Text -eq '') { $editTarget = $e.H; break }
}
Write-Output "填路径到 Edit [$editTarget]: $Path"
[void][Dlg]::SendMessage($editTarget, $WM_SETTEXT, [IntPtr]::Zero, $Path)
Start-Sleep -Milliseconds 400

# 点「保存」按钮
$saveBtn = ($script:buttons | Where-Object { $_.Text -match '保存|Save' } | Select-Object -First 1)
if (-not $saveBtn) { Write-Error "没找到保存按钮"; exit 1 }
Write-Output "点保存按钮 [$($saveBtn.H)] '$($saveBtn.Text)'"
[void][Dlg]::PostMessage($script:dialog, $WM_COMMAND, [IntPtr]$IDOK, $saveBtn.H)
Start-Sleep -Seconds 2

# 等对话框消失
for ($i = 0; $i -lt 20; $i++) {
  if (-not [Dlg]::IsWindowVisible($script:dialog)) { Write-Output "对话框已关闭"; exit 0 }
  Start-Sleep -Milliseconds 300
}
Write-Output "警告：对话框可能仍在"
exit 0
