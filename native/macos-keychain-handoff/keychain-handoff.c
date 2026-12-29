// The Keychain key of a profile app moves from its previous build to its new one without a prompt.
// Each ad hoc signed build is a different program for macOS, and only the program that creates a
// Keychain item reads it without a prompt. So the previous build reads the key and passes it
// through a pipe, and the new build makes the item again. See docs/fork/profiles-design.md, section 7.
// Keychain UI is off before any access: a refused read is an error here, never a prompt. The key
// stays in native memory and in the pipe: never in JavaScript, arguments, environment, log or file.
#include <CoreFoundation/CoreFoundation.h>
#include <Security/Security.h>
#include <errno.h>
#include <fcntl.h>
#include <libproc.h>
#include <node_api.h>
#include <poll.h>
#include <signal.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#define KEY_MAX 4096
#define NAME_MAX_LENGTH 512
#define GIVE_SECONDS 15
#define PREVIOUS ".app.pre-refresh"
#define EXECUTABLES "/Contents/MacOS/"

typedef enum { MISSING, UNREADABLE, READ } State;
typedef struct {
  State state;
  UInt32 length;
  char data[KEY_MAX];
} Key;
typedef struct {
  char final[NAME_MAX_LENGTH], temporary[NAME_MAX_LENGTH], account[NAME_MAX_LENGTH];
} Names;
typedef struct {
  Key final, temporary;
} Keys;

#ifdef HANDOFF_STOP_TEST
// Test builds only (prove-handoff.ts): one kill after the step in $HOME/handoff-stop. "<step> all"
// also kills the process that started this one, as a power cut would.
static void stop_after(int step) {
  char path[PATH_MAX], text[16] = "";
  snprintf(path, sizeof path, "%s/handoff-stop", getenv("HOME"));
  FILE *file = fopen(path, "r");
  if (!file) return;
  fread(text, 1, sizeof text - 1, file);
  fclose(file);
  if (atoi(text) != step) return;
  unlink(path);
  if (strstr(text, "all")) kill(getppid(), SIGKILL);
  kill(getpid(), SIGKILL);
}
#else
#define stop_after(step) ((void)(step))
#endif

static bool same(const Key *a, const Key *b) {
  return a->state == READ && b->state == READ && a->length == b->length &&
         timingsafe_bcmp(a->data, b->data, a->length) == 0;
}

static OSStatus find(CFTypeRef keychain, const char *service, SecKeychainItemRef *item) {
  return SecKeychainFindGenericPassword(keychain, (UInt32)strlen(service), service, 0, NULL, NULL,
                                        NULL, item);
}

static OSStatus read_key(CFTypeRef keychain, const char *service, Key *key) {
  void *data = NULL;
  UInt32 length = 0;
  OSStatus status = SecKeychainFindGenericPassword(keychain, (UInt32)strlen(service), service, 0,
                                                   NULL, &length, &data, NULL);
  key->state = status == errSecItemNotFound ? MISSING : UNREADABLE;
  key->length = 0;
  if (status != errSecSuccess) return status;
  if (length > 0 && length <= KEY_MAX) {
    memcpy(key->data, data, length);
    key->length = length;
    key->state = READ;
  }
  if (data) memset_s(data, length, 0, length);
  SecKeychainItemFreeContent(NULL, data);
  return status;
}

// Adds the item (`step`) and reads it back (`step` + 1). An item without the key goes again.
static OSStatus add_verified(SecKeychainRef keychain, const char *service, const char *account,
                             const Key *key, int step) {
  SecKeychainItemRef item = NULL;
  OSStatus status =
      SecKeychainAddGenericPassword(keychain, (UInt32)strlen(service), service,
                                    (UInt32)strlen(account), account, key->length, key->data, &item);
  if (status != errSecSuccess) return status;
  stop_after(step);
  Key check;
  status = read_key(keychain, service, &check);
  if (status == errSecSuccess && !same(&check, key)) status = errSecDecode;
  if (status != errSecSuccess) SecKeychainItemDelete(item);
  memset_s(&check, sizeof check, 0, sizeof check);
  CFRelease(item);
  stop_after(step + 1);
  return status;
}

