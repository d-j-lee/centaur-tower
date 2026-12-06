// How every e2e file launches Chromium. On Windows it runs without TcpPortRandomizationWin: with it, Chromium sets
// SO_RANDOMIZE_PORT before each connect, and on the Windows runner that option alone made loopback connects fail with
// WSAENOBUFS now and then, which Chromium reports as ERR_NO_BUFFER_SPACE on whatever resource the page was loading
// (docs/VERIFICATION.md, 흔들린 테스트; the lab probe, .github/workflows/win-probe.yml). The tests' console checks stay
// as they are: this removes the cause on the runner, it does not hide the error. Playwright loads only on a launch.
import { createRequire } from 'node:module';

/** The Chromium switches the e2e suite adds on this platform. */
export function launchArgs(platform = process.platform) {
  return platform === 'win32' ? ['--disable-features=TcpPortRandomizationWin'] : [];
}

/** chromium.launch with the suite's switches before any the caller gives. */
export function launchBrowser(options = {}) {
  const { chromium } = createRequire(import.meta.url)('playwright');
  return chromium.launch({ ...options, args: [...launchArgs(), ...(options.args ?? [])] });
}
