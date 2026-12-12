# Upload only reviewed application bundles, dependency manifests and systemd units.
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')
$settings=[System.Net.NetworkCredential]::new('',(Get-Content -LiteralPath .deploy-local/connection.dpapi | ConvertTo-SecureString)).Password | ConvertFrom-Json
$opts=@('-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=15','-o','LogLevel=ERROR')
if ($settings.key) { $opts+=@('-i',$settings.key,'-o','IdentitiesOnly=yes') }
$target=$settings.user+'@'+$settings.address
$archive='.deploy-local/release.tar.gz'
$files = @('package.json','pnpm-workspace.yaml','pnpm-lock.yaml','apps/server/package.json','packages/shared/package.json',
    'deploy/ai-housekeeper.service','deploy/ai-housekeeper-backup.service','deploy/ai-housekeeper-backup.timer')
foreach($folder in @('apps/server/dist','apps/web/dist','packages/shared/dist')) {
  $root=(Get-Location).Path
  foreach($item in Get-ChildItem -LiteralPath $folder -File -Recurse -Force) {
    $relative=[System.IO.Path]::GetRelativePath($root,$item.FullName).Replace('\','/')
    if ($item.LinkType -or $relative -notmatch '^(apps/server/dist/[A-Za-z]+\.js|packages/shared/dist/index\.(js|d\.ts)|apps/web/dist/((index\.html|manifest(-blue)?\.json|mark(-blue)?\.svg|garden\.svg|coast\.svg|whale\.svg|whale-(chibi|standard)\.png|whale-credits\.txt)|assets/index-[\w-]+\.(css|js)))$') {
      throw 'Unexpected file in build output'
    }
    $files+=$relative
  }
}
tar -czf $archive @files
if ($LASTEXITCODE -ne 0) { throw 'Packaging failed' }
$hash=(Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant()
$id=$hash.Substring(0,16)
$opsHash=(Get-FileHash -LiteralPath deploy/activate.sh -Algorithm SHA256).Hash.ToLowerInvariant()
Write-Output "Uploading $($files.Count) runtime files for release $id"
& scp @opts -q -P $settings.port $archive "${target}:/opt/ai-housekeeper/$id.tar.gz" 2>$null
if ($LASTEXITCODE -ne 0) { throw 'Upload failed' }
& scp @opts -q -P $settings.port deploy/activate.sh "${target}:/opt/ai-housekeeper/activate.sh" 2>$null
if ($LASTEXITCODE -ne 0) { throw 'Activation script upload failed' }
$command="cd /opt/ai-housekeeper && echo '$hash  $id.tar.gz' | sha256sum -c - && echo '$opsHash  activate.sh' | sha256sum -c - && bash activate.sh $id"
& ssh @opts -p $settings.port $target $command 2>&1 | ForEach-Object { ([string]$_).Replace($settings.address,'[ECS]') }
if ($LASTEXITCODE -ne 0) {throw 'Release failed'}
