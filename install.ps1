& {
    $ErrorActionPreference = 'Stop'
    $ProgressPreference = 'SilentlyContinue'
    $useColor = $null -eq [Environment]::GetEnvironmentVariable('NO_COLOR')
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
            'X.........................X..X...X...'
            'X.XX.XXXX.X..X.XXXX.XXXXX...XXXX.XXX.'
            'X.X..X..X.X..X.X....X.X.X.X..X...X..X'
            'XXX..XXXX.XssX.XXXX.X.X.X.X..X...XssX'
            'XsXX.Xsss.XXXX.sssX.XsXsX.X..X...XssX'
            'Xs.X.XXXX....X.XXXX.XsXsX.X..XXX.XssX'
            '..........XXXX.......................'
        )
        $block = [string][char]0x2588
        foreach ($row in $rows) {
            Write-Host '  ' -NoNewline
            foreach ($run in [regex]::Matches($row, 'X+|s+|\.+')) {
                $width = 2 * $run.Length
                switch ($run.Value[0]) {
                    'X' { Write-InstallText ($block * $width) White -NoNewline }
                    's' { Write-InstallText ($block * $width) DarkYellow -NoNewline }
                    '.' { Write-Host (' ' * $width) -NoNewline }
                }
            }
            Write-Host ''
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
            if ($lineOpen) { Write-Host "`r" -NoNewline }
            Write-InstallText (Format-DownloadProgress $received $total) DarkYellow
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

    function Add-InstallShortcut($Folder, $Name, $Target, $Message) {
        try {
            $linkPath = Join-Path $Folder $Name
            [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($linkPath))
            $shell = New-Object -ComObject WScript.Shell
            $shortcut = $shell.CreateShortcut($linkPath)
            $shortcut.TargetPath = $Target
            $shortcut.WorkingDirectory = $env:USERPROFILE
            $shortcut.IconLocation = "$Target,0"
            $shortcut.Description = 'program yubikey otp slots'
            $shortcut.Save()
            Write-InstallStep $Message
        } catch {
            Write-InstallText "keysmith: could not create $Name" DarkGray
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

        Write-InstallBanner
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
        Write-InstallStep "found $version"

        $step = 'could not open the install folder'
        $dir = $env:KEYSMITH_INSTALL_DIR
        if (-not $dir) { $dir = Join-Path $env:LOCALAPPDATA 'keysmith' }
        $dir = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($dir)
        $dir = [IO.Directory]::CreateDirectory($dir).FullName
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

        Add-InstallShortcut $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\keysmith.lnk' $target `
            'added keysmith to the start menu'
        try {
            $desktop = $env:KEYSMITH_DESKTOP_SHORTCUT -eq '1'
            if ($env:KEYSMITH_DESKTOP_SHORTCUT -notin '0', '1' -and
                [Environment]::UserInteractive -and -not [Console]::IsInputRedirected) {
                $desktop = (Read-Host 'add a desktop shortcut too? (y/N)') -match '^(y|yes)$'
            }
            if ($desktop) {
                Add-InstallShortcut ([Environment]::GetFolderPath('Desktop')) 'keysmith.lnk' $target `
                    'added a desktop shortcut'
            }
        } catch {
            Write-InstallText 'keysmith: could not add the desktop shortcut' DarkGray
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
