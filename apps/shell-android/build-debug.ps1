# Offline debug APK build with the Android SDK and the Kotlin compiler shipped by Android Studio.
param(
    [Parameter(Mandatory = $true)][string] $AndroidStudio,
    [string] $Sdk = "$env:LOCALAPPDATA\Android\Sdk"
)

$ErrorActionPreference = "Stop"
function Invoke-AndroidBuildTool([string] $Program, [string[]] $Parameters) {
    & $Program @Parameters
    if ($LASTEXITCODE -ne 0) { throw "$Program failed with exit code $LASTEXITCODE" }
}

$jdk = Join-Path $AndroidStudio "jbr\bin"
$kotlin = Join-Path $AndroidStudio "plugins\Kotlin\kotlinc"
$tools = Join-Path $Sdk "build-tools\34.0.0"
$jar = Join-Path $Sdk "platforms\android-34\android.jar"
$src = Join-Path $PSScriptRoot "app\src\main"
$build = Join-Path $PSScriptRoot "build\offline"
New-Item -ItemType Directory -Force -Path $build | Out-Null
$manifest = Get-Content -Raw -Encoding utf8 -LiteralPath "$src\AndroidManifest.xml"
$manifest = $manifest.Replace('<manifest ', '<manifest package="com.aihousekeeper.android" ')
[IO.File]::WriteAllText("$build\AndroidManifest.xml", $manifest, [Text.UTF8Encoding]::new($false))
$sources = (Get-ChildItem "$src\java" -Filter "*.kt" -Recurse).FullName

Invoke-AndroidBuildTool "$jdk\java.exe" @("-Dkotlin.home=$kotlin", "-cp", "$kotlin\lib\*",
    "org.jetbrains.kotlin.cli.jvm.K2JVMCompiler", "-jvm-target", "17", "-d", "$build\tests.jar",
    "$src\java\com\aihousekeeper\android\ServerOrigin.kt", "$PSScriptRoot\test\ServerOriginCheck.kt",
    "$src\java\com\aihousekeeper\android\AppTheme.kt", "$PSScriptRoot\test\AppThemeCheck.kt")
Invoke-AndroidBuildTool "$jdk\java.exe" @("-cp", "$build\tests.jar;$kotlin\lib\kotlin-stdlib.jar",
    "com.aihousekeeper.android.ServerOriginCheckKt")
Invoke-AndroidBuildTool "$jdk\java.exe" @("-cp", "$build\tests.jar;$kotlin\lib\kotlin-stdlib.jar",
    "com.aihousekeeper.android.AppThemeCheckKt")

Invoke-AndroidBuildTool "$tools\aapt2.exe" @("compile", "--dir", "$src\res", "-o", "$build\compiled.zip")
Invoke-AndroidBuildTool "$tools\aapt2.exe" @("link", "-I", $jar, "-o", "$build\raw.apk",
    "--manifest", "$build\AndroidManifest.xml", "--min-sdk-version", "26", "--target-sdk-version", "34",
    "--version-code", "4", "--version-name", "0.3.3", "--debug-mode", "$build\compiled.zip")
Invoke-AndroidBuildTool "$jdk\java.exe" (@("-Dkotlin.home=$kotlin", "-cp", "$kotlin\lib\*",
    "org.jetbrains.kotlin.cli.jvm.K2JVMCompiler", "-jvm-target", "17", "-classpath", $jar, "-d", "$build\app.jar") + $sources)
Invoke-AndroidBuildTool "$jdk\java.exe" @("-cp", "$tools\lib\d8.jar", "com.android.tools.r8.D8", "--debug", "--min-api", "26",
    "--lib", $jar, "--output", $build, "$build\app.jar", "$kotlin\lib\kotlin-stdlib.jar")
Push-Location $build
try {
    Invoke-AndroidBuildTool "$tools\aapt.exe" @("add", "raw.apk", "classes.dex")
} finally { Pop-Location }
Invoke-AndroidBuildTool "$tools\zipalign.exe" @("-f", "4", "$build\raw.apk", "$build\aligned.apk")
# Local, disposable debug identity only. Never use this for a release.
if (-not (Test-Path -LiteralPath "$build\debug.keystore")) {
    Invoke-AndroidBuildTool "$jdk\keytool.exe" @("-genkeypair", "-alias", "androiddebugkey", "-keyalg", "RSA",
        "-keystore", "$build\debug.keystore", "-storepass", "android", "-keypass", "android",
        "-dname", "CN=Android Debug,O=Android,C=US", "-validity", "3650", "-noprompt")
}
$apk = Join-Path $build "Housekeeper-debug.apk"
Invoke-AndroidBuildTool "$jdk\java.exe" @("-jar", "$tools\lib\apksigner.jar", "sign",
    "--ks", "$build\debug.keystore", "--ks-pass", "pass:android", "--out", $apk, "$build\aligned.apk")
Invoke-AndroidBuildTool "$jdk\java.exe" @("-jar", "$tools\lib\apksigner.jar", "verify", "--verbose", $apk)
Get-FileHash -LiteralPath $apk | Format-List Path,Hash
