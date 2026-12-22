#!/usr/bin/env node
import { runCli } from './cli';

const result = runCli(process.argv.slice(2), process.cwd());

process.stdout.write(result.output);
process.exitCode = result.code;
