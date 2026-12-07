#!/bin/sh

{
fail() {
    if [ -t 2 ]; then
        printf '%skeysmith: %s%s\n' "$red" "$*" "$reset" >&2
    else
        printf 'keysmith: %s\n' "$*" >&2
    fi
    exit 1
}

step() {
    printf '%s::%s %s\n' "$brass" "$reset" "$*"
}

note() {
    if [ -t 2 ]; then
        printf '%s%s%s\n' "$dim" "$*" "$reset" >&2
    else
        printf '%s\n' "$*" >&2
    fi
}

find_ykman() {
    if [ -n "${KEYSMITH_YKMAN:-}" ]; then
        printf '%s\n' "$KEYSMITH_YKMAN"
        return
    fi
    command -v ykman && return
    if [ "$os" = Darwin ]; then
        set -- /opt/homebrew/bin/ykman /usr/local/bin/ykman
    else
        set -- "$HOME/.local/bin/ykman" /usr/local/bin/ykman /usr/bin/ykman
    fi
    for candidate do
        if [ -f "$candidate" ] && [ -x "$candidate" ]; then
            printf '%s\n' "$candidate"
            return
        fi
    done
    return 1
}

ykman_version() {
    output=$("$1" --version 2>&1) || return 1
    printf '%s\n' "$output" |
        sed -n 's/^YubiKey Manager (ykman) version: \([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\)[^0-9]*$/\1/p'
}

check_ykman() (
    manual='install pipx (for example, sudo apt install pipx), then run: pipx install "yubikey-manager==5.9.2"'
    if [ "$os" = Darwin ]; then
        manual='download the 5.9.2 .pkg from https://github.com/Yubico/yubikey-manager/releases'
    fi
    if ykman=$(find_ykman); then
        found=$(ykman_version "$ykman")
        case "$found" in
            5.*) step "found yubikey manager $found"; return ;;
            '') note "keysmith: could not read the yubikey manager version at $ykman" ;;
            *) note "keysmith needs yubikey manager 5.x for now. found $found." ;;
        esac
        note "$manual"
        return
    fi

    if ! ( : </dev/tty ) 2>/dev/null; then
        note 'keysmith: skipping yubikey manager setup because there is no terminal'
        return
    fi
    printf 'keysmith needs yubikey manager 5.9.2. install it now? (Y/n) ' >/dev/tty || return
    IFS= read -r answer </dev/tty || return
    case "$answer" in
        ''|[Yy]|[Yy][Ee][Ss]) ;;
        *) return ;;
    esac

    if [ "$os" = Darwin ]; then
        brew=$(command -v brew)
        if [ -z "$brew" ] && [ -x /opt/homebrew/bin/brew ]; then
            brew=/opt/homebrew/bin/brew
        elif [ -z "$brew" ] && [ -x /usr/local/bin/brew ]; then
            brew=/usr/local/bin/brew
        fi
        if [ -n "$brew" ]; then
            "$brew" install ykman </dev/tty || note 'keysmith: homebrew could not install yubikey manager'
        fi
    elif command -v pipx >/dev/null; then
        pipx install "yubikey-manager==5.9.2" </dev/tty || note 'keysmith: pipx could not install yubikey manager'
    fi

    if ykman=$(find_ykman); then
        found=$(ykman_version "$ykman")
        case "$found" in
            5.*) step "found yubikey manager $found"; return ;;
            ?*) note "keysmith needs yubikey manager 5.x for now. found $found." ;;
        esac
    fi
    note "$manual"
)

shell_quote() {
    printf '%s' "$1" | sed "s/'/'\\\\''/g"
}

write_uninstaller() {
    printf "#!/bin/sh\npath_rc='%s'\n" "$path_rc" || return 1
    cat <<'UNINSTALL'

set -e
dir=$(CDPATH= cd "$(dirname "$0")" && pwd)
target=$dir/keysmith
os=$(uname -s)
if [ "$os" = Darwin ]; then
    settings=$HOME/Library/Application\ Support/keysmith
else
    settings=${XDG_CONFIG_HOME:-$HOME/.config}/keysmith
fi

if [ -t 0 ]; then
    printf 'also remove your profiles and saved passwords? (y/N) '
fi
if IFS= read -r answer; then
    case "$answer" in
        [Yy]|[Yy][Ee][Ss])
            printf ':: removing profiles and saved passwords\n'
            if [ -x "$target" ]; then
                "$target" --purge </dev/null >/dev/null 2>&1 || :
            fi
            rm -rf -- "$settings"
            ;;
    esac
fi

printf ':: removing keysmith and its application shortcut\n'
rm -f -- "$target"
if [ "$os" = Darwin ]; then
    rm -rf -- "$HOME/Applications/keysmith.app"
else
    rm -f -- "$HOME/.local/share/applications/keysmith.desktop"
fi
if [ -n "$path_rc" ]; then
    quoted_dir=$(printf '%s' "$dir" | sed "s/'/'\\\\''/g")
    printf 'remove this line from %s if you added it:\n' "$path_rc"
    printf "export PATH='%s':\"\$PATH\"\n" "$quoted_dir"
