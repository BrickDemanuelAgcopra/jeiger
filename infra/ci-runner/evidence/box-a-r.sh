#!/usr/bin/env bash
# Box A, part R (read-only): see box-a-runners-2026-10-28.blocks.txt. Writes nothing.
set -u
echo "== clock"; date -u; timedatectl | grep -i "time zone"
echo "== host"; hostnamectl --static; nproc; free -m; uptime
echo "== reboots"; last -x reboot shutdown | head -6
echo "== disks"; df -h /var/lib/docker /srv /
echo "== dmesg oom (tail 40)"; sudo dmesg -T | grep -iE "oom|killed process|out of memory" | tail -40
echo "== journal 06:30-09:30Z, count"; sudo journalctl --utc --since "2026-10-28 06:30" --until "2026-10-28 09:30" --no-pager | grep -ciE "oom|killed process|out of memory"
echo "== journal 06:30-09:30Z, oom / runner / upgrade lines (tail 80)"; sudo journalctl --utc --since "2026-10-28 06:30" --until "2026-10-28 09:30" --no-pager | grep -iE "oom|out of memory|killed process|ci-runner@|ci-dind|unattended|reboot|Failed with result" | tail -80
echo "== unattended-upgrades today"; sudo grep -hE "^2026-10-28" /var/log/unattended-upgrades/unattended-upgrades.log 2>/dev/null | tail -20
echo "== slices"; for i in 1 2 3 4; do systemctl show ci-runner-$i.slice -p Id -p MemoryMax -p MemoryCurrent -p MemoryPeak -p AllowedCPUs -p CPUUsageNSec | paste -sd" "; done
echo "== slice memory.events (oom / oom_kill since boot)"; for i in 1 2 3 4; do cg=$(systemctl show -p ControlGroup --value ci-runner-$i.slice); echo "$i $(cat /sys/fs/cgroup$cg/memory.events 2>/dev/null | paste -sd" ")"; done
echo "== pressure (PSI)"; for r in cpu memory io; do echo "$r: $(cat /proc/pressure/$r | paste -sd" ")"; done
echo "== sar load 06:30-09:30 (if sysstat)"; if command -v sar >/dev/null; then sar -q -s 06:30:00 -e 09:30:00; else echo "no sysstat"; fi
echo "== docker system df (host, 60 s cap: it hung with rc=124 on 2026-10-28)"; sudo timeout 60 docker system df; echo "rc=$?"
echo "== docker system df (each instance daemon)"; for i in 1 2 3 4; do echo "-- $i"; sudo timeout 60 docker exec ci-dind-$i docker -H unix:///var/run/dind/docker.sock system df; echo "rc=$?"; done
echo "== runner services"; systemctl list-units --all --no-legend "ci-runner@*.service"; systemctl is-enabled ci-runner@1 ci-runner@2 ci-runner@3 ci-runner@4
echo "== containers"; sudo docker ps --format "{{.Names}}\t{{.Status}}" | sort
echo "== shared services now"; sudo timeout 60 docker stats --no-stream ci-registry-mirror ci-turbo-cache
echo "== the box copy of the script"; sudo sha256sum /root/ci-runner/ci-runner.sh /root/ci-runner/instance.sh /root/ci-runner/versions.env
