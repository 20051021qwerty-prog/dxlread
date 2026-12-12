$ErrorActionPreference = "Stop"
$OutputEncoding = [Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$rootDir = Split-Path -Parent $PSScriptRoot
$webDir = Join-Path $rootDir "web"
$winDir = $PSScriptRoot
$distDir = Join-Path $rootDir "dist\dxlread"
$wv2Dir = Join-Path $winDir "packages\webview2"
$csc = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"

if (-not (Test-Path $csc)) {
    throw "未找到 .NET Framework 4.x 编译器: $csc"
}

Write-Output "=== 1. 构建前端静态资源 ==="
Push-Location $webDir
try {
    npm run build
    if ($LASTEXITCODE -ne 0) { throw "前端构建失败" }
} finally {
    Pop-Location
}

Write-Output "=== 2. 准备输出目录并复制 WebView2 官方 DLL ==="
New-Item -ItemType Directory -Force -Path $distDir | Out-Null

$coreDll = Join-Path $wv2Dir "lib\net462\Microsoft.Web.WebView2.Core.dll"
$winFormsDll = Join-Path $wv2Dir "lib\net462\Microsoft.Web.WebView2.WinForms.dll"
$loaderDll = Join-Path $wv2Dir "runtimes\win-x64\native\WebView2Loader.dll"

foreach ($dll in @($coreDll, $winFormsDll, $loaderDll)) {
    if (-not (Test-Path $dll)) { throw "缺少官方 DLL: $dll" }
    Copy-Item $dll $distDir -Force
}

$csFiles = @(
    (Join-Path $winDir "Program.cs"),
    (Join-Path $winDir "MainForm.cs"),
    (Join-Path $winDir "FileAssociation.cs"),
    (Join-Path $winDir "ConfigStore.cs"),
    (Join-Path $winDir "AppIcon.cs")
)

$commonArgs = @(
    "/nologo",
    "/target:winexe",
    "/platform:x64",
    "/optimize+",
    "/utf8output",
    "/reference:System.dll",
    "/reference:System.Core.dll",
    "/reference:System.Drawing.dll",
    "/reference:System.Windows.Forms.dll",
    "/reference:System.Web.Extensions.dll",
    "/reference:$coreDll",
    "/reference:$winFormsDll"
)

$icoPath = Join-Path $winDir "dxlread.ico"
$exePath = Join-Path $distDir "dxlread.exe"

Write-Output "=== 3. 生成应用多尺寸图标 ==="
$tmpExe = Join-Path $distDir "_icogen.exe"
& $csc @commonArgs "/out:$tmpExe" @csFiles
if ($LASTEXITCODE -ne 0) { throw "首次编译失败" }
Start-Process -FilePath $tmpExe -ArgumentList @("--gen-icon", $icoPath) -Wait
Remove-Item $tmpExe -Force -ErrorAction SilentlyContinue
if (-not (Test-Path $icoPath)) { throw "生成图标失败: $icoPath" }

Write-Output "=== 4. 编译最终绿色便携版 dxlread.exe ==="
& $csc @commonArgs "/win32icon:$icoPath" "/out:$exePath" @csFiles
if ($LASTEXITCODE -ne 0) { throw "最终编译失败" }

Write-Output "=== 5. 统计便携版体积 ==="
$allFiles = Get-ChildItem $distDir -Recurse -File | Where-Object { $_.FullName -notmatch "\\data\\" }
$totalBytes = ($allFiles | Measure-Object -Property Length -Sum).Sum
$coreBytes = ($allFiles | Where-Object { $_.FullName -notmatch "\\vendor\\" } | Measure-Object -Property Length -Sum).Sum

Write-Output ("绿色便携目录: " + $distDir)
Write-Output ("主程序 dxlread.exe: " + [math]::Round((Get-Item $exePath).Length / 1KB, 1) + " KB")
Write-Output ("不含懒加载插件的核心体积: " + [math]::Round($coreBytes / 1MB, 2) + " MB")
Write-Output ("含 KaTeX + Mermaid 离线全量体积: " + [math]::Round($totalBytes / 1MB, 2) + " MB")