static OSStatus delete_item(SecKeychainRef keychain, const char *service) {
  SecKeychainItemRef item = NULL;
  OSStatus status = find(keychain, service, &item);
  if (status != errSecSuccess) return status;
  status = SecKeychainItemDelete(item);
  CFRelease(item);
  return status;
}

static bool is_locked(SecKeychainRef keychain) {
  SecKeychainStatus status = 0;
  return SecKeychainGetStatus(keychain, &status) != errSecSuccess ||
         !(status & kSecUnlockStateStatus);
}

// The bundle path in an executable's path: up to `suffix`, which ends the bundle's name.
static bool bundle_of(const char *executable, const char *suffix, char *bundle, size_t size) {
  char marker[64];
  snprintf(marker, sizeof marker, "%s%s", suffix, EXECUTABLES);
  const char *at = strstr(executable, marker);
  if (!at || strchr(at + strlen(marker), '/')) return false;
  int length = (int)(at - executable + (ptrdiff_t)strlen(suffix));
  return snprintf(bundle, size, "%.*s", length, executable) < (int)size;
}

static bool same_folder(const char *a, const char *b) {
  const char *end_a = strrchr(a, '/'), *end_b = strrchr(b, '/');
  return end_a && end_b && end_a - a == end_b - b && strncmp(a, b, (size_t)(end_a - a)) == 0;
}

// This program's own bundle, and the item names of its own profile: a caller cannot name an item.
static bool own_profile(const char *suffix, char *bundle, size_t size, Names *names) {
  char executable[PROC_PIDPATHINFO_MAXSIZE], id[256] = "";
  if (proc_pidpath(getpid(), executable, sizeof executable) <= 0 ||
      !bundle_of(executable, suffix, bundle, size))
    return false;
  CFURLRef url = CFURLCreateFromFileSystemRepresentation(NULL, (const UInt8 *)bundle,
                                                         (CFIndex)strlen(bundle), true);
  CFDictionaryRef info = url ? CFBundleCopyInfoDictionaryInDirectory(url) : NULL;
  CFTypeRef value = info ? CFDictionaryGetValue(info, CFSTR("OrcaAppProfileId")) : NULL;
  bool found = value && CFGetTypeID(value) == CFStringGetTypeID() &&
               CFStringGetCString(value, id, sizeof id, kCFStringEncodingUTF8) && id[0];
  if (info) CFRelease(info);
  if (url) CFRelease(url);
  // The name that Electron gives its item after app.setName('orca-<id>').
  snprintf(names->final, sizeof names->final, "orca-%s Safe Storage", id);
  snprintf(names->temporary, sizeof names->temporary, "orca-%s Safe Storage (update)", id);
  snprintf(names->account, sizeof names->account, "orca-%s Key", id);
  return found;
}

/**
 * Runs in the previous build: writes its keys into the pipe that the new build made. It refuses any
 * other output, and any parent that is not a profile app in the same folder.
 */
static int give(void) {
  char bundle[PATH_MAX], parent[PROC_PIDPATHINFO_MAXSIZE], parent_bundle[PATH_MAX];
  struct stat output;
  Names names;
  if (fstat(STDOUT_FILENO, &output) != 0 || !S_ISFIFO(output.st_mode) ||
      !own_profile(PREVIOUS, bundle, sizeof bundle, &names) ||
      proc_pidpath(getppid(), parent, sizeof parent) <= 0 ||
      !bundle_of(parent, ".app", parent_bundle, sizeof parent_bundle) ||
      !same_folder(bundle, parent_bundle))
    return 64;
  if (SecKeychainSetUserInteractionAllowed(false) != errSecSuccess) return 70;
  alarm(GIVE_SECONDS);
  stop_after(7);
  Keys keys;
  memset(&keys, 0, sizeof keys);
  read_key(NULL, names.final, &keys.final);
  read_key(NULL, names.temporary, &keys.temporary);
  // Larger than PIPE_BUF: the reader checks the full size.
  const char *next = (const char *)&keys;
  size_t left = sizeof keys;
  while (left > 0) {
    ssize_t written = write(STDOUT_FILENO, next, left);
    if (written < 0 && errno == EINTR) continue;
    if (written <= 0) break;
    next += written;
    left -= (size_t)written;
  }
  memset_s(&keys, sizeof keys, 0, sizeof keys);
  return left == 0 ? 0 : 74;
}

