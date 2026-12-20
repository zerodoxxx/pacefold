#!/bin/zsh

cd -- "${0:A:h}" || exit 1
print 'Starting Pacefold. Reading your exports may take a moment.'
print 'Press Control-C to stop Pacefold.'
exec python3 -B product/serve.py --port 0 --open
