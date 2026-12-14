# 诊断 PE 导入表：逐个 DLL 解析导入函数，报告本机缺失的入口点
param([Parameter(Mandatory = $true)][string]$Exe)

$ErrorActionPreference = 'Stop'
$bytes = [System.IO.File]::ReadAllBytes($Exe)

$peOff = [BitConverter]::ToInt32($bytes, 0x3C)
$optOff = $peOff + 24
$magic = [BitConverter]::ToUInt16($bytes, $optOff)
$pe32plus = ($magic -eq 0x20B)
$numRva = [BitConverter]::ToInt32($bytes, $optOff + 108)
$dirOff = $optOff + $(if ($pe32plus) { 112 } else { 96 })
$importRva = [BitConverter]::ToInt32($bytes, $dirOff + 8)

$numSec = [BitConverter]::ToUInt16($bytes, $peOff + 6)
$optSize = [BitConverter]::ToUInt16($bytes, $peOff + 20)
$secOff = $peOff + 24 + $optSize
$sections = @()
for ($i = 0; $i -lt $numSec; $i++) {
  $o = $secOff + $i * 40
  $sections += [pscustomobject]@{
    Va = [BitConverter]::ToInt32($bytes, $o + 12)
    VSize = [BitConverter]::ToInt32($bytes, $o + 8)
    Raw = [BitConverter]::ToInt32($bytes, $o + 20)
    RawSize = [BitConverter]::ToInt32($bytes, $o + 16)
  }
}

function Rva2Off([int]$rva) {
  foreach ($s in $sections) {
    if ($rva -ge $s.Va -and $rva -lt ($s.Va + [Math]::Max($s.VSize, $s.RawSize))) {
      return $s.Raw + ($rva - $s.Va)
    }
  }
  return -1
}

function ReadStr([int]$off) {
  $end = $off
  while ($bytes[$end] -ne 0) { $end++ }
  return [System.Text.Encoding]::ASCII.GetString($bytes, $off, $end - $off)
}

Add-Type -Namespace Win -Name Native -MemberDefinition @'
[DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Ansi)]
public static extern IntPtr LoadLibraryA(string name);
[DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Ansi)]
public static extern IntPtr GetProcAddress(IntPtr h, string name);
[DllImport("kernel32.dll")]
public static extern uint GetLastError();
'@

$thunkSize = if ($pe32plus) { 8 } else { 4 }
$missing = @()
$total = 0

$desc = Rva2Off $importRva
while ($true) {
  $nameRva = [BitConverter]::ToInt32($bytes, $desc + 12)
  $firstThunk = [BitConverter]::ToInt32($bytes, $desc + 16)
  if ($nameRva -eq 0 -and $firstThunk -eq 0) { break }
  $dllName = ReadStr (Rva2Off $nameRva)
  $hMod = [Win.Native]::LoadLibraryA($dllName)
  if ($hMod -eq [IntPtr]::Zero) {
    $missing += [pscustomobject]@{ Dll = $dllName; Func = '<整个 DLL 加载失败>' }
  } else {
    $t = Rva2Off $firstThunk
    while ($true) {
      $val = if ($pe32plus) { [BitConverter]::ToUInt64($bytes, $t) } else { [BitConverter]::ToUInt32($bytes, $t) }
      if ($val -eq 0) { break }
      # 最高位为 1 表示按序号导入（本程序不涉及，跳过）
      $isOrd = if ($pe32plus) { $val -ge [uint64]::Parse('9223372036854775808') } else { $val -ge [uint32]::Parse('2147483648') }
      if (-not $isOrd) {
        $hint = [BitConverter]::ToUInt16($bytes, (Rva2Off ([int]$val)) )
        $fn = ReadStr ((Rva2Off ([int]$val)) + 2)
        $total++
        if ([Win.Native]::GetProcAddress($hMod, $fn) -eq [IntPtr]::Zero) {
          $missing += [pscustomobject]@{ Dll = $dllName; Func = $fn }
        }
      }
      $t += $thunkSize
    }
  }
  $desc += 20
}

"检查导入函数总数: $total"
if ($missing.Count -eq 0) {
  "所有导入函数在本机均可解析"
} else {
  "本机缺失 $($missing.Count) 个导入:"
  $missing | Format-Table -AutoSize
}
