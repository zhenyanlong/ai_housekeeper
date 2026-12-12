# Run on Windows under the account that will start the SSH session.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()
$form = New-Object System.Windows.Forms.Form
$form.Text = '鲸鱼娘管家 · 阿里云 SSH 连接信息'
$form.ClientSize = [System.Drawing.Size]::new(510,390)
$form.StartPosition = 'CenterScreen'
$form.Font = [System.Drawing.Font]::new('Microsoft YaHei UI',10)
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false
function Add-Description([string]$text,[int]$top,[int]$left=20,[int]$width=468,[int]$height=24) {
  $label = New-Object System.Windows.Forms.Label
  $label.SetBounds($left,$top,$width,$height)
  $label.Text=$text
  $form.Controls.Add($label)
}
function Add-ConnectionField([string]$name,[int]$top,[string]$value=''){
  Add-Description $name ($top+2) 20 144
  $field=New-Object System.Windows.Forms.TextBox
  $field.SetBounds(165,$top,320,28)
  $field.Text=$value
  $form.Controls.Add($field)
  return $field
}
Add-Description '只在本机加密保存连接参数，不会写入代码或聊天。请勿在此输入密码或私钥内容。' 17 20 468 50
$ip=Add-ConnectionField 'ECS 公网 IPv4' 73
$ip.UseSystemPasswordChar=$true
$userName=Add-ConnectionField 'SSH 用户' 112 'root'
$port=Add-ConnectionField 'SSH 端口' 151 '22'
$identity=Add-ConnectionField '密钥文件路径（可选）' 190
$domain=Add-ConnectionField '已解析域名（可选）' 229
Add-Description '留空密钥路径时使用系统 SSH。若需密码，请在稍后弹出的系统 SSH 窗口输入。域名用于配置 HTTPS。' 271 20 468 50
$button=New-Object System.Windows.Forms.Button
$button.SetBounds(335,329,150,38)
$button.Text='保存连接信息'
$form.Controls.Add($button)
$form.AcceptButton=$button
$button.Add_Click({
  $address=$ip.Text.Trim()
  $login=$userName.Text.Trim()
  $key=$identity.Text.Trim().Trim('"')
  $hostName=$domain.Text.Trim().ToLowerInvariant()
  $parsed=$null
  if ($address -notmatch '^\d{1,3}(\.\d{1,3}){3}$' -or ![System.Net.IPAddress]::TryParse($address,[ref]$parsed) -or
      $login -cnotmatch '^[a-zA-Z_][a-zA-Z0-9_.-]{0,31}$' -or $port.Text -notmatch '^\d{1,5}$' -or [int]$port.Text -notin (1..65535) -or
      ($hostName -and $hostName -notmatch '^([a-z0-9][a-z0-9-]{0,62}\.)+[a-z]{2,63}$') -or
      ($key -and ![System.IO.File]::Exists($key))) {
    [void][System.Windows.Forms.MessageBox]::Show('请检查 IP、用户名、端口、密钥文件路径及域名。')
    return
  }
  $dest=Join-Path $PSScriptRoot '..\.deploy-local'
  New-Item -ItemType Directory -Path $dest -Force | Out-Null
  $settings=@{address=$address;user=$login;port=[int]$port.Text;key=$key;domain=$hostName} | ConvertTo-Json -Compress
  ConvertTo-SecureString $settings -AsPlainText -Force | ConvertFrom-SecureString | Set-Content -LiteralPath (Join-Path $dest 'connection.dpapi') -Encoding ASCII
  $form.DialogResult='OK'
  $form.Close()
})
try { if ($form.ShowDialog() -eq 'OK') {Write-Output 'Saved'} else {Write-Output 'Cancelled'} } finally {$form.Dispose()}
