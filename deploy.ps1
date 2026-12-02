<#
.SYNOPSIS
    Uploads SimpleDataUploadToOffice to a webhosting account via FTP (with TLS).

.DESCRIPTION
    Uploads only the files the website needs. The password is asked for once
    by curl and never stored. cfg/conf.php on the server is only written with
    -Config (first installation or config changes), from cfg/conf.production.php.

.EXAMPLE
    .\deploy.ps1 -Folder ..\upload-paket -Config
.EXAMPLE
    .\deploy.ps1 -Server www123.your-server.de -User exm123_0 -Config
    .\deploy.ps1 -Server www123.your-server.de -User exm123_0 -List
#>
param(
    [string]$Server,
    [string]$User,
    # copy the files into this folder instead of uploading (for FileZilla, WinSCP, ...)
    [string]$Folder,
    # target directory relative to the FTP login directory, empty = login directory
    [string]$RemoteDir = '',
    # folder below the web root for code, config, templates and data
    [ValidatePattern('^[A-Za-z0-9_-]+$')][string]$AppDir = 'app',
    # also upload cfg/conf.production.php as cfg/conf.php
    [switch]$Config,
    # only show which files would be uploaded
    [switch]$List,
    # plain FTP without TLS - only if the server really doesn't support FTPS
    [switch]$NoTls,
    # how curl changes directories: multicwd, singlecwd or nocwd
    [ValidateSet('multicwd', 'singlecwd', 'nocwd')][string]$FtpMethod = 'multicwd'
)

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot

# public files stay in the web root, everything else goes into $AppDir
# (PATH in index.php), protected by an .htaccess. Some hosters don't allow a
# folder named "lib" in the FTP root, and this keeps the internals together.
$public = @(
    'robots.txt',
    'js/transfer.js', 'js/transfer-core.js', 'js/transfer-zip.js',
    'css/transfer.css',
    'img/favicon.ico', 'img/favicon-32x32.png', 'img/apple-touch-icon.png'
)
$internal = @('tpl/.htaccess', 'tpl/transfer.php', 'cfg/.htaccess')
$internal += git -C $root ls-files lib vendor
if ($LASTEXITCODE -ne 0) { throw 'git ls-files failed' }

# generated files: index.php pointing to $AppDir, .htaccess denying web access to it
$generated = Join-Path ([IO.Path]::GetTempPath()) ('simple-data-upload-' + [guid]::NewGuid())
New-Item -ItemType Directory -Path $generated | Out-Null
$index = (Get-Content -Raw (Join-Path $root 'index.php')) -replace "define\('PATH', ''\);", ("define('PATH', '" + $AppDir + "/');")
if ($index -notmatch [regex]::Escape("define('PATH', '" + $AppDir + "/');")) { throw 'could not set PATH in index.php' }
[IO.File]::WriteAllText((Join-Path $generated 'index.php'), $index)
[IO.File]::WriteAllText((Join-Path $generated '.htaccess'), "Require all denied`n")
# browsers only offer WebCrypto on https pages, so always redirect there
New-Item -ItemType Directory -Path (Join-Path $generated 'root') | Out-Null
[IO.File]::WriteAllText((Join-Path $generated 'root/.htaccess'), (@(
    'RewriteEngine On',
    'RewriteCond %{HTTPS} !=on',
    'RewriteRule ^ https://%{HTTP_HOST}%{REQUEST_URI} [R=301,L]'
) -join "`n") + "`n")

$uploads = [ordered]@{}
$uploads['.htaccess'] = Join-Path $generated 'root/.htaccess'
$uploads['index.php'] = Join-Path $generated 'index.php'
foreach ($file in $public) { $uploads[$file] = Join-Path $root $file }
$uploads["$AppDir/.htaccess"] = Join-Path $generated '.htaccess'
foreach ($file in $internal) { $uploads["$AppDir/$file"] = Join-Path $root $file }
if ($Config) {
    if (-not (Test-Path (Join-Path $root 'cfg/conf.production.php'))) { throw 'cfg/conf.production.php is missing' }
    $uploads["$AppDir/cfg/conf.php"] = Join-Path $root 'cfg/conf.production.php'
}

if ($Folder) {
    foreach ($entry in $uploads.GetEnumerator()) {
        $target = Join-Path $Folder $entry.Key
        New-Item -ItemType Directory -Force -Path (Split-Path $target) | Out-Null
        Copy-Item -LiteralPath $entry.Value -Destination $target -Force
    }
    Write-Host "$($uploads.Count) files copied to $Folder"
    return
}
if (-not $Server -or -not $User) { throw '-Server and -User are required for uploading' }

if ($List) {
    $uploads.GetEnumerator() | ForEach-Object { '{0}  <-  {1}' -f $_.Key, $_.Value }
    "`n$($uploads.Count) files"
    return
}

$base = 'ftp://' + $Server + '/' + ($RemoteDir.Trim('/') -replace '(.+)', '$1/')
# all options on the command line: one curl call, one password prompt,
# directories are created as needed (needs ftp-method multicwd)
$arguments = @(
    '--user', $User,
    '--ftp-create-dirs',
    '--ftp-method', $FtpMethod,
    '--fail', '--fail-early',
    '--silent', '--show-error',
    '--write-out', '%{response_code}  %{url}\n'
)
if (-not $NoTls) { $arguments += '--ssl-reqd' }
foreach ($entry in $uploads.GetEnumerator()) {
    $remote = ($entry.Key -split '/' | ForEach-Object { [uri]::EscapeDataString($_) }) -join '/'
    $arguments += '--upload-file', $entry.Value, ($base + $remote)
}

Write-Host "Uploading $($uploads.Count) files to $base ..."
& curl.exe @arguments
if ($LASTEXITCODE -ne 0) { throw "Upload failed (curl exit code $LASTEXITCODE)" }
Write-Host 'Done.'
