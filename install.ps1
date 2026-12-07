& {
    $ErrorActionPreference = 'Stop'
    $ProgressPreference = 'SilentlyContinue'
    $tmp = $null
    $tls = $null
    $step = 'this installer needs windows'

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

        $version = $env:KEYSMITH_VERSION
        if (-not $version) {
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
        $url = "https://github.com/patrickhere/keysmith/releases/download/$version"
        $step = "could not download $asset for $version"
        Invoke-WebRequest -UseBasicParsing -Uri "$url/$asset" -OutFile $download
        $step = "could not download SHA256SUMS for $version"
        Invoke-WebRequest -UseBasicParsing -Uri "$url/SHA256SUMS" -OutFile $sums

        $step = "could not verify $asset"
        $pattern = '^([a-fA-F0-9]{64})\s+' + [regex]::Escape($asset) + '$'
        $hashes = @(Select-String -LiteralPath $sums -Pattern $pattern -CaseSensitive)
        $actual = (Get-FileHash -LiteralPath $download -Algorithm SHA256).Hash
        if ($hashes.Count -ne 1 -or $actual -ne $hashes[0].Matches[0].Groups[1].Value) {
            $step = "checksum mismatch for $asset"
            throw $step
        }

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
        if ($pathDir -notin $sessionDirs) {
            $env:Path = ($env:Path, $dir | Where-Object { $_ }) -join ';'
        }

        Write-Host "keysmith $version installed to $target"
        Write-Host 'new terminals can just run keysmith.'
    } catch {
        [Console]::Error.WriteLine("keysmith: $step")
    } finally {
        if ($tmp) { Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue }
        if ($null -ne $tls) { [Net.ServicePointManager]::SecurityProtocol = $tls }
    }
}
