# Windows PowerShell 5.1, STA. PresentationFramework only, no browser runtime.
[CmdletBinding()]
param(
    [string]$ServerUrl,
    [string]$SvgPath,
    [ValidateRange(0.35, 1.5)][double]$Scale = 0.62,
    [switch]$SelfTest,
    [string]$ScreenshotPath
)

$ErrorActionPreference = 'Stop'
if ([Threading.Thread]::CurrentThread.ApartmentState -ne 'STA') { throw '请使用 powershell.exe -STA 运行桌宠。' }
Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase

$settingsFile = Join-Path $env:LOCALAPPDATA 'AIHousekeeper\server.txt'
$themeFile = if ($SelfTest) {
    Join-Path ([IO.Path]::GetTempPath()) ('housekeeper-theme-' + [Guid]::NewGuid().ToString('N') + '.txt')
} else {
    Join-Path $env:LOCALAPPDATA 'AIHousekeeper\theme.txt'
}

function Get-HousekeeperOrigin([string]$Address) {
    if ([string]::IsNullOrWhiteSpace($Address) -and -not $SelfTest) {
        if (Test-Path -LiteralPath $settingsFile -PathType Leaf) {
            $Address = [IO.File]::ReadAllText($settingsFile, [Text.Encoding]::UTF8).Trim()
        }
    }
    if ([string]::IsNullOrWhiteSpace($Address)) { $Address = 'http://localhost:3100' }
    $Address = $Address.Trim()
    if ($Address.Length -gt 1024 -or $Address -match '[\s\p{C}\\@%?#]') {throw '地址包含无效字符。'}
    if ($Address -notmatch '^https?://') {
        if ($Address -match '^[a-f0-9:.]+$' -and $Address.Split(':').Count -gt 2) {
            $Address = "[$Address]"
        }
        $Address = 'https://' + $Address
    }
    if ($Address -notmatch '^https?://(\[[a-f0-9:.]+\]|[a-z0-9.-]+)(?::[1-9][0-9]{0,4})?/?$') {
        throw '请填写 IP 或域名，可带端口。'
    }
    $inputHost = $Matches[1]
    $uri = $null
    if (-not [Uri]::TryCreate($Address.Trim(), [UriKind]::Absolute, [ref]$uri) -or
        -not $uri.Host -or $uri.UserInfo -or $uri.Query -or $uri.Fragment -or $uri.AbsolutePath -ne '/' -or
        $uri.Host -in @('0.0.0.0', '255.255.255.255', '[::]', '[0000:0000:0000:0000:0000:0000:0000:0000]') -or
        ($uri.HostNameType -eq 'IPv4' -and $uri.Host -ne $inputHost) -or
        ($uri.HostNameType -notin @('IPv4','IPv6') -and $uri.Host -ne 'localhost' -and
            ($uri.Host -match '^[0-9.]+$' -or $uri.Host.Length -gt 253 -or
             $uri.Host -notmatch '^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$')) -or
        ($uri.Scheme -ne 'https' -and
         ($uri.Scheme -ne 'http' -or $uri.Host -notin @('localhost', '127.0.0.1', '[::1]', '[0000:0000:0000:0000:0000:0000:0000:0001]')))) {
        throw '服务器地址须为可信的 HTTPS 源地址或本机 HTTP 地址。'
    }
    return $uri.AbsoluteUri
}

function Edit-HousekeeperOrigin {
    Add-Type -AssemblyName Microsoft.VisualBasic
    try { $previous = Get-HousekeeperOrigin '' } catch { $previous = '' }
    $value = $previous
    $hint = '输入信任的服务器 IP 或域名，可附带端口。远程连接默认使用 HTTPS。'
    while ($true) {
        $value = [Microsoft.VisualBasic.Interaction]::InputBox($hint, '鲸鱼娘管家 · 设置服务器', $value)
        if ([string]::IsNullOrWhiteSpace($value)) { return }
        try { $next = Get-HousekeeperOrigin $value }
        catch { $hint = '请检查服务器地址和端口。仅本机允许 HTTP，远程服务器需要有效的 HTTPS 证书。'; continue }
        if ($next -eq $previous) { return }
        $confirm = "请确认你信任以下服务器。" + [Environment]::NewLine + $next + [Environment]::NewLine +
            "桌宠双击打开的地址和 Windows 启动器下次使用的地址都会更新。是否保存？"
        if ([Windows.MessageBox]::Show($confirm,'鲸鱼娘管家 · 核对地址','YesNo','Question','No') -ne 'Yes') { return }
        try {
            [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($settingsFile))
            [IO.File]::WriteAllText($settingsFile, $next.TrimEnd('/'), [Text.UTF8Encoding]::new($false))
        } catch {
            [void][Windows.MessageBox]::Show('无法保存，请检查本地用户目录权限。','鲸鱼娘管家')
        }
        return
    }
}

