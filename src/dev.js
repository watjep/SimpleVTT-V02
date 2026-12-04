// npm run dev: the API server (restarted on change) and Vite (which proxies /api and /ws to it), together.
import { spawn } from 'node:child_process';

const run = (cmd, args, env = {}) => spawn(cmd, args, { stdio: 'inherit', shell: process.platform === 'win32', env: { ...process.env, ...env } });
const kids = [
  run('node', ['--watch-path=server', '--watch-path=rules', '--watch-path=shared', '--watch-path=rulesets', 'server/index.js'], { VTT_DEV: '1' }),
  run('npx', ['vite']),
];
const stop = () => { for (const k of kids) k.kill(); process.exit(); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
for (const k of kids) k.on('exit', stop);
