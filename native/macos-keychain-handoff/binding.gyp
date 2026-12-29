{
  "targets": [
    {
      "target_name": "orca_keychain_handoff",
      "sources": ["keychain-handoff.c"],
      "xcode_settings": {
        "MACOSX_DEPLOYMENT_TARGET": "11.0",
        "OTHER_CFLAGS": ["-Wall", "-Wextra", "-Wno-deprecated-declarations"],
        "OTHER_LDFLAGS": ["-framework Security", "-framework CoreFoundation"]
      }
    }
  ]
}
