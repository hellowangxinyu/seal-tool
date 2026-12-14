# 构建前后遮蔽/恢复 mingw 的 default-manifest.o。
# 背景：gcc specs 含 %:if-exists(default-manifest.o%s)，该文件存在就会被自动链接，
# 与 tauri-build 生成的含 Common-Controls 的 manifest 冲突（ld 报
# ".rsrc merge failure: multiple non-default manifests"），最终 exe 可能被塞进
# 缺 Common-Controls 的那份，进程启动即 0xC0000139（找不到 TaskDialogIndirect 入口点）。
#
# 注意：本机存在两套内容相同的 mingw（D:\开发\markdown阅读器\... 与 D:\mdreader\...），
# 链接器日志显示实际调用的是 D:\mdreader 那套，所以两套都要处理。
#
# 用法：-Action Hide | Restore
# 本文件必须保存为 UTF-8 with BOM，否则 Windows PowerShell 5.1 按 GBK 解析会报语法错。
param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('Hide', 'Restore')]
    [string]$Action
)

$ErrorActionPreference = 'Stop'

$roots = @(
    'D:\开发\markdown阅读器\.tools\mingw64\mingw64',
    'D:\mdreader\.tools\mingw64\mingw64'
)

$found = 0
foreach ($root in $roots) {
    $target = Join-Path $root 'x86_64-w64-mingw32\lib\default-manifest.o'
    $masked = "$target.buildmask"

    $hasTarget = Test-Path -LiteralPath $target
    $hasMasked = Test-Path -LiteralPath $masked

    if (-not ($hasTarget -or $hasMasked)) {
        continue
    }
    $found++

    if ($Action -eq 'Hide') {
        if ($hasMasked) {
            Write-Host "已遮蔽，跳过: $target"
            continue
        }
        try {
            Rename-Item -LiteralPath $target -NewName 'default-manifest.o.buildmask' -Force
            Write-Host "已遮蔽: $target"
        } catch {
            Write-Error "遮蔽失败: $target -> $($_.Exception.Message)"
            exit 1
        }
    } else {
        if ($hasMasked) {
            try {
                Rename-Item -LiteralPath $masked -NewName 'default-manifest.o' -Force
                Write-Host "已恢复: $target"
            } catch {
                Write-Error "恢复失败: $masked -> $($_.Exception.Message)"
                exit 1
            }
        } else {
            Write-Host "无需恢复: $target"
        }
    }
}

if ($found -eq 0) {
    Write-Host "未找到 default-manifest.o（两套 mingw 均无），跳过 $Action"
}
exit 0
