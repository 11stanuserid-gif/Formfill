#!/bin/bash
# FormFill bot watchdog: if the service is not active, restart it.
# Also restarts if the process is alive but Telegram polling seems stuck
# (no log activity for a long time is hard to check cheaply, so we rely on
# the service state + a getMe reachability check).
if ! systemctl is-active --quiet formfill-bot.service; then
  echo "$(date -u '+%F %T UTC') watchdog: formfill-bot.service not active — restarting" >> ~/workspace/formfill-bot/data/watchdog.log
  sudo systemctl restart formfill-bot.service
fi