function Get-SvgNumber([Xml.XmlElement]$Node, [string]$Name, [double]$Default = 0) {
    if (-not $Node.HasAttribute($Name)) { return $Default }
    return [double]::Parse($Node.GetAttribute($Name), [Globalization.CultureInfo]::InvariantCulture)
}

function Get-SvgBrush([string]$Color) {
    if ($Color -eq 'none') { return $null }
    if ($Color -notmatch '^#([0-9a-f]{3}|[0-9a-f]{6})$') { throw "SVG 颜色不受支持 $Color" }
    $brush = [Windows.Media.SolidColorBrush]::new([Windows.Media.ColorConverter]::ConvertFromString($Color))
    $brush.Freeze()
    return $brush
}

# Read only this character's drawing primitives. Styles, scripts and links
# are never evaluated. Each SVG group remains a separate animation target.
function New-WhaleVisual([Xml.XmlElement]$Node, [hashtable]$Inherited) {
    $style = $Inherited.Clone()
    foreach ($key in @('fill', 'stroke', 'stroke-linecap', 'stroke-width')) {
        if ($Node.HasAttribute($key)) { $style[$key] = $Node.GetAttribute($key) }
    }
    $kind = $Node.LocalName
    if ($kind -in @('svg', 'g')) {
        $visual = [Windows.Controls.Canvas]::new()
        $visual.Width = $artWidth
        $visual.Height = $artHeight
        foreach ($child in $Node.ChildNodes) {
            if ($child -isnot [Xml.XmlElement] -or $child.LocalName -in @('style','title','desc','metadata')) { continue }
            $part = New-WhaleVisual $child $style
            [void]$visual.Children.Add($part)
        }
    } else {
        $visual = [Windows.Shapes.Path]::new()
        switch ($kind) {
            'path' {
                $geometry = [Windows.Media.Geometry]::Parse('F1 ' + $Node.GetAttribute('d'))
            }
            { $_ -in @('ellipse', 'circle') } {
                $center = [Windows.Point]::new((Get-SvgNumber $Node 'cx'), (Get-SvgNumber $Node 'cy'))
                $r = Get-SvgNumber $Node 'r'
                $geometry = [Windows.Media.EllipseGeometry]::new($center,
                    (Get-SvgNumber $Node 'rx' $r), (Get-SvgNumber $Node 'ry' $r))
            }
            'rect' {
                $box = [Windows.Rect]::new((Get-SvgNumber $Node 'x'), (Get-SvgNumber $Node 'y'),
                    (Get-SvgNumber $Node 'width'), (Get-SvgNumber $Node 'height'))
                $rx = Get-SvgNumber $Node 'rx' (Get-SvgNumber $Node 'ry')
                $geometry = [Windows.Media.RectangleGeometry]::new($box, $rx, (Get-SvgNumber $Node 'ry' $rx))
            }
            default { throw "SVG 元素不受支持 $kind" }
        }
        $geometry.Freeze()
        $visual.Data = $geometry
        $visual.Fill = Get-SvgBrush $style.fill
        $visual.Stroke = Get-SvgBrush $style.stroke
        $visual.StrokeThickness = [double]::Parse($style['stroke-width'], [Globalization.CultureInfo]::InvariantCulture)
        $visual.StrokeLineJoin = 'Round'
        if ($style['stroke-linecap'] -eq 'round') {
            $visual.StrokeStartLineCap = 'Round'
            $visual.StrokeEndLineCap = 'Round'
        }
    }
    $visual.Opacity = Get-SvgNumber $Node 'opacity' 1
    $id = $Node.GetAttribute('id')
    if ($id) { $parts[$id] = $visual }
    return $visual
}

function Set-WhaleMotion([bool]$Enabled) {
    if (-not $SvgPath) { throw '仅兼容模式支持旧版小澜动画。' }
    foreach ($track in $tracks) {
        $target = $track.Target
        if (-not $Enabled) {
            $target.BeginAnimation($track.Property, $null)
            continue
        }
        $animation = [Windows.Media.Animation.DoubleAnimationUsingKeyFrames]::new()
        $animation.RepeatBehavior = [Windows.Media.Animation.RepeatBehavior]::Forever
        [Windows.Media.Animation.Timeline]::SetDesiredFrameRate($animation, 24)
        for ($i = 0; $i -lt $track.Frames.Length; $i += 2) {
            $time = [Windows.Media.Animation.KeyTime]::FromTimeSpan([TimeSpan]::FromSeconds($track.Frames[$i]))
            $ease = [Windows.Media.Animation.KeySpline]::new(0.42, 0, 0.58, 1)
            $key = [Windows.Media.Animation.SplineDoubleKeyFrame]::new($track.Frames[$i + 1], $time, $ease)
            [void]$animation.KeyFrames.Add($key)
        }
        $target.BeginAnimation($track.Property, $animation)
    }
}

