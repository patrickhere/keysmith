& {
    $ErrorActionPreference = 'Stop'
    $ProgressPreference = 'SilentlyContinue'
    $useColor = -not [Console]::IsOutputRedirected -and
        $null -eq [Environment]::GetEnvironmentVariable('NO_COLOR')
    $tmp = $null
    $tls = $null
    $step = 'this installer needs windows'

    function Write-InstallText($Text, $Color, [switch]$NoNewline) {
        if ($useColor) {
            Write-Host $Text -ForegroundColor $Color -NoNewline:$NoNewline
        } else {
            Write-Host $Text -NoNewline:$NoNewline
        }
    }

    function Write-InstallStep($Message, [switch]$NoNewline) {
        Write-InstallText ':: ' DarkYellow -NoNewline
        Write-Host $Message -NoNewline:$NoNewline
    }

    function Write-InstallBanner {
        $rows = @(
            'GGD  GGD GGGGGGGD GGD   GGD GGGGGGGD GGGD   GGGD GGD GGGGGGGGD GGD  GGD'
            'GGB GGCF GGCAAAAF EGGD GGCF GGCAAAAF GGGGD GGGGB GGB EAAGGCAAF GGB  GGB'
            'GGGGGCF  GGGGGD    EGGGGCF  GGGGGGGD GGCGGGGCGGB GGB    GGB    GGGGGGGB'
            'GGCAGGD  GGCAAF     EGGCF   EAAAAGGB GGBEGGCFGGB GGB    GGB    GGCAAGGB'
            'GGB  GGD GGGGGGGD    GGB    GGGGGGGB GGB EAF GGB GGB    GGB    GGB  GGB'
            'EAF  EAF EAAAAAAF    EAF    EAAAAAAF EAF     EAF EAF    EAF    EAF  EAF'
        )
        $glyphs = [char[]](0x2550, 0x2551, 0x2554, 0x2557, 0x255a, 0x255d, 0x2588)
        foreach ($row in $rows) {
            $line = [regex]::Replace($row, '[A-G]', { param($match) [string]$glyphs['ABCDEFG'.IndexOf($match.Value)] })
            Write-InstallText "  $line" DarkYellow
        }
        Write-InstallText '  programs yubikey otp slots so a touch types a login' DarkGray
        Write-Host ''
    }

    function Format-DownloadProgress($Received, $Total) {
        $culture = [Globalization.CultureInfo]::InvariantCulture
        if ($Total -gt 0) {
            $fraction = [Math]::Min(1.0, $Received / $Total)
            $filled = [int][Math]::Floor(30 * $fraction)
            $bar = ([string][char]0x2588 * $filled) + ([string][char]0x2591 * (30 - $filled))
            return [string]::Format($culture, '  [{0}] {1,3:0}%  {2,5:0.0} / {3:0.0} MB',
                $bar, [Math]::Floor(100 * $fraction), ($Received / 1MB), ($Total / 1MB))
        }
        return [string]::Format($culture, '  {0:0.0} MB downloaded', ($Received / 1MB))
    }

    function Save-ReleaseAsset($Uri, $Download, $Asset) {
        Write-InstallStep "downloading $Asset" -NoNewline
        $lineOpen = $true
        $client = $response = $inputStream = $file = $null
        try {
            Add-Type -AssemblyName System.Net.Http
            $client = [Net.Http.HttpClient]::new()
            $client.Timeout = [Threading.Timeout]::InfiniteTimeSpan
            $response = $client.GetAsync($Uri, [Net.Http.HttpCompletionOption]::ResponseHeadersRead).GetAwaiter().GetResult()
            [void]$response.EnsureSuccessStatusCode()
            $total = $response.Content.Headers.ContentLength
            if ($total -gt 0) {
                Write-Host (' ({0:0} MB)' -f ($total / 1MB))
            } else {
                Write-Host ''
            }
            $lineOpen = $false

            $inputStream = $response.Content.ReadAsStreamAsync().GetAwaiter().GetResult()
            $file = [IO.File]::Create($Download)
            $buffer = [byte[]]::new(64KB)
            $received = 0L
            $interactive = -not [Console]::IsOutputRedirected
            $timer = [Diagnostics.Stopwatch]::StartNew()
            if ($interactive) {
                Write-InstallText (Format-DownloadProgress $received $total) DarkYellow -NoNewline
                $lineOpen = $true
            }
            while (($count = $inputStream.Read($buffer, 0, $buffer.Length)) -gt 0) {
                $file.Write($buffer, 0, $count)
                $received += $count
                if ($interactive -and $timer.ElapsedMilliseconds -ge 100) {
                    Write-InstallText ("`r" + (Format-DownloadProgress $received $total)) DarkYellow -NoNewline
                    $timer.Restart()
                }
            }
            if ($interactive) {
                if ($lineOpen) { Write-Host "`r" -NoNewline }
                Write-InstallText (Format-DownloadProgress $received $total) DarkYellow
            } else {
                Write-Host ('  {0:0.0} MB downloaded' -f ($received / 1MB))
            }
            $lineOpen = $false
        } finally {
            if ($lineOpen) { Write-Host '' }
            if ($file) { $file.Dispose() }
            if ($inputStream) { $inputStream.Dispose() }
            if ($response) { $response.Dispose() }
            if ($client) { $client.Dispose() }
        }
    }

    function Get-VerifiedReleaseAsset($Version, $Asset, $Download, $Sums, [ref]$Step) {
        $url = "https://github.com/patrickhere/keysmith/releases/download/$Version"
        $Step.Value = "could not download $Asset for $Version"
        Save-ReleaseAsset "$url/$Asset" $Download $Asset
        $Step.Value = "could not download SHA256SUMS for $Version"
        Invoke-WebRequest -UseBasicParsing -Uri "$url/SHA256SUMS" -OutFile $Sums

        Write-InstallStep 'checking the checksum'
        $Step.Value = "could not verify $Asset"
        $pattern = '^([a-fA-F0-9]{64})\s+' + [regex]::Escape($Asset) + '$'
        $hashes = @(Select-String -LiteralPath $Sums -Pattern $pattern -CaseSensitive)
        $actual = (Get-FileHash -LiteralPath $Download -Algorithm SHA256).Hash
        if ($hashes.Count -ne 1 -or $actual -ne $hashes[0].Matches[0].Groups[1].Value) {
            $Step.Value = "checksum mismatch for $Asset"
            throw $Step.Value
        }
        Write-InstallStep 'checksum ok'
    }

    function Find-WindowsTerminal {
        $found = Get-Command wt.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($found) { return $found.Path }
        $alias = Join-Path $env:LOCALAPPDATA 'Microsoft\WindowsApps\wt.exe'
        if ([IO.File]::Exists($alias)) { return $alias }
    }

    function Add-InstallShortcut($Folder, $Name, $Target, $Message, $Icon) {
        try {
            $linkPath = Join-Path $Folder $Name
            [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($linkPath))
            $wt = Find-WindowsTerminal
            $shell = New-Object -ComObject WScript.Shell
            $shortcut = $shell.CreateShortcut($linkPath)
            if ($wt) {
                $shortcut.TargetPath = $wt
                $shortcut.Arguments = "--title keysmith `"$Target`""
                $Message = "$Message (opens in windows terminal)"
            } else {
                $shortcut.TargetPath = $Target
                $shortcut.Arguments = ''
            }
            $shortcut.WorkingDirectory = $env:USERPROFILE
            $shortcut.IconLocation = if ($Icon) { "$Icon,0" } else { "$Target,0" }
            $shortcut.Description = 'program yubikey otp slots'
            $shortcut.Save()
            Write-InstallStep $Message
        } catch {
            Write-InstallText "keysmith: could not create $Name" DarkGray
        }
    }

    function Find-Ykman {
        if ($env:KEYSMITH_YKMAN) { return $env:KEYSMITH_YKMAN }
        $onPath = Get-Command ykman -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($onPath) { return $onPath.Path }
        foreach ($root in $env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:ProgramW6432) {
            if (-not $root) { continue }
            foreach ($folder in 'YubiKey Manager CLI', 'YubiKey Manager') {
                $candidate = Join-Path $root "Yubico\$folder\ykman.exe"
                if ([IO.File]::Exists($candidate)) { return $candidate }
            }
        }
    }

    function Get-YkmanVersion($Ykman) {
        $ErrorActionPreference = 'Continue'
        $output = & $Ykman --version 2>&1
        if ($LASTEXITCODE -eq 0 -and
            ($output -join "`n") -match '(?m)^YubiKey Manager \(ykman\) version: (\d+\.\d+\.\d+)[^\d\n]*$') {
            return $Matches[1]
        }
    }

    function Confirm-Ykman {
        $ErrorActionPreference = 'Continue'
        $manual = 'download the 5.9.2 .msi from https://github.com/Yubico/yubikey-manager/releases'
        $package = 'Yubico.YubiKeyManagerCLI'
        $installArgs = @('install', '--id', $package, '-e', '--version', '5.9.2',
            '--accept-package-agreements', '--accept-source-agreements')
        $ykman = Find-Ykman
        if ($ykman) {
            $found = Get-YkmanVersion $ykman
            if ($found -like '5.*') {
                Write-InstallStep "found yubikey manager $found"
                return
            }
            if ($found) {
                Write-InstallText "keysmith needs yubikey manager 5.x for now. found $found." DarkGray
            } else {
                Write-InstallText "keysmith: could not read the yubikey manager version at $ykman" DarkGray
            }
            Write-InstallText "run: winget $($installArgs -join ' ')" DarkGray
            Write-InstallText $manual DarkGray
            return
        }

        if (-not [Environment]::UserInteractive -or [Console]::IsInputRedirected) {
            Write-InstallText 'keysmith: skipping yubikey manager setup because there is no terminal' DarkGray
            return
        }
        if ((Read-Host 'keysmith needs yubikey manager 5.9.2. install it now? (Y/n)') -notmatch '^(y|yes)?$') {
            return
        }
        $winget = Get-Command winget -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if (-not $winget) {
            Write-InstallText $manual DarkGray
            return
        }
        & $winget.Path @installArgs | Out-Host
        $ykman = Find-Ykman
        if (-not $ykman) {
            & $winget.Path list --id $package -e --accept-source-agreements *> $null
            if ($LASTEXITCODE -eq 0 -and
                (Read-Host "winget thinks it's installed but the files are missing. reinstall it? (y/N)") -match '^(y|yes)$') {
                & $winget.Path uninstall --id $package -e --accept-source-agreements | Out-Host
                if ($LASTEXITCODE -eq 0) {
                    & $winget.Path @installArgs | Out-Host
                }
                $ykman = Find-Ykman
            }
        }
        if ($ykman) {
            $found = Get-YkmanVersion $ykman
            if ($found -like '5.*') {
                Write-InstallStep "found yubikey manager $found"
                return
            }
            if ($found) {
                Write-InstallText "keysmith needs yubikey manager 5.x for now. found $found." DarkGray
            }
        }
        Write-InstallText $manual DarkGray
    }

    function Save-KeysmithIcon($Dir, $Work) {
        $icon = Join-Path $Dir 'keysmith.ico'
        $part = Join-Path $Work 'keysmith.ico'
        $stream = $null
        try {
            Invoke-WebRequest -UseBasicParsing -TimeoutSec 20 -OutFile $part `
                -Uri 'https://raw.githubusercontent.com/patrickhere/keysmith/main/assets/keysmith.ico'
            $head = [byte[]]::new(4)
            $stream = [IO.File]::OpenRead($part)
            $read = $stream.Read($head, 0, 4)
            $stream.Dispose()
            $stream = $null
            if ($read -eq 4 -and $head[0] -eq 0 -and $head[1] -eq 0 -and $head[2] -eq 1 -and $head[3] -eq 0) {
                Copy-Item -LiteralPath $part -Destination $icon -Force
            }
        } catch {
        } finally {
            if ($stream) { $stream.Dispose() }
        }
        if ([IO.File]::Exists($icon)) { return $icon }
    }

    function Add-Uninstaller($Dir, $Target, $Version, $Icon) {
        $uninstaller = Join-Path $Dir 'uninstall.ps1'
        $head = @'
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$useColor = -not [Console]::IsOutputRedirected -and
    $null -eq [Environment]::GetEnvironmentVariable('NO_COLOR')

'@
        $helpers = foreach ($name in 'Write-InstallText', 'Write-InstallStep', 'Write-InstallBanner') {
            (Get-Command $name -CommandType Function).ScriptBlock.Ast.Extent.Text + "`r`n`r`n"
        }
        $body = @'
$dir = $PSScriptRoot
$target = Join-Path $dir 'keysmith.exe'
$settings = Join-Path $env:APPDATA 'keysmith'
$minimum = '0.1.0-rc.3'

function Compare-KeysmithVersion($A, $B) {
    $pattern = '^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$'
    $x = [regex]::Match($A, $pattern)
    $y = [regex]::Match($B, $pattern)
    foreach ($i in 1..3) {
        $left = [decimal]$x.Groups[$i].Value
        $right = [decimal]$y.Groups[$i].Value
        if ($left -ne $right) { return [Math]::Sign($left - $right) }
    }
    $pre = $x.Groups[4].Value
    $other = $y.Groups[4].Value
    if ($pre -ceq $other) { return 0 }
    if (-not $other) { return -1 }
    if (-not $pre) { return 1 }
    $left = $pre.Split('.')
    $right = $other.Split('.')
    for ($i = 0; $i -lt [Math]::Min($left.Count, $right.Count); $i++) {
        if ($left[$i] -ceq $right[$i]) { continue }
        $leftNum = $left[$i] -match '^\d+$'
        $rightNum = $right[$i] -match '^\d+$'
        if ($leftNum -and $rightNum) { return [Math]::Sign([decimal]$left[$i] - [decimal]$right[$i]) }
        if ($leftNum) { return -1 }
        if ($rightNum) { return 1 }
        return [Math]::Sign([string]::CompareOrdinal($left[$i], $right[$i]))
    }
    return [Math]::Sign($left.Count - $right.Count)
}

function Invoke-Limited($Exe, $Argument, $Seconds) {
    $out = [IO.Path]::GetTempFileName()
    $err = [IO.Path]::GetTempFileName()
    $in = [IO.Path]::GetTempFileName()
    $process = $null
    try {
        $process = Start-Process -FilePath $Exe -ArgumentList $Argument -NoNewWindow -PassThru `
            -RedirectStandardInput $in -RedirectStandardOutput $out -RedirectStandardError $err
        $null = $process.Handle
        if (-not $process.WaitForExit($Seconds * 1000)) {
            try { $process.Kill() } catch { }
            return $null
        }
        $process.WaitForExit()
        return [pscustomobject]@{ Code = $process.ExitCode; Output = [IO.File]::ReadAllText($out) }
    } catch {
        return $null
    } finally {
        if ($process) { $process.Dispose() }
        Remove-Item -LiteralPath $out, $err, $in -Force -ErrorAction SilentlyContinue
    }
}

function Test-PurgeSupported($Exe) {
    $result = Invoke-Limited $Exe '--version' 10
    if (-not $result -or $result.Code -ne 0) { return $false }
    $line = @($result.Output -split "`r?`n")[0]
    foreach ($word in ($line -split '\s+')) {
        if ($word -match '^v?\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$') {
            return (Compare-KeysmithVersion $word $minimum) -gt 0
        }
    }
    return $false
}

function Get-ProfileIds($Path) {
    try {
        $text = [IO.File]::ReadAllText($Path)
    } catch {
        return @()
    }
    $ids = @()
    try {
        $json = $text | ConvertFrom-Json
        foreach ($profile in @($json.profiles)) {
            if ($profile -and $profile.id -is [string] -and $profile.id) { $ids += $profile.id }
        }
    } catch {
        foreach ($m in [regex]::Matches($text, '"id"\s*:\s*"([^"\\]+)"')) { $ids += $m.Groups[1].Value }
    }
    return @($ids | Select-Object -Unique)
}

function Remove-SavedCredentials($Ids) {
    $ErrorActionPreference = 'Continue'
    try {
        $listing = @(cmdkey /list 2>&1)
        if ($LASTEXITCODE -ne 0) { return $null }
        $targets = foreach ($row in $listing) {
            if ("$row" -match '^\s*Target:\s*(.+?)\s*$') { $Matches[1] }
        }
        $word = '(?<![A-Za-z0-9])keysmith(?![A-Za-z0-9])'
        $removed = 0
        foreach ($entry in @($targets)) {
            if ($entry -notmatch '(?i)keysmith') { continue }
            if (@($Ids).Count -gt 0) {
                $hit = $false
                foreach ($id in $Ids) {
                    if ($entry.IndexOf($id, [StringComparison]::OrdinalIgnoreCase) -ge 0) { $hit = $true }
                }
                if (-not $hit) { continue }
            } elseif ($entry -notmatch "(?i)$word") {
                continue
            }
            $name = $entry -replace '^[A-Za-z]+:target=', ''
            $null = cmdkey "/delete:$name" 2>&1
            if ($LASTEXITCODE -ne 0 -and $name -ne $entry) {
                $null = cmdkey "/delete:$entry" 2>&1
            }
            if ($LASTEXITCODE -eq 0) { $removed++ }
        }
        return $removed
    } catch {
        return $null
    }
}

function Remove-IfPresent($Path, $Message) {
    if ([IO.File]::Exists($Path)) {
        Remove-Item -LiteralPath $Path -Force
        if ($Message) { Write-InstallStep $Message }
    }
}

$interactive = [Environment]::UserInteractive -and -not [Console]::IsInputRedirected
try {
    if (-not [Console]::IsOutputRedirected) { Write-InstallBanner }

    $purge = $interactive -and
        (Read-Host 'also remove your profiles and saved passwords? (y/N)') -match '^(y|yes)$'
    $ids = @()
    $cleared = $false
    $count = $null
    if ($purge) {
        Write-InstallStep 'clearing saved passwords, this can take a few seconds'
        $ids = Get-ProfileIds (Join-Path $settings 'settings.json')
        if ([IO.File]::Exists($target) -and (Test-PurgeSupported $target)) {
            $result = Invoke-Limited $target '--purge' 15
            $cleared = $null -ne $result -and $result.Code -eq 0
        }
        if (-not $cleared) { $count = Remove-SavedCredentials $ids }
    }

    Remove-IfPresent $target 'removed keysmith.exe'
    Remove-IfPresent (Join-Path $dir 'keysmith.old.exe') $null
    foreach ($leftover in Get-ChildItem -LiteralPath $dir -Filter 'keysmith*.new' -File -ErrorAction SilentlyContinue) {
        Remove-IfPresent $leftover.FullName $null
    }
    Remove-IfPresent (Join-Path $dir 'keysmith.ico') $null
    Remove-IfPresent (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\keysmith.lnk') 'removed the start menu shortcut'
    $desktop = [Environment]::GetFolderPath('Desktop')
    if ($desktop) { Remove-IfPresent (Join-Path $desktop 'keysmith.lnk') 'removed the desktop shortcut' }

    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    if ($userPath) {
        $newPath = (($userPath -split ';') | Where-Object {
            -not [string]::Equals($_, $dir, [StringComparison]::OrdinalIgnoreCase)
        }) -join ';'
        if ($newPath -ne $userPath) {
            [Environment]::SetEnvironmentVariable('Path', $newPath, 'User')
            Write-InstallStep 'removed keysmith from your path'
        }
    }

    $registry = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\keysmith'
    if (Test-Path -LiteralPath $registry) {
        Remove-Item -LiteralPath $registry -Recurse -Force
        Write-InstallStep 'removed the uninstall entry'
    }

    if ($purge) {
        $hadSettings = Test-Path -LiteralPath $settings
        if ($hadSettings) { Remove-Item -LiteralPath $settings -Recurse -Force }
        if ($cleared) {
            Write-InstallStep 'removed your profiles and saved passwords'
        } elseif ($null -ne $count) {
            if ($hadSettings) { Write-InstallStep 'removed your profiles' }
            if ($count -gt 0) { Write-InstallStep ('removed {0} saved {1}' -f $count, $(if ($count -eq 1) { 'password' } else { 'passwords' })) }
        } else {
            if ($hadSettings) { Write-InstallStep 'removed your profiles' }
            Write-InstallText 'couldn''t clear saved passwords automatically. they stay in windows credential manager under "keysmith".' DarkGray
        }
    }

    $cleanup = New-Object System.Diagnostics.ProcessStartInfo
    $cleanup.FileName = Join-Path ([Environment]::SystemDirectory) 'cmd.exe'
    $cleanup.Arguments = '/d /v:on /c ping -n 2 127.0.0.1 >nul & del /f /q "!KEYSMITH_UNINSTALL_DIR!\uninstall.ps1" & rd "!KEYSMITH_UNINSTALL_DIR!" 2>nul'
    $cleanup.WorkingDirectory = [Environment]::SystemDirectory
    $cleanup.UseShellExecute = $false
    $cleanup.CreateNoWindow = $true
    $cleanup.EnvironmentVariables['KEYSMITH_UNINSTALL_DIR'] = $dir
    [void][Diagnostics.Process]::Start($cleanup)
    Write-InstallText 'keysmith is uninstalled.' DarkYellow
} catch {
    Write-InstallText "keysmith: $($_.Exception.Message)" Red
}
if ($interactive) {
    Write-InstallText 'press enter to close' DarkGray
    [void][Console]::ReadLine()
}
'@
        $script = $head + ($helpers -join '') + $body
        [IO.File]::WriteAllText($uninstaller, $script, [Text.Encoding]::ASCII)
        $registry = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\keysmith'
        [void](New-Item -Path $registry -Force)
        $displayIcon = "$Target,0"
        if ($Icon) { $displayIcon = $Icon }
        $strings = @{
            DisplayName = 'keysmith'
            DisplayVersion = ($Version -creplace '^v', '')
            Publisher = 'hartforge'
            DisplayIcon = $displayIcon
            InstallLocation = $Dir
            UninstallString = "powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$uninstaller`""
        }
        $numbers = @{
            NoModify = 1
            NoRepair = 1
            EstimatedSize = [int][Math]::Ceiling(([IO.FileInfo]::new($Target).Length) / 1KB)
        }
        foreach ($name in $strings.Keys) {
            [void](New-ItemProperty -LiteralPath $registry -Name $name -Value $strings[$name] -PropertyType String -Force)
        }
        foreach ($name in $numbers.Keys) {
            [void](New-ItemProperty -LiteralPath $registry -Name $name -Value $numbers[$name] -PropertyType DWord -Force)
        }
    }

    try {
        if ($env:OS -ne 'Windows_NT') { throw $step }
        if ($PSVersionTable.PSVersion.Major -eq 5) {
            $step = 'could not enable TLS 1.2'
            $tls = [Net.ServicePointManager]::SecurityProtocol
            [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
        }

        $arch = $env:PROCESSOR_ARCHITECTURE
        if ($env:PROCESSOR_ARCHITEW6432) { $arch = $env:PROCESSOR_ARCHITEW6432 }
        switch ($arch) {
            ARM64 { Write-Host 'keysmith runs under x64 emulation on arm64 windows.' }
            AMD64 { }
            default {
                $step = "no build for windows $arch"
                throw $step
            }
        }

        if (-not [Console]::IsOutputRedirected) { Write-InstallBanner }
        $version = $env:KEYSMITH_VERSION
        if (-not $version) {
            Write-InstallStep 'finding the latest release'
            $step = 'could not fetch releases from github'
            $releases = Invoke-RestMethod -UseBasicParsing `
                -Uri 'https://api.github.com/repos/patrickhere/keysmith/releases?per_page=10'
            $release = $releases | Where-Object { -not $_.draft -and $_.published_at } |
                Sort-Object prerelease, @{Expression = { [datetime]$_.published_at }; Descending = $true} |
                Select-Object -First 1
            if (-not $release) {
                $step = 'could not find a published release'
                throw $step
            }
            $version = $release.tag_name
        }
        if ($version -cnotmatch '\A[a-zA-Z0-9._+-]+\z' -or $version -in '.', '..') {
            $step = 'invalid release version'
            throw $step
        }
        try {
            Invoke-WebRequest -UseBasicParsing -Method Head `
                -Uri "https://github.com/patrickhere/keysmith/releases/download/$version/SHA256SUMS" | Out-Null
        } catch {
            # only a 404 means the release is missing. anything else is left for the download to report
            $status = $_.Exception.Response.StatusCode
            if ($status -and [int]$status -eq 404) {
                $step = "couldn't find keysmith $version."
                throw $step
            }
        }
        Write-InstallStep "found $version"

        $step = 'could not open the install folder'
        $dir = $env:KEYSMITH_INSTALL_DIR
        if (-not $dir) { $dir = Join-Path $env:LOCALAPPDATA 'keysmith' }
        $dir = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($dir)
        $dir = [IO.Directory]::CreateDirectory($dir).FullName
        if ($dir.Length -gt [IO.Path]::GetPathRoot($dir).Length) { $dir = $dir.TrimEnd('\', '/') }
        $target = Join-Path $dir 'keysmith.exe'
        $tmp = Join-Path $dir ('.keysmith.' + [guid]::NewGuid().ToString('N'))
        [void][IO.Directory]::CreateDirectory($tmp)

        $asset = 'keysmith-windows-x64.exe'
        $download = Join-Path $tmp $asset
        $sums = Join-Path $tmp 'SHA256SUMS'
        Get-VerifiedReleaseAsset $version $asset $download $sums ([ref]$step)

        Write-InstallStep "installing to $target"
        $step = "could not install to $target"
        try {
            if ([IO.File]::Exists($target)) {
                [IO.File]::Replace($download, $target, [NullString]::Value)
            } else {
                [IO.File]::Move($download, $target)
            }
        } catch {
            $code = $_.Exception.GetBaseException().HResult -band 0xffff
            if ($code -in 32, 33 -or
                (Get-Process -Name keysmith -ErrorAction SilentlyContinue | Where-Object Path -eq $target)) {
                $step = 'close keysmith and retry the install'
            }
            throw
        }
        $step = "could not unblock $target"
        Unblock-File -LiteralPath $target

        $step = "installed to $target, but could not update the user path"
        $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
        $pathDir = $dir.TrimEnd('\', '/')
        $userDirs = ($userPath -split ';').ForEach({
            [Environment]::ExpandEnvironmentVariables($_).Trim('"').TrimEnd('\', '/')
        })
        if ($pathDir -notin $userDirs) {
            $newPath = ($userPath, $dir | Where-Object { $_ }) -join ';'
            [Environment]::SetEnvironmentVariable('Path', $newPath, 'User')
        }
        $sessionDirs = ($env:Path -split ';').ForEach({ $_.Trim('"').TrimEnd('\', '/') })
        $next = 'run keysmith'
        if ($pathDir -notin $sessionDirs) {
            $env:Path = ($env:Path, $dir | Where-Object { $_ }) -join ';'
            $next = 'open a new terminal and run keysmith'
        }

        $icon = Save-KeysmithIcon $dir $tmp
        Add-InstallShortcut $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\keysmith.lnk' $target `
            'added keysmith to the start menu' $icon
        try {
            $desktop = $env:KEYSMITH_DESKTOP_SHORTCUT -eq '1'
            if ($env:KEYSMITH_DESKTOP_SHORTCUT -notin '0', '1' -and
                [Environment]::UserInteractive -and -not [Console]::IsInputRedirected) {
                $desktop = (Read-Host 'add a desktop shortcut too? (y/N)') -match '^(y|yes)$'
            }
            if ($desktop) {
                Add-InstallShortcut ([Environment]::GetFolderPath('Desktop')) 'keysmith.lnk' $target `
                    'added a desktop shortcut' $icon
            }
        } catch {
            Write-InstallText 'keysmith: could not add the desktop shortcut' DarkGray
        }

        $step = 'installed keysmith, but could not set up its uninstaller'
        Add-Uninstaller $dir $target $version $icon
        try {
            Confirm-Ykman
        } catch {
            Write-InstallText 'keysmith: could not check yubikey manager' DarkGray
        }
        Write-InstallText ":: done. $next" DarkYellow
    } catch {
        if ($useColor -and -not [Console]::IsErrorRedirected -and -not [Console]::IsOutputRedirected) {
            Write-InstallText "keysmith: $step" Red
        } else {
            [Console]::Error.WriteLine("keysmith: $step")
        }
    } finally {
        if ($tmp) { Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue }
        if ($null -ne $tls) { [Net.ServicePointManager]::SecurityProtocol = $tls }
    }
}
