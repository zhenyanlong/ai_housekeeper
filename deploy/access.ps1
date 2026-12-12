param([switch]$Check)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()
$path=Join-Path $PSScriptRoot '..\.deploy-local\connection.dpapi'
$settings=[System.Net.NetworkCredential]::new('',(Get-Content -LiteralPath $path | ConvertTo-SecureString)).Password | ConvertFrom-Json
$opts=@('-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=10','-o','BatchMode=yes','-o','LogLevel=ERROR')
if($settings.key) { $opts+=@('-i',$settings.key,'-o','IdentitiesOnly=yes') }
$target=$settings.user+'@'+$settings.address
$code=& ssh @opts -p $settings.port $target 'if curl -fsS http://127.0.0.1:3100/api/bootstrap | grep -q ''canCreate.:true''; then sed -n ''s/^SETUP_CODE=//p'' /etc/ai-housekeeper/server.env; fi' 2>$null
if($LASTEXITCODE -ne 0) {throw 'SSH unavailable'}
if ($Check) {
  if ($code -match '^[a-f0-9]{24}$') { Write-Output 'Initial setup available' }
  elseif (!$code) { Write-Output 'No setup code available' }
  else { throw 'Unexpected reply' }
  exit 0
}
$url='https://'+$settings.address+'/'
$win=New-Object System.Windows.Forms.Form
$win.Text='鲸鱼娘管家 · 私密连接信息'
$win.ClientSize=[System.Drawing.Size]::new(500,316)
$win.StartPosition='CenterScreen'
$win.Font=[System.Drawing.Font]::new('Microsoft YaHei UI',10)
$win.MaximizeBox=$false
function Add-AccessText([string]$label,[int]$top,[int]$height=26){
  $item=New-Object System.Windows.Forms.Label
  $item.SetBounds(22,$top,452,$height)
  $item.Text=$label
  $win.Controls.Add($item)
}
function Add-AccessValue([string]$value,[int]$top){
  $item=New-Object System.Windows.Forms.TextBox
  $item.SetBounds(22,$top,450,32)
  $item.Text=$value
  $item.ReadOnly=$true
  $item.UseSystemPasswordChar=$true
  $win.Controls.Add($item)
  return $item
}
Add-AccessText '网页与手机端服务器地址' 18
$address=Add-AccessValue $url 48
Add-AccessText '首次建家授权码' 91
$secret=Add-AccessValue $code 121
$show=New-Object System.Windows.Forms.CheckBox
$show.SetBounds(22,161,265,30)
$show.Text='在本机显示地址和授权码'
$show.Add_CheckedChanged({
  $address.UseSystemPasswordChar=!$show.Checked
  $secret.UseSystemPasswordChar=!$show.Checked
})
$win.Controls.Add($show)
if ($code) {
  Add-AccessText '打开网页，选择“注册账号”和“创建新家庭”。授权码只用于建第一个家庭，请不要发给他人。其他成员用家庭邀请码加入。' 202 95
} else {
  Add-AccessText '已完成初始化。请用已有账号登录，或请户主提供邀请码。' 202 76
}
try { [void]$win.ShowDialog() } finally { $win.Dispose(); $code=$null }
