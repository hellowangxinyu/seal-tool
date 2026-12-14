# 把构建产物安装到 release\合同章工具.exe。
# build.bat 是 GBK 编码，cmd 在部分代码页下复制/命名中文文件会失败（Access is denied），
# 因此复制、覆盖、清理都在此脚本内一次完成。
# 本文件必须保存为 UTF-8 with BOM，Windows PowerShell 5.1 才能正确识别中文。
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$dir = Join-Path $root 'release'
$built = 'D:\rustbuild\seal-tool\release\seal-tool.exe'
$dst = Join-Path $dir '合同章工具.exe'

if (-not (Test-Path -LiteralPath $built)) {
    Write-Error "构建产物不存在: $built"
    exit 1
}
if (-not (Test-Path -LiteralPath $dir)) {
    New-Item -ItemType Directory -Path $dir -Force | Out-Null
}

# 允许覆盖：先卸载旧文件的只读属性，再删除
if (Test-Path -LiteralPath $dst) {
    try {
        Set-ItemProperty -LiteralPath $dst -Name IsReadOnly -Value $false -ErrorAction SilentlyContinue
        Remove-Item -LiteralPath $dst -Force
    } catch {
        Write-Error "旧产物被占用，请先关闭正在运行的合同章工具: $($_.Exception.Message)"
        exit 1
    }
}

Copy-Item -LiteralPath $built -Destination $dst -Force

# 清理中间产物与历史乱码文件名
$stale = Get-ChildItem -LiteralPath $dir -File -Filter '*.exe' | Where-Object { $_.Name -ne '合同章工具.exe' }
foreach ($f in $stale) {
    try {
        Remove-Item -LiteralPath $f.FullName -Force
        Write-Host "清理残留: $($f.Name)"
    } catch {
        Write-Host "未能清理（将不影响交付）: $($f.Name)"
    }
}

$item = Get-Item -LiteralPath $dst
Write-Host ("输出: {0}  ({1:N0} 字节)" -f $item.Name, $item.Length)
exit 0
