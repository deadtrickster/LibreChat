#!/usr/bin/env bash
# Stop staging and drop its containers, volumes and state. Images are kept.
set -euo pipefail

# shellcheck source=e2e/staging/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

export LIBRECHAT_IMAGE=unused
compose down --volumes --remove-orphans
case "$STAGING_STATE" in
*/librechat-staging) rm -rf -- "$STAGING_STATE" ;;
*) log "state dir $STAGING_STATE kept: not a librechat-staging dir" ;;
esac
log "down"