function Set-WhaleScale([double]$Factor) {
    $script:currentScale = $Factor
    $previousWidth = $petWindow.Width
    $previousHeight = $petWindow.Height
    $petWindow.Width = [Math]::Round($frame.Width * $Factor)
    $petWindow.Height = [Math]::Round($frame.Height * $Factor)
    if (-not [double]::IsNaN($previousWidth)) {
        # Keep the feet in place as the aspect ratio or size changes.
        $left = $petWindow.Left + ($previousWidth - $petWindow.Width) / 2
        $right = [Windows.SystemParameters]::VirtualScreenLeft + [Windows.SystemParameters]::VirtualScreenWidth
        $petWindow.Left = [Math]::Max([Windows.SystemParameters]::VirtualScreenLeft, [Math]::Min($left, $right - $petWindow.Width))
        $petWindow.Top = [Math]::Max([Windows.SystemParameters]::VirtualScreenTop, $petWindow.Top + $previousHeight - $petWindow.Height)
    }
}

function Open-HousekeeperHome {
    try {
        # The launcher can switch servers while this companion is running.
        $targetUrl = Get-HousekeeperOrigin $ServerUrl
        Start-Process -FilePath $targetUrl
    } catch {
        [void][Windows.MessageBox]::Show('无法打开默认浏览器，请检查应用地址。', '鲸鱼娘管家')
    }
}

function Add-WhaleMenuItem($Parent, [string]$Text, [scriptblock]$Action) {
    $item = [Windows.Controls.MenuItem]::new()
    $item.Header = $Text
    if ($Action) { $item.Add_Click($Action) }
    [void]$Parent.Items.Add($item)
    return $item
}

function Find-WhaleAsset([string]$Name) {
    foreach ($root in @($PSScriptRoot, (Join-Path $PSScriptRoot '..\web\public'), (Join-Path $PSScriptRoot '..\web\dist'))) {
        $candidate = Join-Path $root $Name
        if (Test-Path -LiteralPath $candidate -PathType Leaf) { return (Resolve-Path -LiteralPath $candidate).Path }
    }
    throw "未找到 $Name，请将桌宠压缩包完整解压。"
}

function New-WhalePortrait([string]$Style) {
    $file = Find-WhaleAsset "whale-$Style.png"
    $stream = [IO.File]::OpenRead($file)
    try {
        $decoder = [Windows.Media.Imaging.PngBitmapDecoder]::new(
            $stream, [Windows.Media.Imaging.BitmapCreateOptions]::PreservePixelFormat,
            [Windows.Media.Imaging.BitmapCacheOption]::OnLoad)
        $source = $decoder.Frames[0]
        $source.Freeze()
    } finally { $stream.Dispose() }
    # A single fixed PNG frame, without effects, transforms or timelines.
    $image = [Windows.Controls.Image]::new()
    $image.Source = $source
    $image.Stretch = 'Uniform'
    $image.Height = if ($Style -eq 'standard') { 336 } else { 268 }
    $image.Width = $image.Height * $source.PixelWidth / $source.PixelHeight
    [Windows.Media.RenderOptions]::SetBitmapScalingMode($image, 'HighQuality')
    return $image
}

function Get-WhaleStyle {
    if (Test-Path -LiteralPath $styleFile -PathType Leaf) {
        try {
            $saved = [IO.File]::ReadAllText($styleFile, [Text.Encoding]::UTF8).Trim()
            if ($saved -eq 'standard') { return 'standard' }
        } catch {
            if ($SelfTest) { throw }
        }
    }
    return 'chibi'
}

