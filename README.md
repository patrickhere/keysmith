<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/keysmith-lockup-dark.svg">
  <img src="assets/keysmith-lockup.svg" alt="keysmith" width="460">
</picture>

programs yubikey otp slots so a touch types a login for you. runs on windows, macOS and linux.

a profile says what each press types. a short tap can type the password, and a long press (about 3 seconds) can type the username, tab, then the password, or either press can be left alone. two settings apply to both presses: whether the key hits enter at the end, and a typing speed. new profiles start at a 20 ms pause per character, because some consoles and remote sessions drop characters from a key that types at full speed.

passwords can have placeholders like `{site}` or `{room}`. keysmith asks for each one when you program a key, so one profile covers every site that follows the same scheme. the values you type for placeholders show on screen, so keep the secret part in the password itself.

## running it

windows (PowerShell):

```powershell
irm https://keysmith.hartforge.dev/install | iex
```

mac and linux:

```sh
curl -fsSL https://keysmith.hartforge.dev/install | sh
```

if a company network blocks keysmith.hartforge.dev, the same scripts come straight from github:

```powershell
irm https://raw.githubusercontent.com/patrickhere/keysmith/main/install.ps1 | iex
```

```sh
curl -fsSL https://raw.githubusercontent.com/patrickhere/keysmith/main/install.sh | sh
```

when a newer release is out, keysmith offers "update now" in the menu, which downloads the new version, checks its checksum, swaps it in and restarts in the same window. if anything fails it says so and your old version stays.

you can also grab the binary for your machine from the [releases page](https://github.com/patrickhere/keysmith/releases) and run it from a terminal:

```
chmod +x keysmith-darwin-arm64
./keysmith-darwin-arm64
```

on windows, double-click `keysmith-windows-x64.exe` or run it from windows terminal.

keysmith needs ykman 5.x (the yubikey manager cli). the installer checks for it and offers to set it up if it's missing. if you downloaded the binary by hand, keysmith can also help set up ykman on first run. ykman 6 changed how it reads passwords, so keysmith stops with a message if it finds 6.x.

keysmith checks github at most once a day and shows a note if there's a newer release. it only updates when you pick "update now" or rerun the install command. set `KEYSMITH_NO_UPDATE_CHECK=1` to turn off the check.

## uninstalling

on windows, open settings, then apps, find keysmith and choose uninstall. you can also run `uninstall.ps1` from the install folder.

on macOS and linux, run `keysmith-uninstall`. if it isn't on your PATH, run it from the install folder.

## what it does

- program one key, every key plugged in, or a stack of keys one after another
- see which slots are already programmed before overwriting them
- check which slots are in use, and wipe both slots when a job is done
- test a key against a profile without writing to it
- turn otp back on when a key has it switched off, which some companies do so keys don't type codes by accident
- export profiles to an encrypted `.keysmith` file and import them on a teammate's machine
- use doctor to check ykman, the keychain, settings, the last update check and plugged in keys

doctor, test a key, swap presses and wipe are under tools. swap presses exchanges what the short and long press type, without retyping anything. run `keysmith --doctor` for the same doctor checks as plain text, without starting the menu. export and import are under profiles.

## where things live

profile names, usernames and press settings go in a settings file:

- windows: `%APPDATA%\keysmith\settings.json`
- macOS: `~/Library/Application Support/keysmith/settings.json`
- linux: `~/.config/keysmith/settings.json`

passwords never touch that file. they go in the os keychain: credential manager on windows (kept on that machine only), the login keychain on macOS, and the secret service (gnome keyring or kwallet) on linux.

passwords go to ykman on stdin, so they don't show up in the process list.

## sharing profiles

export writes the profiles you pick, passwords included, into one file encrypted with a passphrase (scrypt and aes-256-gcm). it suggests a dated file in `Documents/keysmith`, which it creates if needed. send the file one way and the passphrase another, like the file in chat and the passphrase from your password manager. import asks before it replaces a profile you already have.

## limits

- a slot holds 38 characters. the long press counts username, tab and password together
- the key types like a us keyboard, so a pc on another layout gets the wrong symbols
- only plain keyboard characters work (letters, numbers, symbols, space)
- programming a slot overwrites what was there, including the factory yubico otp in slot 1
- a programmed key is the password. keep it on you and wipe it when you're done

## first run notes

- macOS and linux: if you downloaded the binary by hand, run `chmod +x keysmith-<name>` first, using the downloaded file's name.
- windows: if smartscreen blocks the exe, click "more info", then "run anyway".
- macOS: gatekeeper blocks manual downloads because the binary isn't notarized. on macOS 15 and later, right-clicking and picking open no longer works. try opening it once, then go to system settings, privacy & security, and click "open anyway". you can also run `xattr -d com.apple.quarantine keysmith-darwin-arm64`.
- linux: if keysmith can't see a plugged in key, your user doesn't have access to it yet. the udev rules that ship with your distro's yubikey-manager package fix that

## building

needs bun.

```
bun install --os="*" --cpu="*"
bun test
bun build.ts
```

the binaries for all four targets land in `dist/`.
