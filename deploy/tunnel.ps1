$ErrorActionPreference='Stop'
$path=Join-Path $PSScriptRoot '..\.deploy-local\connection.dpapi'
$settings=[System.Net.NetworkCredential]::new('',(Get-Content -LiteralPath $path | ConvertTo-SecureString)).Password | ConvertFrom-Json
$opts=@('-N','-L','127.0.0.1:18351:127.0.0.1:3100','-o','ServerAliveInterval=25','-o','ExitOnForwardFailure=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=8')
if($settings.key){$opts+=@('-i',$settings.key,'-o','IdentitiesOnly=yes')}
$target=$settings.user+'@'+$settings.address
Write-Output 'Use http://localhost:18351/ in your browser while this window is open.'
Write-Output 'Press Ctrl+C to close the SSH tunnel.'
& ssh @opts -p $settings.port $target
exit $LASTEXITCODE
