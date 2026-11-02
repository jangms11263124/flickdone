"""Measurement plug-in entry: analyze(path, unit, settings, workdir) -> dict."""

import importlib
import json
from pathlib import Path
import sys

from .models import ParseFailure, compact_json
from .process import MAX_RESULT_BYTES
from .execution_context import deadline


def main():
    request = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    token = deadline.set(request.get("execution", {}).get("deadlineMonotonic"))
    try:
        module_name, function_name = request["analyzer"].split(":", 1)
        module = importlib.import_module(module_name)
        if getattr(module, "ANALYZER_VERSION", None) != request["analyzerVersion"]:
            raise ValueError("analyzer version mismatch")
        function = getattr(module, function_name)
        result = function(
            Path(request["source"]),
            request["unit"],
            request["settings"],
            Path(request["directory"]),
        )
        result = compact_json(result)
        if len(result.encode()) > MAX_RESULT_BYTES:
            raise ValueError("analyzer output limit")
    except ParseFailure:
        result = compact_json({"error": "PARSE_ERROR"})
    except Exception:
        # Original exceptions may include input names, environment values or model outputs.
        result = compact_json({"error": "EXECUTION_FAILED"})
    finally:
        deadline.reset(token)
    Path(sys.argv[2]).write_text(result, encoding="utf-8")


if __name__ == "__main__":
    main()