fi
rm -f -- "$dir/keysmith-uninstall"
printf ':: uninstalled keysmith\n'
UNINSTALL
}

add_app_shortcut() (
    case "${KEYSMITH_APP_SHORTCUT:-}" in
        0) return 0 ;;
        1) ;;
        *)
            ( : </dev/tty ) 2>/dev/null || return 0
            printf 'add keysmith to your applications? (Y/n) ' >/dev/tty || return 0
            IFS= read -r answer </dev/tty || return 0
            case "$answer" in
                ''|[Yy]|[Yy][Ee][Ss]) ;;
                *) return 0 ;;
            esac
            ;;
    esac

    if [ "$os" = Darwin ]; then
        contents=$HOME/Applications/keysmith.app/Contents
        mkdir -p "$contents/MacOS" || return 1
        cat >"$contents/Info.plist" <<'PLIST' || return 1
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
    <key>CFBundleName</key><string>keysmith</string>
    <key>CFBundleIdentifier</key><string>dev.hartforge.keysmith</string>
    <key>CFBundleExecutable</key><string>keysmith-launch</string>
    <key>CFBundlePackageType</key><string>APPL</string>
    <key>LSUIElement</key><false/>
</dict>
</plist>
PLIST
        quoted_target=$(shell_quote "$target")
        launcher=$contents/MacOS/keysmith-launch
        printf "#!/bin/sh\nexec open -a Terminal '%s'\n" "$quoted_target" >"$launcher" &&
            chmod +x "$launcher" || return 1
    else
        applications=$HOME/.local/share/applications
        case "$target" in
            *'
'*) return 1 ;;
        esac
        quoted_target=$(printf '%s' "$target" | sed 's/\\/\\\\\\\\/g; s/["$`]/\\\\&/g; s/%/%%/g')
        mkdir -p "$applications" || return 1
        cat >"$applications/keysmith.desktop" <<DESKTOP || return 1
[Desktop Entry]
Type=Application
Name=keysmith
Comment=program yubikey otp slots
Exec="$quoted_target"
Terminal=true
Categories=Utility;
DESKTOP
    fi
    step 'added keysmith to your applications'
)

brass= dim= red= reset=
if [ -t 1 ] && [ -z "${NO_COLOR+x}" ]; then
    case "${COLORTERM:-}" in
        truecolor|24bit)
            brass=$(printf '\033[38;2;201;162;39m')
            ;;
        *)
            brass=$(printf '\033[33m')
            ;;
    esac
    dim=$(printf '\033[2m')
    red=$(printf '\033[31m')
    reset=$(printf '\033[0m')
fi

os=$(uname -s)
arch=$(uname -m)
case "$os:$arch" in
    Darwin:arm64) asset=keysmith-darwin-arm64 ;;
    Darwin:x86_64) asset=keysmith-darwin-x64 ;;
    Linux:x86_64) asset=keysmith-linux-x64 ;;
    *) fail "no build for $os $arch" ;;
esac

command -v curl >/dev/null || fail 'curl is required'
if [ "$os" = Darwin ]; then
    set -- shasum -a 256
else
    set -- sha256sum
fi
command -v "$1" >/dev/null || fail "$1 is required"

if [ -t 1 ]; then
    printf '%s' "$brass"
    printf '  %s\n' \
        '██╗  ██╗ ███████╗ ██╗   ██╗ ███████╗ ███╗   ███╗ ██╗ ████████╗ ██╗  ██╗' \
        '██║ ██╔╝ ██╔════╝ ╚██╗ ██╔╝ ██╔════╝ ████╗ ████║ ██║ ╚══██╔══╝ ██║  ██║' \
        '█████╔╝  █████╗    ╚████╔╝  ███████╗ ██╔████╔██║ ██║    ██║    ███████║' \
        '██╔═██╗  ██╔══╝     ╚██╔╝   ╚════██║ ██║╚██╔╝██║ ██║    ██║    ██╔══██║' \
        '██║  ██╗ ███████╗    ██║    ███████║ ██║ ╚═╝ ██║ ██║    ██║    ██║  ██║' \
        '╚═╝  ╚═╝ ╚══════╝    ╚═╝    ╚══════╝ ╚═╝     ╚═╝ ╚═╝    ╚═╝    ╚═╝  ╚═╝'
    printf '%s  %sprograms yubikey otp slots so a touch types a login%s\n\n' "$reset" "$dim" "$reset"
fi

