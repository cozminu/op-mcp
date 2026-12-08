import { spawn } from 'node:child_process'

/** Best-effort: open a URL in the default browser. Never writes to stdout. */
export function openBrowser(url: string): void {
  try {
    const [cmd, args]: [string, string[]] =
      process.platform === 'darwin'
        ? ['open', [url]]
        : process.platform === 'win32'
          ? ['cmd', ['/c', 'start', '""', url]]
          : ['xdg-open', [url]]
    const child = spawn(cmd, args, { stdio: 'ignore', detached: true })
    child.on('error', () => {})
    child.unref()
  } catch {
    // ignore
  }
}