function Select-WhaleStyle([string]$Style, [switch]$Remember) {
    if ($SvgPath -or -not $portraits.ContainsKey($Style)) { throw '未知的静态形象。' }
    $script:frame = $portraits[$Style]
    $view.Child = $frame
    Set-WhaleScale $currentScale
    foreach ($key in $styleItems.Keys) { $styleItems[$key].IsChecked = $key -eq $Style }
    $petWindow.Title = '鲸鱼娘管家 · ' + $styleItems[$Style].Header
    if ($Remember) {
        try {
            [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($styleFile))
            [IO.File]::WriteAllText($styleFile, $Style, [Text.UTF8Encoding]::new($false))
        } catch {
            if ($SelfTest) { throw }
            [void][Windows.MessageBox]::Show('本次形象已切换，但无法保存，下次启动将恢复原设置。', '鲸鱼娘管家')
        }
    }
}

function Get-WhaleTheme {
    if (Test-Path -LiteralPath $themeFile -PathType Leaf) {
        try {
            $value = [IO.File]::ReadAllText($themeFile, [Text.Encoding]::UTF8).Trim()
            if ($value -ceq 'blue') { return 'blue' }
        } catch {
            if ($SelfTest) { throw }
        }
    }
    return 'green'
}

function Set-WhaleMenuColors($Parent, $Colors) {
    foreach ($item in $Parent.Items) {
        if ($item -isnot [Windows.Controls.MenuItem]) { continue }
        $active = $item.IsChecked -or $item -eq $themes
        $item.Foreground = if ($active) { $Colors.Accent } else { $Colors.Ink }
        $item.Background = if ($active) { $Colors.Tint } else { $Colors.Card }
        $item.FontWeight = if ($active) { [Windows.FontWeights]::SemiBold } else { [Windows.FontWeights]::Normal }
        if ($item.HasItems) { Set-WhaleMenuColors $item $Colors }
    }
}

function Select-WhaleTheme([ValidateSet('green', 'blue')][string]$Name, [switch]$Remember) {
    if ($Remember) {
        try {
            [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($themeFile))
            [IO.File]::WriteAllText($themeFile, $Name, [Text.UTF8Encoding]::new($false))
        } catch {
            if ($SelfTest) { throw }
            [void][Windows.MessageBox]::Show('无法保存主题，请检查本地用户目录权限。', '鲸鱼娘管家')
            $Name = Get-WhaleTheme
        }
    }
    $script:palette = $palettes[$Name]
    foreach ($key in $themeItems.Keys) { $themeItems[$key].IsChecked = $key -eq $Name }
    $themes.Header = '主题配色 · ' + $palette.Label
    $menu.Background = $palette.Paper
    $menu.Foreground = $palette.Ink
    $menu.BorderBrush = $palette.Line
    $menu.Resources[[Windows.SystemColors]::MenuBrushKey] = $palette.Card
    $menu.Resources[[Windows.SystemColors]::MenuTextBrushKey] = $palette.Ink
    $menu.Resources[[Windows.SystemColors]::HighlightBrushKey] = $palette.Tint
    $menu.Resources[[Windows.SystemColors]::HighlightTextBrushKey] = $palette.Accent
    Set-WhaleMenuColors $menu $palette
    $tip.Background = $palette.Paper
    $tip.BorderBrush = $palette.Line
    $tip.Foreground = $palette.Ink
}

function New-WhaleCreditsWindow {
    $text = [Windows.Controls.TextBox]::new()
    $text.Text = [IO.File]::ReadAllText($creditsFile, [Text.Encoding]::UTF8)
    $text.IsReadOnly = $true
    $text.TextWrapping = 'Wrap'
    $text.VerticalScrollBarVisibility = 'Auto'
    $text.Padding = 16
    $text.FontSize = 14
    $text.Background = $palette.Card
    $text.Foreground = $palette.Ink
    $text.BorderThickness = [Windows.Thickness]::new(0)
    $text.SelectionBrush = $palette.Accent
    $card = [Windows.Controls.Border]::new()
    $card.Background = $palette.Card
    $card.BorderBrush = $palette.Accent
    $card.BorderThickness = [Windows.Thickness]::new(0, 3, 0, 0)
    $card.Margin = [Windows.Thickness]::new(16)
    $card.Child = $text
    $dialog = [Windows.Window]::new()
    $dialog.Title = '鲸鱼娘管家 · 素材说明'
    $dialog.Width = 540
    $dialog.Height = 380
    $dialog.Background = $palette.Paper
    $dialog.WindowStartupLocation = 'CenterScreen'
    $dialog.Content = $card
    return $dialog
}

function Show-WhaleCredits {
    $dialog = New-WhaleCreditsWindow
    $dialog.Owner = $petWindow
    [void]$dialog.ShowDialog()
}

