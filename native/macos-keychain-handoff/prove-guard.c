// For prove-handoff.ts: Keychain UI off in the whole process, and the path of its default keychain.
#include <Security/Security.h>
#include <node_api.h>

static napi_value guard(napi_env env, napi_callback_info info) {
  (void)info;
  char path[1024] = "";
  UInt32 length = sizeof path;
  SecKeychainRef keychain = NULL;
  napi_value result;
  if (SecKeychainSetUserInteractionAllowed(false) != errSecSuccess ||
      SecKeychainCopyDefault(&keychain) != errSecSuccess ||
      SecKeychainGetPath(keychain, &length, path) != errSecSuccess)
    path[0] = 0;
  napi_create_string_utf8(env, path, NAPI_AUTO_LENGTH, &result);
  return result;
}

NAPI_MODULE_INIT() {
  napi_value fn;
  napi_create_function(env, "guard", NAPI_AUTO_LENGTH, guard, NULL, &fn);
  napi_set_named_property(env, exports, "guard", fn);
  return exports;
}