static double now(void) { return (double)clock_gettime_nsec_np(CLOCK_MONOTONIC) / 1e9; }

// Starts the previous build with `give` and reads its keys from the pipe.
static bool ask_previous(const char *executable, const char *addon, Keys *keys) {
  int ends[2];
  if (pipe(ends) != 0) return false;
  posix_spawn_file_actions_t actions;
  posix_spawnattr_t attributes;
  posix_spawn_file_actions_init(&actions);
  posix_spawn_file_actions_addopen(&actions, STDIN_FILENO, "/dev/null", O_RDONLY, 0);
  posix_spawn_file_actions_adddup2(&actions, ends[1], STDOUT_FILENO);
  posix_spawn_file_actions_addopen(&actions, STDERR_FILENO, "/dev/null", O_WRONLY, 0);
  posix_spawnattr_init(&attributes);
  // No other process inherits the pipe.
  posix_spawnattr_setflags(&attributes, POSIX_SPAWN_CLOEXEC_DEFAULT);
  char home[PATH_MAX + 8];
  snprintf(home, sizeof home, "HOME=%s", getenv("HOME") ? getenv("HOME") : "/");
  char *arguments[] = {(char *)executable, "-e", "process.exit(require(process.argv[1]).give())",
                       (char *)addon, NULL};
  // Only these: NODE_OPTIONS or a DYLD_ variable would run other code next to the key.
  char *environment[] = {home, "PATH=/usr/bin:/bin", "ELECTRON_RUN_AS_NODE=1", NULL};
  pid_t child = 0;
  int failed = posix_spawn(&child, executable, &actions, &attributes, arguments, environment);
  posix_spawn_file_actions_destroy(&actions);
  posix_spawnattr_destroy(&attributes);
  close(ends[1]);
  size_t got = 0;
  double end = now() + GIVE_SECONDS;
  while (!failed && got < sizeof *keys) {
    struct pollfd ready = {ends[0], POLLIN, 0};
    int left = (int)((end - now()) * 1000);
    int events = left > 0 ? poll(&ready, 1, left) : 0;
    if (events < 0 && errno == EINTR) continue;
    ssize_t size = events > 0 ? read(ends[0], (char *)keys + got, sizeof *keys - got) : 0;
    if (size < 0 && errno == EINTR) continue;
    if (size <= 0) break;
    got += (size_t)size;
  }
  close(ends[0]);
  if (!failed) {
    // It has nothing left to do; a hanging one must not hold this start.
    kill(child, SIGKILL);
    while (waitpid(child, NULL, 0) < 0 && errno == EINTR) {
    }
  }
  bool valid = got == sizeof *keys && keys->final.length <= KEY_MAX &&
               keys->temporary.length <= KEY_MAX;
  if (!valid) memset_s(keys, sizeof *keys, 0, sizeof *keys);
  return valid;
}

/**
 * Makes the item again as this build's own. A copy of the key that some build reads exists after
 * every step: the real item, or the temporary one, which is read back before the real one goes.
 */
static const char *remake(SecKeychainRef keychain, const Names *names, const char *previous,
                          const char *addon, Keys *own, OSStatus *status) {
  *status = read_key(keychain, names->final, &own->final);
  read_key(keychain, names->temporary, &own->temporary);
  if (own->final.state == READ) {
    // An older handoff stopped before its last step. A different key stays: it may open old data.
    if (same(&own->final, &own->temporary)) *status = delete_item(keychain, names->temporary);
    return "done";
  }
  Keys old;
  memset(&old, 0, sizeof old);
  bool answered = previous[0] && ask_previous(previous, addon, &old);
  const Key *final = &old.final;
  const Key *temporary = own->temporary.state == READ ? &own->temporary : &old.temporary;
  // A previous build that did not answer, for example on a loaded machine, is asked again.
  const char *outcome = previous[0] && !answered ? "unanswered" : "refused";
  const Key *key = NULL;
  if (own->final.state == MISSING) {
    // Without the real item Electron would make a new key: this start must not go on.
    outcome = "blocked";
    key = temporary->state == READ ? temporary : NULL;
  } else if (final->state == READ) {
    if (own->temporary.state != MISSING && !same(final, temporary)) goto end;
    key = final;
    if (own->temporary.state == UNREADABLE) {
      *status = delete_item(keychain, names->temporary);
      if (*status != errSecSuccess) goto end;
      own->temporary.state = MISSING;
    }
    if (own->temporary.state == MISSING) {
      *status = add_verified(keychain, names->temporary, names->account, key, 1);
      if (*status != errSecSuccess) goto end;
    }
    *status = delete_item(keychain, names->final);
    if (*status != errSecSuccess) {
      delete_item(keychain, names->temporary);
      goto end;
    }
    outcome = "blocked";
    stop_after(3);
  }
  if (!key) goto end;
  *status = add_verified(keychain, names->final, names->account, key, 4);
  if (*status != errSecSuccess) goto end;
  outcome = "done";
  *status = delete_item(keychain, names->temporary);
  stop_after(6);
end:
  memset_s(&old, sizeof old, 0, sizeof old);
  return outcome;
}

