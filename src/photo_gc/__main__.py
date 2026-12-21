"""Allow running the indexer via `python3 -m photo_gc`."""

from .cli import main

if __name__ == "__main__":
    raise SystemExit(main())
