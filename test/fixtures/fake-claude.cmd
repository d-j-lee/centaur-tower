@echo off
rem A stand-in for claude.cmd in the assisting session's tests: hands every argument, as written, to fake-claude.mjs.
node "%~dp0fake-claude.mjs" %*
