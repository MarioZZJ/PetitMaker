param(
    [ValidateSet('Open','Start','Stop','Status','Pair','Share','Unshare')]
    [string]$Action = 'Open',
    [switch]$Quiet
)
$ErrorActionPreference = 'Stop'
$site = 'http://127.0.0.1:47853'
$lan = 'http://127.0.0.1:47855'
$client = New-Object System.Net.WebClient
$client.Proxy = $null
function Get-PetitMakerStatus {
    try { return $client.DownloadString("$site/__petit/status") -eq 'PetitMaker-Local' }
    catch { return $false }
}
function Get-PetitMakerShare {
    try { return $client.DownloadString("$lan/status") -eq 'PetitMaker-LAN' }
    catch { return $false }
}
function Stop-PetitMakerShare {
    if (Get-PetitMakerShare) {
        $client.Headers['X-Petit-LAN'] = 'stop'
        $null = $client.UploadString("$lan/stop", 'POST', '')
        $client.Headers.Remove('X-Petit-LAN')
    }
}
function Show-PetitMakerMessage([string]$Text, [int]$Seconds, [int]$Style) {
    if ($Quiet) { Write-Output $Text }
    else { $null = (New-Object -ComObject WScript.Shell).Popup($Text, $Seconds, '谷地工坊 PetitMaker', $Style) }
}
try {
    if ($Action -in 'Pair','Share') {
        if (-not (Get-PetitMakerShare)) {
            $node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
            $log = Join-Path $PSScriptRoot 'lan-startup.log'
            $child = Start-Process -FilePath $node -ArgumentList 'lan-host.mjs' -WorkingDirectory $PSScriptRoot -WindowStyle Hidden -RedirectStandardError $log -PassThru
            for ($i=0; $i -lt 80; $i++) {
                Start-Sleep -Milliseconds 160
                if ((Get-PetitMakerShare) -or $child.HasExited) { break }
            }
            if (-not (Get-PetitMakerShare)) { throw "无法启动局域网服务，请检查 47854 和 47855 端口及 $log" }
        }
        if ($Action -eq 'Pair') { Start-Process -FilePath "$lan/lan" }
        else { Write-Output "Sharing · $lan/lan" }
        return
    }
    if ($Action -eq 'Unshare') { Stop-PetitMakerShare; return }
    $running = Get-PetitMakerStatus
    if ($Action -eq 'Status') {
        if ($running) { Write-Output "Running $site" } else { Write-Output 'Stopped' }
        return
    }
    if ($Action -eq 'Stop') {
        Stop-PetitMakerShare
        if ($running) {
            $client.Headers['X-Petit-Control'] = 'stop'
            $null = $client.UploadString("$site/__petit/stop", 'POST', '')
            for ($i=0; $i -lt 30; $i++) {
                Start-Sleep -Milliseconds 100
                if (-not (Get-PetitMakerStatus)) { break }
            }
            if (Get-PetitMakerStatus) { throw '谷地工坊仍在运行，请稍后重试。' }
        }
        Show-PetitMakerMessage '谷地工坊本地服务已停止。' 2 64
        return
    }
    if (-not $running) {
        $node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
        $log = Join-Path $PSScriptRoot 'startup.log'
        $child = Start-Process -FilePath $node -ArgumentList 'server.mjs' -WorkingDirectory $PSScriptRoot -WindowStyle Hidden -RedirectStandardError $log -PassThru
        for ($i=0; $i -lt 100; $i++) {
            Start-Sleep -Milliseconds 150
            if (Get-PetitMakerStatus) { break }
            if ($child.HasExited) { break }
        }
        if (-not (Get-PetitMakerStatus)) { throw "无法启动谷地工坊。请检查端口 47853 和启动日志 $log" }
    }
    if ($Action -eq 'Open') { Start-Process -FilePath "$site/" }
    else { Write-Output "Running $site" }
} catch {
    Show-PetitMakerMessage $_.Exception.Message 0 16
    exit 1
} finally {
    $client.Dispose()
}
