import logging
import threading
import time

from .database import initialize_database
from .orchestration import LONG_JOBS, QUICK_JOBS, migrate_legacy_queued_jobs, process_one_job
from .settings import get_settings


logger = logging.getLogger(__name__)


def run_queue(kinds: tuple[str, ...], delay: float) -> None:
    while True:
        try:
            busy = process_one_job(kinds)
        except Exception:
            logger.exception("Job queue error; retrying")
            busy = False
        if not busy:
            time.sleep(delay)


def main():
    initialize_database()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    delay = max(0.2, get_settings().worker_poll_seconds)
    migrated = migrate_legacy_queued_jobs()
    if migrated:
        print(f"Upgraded {migrated} queued job(s) to spatial-job.v1.", flush=True)
    print("NammaSpace spatial job worker started; registered handlers: capture_preflight, sparse_reconstruction, splat_training.", flush=True)
    # Training a scene can take hours, so it must not hold up quick capture checks
    threading.Thread(target=run_queue, args=(LONG_JOBS, delay), daemon=True).start()
    run_queue(QUICK_JOBS, delay)


if __name__ == "__main__":
    main()
