#!/usr/bin/env bash
# The EC2 host's data volume at /var/lib/rancher — ADR-178 §1, TASK-235. Run as
# root, once, BEFORE 02-install-k3s.sh, and again whenever this file changes:
# every step checks its own end state first.
#
#   DATA_VOLUME_ID=vol-0123456789abcdef0 sudo -E ./00-ec2-data-volume.sh
#
# What it does:
#
#   1. Finds the data volume — never by device name. On Nitro an EBS volume
#      attached as /dev/sdb appears as /dev/nvmeXn1, and X is the order the
#      kernel enumerated it in, not the console's letter. The stable name is the
#      udev link /dev/disk/by-id/nvme-Amazon_Elastic_Block_Store_vol<id>, whose
#      suffix is the volume id without its dash. With DATA_VOLUME_ID that link is
#      the only one considered; without it, the one EBS disk of exactly
#      DATA_VOLUME_SIZE_GIB (default 200) that is not the root disk, and anything
#      other than exactly one is an error.
#   2. ext4, labelled `jeiger-data` — ONLY on a volume with no signature at all
#      (`blkid -p` finds nothing: no filesystem, no partition table). A volume
#      that already carries a `jeiger-data` ext4 is used as it is: that is a
#      re-run, or a volume restored from a snapshot (ADR-178 §3), and formatting
#      it would erase production. Any other signature stops the script.
#   3. /etc/fstab by UUID with `nofail`, checked with `findmnt --verify` before
#      it is kept, then mounted. `nofail` so a missing volume cannot drop the
#      host into emergency mode, where Session Manager cannot reach it.
#   4. A k3s.service drop-in with RequiresMountsFor=/var/lib/rancher. This is
#      the other half of `nofail`: without it a boot without the volume starts
#      k3s on the ROOT disk's empty /var/lib/rancher, which is a brand-new empty
#      cluster answering on the production address. With it, k3s does not start.
#      The drop-in is written before k3s exists; systemd applies it to the unit
#      02-install-k3s.sh creates.
#
# It refuses, changing nothing, when /var/lib/rancher already has content on the
# root disk (k3s ran before this script): mounting over it would hide that state
# rather than move it.

set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"

if [[ -n ${1-} ]]; then
  die "unknown argument: $1 (this script takes none; see the header)"
fi

require_root
require_cmd blkid findmnt lsblk mkfs.ext4 mount readlink systemctl

readonly MOUNT_POINT=/var/lib/rancher
readonly FS_LABEL=jeiger-data
readonly DATA_VOLUME_SIZE_GIB="${DATA_VOLUME_SIZE_GIB:-200}"
readonly DROPIN_DIR=/etc/systemd/system/k3s.service.d
readonly DROPIN="${DROPIN_DIR}/10-jeiger-data-volume.conf"
readonly BY_ID=/dev/disk/by-id

[[ $DATA_VOLUME_SIZE_GIB =~ ^[1-9][0-9]*$ ]] ||
  die "DATA_VOLUME_SIZE_GIB must be a whole number of GiB, not '${DATA_VOLUME_SIZE_GIB}'"
if [[ -n ${DATA_VOLUME_ID-} ]]; then
  [[ $DATA_VOLUME_ID =~ ^vol-[0-9a-f]{8,17}$ ]] ||
    die "DATA_VOLUME_ID must look like vol-0123456789abcdef0, not '${DATA_VOLUME_ID}'"
fi

# ---------------------------------------------------------------------------
# 1. Which disk
# ---------------------------------------------------------------------------
# The disk that holds / (its parent, when / is a partition). Never a candidate.
root_source="$(findmnt -no SOURCE /)"
root_disk="$(lsblk -no PKNAME "$root_source" 2>/dev/null | head -n1)"
[[ -n $root_disk ]] || root_disk="$(basename "$root_source")"
readonly ROOT_DISK="/dev/${root_disk}"

