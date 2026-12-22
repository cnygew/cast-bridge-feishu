[CmdletBinding()]
param([Parameter(Mandatory)][ValidatePattern('^cli_[a-fA-F0-9]{16}$')][string]$AppId)

$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'This setup requires Windows.' }

$vault = [Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)
if (-not $vault -or $vault -notmatch '^[A-Za-z]:\\') { throw 'Local user data path unavailable.' }
$account = [Security.Principal.WindowsIdentity]::GetCurrent()
if (-not $account.User) { $account.Dispose(); throw 'Windows account unavailable.' }

function Get-PlainDirectory([string]$Target) {
    $item = Get-Item -LiteralPath $Target -Force
    if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Reparse points and non-directory paths are not supported.'
    }
    return $item.FullName
}

try {
    $root = Get-PlainDirectory $vault
    foreach ($part in @('CastBridge', 'apps')) {
        $next = Join-Path $root $part
        if (-not (Test-Path -LiteralPath $next)) {
            $null = New-Item -Path $next -ItemType Directory
        }
        $root = Get-PlainDirectory $next
    }
    $dir = Join-Path $root $AppId
    if (Test-Path -LiteralPath $dir) { throw 'State directory already exists. Nothing overwritten.' }
    $secret = Read-Host -Prompt 'Feishu App Secret (hidden input)' -AsSecureString
    if (-not $secret -or $secret.Length -lt 8 -or $secret.Length -gt 512) {
        if ($secret) { $secret.Dispose() }
        throw 'Invalid secret length. No state directory created.'
    }
    try {
        $protected = ConvertFrom-SecureString -SecureString $secret
    } finally { $secret.Dispose() }
    if ($protected -notmatch '^[0-9a-fA-F]{32,8192}$') { throw 'Could not produce a protected secret.' }

    $null = New-Item -Path $dir -ItemType Directory
    $dir = Get-PlainDirectory $dir
    $security = [Security.AccessControl.DirectorySecurity]::new()
    $security.SetOwner($account.User)
    $security.SetAccessRuleProtection($true, $false)
    $flags = [Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
    $allow = [Security.AccessControl.FileSystemAccessRule]::new(
        $account.User, [Security.AccessControl.FileSystemRights]::FullControl,
        $flags, [Security.AccessControl.PropagationFlags]::None,
        [Security.AccessControl.AccessControlType]::Allow)
    $security.AddAccessRule($allow)
    Set-Acl -LiteralPath $dir -AclObject $security
    $check = Get-Acl -LiteralPath $dir
    if (-not $check.AreAccessRulesProtected -or
        ($check.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $account.User.Value)) {
        throw 'Private state directory ACL could not be verified. No secret written.'
    }
    $file = Join-Path $dir 'secret.dpapi'
    $stream = [IO.File]::Open($file,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
    try {
        $bytes = [Text.Encoding]::ASCII.GetBytes($protected)
        $stream.Write($bytes,0,$bytes.Length)
        $stream.Flush($true)
    } finally { $stream.Dispose() }
    Write-Host 'Saved the CurrentUser-protected App Secret. No network connection was created.'
    Write-Host ('State directory: ' + $dir)
} finally { $account.Dispose() }
