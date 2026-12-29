// All browser checks side by side; they share nothing but the built files.   npm run e2e [-- chromium|webkit] [--shots DIR]
import { spawn } from 'node:child_process';

const codes = await Promise.all(['run', 'choir', 'sound', 'layout', 'quiet', 'follow', 'song', 'drawn', 'legato', 'hold', 'leak'].map(name => new Promise<number>(done => {
  spawn(process.execPath, [`e2e/${name}.ts`, ...process.argv.slice(2)], { stdio: 'inherit' }).on('exit', code => done(code ?? 1));
})));
process.exitCode = codes.some(Boolean) ? 1 : 0;