if ($SelfTest -or $ServerUrl) { [void](Get-HousekeeperOrigin $ServerUrl) }
if ($SvgPath) {
    # Explicit compatibility mode only. No static portrait enters the SVG tree.
    $document = [Xml.XmlDocument]::new()
    $document.XmlResolver = $null
    $readerSettings = [Xml.XmlReaderSettings]::new()
    $readerSettings.DtdProcessing = [Xml.DtdProcessing]::Prohibit
    $readerSettings.XmlResolver = $null
    $readerSettings.MaxCharactersInDocument = 1000000
    $reader = [Xml.XmlReader]::Create((Resolve-Path -LiteralPath $SvgPath).Path, $readerSettings)
    try { $document.Load($reader) } finally { $reader.Dispose() }
    $svg = $document.DocumentElement
    if ($svg.LocalName -ne 'svg' -or $svg.GetAttribute('viewBox') -notmatch '^0\s+0\s+240\s+260$') {
        throw '鲸鱼娘画布需为 240 × 260。'
    }
    $artWidth = 240
    $artHeight = 260
    $parts = @{}
    $art = New-WhaleVisual $svg @{ fill = '#000'; stroke = 'none'; 'stroke-width' = '1'; 'stroke-linecap' = 'round' }
    foreach ($name in @('body', 'eyes', 'tail', 'wave')) {
        if (-not $parts.ContainsKey($name)) { throw "角色缺少动画部件 $name" }
    }
    $parts.body.RenderTransform = [Windows.Media.TranslateTransform]::new()
    $parts.eyes.RenderTransform = [Windows.Media.ScaleTransform]::new(1, 1, 120, 119)
    $parts.tail.RenderTransform = [Windows.Media.RotateTransform]::new(0, 80, 212)
    $parts.wave.RenderTransform = [Windows.Media.RotateTransform]::new(0, 149, 177)
    $tracks = @(
        @{ Target = $parts.body.RenderTransform; Property = [Windows.Media.TranslateTransform]::YProperty;
           Frames = @(0,2, 1.9,-4, 3.8,2) }
        @{ Target = $parts.eyes.RenderTransform; Property = [Windows.Media.ScaleTransform]::ScaleYProperty;
           Frames = @(0,1, 2.106,1, 2.214,0.07, 2.322,1, 4.968,1, 5.076,0.07, 5.184,1, 5.4,1) }
        @{ Target = $parts.tail.RenderTransform; Property = [Windows.Media.RotateTransform]::AngleProperty;
           Frames = @(0,5, 1.9,-10, 3.8,5) }
        @{ Target = $parts.wave.RenderTransform; Property = [Windows.Media.RotateTransform]::AngleProperty;
           Frames = @(0,2, 4.8,2, 5.2,-18, 5.6,6, 6,-18, 6.32,6, 6.64,-18, 6.88,2, 8,2) }
    )
    foreach ($effect in @('spray', 'shadow')) {
        if (-not $parts.ContainsKey($effect)) { continue }
        if ($effect -eq 'spray') {
            $originY = 35
            $sizesTrack = @(0,0.82, 1.786,1.06, 3.8,0.82)
        } else {
            $originY = 247
            $sizesTrack = @(0,1, 1.9,0.8, 3.8,1)
        }
        $parts[$effect].RenderTransform = [Windows.Media.ScaleTransform]::new(1, 1, 120, $originY)
        foreach ($axis in @([Windows.Media.ScaleTransform]::ScaleXProperty, [Windows.Media.ScaleTransform]::ScaleYProperty)) {
            $tracks += @{ Target = $parts[$effect].RenderTransform; Property = $axis; Frames = $sizesTrack }
        }
    }
    $frame = [Windows.Controls.Canvas]::new()
    $frame.Width = $artWidth + 16
    $frame.Height = $artHeight + 16
    [Windows.Controls.Canvas]::SetLeft($art, 8)
    [Windows.Controls.Canvas]::SetTop($art, 8)
    [void]$frame.Children.Add($art)
} else {
    $styleFile = if ($SelfTest) {
        Join-Path ([IO.Path]::GetTempPath()) ('housekeeper-style-' + [Guid]::NewGuid().ToString('N') + '.txt')
    } else {
        Join-Path $env:LOCALAPPDATA 'AIHousekeeper\pet-style.txt'
    }
    $portraits = @{ chibi = New-WhalePortrait 'chibi'; standard = New-WhalePortrait 'standard' }
    $creditsFile = Find-WhaleAsset 'whale-credits.txt'
    $styleItems = @{}
    $initialStyle = Get-WhaleStyle
    $frame = $portraits[$initialStyle]
}

