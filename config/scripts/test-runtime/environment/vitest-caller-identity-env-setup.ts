// Workers clear the launching terminal's Orca identity too, for runs that skip run-vitest.mjs.
import './remove-live-orca-env.mjs'

// Fork: the CLI picks the app profile ORCA_PROFILE first, so a test CLI would reach the live profile app.
// macOS /etc/zshrc and /etc/bashrc source /etc/{zsh,bash}rc_$TERM_PROGRAM.
for (const name of ['ORCA_PROFILE', 'TERM_PROGRAM', 'TERM_PROGRAM_VERSION', 'TERM_SESSION_ID']) {
  delete process.env[name]
}
