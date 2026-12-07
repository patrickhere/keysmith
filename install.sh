#!/bin/sh

{
fail() {
    printf 'keysmith: %s\n' "$*" >&2
    exit 1
}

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

version=${KEYSMITH_VERSION:-}
if [ -z "$version" ]; then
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

dir=${KEYSMITH_INSTALL_DIR:-$HOME/.local/bin}
case "$dir" in
    /*) ;;
    *) dir=$PWD/$dir ;;
esac
dir=$(mkdir -p "$dir" && CDPATH= cd "$dir" && pwd) || fail 'could not open the install folder'
target=$dir/keysmith
[ ! -d "$target" ] || fail "$target is a folder"
tmp=$(mktemp -d "$dir/.keysmith.XXXXXXXX") || fail 'could not create a temporary folder'
trap 'rm -f "$tmp/$asset" "$tmp/SHA256SUMS"; rmdir "$tmp"' 0
trap 'exit 1' HUP INT TERM

url=https://github.com/patrickhere/keysmith/releases/download/$version
curl -q -fsSL "$url/$asset" -o "$tmp/$asset" || fail "could not download $asset for $version"
curl -q -fsSL "$url/SHA256SUMS" -o "$tmp/SHA256SUMS" || fail "could not download SHA256SUMS for $version"

expected=$(awk -v asset="$asset" '$2 == asset { print tolower($1) }' "$tmp/SHA256SUMS")
actual=$("$@" < "$tmp/$asset") || fail "could not hash $asset"
[ "${actual%% *}" = "$expected" ] || fail "checksum mismatch for $asset"

chmod +x "$tmp/$asset" && mv -f "$tmp/$asset" "$target" || fail "could not install to $target"
if [ "$os" = Darwin ]; then
    xattr -d com.apple.quarantine "$target" 2>/dev/null || :
fi
printf 'keysmith %s installed to %s\n' "$version" "$target"

case ":$PATH:" in
    *":$dir:"*|*":$dir/:"*) ;;
    *)
        case "${SHELL##*/}:$os" in
            zsh:*) rc='~/.zshrc' ;;
            bash:Darwin) rc='~/.bash_profile' ;;
            bash:*) rc='~/.bashrc' ;;
            *) rc='~/.profile' ;;
        esac
        quoted_dir=$(printf '%s\n' "$dir" | sed "s/'/'\\\\''/g")
        printf 'add this line to %s, then open a new terminal:\n' "$rc"
        printf "export PATH='%s':\"\$PATH\"\n" "$quoted_dir"
        ;;
esac
printf 'run keysmith to get started.\n'
}