version=${KEYSMITH_VERSION:-}
if [ -z "$version" ]; then
    step 'finding the latest release'
    releases=$(curl -q -fsSL 'https://api.github.com/repos/patrickhere/keysmith/releases?per_page=10') ||
        fail 'could not fetch releases from github'
    if command -v jq >/dev/null; then
        version=$(printf '%s\n' "$releases" | jq -r '
            map(select(.draft == false and .published_at != null))
            | sort_by((.prerelease | not), .published_at)
            | last | .tag_name // empty')
    elif [ "$os" = Darwin ]; then
        version=$(printf '%s\n' "$releases" | /usr/bin/perl -MJSON::PP -0777 -ne '
            my @releases = sort {
                $a->{prerelease} <=> $b->{prerelease} ||
                $b->{published_at} cmp $a->{published_at}
            } grep { !$_->{draft} && $_->{published_at} } @{decode_json($_)};
            print $releases[0]->{tag_name} if @releases;
        ')
    elif command -v python3 >/dev/null; then
        version=$(printf '%s\n' "$releases" | python3 -c '
import json, sys
releases = [r for r in json.load(sys.stdin) if not r["draft"] and r["published_at"]]
if releases:
    print(max(releases, key=lambda r: (not r["prerelease"], r["published_at"]))["tag_name"])
')
    else
        fail 'install jq or python3 to find the latest release, or set KEYSMITH_VERSION'
    fi
    [ -n "$version" ] || fail 'could not find a published release'
fi
case "$version" in
    .|..|*[!a-zA-Z0-9._+-]*) fail 'invalid release version' ;;
esac
step "found $version"

dir=${KEYSMITH_INSTALL_DIR:-$HOME/.local/bin}
case "$dir" in
    /*) ;;
    *) dir=$PWD/$dir ;;
esac
dir=$(mkdir -p "$dir" && CDPATH= cd "$dir" && pwd) || fail 'could not open the install folder'
target=$dir/keysmith
[ ! -d "$target" ] || fail "$target is a folder"
tmp=$(mktemp -d "$dir/.keysmith.XXXXXXXX") || fail 'could not create a temporary folder'
trap 'rm -f "$tmp/$asset" "$tmp/SHA256SUMS" "$tmp/keysmith-uninstall"; rmdir "$tmp"' 0
trap 'exit 1' HUP INT TERM

url=https://github.com/patrickhere/keysmith/releases/download/$version
printf '%s::%s downloading %s' "$brass" "$reset" "$asset"
size=$(curl -q -fsSLI --max-time 5 "$url/$asset" 2>/dev/null | LC_ALL=C awk '
    /^HTTP\// { bytes = 0 }
    tolower($1) == "content-length:" { bytes = $2 + 0 }
    END { if (bytes > 0) printf " (%.0f MB)", bytes / 1048576 }')
printf '%s\n' "$size"
if [ -t 2 ]; then
    curl -q -fSL -# "$url/$asset" -o "$tmp/$asset" || fail "could not download $asset for $version"
else
    curl -q -fsSL "$url/$asset" -o "$tmp/$asset" || fail "could not download $asset for $version"
fi
curl -q -fsSL "$url/SHA256SUMS" -o "$tmp/SHA256SUMS" || fail "could not download SHA256SUMS for $version"

step 'checking the checksum'
expected=$(awk -v asset="$asset" '$2 == asset { print tolower($1) }' "$tmp/SHA256SUMS")
actual=$("$@" < "$tmp/$asset") || fail "could not hash $asset"
[ "${actual%% *}" = "$expected" ] || fail "checksum mismatch for $asset"
step 'checksum ok'

step "installing to $target"
chmod +x "$tmp/$asset" && mv -f "$tmp/$asset" "$target" || fail "could not install to $target"
if [ "$os" = Darwin ]; then
    xattr -d com.apple.quarantine "$target" 2>/dev/null || :
fi
if ! add_app_shortcut 2>/dev/null; then
    note 'keysmith: could not add the application shortcut'
fi

path_rc=
case ":$PATH:" in
    *":$dir:"*|*":$dir/:"*)
        if [ -f "$dir/keysmith-uninstall" ]; then
            previous_rc=$(sed -n "2s/^path_rc='\\(.*\\)'$/\\1/p; 2q" "$dir/keysmith-uninstall")
            case "$previous_rc" in
                '~/.zshrc'|'~/.bash_profile'|'~/.bashrc'|'~/.profile') path_rc=$previous_rc ;;
            esac
        fi
        next='run keysmith'
        ;;
    *)
        case "${SHELL##*/}:$os" in
            zsh:*) path_rc='~/.zshrc' ;;
            bash:Darwin) path_rc='~/.bash_profile' ;;
            bash:*) path_rc='~/.bashrc' ;;
            *) path_rc='~/.profile' ;;
        esac
        printf 'add this line to %s, then open a new terminal:\n' "$path_rc"
        printf "export PATH='%s':\"\$PATH\"\n" "$(shell_quote "$dir")"
        path_hint=$(printf 'remove this line from %s if you added it:\n%s' "$rc" "$path_line")
        next='open a new terminal and run keysmith'
        ;;
esac
if [ -d "$dir/keysmith-uninstall" ] ||
    ! { write_uninstaller >"$tmp/keysmith-uninstall" &&
        chmod +x "$tmp/keysmith-uninstall" &&
        mv -f "$tmp/keysmith-uninstall" "$dir/keysmith-uninstall"; }; then
    note 'keysmith: could not write keysmith-uninstall'
fi
check_ykman
printf '%s:: done. %s%s\n' "$brass" "$next" "$reset"
}