function Test-WhalePreview($Artwork, [string]$OutputPath) {
    # Test the actual alpha-composited WPF output in memory. Writing a preview
    # is opt-in so self-tests never create files beside the application.
    $size = [Windows.Size]::new($Artwork.Width, $Artwork.Height)
    $Artwork.Measure($size)
    $Artwork.Arrange([Windows.Rect]::new($size))
    $Artwork.UpdateLayout()
    $bitmap = [Windows.Media.Imaging.RenderTargetBitmap]::new(
        [int][Math]::Ceiling($Artwork.Width * 2), [int]($Artwork.Height * 2), 192, 192, [Windows.Media.PixelFormats]::Pbgra32)
    $bitmap.Render($Artwork)
    $stride = $bitmap.PixelWidth * 4
    $pixels = [byte[]]::new($stride * $bitmap.PixelHeight)
    $bitmap.CopyPixels($pixels, $stride, 0)
    $visible = $false
    $transparent = $false
    for ($i = 3; $i -lt $pixels.Length; $i += 124) {
        if ($pixels[$i] -gt 0) { $visible = $true } else { $transparent = $true }
        if ($visible -and $transparent) { break }
    }
    if (-not $visible -or -not $transparent) { throw '请检查形象是否可见以及背景透明度。' }
    if (-not $OutputPath) { return }
    $encoder = [Windows.Media.Imaging.PngBitmapEncoder]::new()
    $encoder.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($bitmap))
    $dest = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputPath)
    $stream = [IO.File]::Open($dest, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write)
    try { $encoder.Save($stream) } finally { $stream.Dispose() }
    return $dest
}

if ($SelfTest) {
    if ($SvgPath) {
        Set-WhaleMotion $true
        foreach ($track in $tracks) {
            if (-not $track.Target.HasAnimatedProperties) { throw '未能创建旧版动画。' }
        }
        Set-WhaleMotion $false
    } else {
        if ($initialStyle -ne 'chibi' -or $portraits.standard.Height -le $portraits.chibi.Height) {
            throw '默认形象或形象比例不正确。'
        }
        foreach ($image in $portraits.Values) {
            if ($image.Stretch -ne 'Uniform' -or $image.HasAnimatedProperties -or -not $image.Source.IsFrozen) {
                throw '形象不是静态等比立绘。'
            }
        }
        if (-not [IO.File]::ReadAllText($creditsFile, [Text.Encoding]::UTF8).Trim()) { throw '缺少素材说明。' }
        Test-WhalePreview $portraits.standard
    }
    $previewPath = Test-WhalePreview $frame $ScreenshotPath
}
$view = [Windows.Controls.Viewbox]::new()
$view.Child = $frame
$petWindow = [Windows.Window]::new()
$petWindow.Title = '鲸鱼娘管家 · 旧版小澜'
$petWindow.WindowStyle = 'None'
$petWindow.ResizeMode = 'NoResize'
$petWindow.AllowsTransparency = $true
$petWindow.Background = [Windows.Media.Brushes]::Transparent
$petWindow.ShowInTaskbar = $false
$petWindow.ShowActivated = $false
$petWindow.Topmost = $true
$petWindow.Content = $view
$petWindow.Cursor = [Windows.Input.Cursors]::Hand
$tip = [Windows.Controls.ToolTip]::new()
$tip.Content = '拖动我换个位置，双击打开鲸鱼娘管家，右键设置或退出。'
$tip.Padding = [Windows.Thickness]::new(10, 6, 10, 6)
$petWindow.ToolTip = $tip
Set-WhaleScale $Scale
$workArea = [Windows.SystemParameters]::WorkArea
$maxWidth = if ($SvgPath) { $petWindow.Width } else {
    [Math]::Ceiling([Math]::Max($portraits.chibi.Width, $portraits.standard.Width) * $Scale)
}
$petWindow.Left = $workArea.Right - ($maxWidth + $petWindow.Width) / 2 - 20
$petWindow.Top = $workArea.Bottom - $petWindow.Height - 12

