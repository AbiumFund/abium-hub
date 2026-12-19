#!/bin/sh
# Запуск ноды Abium в фоне с логом в data/node.log (переживает закрытие терминала).
cd "$(dirname "$0")/.." || exit 1
mkdir -p data
if [ -f data/node.pid ] && kill -0 "$(cat data/node.pid)" 2>/dev/null; then echo "Нода уже запущена (pid $(cat data/node.pid))"; exit 0; fi
nohup node --disable-warning=ExperimentalWarning src/main.js >> data/node.log 2>&1 &
echo $! > data/node.pid
echo "Нода Abium запущена (pid $!), лог: abium-node/data/node.log"