/**
 * Runs in the new build. "done": this build reads the key. "none": the profile has no key.
 * "refused": no build reads it without a prompt, so macOS asks as before. "unanswered": the previous
 * build did not answer. After these two the real item is still the previous build's. "later": the
 * keychain is locked, and whose item it is stays unknown. "blocked": the real item is missing or its
 * state is unknown, and the temporary one cannot become the real one now.
 */
static const char *take(const char *previous, const char *addon, OSStatus *status) {
  char bundle[PATH_MAX], previous_bundle[PATH_MAX];
  Names names;
  *status = errSecSuccess;
  if (!own_profile(".app", bundle, sizeof bundle, &names) ||
      (previous[0] && (!bundle_of(previous, PREVIOUS, previous_bundle, sizeof previous_bundle) ||
                       !same_folder(bundle, previous_bundle))))
    return "refused";
  *status = SecKeychainSetUserInteractionAllowed(false);
  if (*status != errSecSuccess) return "later";
  stop_after(0);
  SecKeychainItemRef item = NULL;
  *status = find(NULL, names.final, &item);
  bool has_final = *status == errSecSuccess;
  if (*status == errSecItemNotFound) {
    *status = find(NULL, names.temporary, &item);
    if (*status == errSecItemNotFound) {
      *status = errSecSuccess;
      return "none";
    }
  }
  if (*status != errSecSuccess) return "blocked";
  SecKeychainRef keychain = NULL;
  *status = SecKeychainItemCopyKeychain(item, &keychain);
  CFRelease(item);
  if (*status != errSecSuccess) return has_final ? "later" : "blocked";
  const char *outcome = has_final ? "later" : "blocked";
  if (!is_locked(keychain)) {
    Keys own;
    memset(&own, 0, sizeof own);
    outcome = remake(keychain, &names, previous, addon, &own, status);
    memset_s(&own, sizeof own, 0, sizeof own);
    if (strcmp(outcome, "done") && strcmp(outcome, "blocked") && is_locked(keychain))
      outcome = "later";
  }
  CFRelease(keychain);
  return outcome;
}

static napi_value take_call(napi_env env, napi_callback_info info) {
  size_t count = 2;
  napi_value values[2], result;
  char previous[PATH_MAX] = "", addon[PATH_MAX] = "", text[64];
  OSStatus status = errSecSuccess;
  napi_get_cb_info(env, info, &count, values, NULL, NULL);
  if (count == 2) {
    napi_get_value_string_utf8(env, values[0], previous, sizeof previous, NULL);
    napi_get_value_string_utf8(env, values[1], addon, sizeof addon, NULL);
  }
  const char *outcome = take(previous, addon, &status);
  snprintf(text, sizeof text, "%s %d", outcome, (int)status);
  napi_create_string_utf8(env, text, NAPI_AUTO_LENGTH, &result);
  return result;
}

static napi_value give_call(napi_env env, napi_callback_info info) {
  (void)info;
  napi_value result;
  napi_create_int32(env, give(), &result);
  return result;
}

NAPI_MODULE_INIT() {
  napi_value fn;
  napi_create_function(env, "take", NAPI_AUTO_LENGTH, take_call, NULL, &fn);
  napi_set_named_property(env, exports, "take", fn);
  napi_create_function(env, "give", NAPI_AUTO_LENGTH, give_call, NULL, &fn);
  napi_set_named_property(env, exports, "give", fn);
  return exports;
}