$menu = [Windows.Controls.ContextMenu]::new()
$menu.Padding = [Windows.Thickness]::new(4)
$menu.FontSize = 14
[void](Add-WhaleMenuItem $menu '打开鲸鱼娘管家' { Open-HousekeeperHome })
if (-not $ServerUrl) { [void](Add-WhaleMenuItem $menu '设置服务器' { Edit-HousekeeperOrigin }) }
if (-not $SvgPath) {
    $styles = Add-WhaleMenuItem $menu '角色形象' $null
    foreach ($entry in @(@('Q 版', 'chibi'), @('标准比例', 'standard'))) {
        $item = Add-WhaleMenuItem $styles $entry[0] {
            param($sender, $eventArgs)
            Select-WhaleStyle $sender.Tag -Remember
        }
        $item.Tag = $entry[1]
        $item.IsCheckable = $true
        $styleItems[$item.Tag] = $item
    }
    Select-WhaleStyle $initialStyle
}
$palettes = [ordered]@{
    green = @{
        Label = '森野绿'; Accent = Get-SvgBrush '#146355'; Ink = Get-SvgBrush '#183B34'
        Paper = Get-SvgBrush '#F6F7F2'; Card = Get-SvgBrush '#FFFFFF'
        Tint = Get-SvgBrush '#E6F2E9'; Line = Get-SvgBrush '#DFE7E1'
    }
    blue = @{
        Label = '海盐蓝'; Accent = Get-SvgBrush '#175BBB'; Ink = Get-SvgBrush '#152F50'
        Paper = Get-SvgBrush '#F3F8FF'; Card = Get-SvgBrush '#FFFFFF'
        Tint = Get-SvgBrush '#E2EFFF'; Line = Get-SvgBrush '#D6E5F6'
    }
}
$themeItems = @{}
$themes = Add-WhaleMenuItem $menu '主题配色' $null
foreach ($key in $palettes.Keys) {
    $item = Add-WhaleMenuItem $themes $palettes[$key].Label {
        param($sender, $evt)
        Select-WhaleTheme $sender.Tag -Remember
    }
    $item.Tag = $key
    $item.IsCheckable = $true
    $swatch = [Windows.Shapes.Ellipse]::new()
    $swatch.Width = 10
    $swatch.Height = 10
    $swatch.Fill = $palettes[$key].Accent
    $item.Icon = $swatch
    $themeItems[$key] = $item
}
$sizes = Add-WhaleMenuItem $menu '大小' $null
foreach ($entry in @(@('迷你', 0.43), @('标准', 0.62), @('大号', 0.85), @('原尺寸', 1.0))) {
    $item = Add-WhaleMenuItem $sizes $entry[0] { param($sender, $eventArgs) Set-WhaleScale $sender.Tag }
    $item.Tag = $entry[1]
}
$pin = Add-WhaleMenuItem $menu '保持置顶' { $petWindow.Topmost = $pin.IsChecked }
$pin.IsCheckable = $true
$pin.IsChecked = $true
$dim = Add-WhaleMenuItem $menu '半透明' { if ($dim.IsChecked) { $view.Opacity = 0.53 } else { $view.Opacity = 1 } }
$dim.IsCheckable = $true
if ($SvgPath) {
    $motion = Add-WhaleMenuItem $menu '旧版小澜动画' { Set-WhaleMotion $motion.IsChecked }
    $motion.IsCheckable = $true
    $motion.IsChecked = [Windows.SystemParameters]::ClientAreaAnimation
    Set-WhaleMotion $motion.IsChecked
} else {
    [void](Add-WhaleMenuItem $menu '查看素材说明' { Show-WhaleCredits })
}
[void]$menu.Items.Add([Windows.Controls.Separator]::new())
[void](Add-WhaleMenuItem $menu '退出桌宠' { $petWindow.Close() })
$petWindow.ContextMenu = $menu
Select-WhaleTheme (Get-WhaleTheme)
# The Edge window may have saved another selection since the previous click.
$menu.Add_Opened({ Select-WhaleTheme (Get-WhaleTheme) })