candidates=()
declare -A seen=()
for link in "$BY_ID"/nvme-Amazon_Elastic_Block_Store_vol*; do
  [[ -e $link ]] || continue
  case "$link" in *-part[0-9]*) continue ;; esac
  if [[ -n ${DATA_VOLUME_ID-} ]]; then
    # The serial is the id without its dash; udev may add `_1` (the namespace).
    case "$(basename "$link")" in
      "nvme-Amazon_Elastic_Block_Store_vol${DATA_VOLUME_ID#vol-}" | \
        "nvme-Amazon_Elastic_Block_Store_vol${DATA_VOLUME_ID#vol-}_"*) ;;
      *) continue ;;
    esac
  fi
  dev="$(readlink -f "$link")"
  [[ -n ${seen[$dev]-} ]] && continue
  seen[$dev]=1
  [[ $dev == "$ROOT_DISK" ]] && continue
  if [[ -z ${DATA_VOLUME_ID-} ]]; then
    size="$(lsblk -dbno SIZE "$dev")"
    ((size == DATA_VOLUME_SIZE_GIB * 1024 * 1024 * 1024)) || continue
  fi
  candidates+=("$dev")
done

if ((${#candidates[@]} != 1)); then
  lsblk -o NAME,SIZE,TYPE,FSTYPE,LABEL,MOUNTPOINTS,SERIAL >&2 || true
  if [[ -n ${DATA_VOLUME_ID-} ]]; then
    die "no non-root EBS disk carries ${DATA_VOLUME_ID} (found ${#candidates[@]}).
Check the volume is attached to this instance (console: Volumes -> Attached resources)."
  fi
  die "expected exactly one non-root EBS disk of ${DATA_VOLUME_SIZE_GIB} GiB, found ${#candidates[@]}:
${candidates[*]:-(none)}
Name it with DATA_VOLUME_ID=vol-... (console: the instance's Storage tab)."
fi
readonly DEV="${candidates[0]}"
log "data volume: ${DEV} ($(lsblk -dno SIZE,SERIAL "$DEV" | tr -s ' '))"

# ---------------------------------------------------------------------------
# Already done? Mounted at the mount point, from this device: steps 2 and 3
# hold. Step 4 is still re-checked below.
# ---------------------------------------------------------------------------
mounted_from="$(findmnt -no SOURCE --mountpoint "$MOUNT_POINT" 2>/dev/null || true)"
if [[ -n $mounted_from ]]; then
  [[ "$(readlink -f "$mounted_from")" == "$DEV" ]] ||
    die "${MOUNT_POINT} is already mounted from ${mounted_from}, not ${DEV}. Nothing was changed."
  skip "${MOUNT_POINT} is mounted from ${DEV}"
else
  # Refuse to hide state that k3s (or anything) already wrote to the root disk.
  if [[ -d $MOUNT_POINT ]] && [[ -n "$(ls -A "$MOUNT_POINT")" ]]; then
    die "${MOUNT_POINT} is not a mount point and is not empty — k3s has already run on
the root disk. Mounting the data volume over it would hide that state, not move
it. Nothing was changed."
  fi
  if command -v k3s >/dev/null 2>&1 || [[ -e /etc/systemd/system/k3s.service ]]; then
    die 'k3s is already installed. This step runs before 02-install-k3s.sh. Nothing was changed.'
  fi

  # -------------------------------------------------------------------------
  # 2. The filesystem
  # -------------------------------------------------------------------------
  # `blkid -p` probes the device itself (not the cache) and exits 2 when it
  # finds no signature at all — no filesystem, no partition table.
  set +e
  probe="$(blkid -p -o export "$DEV" 2>/dev/null)"
  probe_rc=$?
  set -e
  if ((probe_rc == 2)); then
    if [[ -n "$(lsblk -nro NAME "$DEV" | tail -n +2)" ]]; then
      die "${DEV} has partitions but no recognised signature. Nothing was changed."
    fi
    log "${DEV} is blank — ext4, label ${FS_LABEL}"
    mkfs.ext4 -q -L "$FS_LABEL" "$DEV"
  elif ((probe_rc == 0)); then
    fs_type="$(sed -n 's/^TYPE=//p' <<<"$probe")"
    fs_label="$(sed -n 's/^LABEL=//p' <<<"$probe")"
    if [[ $fs_type == ext4 && $fs_label == "$FS_LABEL" ]]; then
      skip "${DEV} already carries the ${FS_LABEL} ext4 (a re-run, or a restored snapshot): not formatting"
    else
      die "${DEV} already carries a signature (TYPE=${fs_type:-?} LABEL=${fs_label:-none}
$(sed 's/^/  /' <<<"$probe"))
This script formats only a blank volume. Nothing was changed."
    fi
  else
    die "blkid -p ${DEV} failed (exit ${probe_rc}). Nothing was changed."
  fi
fi

uuid="$(blkid -s UUID -o value "$DEV")"
[[ -n $uuid ]] || die "${DEV} has no filesystem UUID"

# ---------------------------------------------------------------------------
# 3. fstab, by UUID, nofail — validated before it is kept
# ---------------------------------------------------------------------------
readonly FSTAB_LINE="UUID=${uuid} ${MOUNT_POINT} ext4 defaults,nofail 0 2"
existing="$(awk -v mp="$MOUNT_POINT" '$1 !~ /^#/ && $2 == mp' /etc/fstab)"
if [[ -n $existing ]]; then
  [[ $existing == "$FSTAB_LINE" ]] ||
    die "/etc/fstab already mounts ${MOUNT_POINT} differently:
  ${existing}
expected:
  ${FSTAB_LINE}
Nothing was changed."
  skip 'fstab entry present'
else
  install -d -m 0755 "$MOUNT_POINT"
  backup="/etc/fstab.jeiger-$(date -u +%Y%m%dT%H%M%SZ)"
  cp -p /etc/fstab "$backup"
  printf '# jeiger data volume (infra/k8s/bootstrap/00-ec2-data-volume.sh, ADR-178)\n%s\n' \
    "$FSTAB_LINE" >>/etc/fstab
  if ! findmnt --verify >/dev/null 2>&1; then
    cp -p "$backup" /etc/fstab
    findmnt --verify || true
    die "/etc/fstab did not verify with the new line; restored from ${backup}."
  fi
  log "fstab: ${FSTAB_LINE} (previous copy: ${backup})"
fi

systemctl daemon-reload
if findmnt --mountpoint "$MOUNT_POINT" >/dev/null 2>&1; then
  skip "${MOUNT_POINT} mounted"
else
  mount "$MOUNT_POINT"
  log "mounted ${MOUNT_POINT}"
fi
[[ "$(readlink -f "$(findmnt -no SOURCE --mountpoint "$MOUNT_POINT")")" == "$DEV" ]] ||
  die "${MOUNT_POINT} is not mounted from ${DEV} after mounting"

# ---------------------------------------------------------------------------
# 4. k3s never starts without the volume
# ---------------------------------------------------------------------------
install -d -m 0755 "$DROPIN_DIR"
cat >"${DROPIN}.new" <<EOF
# Managed by infra/k8s/bootstrap/00-ec2-data-volume.sh (ADR-178).
# k3s's state lives on the data volume. If it is not mounted, k3s must not
# start: on the root disk it would initialise an empty cluster.
[Unit]
RequiresMountsFor=${MOUNT_POINT}
EOF
if [[ -f $DROPIN ]] && cmp -s "${DROPIN}.new" "$DROPIN"; then
  rm -f "${DROPIN}.new"
  skip 'k3s.service drop-in unchanged'
else
  mv "${DROPIN}.new" "$DROPIN"
  systemctl daemon-reload
  log "k3s.service requires ${MOUNT_POINT} (${DROPIN})"
fi

findmnt "$MOUNT_POINT"
df -h "$MOUNT_POINT"
cat <<EOF

$(printf '%s' "$C_GREEN")Data volume ready.$(printf '%s' "$C_OFF") Then 01-harden-vps.sh with HOST_MODE=ec2.
EOF
