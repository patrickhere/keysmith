# binary tests

run `bun build.ts bun-linux-x64` then `bun test/e2e/keysmith.e2e.ts`. on macOS use `bun-darwin-arm64` (or `bun-darwin-x64` on intel), and on windows use `bun-windows-x64`. the test picks the native binary in `dist` unless you pass it a path.

the driver compiles its own ykman stub and uses Bun's PTY on linux and macOS, or ConPTY on windows. it uses the OS keychain. on linux without a working secret service, only the key detection and quit steps run. CI starts a fresh gnome keyring and requires the full test to pass.

`bun test/e2e/ykman-contract.ts` checks the real ykman 5.9.2 on `PATH`. unplug hardware keys for that test.
