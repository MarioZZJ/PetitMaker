$ErrorActionPreference = 'Stop'
$desktop = [Environment]::GetFolderPath('DesktopDirectory')
$control = Join-Path $PSScriptRoot 'control.ps1'
$exe = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
$icon = Join-Path $PSScriptRoot 'PetitMaker.ico'
# Wrap the original PNGs as a Windows icon at their original resolutions.
$images = @(
    @{ Size = 16; File = 'favicon-16.png' }
    @{ Size = 32; File = 'favicon-32.png' }
    @{ Size = 0; File = 'logo-256.png' }
)
$writer = New-Object IO.BinaryWriter([IO.File]::Create($icon))
try {
    $writer.Write([uint16]0)
    $writer.Write([uint16]1)
    $writer.Write([uint16]$images.Count)
    $offset = 6 + 16 * $images.Count
    foreach ($image in $images) {
        $image.Bytes = [IO.File]::ReadAllBytes((Join-Path $PSScriptRoot ('..\public\' + $image.File)))
        $writer.Write([byte]$image.Size)
        $writer.Write([byte]$image.Size)
        $writer.Write([uint16]0)
        $writer.Write([uint16]1)
        $writer.Write([uint16]32)
        $writer.Write([int]$image.Bytes.Length)
        $writer.Write([int]$offset)
        $offset += $image.Bytes.Length
    }
    foreach ($image in $images) { $writer.Write([byte[]]$image.Bytes) }
} finally { $writer.Dispose() }

$shell = New-Object -ComObject WScript.Shell
function New-PetitMakerShortcut($Name, $Action, $IconPath, $Description) {
    $path = Join-Path $desktop "$Name.lnk"
    $link = $shell.CreateShortcut($path)
    if ((Test-Path -LiteralPath $path) -and -not $link.Arguments.Contains($control)) {
        throw "已有同名快捷方式 $path"
    }
    $link.TargetPath = $exe
    $link.Arguments = "-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$control`" -Action $Action"
    $link.WorkingDirectory = $PSScriptRoot
    $link.IconLocation = $IconPath
    $link.Description = $Description
    $link.WindowStyle = 7
    $link.Save()
    Write-Output $path
}
New-PetitMakerShortcut '谷地工坊 - 打开' 'Open' "$icon,0" '打开本地 PetitMaker，使用 Magpie 的 GPT-6.3 Astra 规划星球'
New-PetitMakerShortcut '谷地工坊 - 停止' 'Stop' "$env:SystemRoot\System32\shell32.dll,131" '停止本地 PetitMaker，保留 Magpie 和浏览器存档'
New-PetitMakerShortcut '谷地工坊 - 局域网' 'Pair' "$icon,0" '打开手机和平板扫码配对页面，查看已同步的地图'

$designs = Join-Path $HOME 'Documents\PetitMaker\designs'
if (!(Test-Path -LiteralPath $designs)) { $null = New-Item -Path $designs -ItemType Directory }
$directoryLink = Join-Path $desktop '谷地工坊 - 设计文件夹.lnk'
if (!(Test-Path -LiteralPath $directoryLink)) {
    $link = $shell.CreateShortcut($directoryLink)
    $link.TargetPath = $designs
    $link.Description = '谷地工坊同步的地图、会话和智能体提案'
    $link.Save()
    Write-Output $directoryLink
}
