// opentui can log raw stdin (every keystroke, passwords included) when these are set.
// this module is imported before opentui so they're gone before it reads them.
for (const name of ["OTUI_STDIN_LOG", "OTUI_DEBUG", "OTUI_DEBUG_FFI", "OTUI_TRACE_FFI"]) {
  delete process.env[name];
}