$script:dragPoint = $null
$petWindow.Add_MouseLeftButtonDown({
    param($sender, $evt)
    if ($evt.ClickCount -eq 2) {
        $script:dragPoint = $null
        Open-HousekeeperHome
    } else {
        $script:dragPoint = $evt.GetPosition($petWindow)
    }
})
$petWindow.Add_MouseLeftButtonUp({ $script:dragPoint = $null })
$petWindow.Add_MouseMove({
    param($sender, $evt)
    if ($null -eq $script:dragPoint -or $evt.LeftButton -ne 'Pressed') { return }
    $point = $evt.GetPosition($petWindow)
    if ([Math]::Abs($point.X - $script:dragPoint.X) -ge [Windows.SystemParameters]::MinimumHorizontalDragDistance -or
        [Math]::Abs($point.Y - $script:dragPoint.Y) -ge [Windows.SystemParameters]::MinimumVerticalDragDistance) {
        $script:dragPoint = $null
        if ([Windows.Input.Mouse]::LeftButton -eq 'Pressed') { $petWindow.DragMove() }
    }
})
$petWindow.Add_KeyDown({ param($sender, $evt) if ($evt.Key -eq 'Escape') { $petWindow.Close() } })
if ($SelfTest) {
    # Exercise the live menu handlers without showing the window or opening a URL.
    foreach ($pair in @(
        @('192.0.2.1:8443','https://192.0.2.1:8443/'), @('home.example.org','https://home.example.org/'),
        @('http://localhost:18351','http://localhost:18351/'), @('2001:db8::1','https://[2001:db8::1]/')
    )) {
        $got = Get-HousekeeperOrigin $pair[0]
        # Windows PowerShell expands IPv6 literals while newer runtimes compress them.
        if ($got -ne ([Uri]$pair[1]).AbsoluteUri) { throw "服务器地址规范化失败。测试输入 $($pair[0])，结果 $got" }
    }
    foreach ($bad in @('http://home.example.org', '127.1', 'https://user@example.org', 'home.example.org/a',
        'home.example.org:0','home.example.org:65536','999.3.2.1','home.example.org#bad','[::]')) {
        try { [void](Get-HousekeeperOrigin $bad) } catch { continue }
        throw '未拦截无效服务器地址。'
    }
    $click = [Windows.Controls.MenuItem]::ClickEvent
    $originalArtwork = $view.Child
    try {
        if (-not $themeItems.green.IsChecked -or (Test-Path -LiteralPath $themeFile)) { throw '默认主题错误。' }
        foreach ($mode in @('blue', 'green')) {
            $themeItems[$mode].RaiseEvent([Windows.RoutedEventArgs]::new($click))
            $expected = $palettes[$mode]
            if ([IO.File]::ReadAllText($themeFile) -cne $mode -or (Get-WhaleTheme) -cne $mode -or
                -not $themeItems[$mode].IsChecked -or $themes.Foreground -ne $expected.Accent -or
                $menu.Background -ne $expected.Paper -or $tip.Foreground -ne $expected.Ink -or
                $view.Child -ne $originalArtwork) { throw '主题切换或持久化测试失败。' }
            if (-not $SvgPath) {
                $credits = New-WhaleCreditsWindow
                if ($credits.Background -ne $expected.Paper -or $credits.Content.BorderBrush -ne $expected.Accent -or
                    $credits.Content.Child.Foreground -ne $expected.Ink -or $credits.Content.Child.Background -ne $expected.Card) {
                    throw '素材说明主题测试失败。'
                }
                $credits.Close()
            }
        }
        [IO.File]::WriteAllText($themeFile, "blue`n")
        $menu.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.ContextMenu]::OpenedEvent))
        if (-not $themeItems.blue.IsChecked -or $menu.Background -ne $palettes.blue.Paper) { throw '未刷新桌面端主题。' }
    } finally {
        if (Test-Path -LiteralPath $themeFile -PathType Leaf) { Remove-Item -LiteralPath $themeFile }
    }
    $sizes.Items[0].RaiseEvent([Windows.RoutedEventArgs]::new($click))
    if ($petWindow.Width -ne [Math]::Round(0.43 * $frame.Width)) { throw '尺寸菜单未生效。' }
    $dim.IsChecked = $true
    $dim.RaiseEvent([Windows.RoutedEventArgs]::new($click))
    if ($view.Opacity -ne 0.53) { throw '透明度菜单未生效。' }
    if (-not $SvgPath) {
        $anchorX = $petWindow.Left + $petWindow.Width / 2
        $anchorY = $petWindow.Top + $petWindow.Height
        try {
            foreach ($key in @('standard', 'chibi')) {
                $styleItems[$key].RaiseEvent([Windows.RoutedEventArgs]::new($click))
                if ((Get-WhaleStyle) -ne $key -or $view.Child -ne $portraits[$key] -or -not $styleItems[$key].IsChecked) {
                    throw '形象切换或持久化测试失败。'
                }
                if ([Math]::Abs($petWindow.Left + $petWindow.Width / 2 - $anchorX) -gt 1 -or
                    [Math]::Abs($petWindow.Top + $petWindow.Height - $anchorY) -gt 1 -or
                    $view.Opacity -ne 0.53 -or $petWindow.Height -ne [Math]::Round($frame.Height * 0.43)) {
                    throw '切换时位置、尺寸或透明度未保持。'
                }
            }
        } finally {
            if (Test-Path -LiteralPath $styleFile -PathType Leaf) { Remove-Item -LiteralPath $styleFile }
        }
    }
    if ($previewPath) { Write-Output $previewPath } else { Write-Output '鲸鱼娘管家桌宠自测通过。' }
} else {
    [void]$petWindow.ShowDialog()
}
